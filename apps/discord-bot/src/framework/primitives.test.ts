import assert from 'node:assert/strict';
import test from 'node:test';
import { FakeActorApi } from '../testing/fake-api.js';
import { fakeCapabilities } from '../testing/fake-caps.js';
import { AccessDeniedError, evaluate, member, offered, ownerOr, perm } from './access.js';
import { defineComponent } from './component.js';
import { CONFIRM_TTL_MS, PendingConfirmations, isConfirmCustomId } from './confirm.js';
import { bool, int, oneOf, snowflake, str, splitCustomId } from './custom-id.js';
import { FrameworkRegistry, defineModule } from './registry.js';

// ── Custom ids ──────────────────────────────────────────────────────────────

const sample = defineComponent({
  id: 'warn:page',
  module: 'warns',
  kind: 'button',
  params: { user: int(), discord: snowflake(), open: bool(), tab: oneOf(['a', 'b']), note: str() },
  access: member(),
  ackMode: 'update',
  run: async () => undefined,
});

test('custom ids round-trip their typed params', () => {
  const id = sample.encode({ user: 41, discord: '222222222222222222', open: true, tab: 'b', note: 'a:b%c' });
  assert.equal(id, 'v1:warn:page:41:222222222222222222:1:b:a%3Ab%25c');
  const split = splitCustomId(id);
  assert.deepEqual(split?.id, 'warn:page');
  assert.deepEqual(sample.decode(split!.raw), { user: 41, discord: '222222222222222222', open: true, tab: 'b', note: 'a:b%c' });
});

test('malformed or legacy custom ids are not decoded', () => {
  assert.equal(splitCustomId('event:join:42'), null);
  assert.equal(sample.decode(['x', '1', '1', 'a', 'n']), undefined);
  assert.equal(sample.decode(['1', '1', '1', 'c', 'n']), undefined);
  assert.equal(sample.decode(['1']), undefined);
});

test('custom ids refuse to pass 100 characters, and ids must be ns:action', () => {
  assert.throws(() => sample.encode({ user: 1, discord: '1', open: false, tab: 'a', note: 'x'.repeat(100) }), RangeError);
  assert.throws(() =>
    defineComponent({ id: 'Warn_Page', module: 'warns', kind: 'button', params: {}, access: member(), ackMode: 'update', run: async () => undefined }),
  );
});

test('the registry tells framework ids it does not know from legacy ids', () => {
  const registry = new FrameworkRegistry([defineModule({ key: 'x', commands: [], components: [sample] })]);
  assert.equal(registry.component('event:join:42'), undefined);
  assert.deepEqual(registry.component('v1:gone:away:1'), { def: undefined, params: undefined });
  assert.equal(registry.component(sample.encode({ user: 1, discord: '1', open: false, tab: 'a', note: '' }))?.def, sample);
});

test('a legacy id goes to the component of its kind that claims it', () => {
  const legacyButton = defineComponent({
    id: 'ticket:close',
    module: 'applications',
    kind: 'button',
    params: { id: int() },
    access: member(),
    ackMode: 'reply',
    legacy: (customId) => {
      const match = /^ticket:close:(\d+)$/.exec(customId);
      return match ? { id: Number(match[1]) } : undefined;
    },
    run: async () => undefined,
  });
  const legacyForm = defineComponent({
    id: 'ticket:form',
    module: 'applications',
    kind: 'modal',
    params: {},
    access: member(),
    ackMode: 'reply',
    legacy: (customId) => (customId === 'ticket:close:7' ? {} : undefined),
    run: async () => undefined,
  });
  const registry = new FrameworkRegistry([defineModule({ key: 'x', commands: [], components: [legacyButton, legacyForm, sample] })]);
  assert.deepEqual(registry.component('ticket:close:42', 'button'), { def: legacyButton, params: { id: 42 } });
  assert.deepEqual(registry.component('ticket:close:7', 'modal'), { def: legacyForm, params: {} });
  assert.equal(registry.component('ticket:close:42', 'select'), undefined);
  assert.equal(registry.component('ticket:close:x', 'button'), undefined);
  assert.equal(registry.component('ticket:close:42'), undefined, 'without a kind legacy ids stay legacy');
});

// ── Access rules ────────────────────────────────────────────────────────────

test('perm allows any one of its permissions and names them when it refuses', async () => {
  const api = new FakeActorApi();
  const rule = perm('warns.issue', 'progression.settings.manage');
  const yes = await evaluate(rule, { api, caps: fakeCapabilities({ permissions: ['progression.settings.manage'] }), params: undefined, options: null });
  assert.deepEqual(yes, { allowed: true });
  const no = await evaluate(rule, { api, caps: fakeCapabilities(), params: undefined, options: null });
  assert.deepEqual(no, { allowed: false, rule: 'permission', permissions: ['warns.issue', 'progression.settings.manage'] });
  assert.equal(api.calls.length, 0);
});

test('ownerOr asks the resolver only without the permission, and compares the author', async () => {
  const api = new FakeActorApi();
  let asked = 0;
  const rule = ownerOr<undefined>('events.manage', async () => {
    asked += 1;
    return { ownerUserId: 7, ownerLabel: '<@9>' };
  }, { ownerHint: ['events.create'] });
  const query = (permissions: string[], userId: number) => ({ api, caps: fakeCapabilities({ permissions, userId }), params: undefined, options: null });

  assert.deepEqual(await evaluate(rule, query(['events.manage'], 1)), { allowed: true });
  assert.equal(asked, 0);
  assert.deepEqual(await evaluate(rule, query([], 7)), { allowed: true });
  assert.deepEqual(await evaluate(rule, query([], 8)), { allowed: false, rule: 'owner_or', permissions: ['events.manage'], ownerLabel: '<@9>' });
  assert.equal(asked, 2);

  const decided = ownerOr<undefined>('events.manage', async () => ({ allowed: false }));
  assert.equal((await evaluate(decided, query([], 7))).allowed, false);
});

test('offered: what /help lists', () => {
  const none = fakeCapabilities();
  const creator = fakeCapabilities({ permissions: ['events.create'] });
  const rule = ownerOr('events.manage', async () => ({ allowed: false }), { ownerHint: ['events.create'] });
  assert.equal(offered(member(), none), true);
  assert.equal(offered(perm('warns.issue'), none), false);
  assert.equal(offered(rule, none), false);
  assert.equal(offered(rule, creator), true);
  assert.equal(offered(ownerOr('splits.edit', async () => ({ allowed: false })), none), true);
});

test('AccessDeniedError carries the decision', () => {
  const error = new AccessDeniedError({ allowed: false, rule: 'permission', permissions: ['warns.view'] });
  assert.match(error.message, /warns\.view/);
  assert.equal(error.decision.permissions[0], 'warns.view');
});

// ── Confirmations ───────────────────────────────────────────────────────────

test('a confirmation belongs to its user and expires after 60 seconds', () => {
  let now = 1_000;
  const pending = new PendingConfirmations(CONFIRM_TTL_MS, () => now);
  const replay = async () => undefined;
  const { confirmId, cancelId } = pending.add('u1', replay);
  assert.ok(isConfirmCustomId(confirmId) && isConfirmCustomId(cancelId));
  assert.match(confirmId, /^v1:fw:confirm:[0-9a-f]{16}$/);

  assert.deepEqual(pending.take(confirmId, 'u2'), { kind: 'expired' });
  assert.equal(pending.size, 1, "someone else's click does not consume it");
  assert.deepEqual(pending.take(confirmId, 'u1'), { kind: 'confirm', replay });
  assert.deepEqual(pending.take(confirmId, 'u1'), { kind: 'expired' }, 'it runs once');

  const second = pending.add('u1', replay);
  now += CONFIRM_TTL_MS;
  assert.deepEqual(pending.take(second.confirmId, 'u1'), { kind: 'expired' });

  const third = pending.add('u1', replay);
  assert.deepEqual(pending.take(third.cancelId, 'u1'), { kind: 'cancel', replay });
  assert.equal(pending.take('v1:warn:page:1', 'u1'), null);
});
