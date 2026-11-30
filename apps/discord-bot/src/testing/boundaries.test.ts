import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

/**
 * Module code acts only as the member: it gets `ctx.api` (an `ActorApi`) and nothing else. It
 * must not reach the system client, which the backend treats as the superadmin `bot_system`.
 */

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
const MODULES = join(SRC, 'modules');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__golden__' ? [] : files(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

const FORBIDDEN = [
  { pattern: /from\s+['"][./]*\/?api\/client\.js['"]/, why: 'imports the system ApiClient' },
  { pattern: /from\s+['"][./]*\/?services\/actor\.js['"]/, why: 'builds legacy actor clients' },
  { pattern: /from\s+['"][./]*\/?services\/tenant-gate\.js['"]/, why: 'reads the tenant with the system client' },
  { pattern: /\bApiClient\b/, why: 'names ApiClient' },
  { pattern: /\bwithDiscordActor\b|\bwithGuild\b/, why: 'assembles a client by hand' },
];

test('modules only use the member client', () => {
  const sources = files(MODULES).filter((f) => !f.endsWith('.test.ts'));
  assert.ok(sources.length > 0);
  const problems: string[] = [];
  for (const file of sources) {
    const text = readFileSync(file, 'utf8');
    for (const rule of FORBIDDEN) {
      if (rule.pattern.test(text)) problems.push(`${relative(SRC, file)} ${rule.why}`);
    }
  }
  assert.deepEqual(problems, []);
});

test('modules hard-code no guild name and no legacy embeds', () => {
  const problems: string[] = [];
  for (const file of files(MODULES).filter((f) => !f.endsWith('.test.ts'))) {
    const text = readFileSync(file, 'utf8');
    if (/weaklings/i.test(text)) problems.push(`${relative(SRC, file)} names a guild`);
    if (/EmbedBuilder|createBaseEmbed|createResponseEmbed/.test(text)) problems.push(`${relative(SRC, file)} builds an embed`);
  }
  assert.deepEqual(problems, []);
});
