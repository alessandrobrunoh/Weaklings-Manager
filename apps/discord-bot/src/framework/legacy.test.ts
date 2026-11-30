import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { fakeButton, type FakeRecord } from '../testing/fake-interaction.js';
import { testRouter } from '../testing/harness.js';
import { perm } from './access.js';
import { defineComponent } from './component.js';
import { int } from './custom-id.js';
import { defineModule } from './registry.js';

type Fake = Interaction & FakeRecord;

const seen: number[] = [];

const approve = defineComponent({
  id: 'demo:approve',
  module: 'warns',
  kind: 'button',
  params: { id: int() },
  access: perm('warns.issue'),
  ackMode: 'reply',
  legacy: (customId) => {
    const match = /^demo:accept:(\d+)$/.exec(customId);
    return match ? { id: Number(match[1]) } : undefined;
  },
  run: async (ctx, { id }) => {
    seen.push(id);
    return ctx.ui.notice('success', { title: `approved ${id}` });
  },
});

const demo = defineModule({ key: 'demo', commands: [], components: [approve] });

test('a legacy id passes the same access gate before the handler runs', async () => {
  seen.length = 0;
  const denied = testRouter({ modules: [demo], caps: { permissions: [] } });
  const refused = fakeButton('demo:accept:42') as Fake;
  assert.equal(await denied.router.dispatch(refused), true);
  assert.match(JSON.stringify(refused.of('reply')[0]), /warns\.issue/);
  assert.deepEqual(seen, []);

  const allowed = testRouter({ modules: [demo], caps: { permissions: ['warns.issue'] } });
  const clicked = fakeButton('demo:accept:42') as Fake;
  assert.equal(await allowed.router.dispatch(clicked), true);
  assert.deepEqual(seen, [42]);
  assert.match(JSON.stringify(clicked.of('editReply')[0]), /approved 42/);
});

test('a legacy id no component claims is left to the legacy handlers', async () => {
  const { router } = testRouter({ modules: [demo], caps: { permissions: ['warns.issue'] } });
  assert.equal(await router.dispatch(fakeButton('event:join:42') as Fake), false);
});
