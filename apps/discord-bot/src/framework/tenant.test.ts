import assert from 'node:assert/strict';
import test from 'node:test';
import type { RepliableInteraction } from 'discord.js';
import type { ApiClient } from '../api/client.js';
import { forgetTenantStatus, type TenantStatus } from '../services/tenant-gate.js';
import { fakeCommand, type FakeRecord } from '../testing/fake-interaction.js';
import { tenantGate } from './tenant.js';

function systemApi(status: TenantStatus | Error, actors: unknown[][] = []): ApiClient {
  const scoped = {
    guildId: typeof (status as TenantStatus).id === 'string' ? (status as TenantStatus).id : 'g',
    withDiscordActor(...args: unknown[]) {
      actors.push(args);
      return { ...scoped, actor: args };
    },
  };
  return {
    async get() {
      if (status instanceof Error) throw status;
      return status;
    },
    withGuild: () => scoped,
  } as unknown as ApiClient;
}

let seq = 0;
function guild(): string {
  seq += 1;
  const id = `90000000000000000${seq}`;
  forgetTenantStatus(id);
  return id;
}

test('a registered server yields its brand, public language and a member client', async () => {
  const id = guild();
  const actors: unknown[][] = [];
  const gate = tenantGate(
    systemApi({ id, registered: true, name: 'Iron Wolves' }, actors),
    'https://guild.example',
    async () => 'auto',
  );
  const interaction = fakeCommand({ name: 'help', guildId: id, guildLocale: 'it', roles: ['5', '6'] });
  const scope = await gate(interaction as unknown as RepliableInteraction, { silent: false });
  assert.ok(scope);
  assert.equal(scope.brand, 'Iron Wolves');
  assert.equal(scope.publicLocale, 'it');
  const api = scope.actorApi();
  assert.equal(api.actor.discordId, '100000000000000001');
  assert.deepEqual(api.actor.roleIds, ['5', '6']);
  assert.deepEqual(actors, [['100000000000000001', ['5', '6'], 'officer']]);
  assert.equal((interaction as unknown as FakeRecord).responses.length, 0);
});

test('the server\'s discord_locale setting wins over its Discord language', async () => {
  const id = guild();
  const asked: string[] = [];
  const gate = tenantGate(systemApi({ id, registered: true, name: 'Iron Wolves' }), 'https://guild.example', async (guildId) => {
    asked.push(guildId);
    return 'en';
  });
  const interaction = fakeCommand({ name: 'help', guildId: id, guildLocale: 'it' });
  const scope = await gate(interaction as unknown as RepliableInteraction, { silent: false });
  assert.equal(scope?.publicLocale, 'en');
  assert.deepEqual(asked, [id]);
});

test('an unreadable discord_locale falls back to the server\'s Discord language', async () => {
  const id = guild();
  const gate = tenantGate(systemApi({ id, registered: true, name: 'Iron Wolves' }), 'https://guild.example', async () => {
    throw new Error('settings down');
  });
  const interaction = fakeCommand({ name: 'help', guildId: id, guildLocale: 'it' });
  const warn = console.warn;
  console.warn = () => undefined;
  let scope;
  try {
    scope = await gate(interaction as unknown as RepliableInteraction, { silent: false });
  } finally {
    console.warn = warn;
  }
  assert.equal(scope?.publicLocale, 'it');
  assert.equal((interaction as unknown as FakeRecord).responses.length, 0);
});

test('an unregistered server gets the registration link, in the member\'s language', async () => {
  const id = guild();
  const gate = tenantGate(systemApi({ id, registered: false }), 'https://guild.example');
  const interaction = fakeCommand({ name: 'help', guildId: id, locale: 'it' });
  assert.equal(await gate(interaction as unknown as RepliableInteraction, { silent: false }), null);
  const text = JSON.stringify((interaction as unknown as FakeRecord).of('reply')[0]);
  assert.match(text, /Questo server non è ancora collegato/);
  assert.match(text, new RegExp(`register-tenant\\?guild=${id}`));
});

test('a direct message is refused; the backend is not asked', async () => {
  const gate = tenantGate(systemApi(new Error('must not be called')), 'https://guild.example');
  const interaction = fakeCommand({ name: 'help', guildId: null, roles: null });
  assert.equal(await gate(interaction as unknown as RepliableInteraction, { silent: false }), null);
  assert.match(JSON.stringify((interaction as unknown as FakeRecord).of('reply')[0]), /Only in a server/);
});

test('a backend outage answers with an error code and no backend text', async () => {
  const id = guild();
  const gate = tenantGate(systemApi(new Error('ECONNREFUSED 10.0.0.3')), 'https://guild.example');
  const interaction = fakeCommand({ name: 'help', guildId: id });
  const errors = console.error;
  console.error = () => undefined;
  try {
    assert.equal(await gate(interaction as unknown as RepliableInteraction, { silent: false }), null);
  } finally {
    console.error = errors;
  }
  const text = JSON.stringify((interaction as unknown as FakeRecord).of('reply')[0]);
  assert.match(text, /Something went wrong/);
  assert.doesNotMatch(text, /ECONNREFUSED/);
});
