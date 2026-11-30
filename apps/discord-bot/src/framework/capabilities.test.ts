import assert from 'node:assert/strict';
import test from 'node:test';
import { createActorApi } from '../api/actor-api.js';
import { ApiClient } from '../api/client.js';
import { FakeActorApi } from '../testing/fake-api.js';
import { fakeCapabilitiesDoc } from '../testing/fake-caps.js';
import { CapabilityCache, NoActorCapabilitiesError, memberCapabilities, rolesHash } from './capabilities.js';

function clock(start = 0) {
  const state = { now: start };
  return { now: () => state.now, advance: (ms: number) => (state.now += ms) };
}

test('capabilities are cached per member for 60 seconds, then revalidated with the ETag', async () => {
  const time = clock();
  const cache = new CapabilityCache({ now: time.now });
  const api = new FakeActorApi();
  let served = 0;
  api.on('GET', 'api/me/capabilities', (call) => {
    served += 1;
    return call.params?.etag ? { notModified: true, etag: '"v2"' } : fakeCapabilitiesDoc({ permissions: ['warns.view'] });
  });

  const first = await cache.get(api);
  assert.equal(first.has('warns.view'), true);
  await cache.get(api);
  assert.equal(served, 1, 'second read within the TTL comes from the cache');

  time.advance(60_000);
  const third = await cache.get(api);
  assert.equal(served, 2);
  assert.equal(third, first, '304 keeps the cached document');
  assert.deepEqual(api.calls[1].params, { etag: '"fake"' });
});

test('concurrent reads for one member share one request', async () => {
  const cache = new CapabilityCache();
  const api = new FakeActorApi().on('GET', 'api/me/capabilities', fakeCapabilitiesDoc());
  await Promise.all([cache.get(api), cache.get(api), cache.get(api)]);
  assert.equal(api.calls.length, 1);
});

test('a role change is a new cache key, and forgetMember drops the old one', async () => {
  const cache = new CapabilityCache();
  const officer = new FakeActorApi({ discordId: '1', roleIds: ['r1', 'r2'] });
  const sameRolesOtherOrder = new FakeActorApi({ discordId: '1', roleIds: ['r2', 'r1'] });
  const promoted = new FakeActorApi({ discordId: '1', roleIds: ['r1', 'r3'] });
  assert.equal(CapabilityCache.key(officer), CapabilityCache.key(sameRolesOtherOrder));
  assert.notEqual(CapabilityCache.key(officer), CapabilityCache.key(promoted));
  assert.equal(rolesHash(['a', 'b']), rolesHash(['b', 'a']));

  officer.on('GET', 'api/me/capabilities', fakeCapabilitiesDoc());
  await cache.get(officer);
  assert.equal(cache.size, 1);
  cache.forgetMember(officer.guildId, '2');
  assert.equal(cache.size, 1);
  cache.forgetMember(officer.guildId, '1');
  assert.equal(cache.size, 0);
});

test('a document without a user (the bot itself) is never taken as a member', async () => {
  const doc = fakeCapabilitiesDoc();
  assert.throws(() => memberCapabilities({ ...doc, user: null }), NoActorCapabilitiesError);
  assert.throws(() => memberCapabilities({ ...doc, user: { ...doc.user!, user_id: 0 } }), NoActorCapabilitiesError);

  const cache = new CapabilityCache();
  const api = new FakeActorApi().on('GET', 'api/me/capabilities', { ...doc, user: null });
  await assert.rejects(cache.get(api), NoActorCapabilitiesError);
  assert.equal(cache.size, 0);
});

test('the actor client always carries the member and refuses to exist without one', async () => {
  const sent: Array<{ url: string; headers: Record<string, string> }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: { headers: Record<string, string> }) => {
    sent.push({ url, headers: init.headers });
    return new Response(JSON.stringify({ data: { ok: true } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  try {
    const system = new ApiClient('http://backend.test', 'secret');
    assert.throws(() => createActorApi(system, { discordId: '1', roleIds: [] }), /guild-scoped/);
    const guild = system.withGuild('300');
    assert.throws(() => createActorApi(guild, { discordId: '', roleIds: [] }), /Discord id/);
    const api = createActorApi(guild, { discordId: '42', roleIds: ['7', '8'], username: 'rek' });
    assert.equal('client' in api, false, 'the system client is not reachable');
    await api.get('api/warns', { page: 1, revoked: false, skip: undefined });
    await api.post('api/warns', { reason: 'x' });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(sent.length, 2);
  for (const request of sent) {
    assert.equal(request.headers['X-Guild-Id'], '300');
    assert.equal(request.headers['X-Discord-Id'], '42');
  }
  assert.match(sent[0].url, /page=1/);
  assert.match(sent[0].url, /revoked=false/);
  assert.doesNotMatch(sent[0].url, /skip/);
});
