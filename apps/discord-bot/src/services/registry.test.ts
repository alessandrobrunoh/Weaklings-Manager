import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiClient } from '../api/client.js';
import { TenantCapabilityCache } from '../framework/capabilities.js';
import { defineCommand, member, type CommandEntrySpec } from '../framework/index.js';
import { frameworkCommands } from '../modules/index.js';
import { fakeCapabilitiesDoc } from '../testing/fake-caps.js';
import { commandPayload, frameworkCommandJson } from './registry.js';

type Json = { name: string; type?: number; options?: Array<{ name: string }> };

/** `/help` and the warn commands only, so the names below do not move when a module is added. */
const helpAndWarn = () => frameworkCommands().filter((c) => c.module === 'dashboard' || c.module === 'warns');

test('framework commands of a switched-off module are not registered', () => {
  const on = frameworkCommandJson(helpAndWarn(), fakeCapabilitiesDoc()) as Json[];
  assert.deepEqual(on.map((c) => c.name).sort(), ['Warn', 'help', 'warn']);
  assert.deepEqual(
    on.find((c) => c.name === 'warn')!.options!.map((o) => o.name).sort(),
    ['ack', 'issue', 'list', 'revoke'],
  );

  const off = frameworkCommandJson(helpAndWarn(), fakeCapabilitiesDoc({ disabled: ['warns'] })) as Json[];
  assert.deepEqual(off.map((c) => c.name), ['help']);
});

test('a subcommand of a switched-off module is dropped, the rest of the command stays', () => {
  // A probe command with subcommands of two modules: no real command mixes modules any more.
  const entry: CommandEntrySpec = { description: 'help.command.description', access: member(), run: async () => undefined };
  const probe = defineCommand({ name: 'probe', module: 'users', description: 'help.command.description', subcommands: { profile: entry, balance: entry } });
  const doc = fakeCapabilitiesDoc({ disabled: ['bank'] });
  const sub = (name: string, module: string, enabled: boolean) => ({
    name, module, enabled, accessible: enabled, rule: 'member', required_permissions: [], owner_permissions: [],
  });
  doc.commands.push({
    name: 'probe', kind: 'slash', module: 'users', enabled: true, accessible: true, rule: 'member',
    required_permissions: [], owner_permissions: [], required_permission: null,
    subcommands: [sub('profile', 'users', true), sub('balance', 'bank', false)],
  });
  const [json] = frameworkCommandJson([probe], doc) as Json[];
  assert.deepEqual(json.options!.map((o) => o.name), ['profile']);
});

test('without a capabilities document every framework command is registered', () => {
  assert.equal(frameworkCommandJson(helpAndWarn(), null).length, 3);
  assert.equal(frameworkCommandJson(frameworkCommands(), null).length, frameworkCommands().length);
});

test('only framework commands are registered, and the old command names are gone', async () => {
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
  assert.equal(body.length, frameworkCommands().length, 'no legacy command is left');
  assert.ok(names.includes('help') && names.includes('warn') && names.includes('event'));
  const gone = [
    'warns', 'unwarn', 'events', 'event-create', 'event-join', 'event-leave', 'event-roster',
    'event-calendar-refresh', 'vod', 'balance', 'balance-request', 'battles', 'users', 'link',
    'register', 'player', 'roster', 'applications-panel',
  ];
  for (const name of gone) assert.ok(!names.includes(name), name);
  assert.equal(new Set(body.map((c) => `${c.type ?? 1}:${c.name}`)).size, body.length, 'no duplicates');
});

test('slash descriptions are localized in Italian', () => {
  const [help] = frameworkCommandJson(frameworkCommands(), null) as Array<Json & { description: string; description_localizations?: Record<string, string> }>;
  assert.equal(help.name, 'help');
  assert.equal(help.description, 'Show the commands you can use in this server');
  assert.equal(help.description_localizations?.it, 'Mostra i comandi che puoi usare in questo server');
});
