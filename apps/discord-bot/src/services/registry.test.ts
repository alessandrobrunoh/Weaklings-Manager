import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiClient } from '../api/client.js';
import { TenantCapabilityCache } from '../framework/capabilities.js';
import { frameworkCommands } from '../modules/index.js';
import { fakeCapabilitiesDoc } from '../testing/fake-caps.js';
import { commandPayload, frameworkCommandJson } from './registry.js';

type Json = { name: string; type?: number; options?: Array<{ name: string }> };

test('framework commands of a switched-off module are not registered', () => {
  const on = frameworkCommandJson(frameworkCommands(), fakeCapabilitiesDoc()) as Json[];
  assert.equal(on.length, frameworkCommands().length);
  for (const name of ['Warn', 'help', 'warn']) assert.ok(on.some((c) => c.name === name), name);
  assert.deepEqual(
    on.find((c) => c.name === 'warn')!.options!.map((o) => o.name).sort(),
    ['ack', 'issue', 'list', 'revoke'],
  );

  const off = frameworkCommandJson(frameworkCommands(), fakeCapabilitiesDoc({ disabled: ['warns'] })) as Json[];
  assert.ok(off.some((c) => c.name === 'help'));
  for (const name of ['Warn', 'warn']) assert.ok(!off.some((c) => c.name === name), name);
});

test('a subcommand of a switched-off module is dropped, the rest of the command stays', () => {
  const json = frameworkCommandJson(frameworkCommands(), fakeCapabilitiesDoc({ disabled: ['bank'] })) as Json[];
  const me = json.find((c) => c.name === 'me')!;
  assert.deepEqual(me.options!.map((o) => o.name).sort(), ['events', 'profile', 'rank', 'vod']);
});

test('without a capabilities document every framework command is registered', () => {
  assert.equal(frameworkCommandJson(frameworkCommands(), null).length, frameworkCommands().length);
});

test('legacy and framework commands are registered together, and the old warn commands are gone', async () => {
  const api = {
    async getConditional() {
      throw new Error('backend down');
    },
  } as unknown as ApiClient;
  const body = (await commandPayload('300', {
    api,
    tenantCapabilities: new TenantCapabilityCache(),
    framework: frameworkCommands(),
  })) as Json[];
  const names = body.map((c) => c.name);
  assert.ok(names.includes('events'), 'legacy commands stay');
  assert.ok(names.includes('help') && names.includes('warn'));
  for (const gone of ['warns', 'unwarn']) assert.ok(!names.includes(gone), gone);
  assert.equal(new Set(body.map((c) => `${c.type ?? 1}:${c.name}`)).size, body.length, 'no duplicates');
});

test('slash descriptions are localized in Italian', () => {
  const [help] = frameworkCommandJson(frameworkCommands(), null) as Array<Json & { description: string; description_localizations?: Record<string, string> }>;
  assert.equal(help.name, 'help');
  assert.equal(help.description, 'Show the commands you can use in this server');
  assert.equal(help.description_localizations?.it, 'Mostra i comandi che puoi usare in questo server');
});
