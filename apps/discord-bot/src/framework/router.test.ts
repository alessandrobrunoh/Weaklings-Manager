import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeSelect, type FakeRecord } from '../testing/fake-interaction.js';
import { testRouter } from '../testing/harness.js';
import { defineCommand } from './command.js';
import { defineComponent } from './component.js';
import { member, perm } from './access.js';
import { defineModule } from './registry.js';
import { ApiError } from '../api/client.js';

type Fake = Interaction & FakeRecord;

/** All text of a Components V2 payload, for loose assertions. */
function textOf(payload: unknown): string {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.content === 'string') out.push(record.content);
    if (typeof record.label === 'string') out.push(record.label);
    walk(record.components);
    if (record.accessory) walk(record.accessory);
  };
  walk((payload as { components?: unknown })?.components);
  return out.join('\n');
}

function flagsOf(payload: unknown): number {
  return (payload as { flags?: number }).flags ?? 0;
}

const EPHEMERAL = 1 << 6;

test('interactions the framework does not own go to the legacy handlers', async () => {
  const { router } = testRouter();
  assert.equal(await router.dispatch(fakeCommand({ name: 'legacy-only' }) as Fake), false);
  assert.equal(await router.dispatch(fakeButton('legacy-only:join:42') as Fake), false);
});

test('an unregistered server is answered before anything else', async () => {
  const { router, api, actorRequests } = testRouter({ tenant: 'unregistered' });
  const interaction = fakeCommand({ name: 'warn', sub: 'list' }) as Fake;
  assert.equal(await router.dispatch(interaction), true);
  assert.deepEqual(interaction.of('reply'), [{ content: 'unregistered' }]);
  assert.equal(api.calls.length, 0);
  assert.equal(actorRequests, 0);
});

test('a switched-off module answers "not active" with a link to the features page', async () => {
  const { router, api } = testRouter({ caps: { permissions: ['warns.view'], disabled: ['warns'] } });
  const interaction = fakeCommand({ name: 'warn', sub: 'list' }) as Fake;
  await router.dispatch(interaction);
  const [reply] = interaction.of('reply');
  assert.match(textOf(reply), /The Moderation module is not active/);
  assert.match(JSON.stringify(reply), /guild\.example\/admin\/features/);
  assert.ok(flagsOf(reply) & EPHEMERAL);
  assert.equal(api.calls.length, 0);
});

test('a member who cannot see the module is told which access is missing', async () => {
  const { router, api } = testRouter({ caps: { permissions: ['warns.view'], hidden: ['warns'] } });
  const interaction = fakeCommand({ name: 'warn', sub: 'list' }) as Fake;
  await router.dispatch(interaction);
  assert.match(textOf(interaction.of('reply')[0]), /You need access to Moderation first/);
  assert.equal(api.calls.length, 0);
});

test('withoutModuleView lets a member who cannot see the module use that one component', async () => {
  const ran: string[] = [];
  const open = defineComponent({
    id: 'warn:open-door', module: 'warns', kind: 'button', params: {}, access: member(), ackMode: 'reply',
    withoutModuleView: true,
    run: async () => void ran.push('open'),
  });
  const closed = defineComponent({
    id: 'warn:closed-door', module: 'warns', kind: 'button', params: {}, access: member(), ackMode: 'reply',
    run: async () => void ran.push('closed'),
  });
  const modules = [defineModule({ key: 'doors', commands: [], components: [open, closed] })];
  for (const [caps, def] of [[{ hidden: ['warns'] }, open], [{ hidden: ['warns'] }, closed], [{ disabled: ['warns'] }, open]] as const) {
    const { router } = testRouter({ caps, modules });
    await router.dispatch(fakeButton(def.encode({})) as Fake);
  }
  assert.deepEqual(ran, ['open'], 'the module must still be enabled, and other components still need the view');
});

test('a missing permission is refused before any call, naming the permission', async () => {
  const { router, api } = testRouter({ caps: { permissions: ['warns.view'] } });
  const interaction = fakeCommand({ name: 'warn', sub: 'issue', options: { user: { id: '5', username: 'rek' }, reason: 'x' }, members: ['5'] }) as Fake;
  await router.dispatch(interaction);
  const [reply] = interaction.of('reply');
  assert.match(textOf(reply), /🔒 You can't do this/);
  assert.match(textOf(reply), /`warns\.issue`/);
  assert.equal(interaction.of('deferReply').length, 0, 'nothing was acknowledged as "thinking"');
  assert.equal(api.calls.length, 0);
});

test('the denied notice is in the member\'s language', async () => {
  const { router } = testRouter({ caps: { permissions: [] } });
  const interaction = fakeCommand({ name: 'warn', sub: 'list', locale: 'it' }) as Fake;
  await router.dispatch(interaction);
  assert.match(textOf(interaction.of('reply')[0]), /Non puoi farlo[\s\S]*Serve il permesso `warns\.view`/);
});

test('a stale framework button gets a notice instead of a silent failure', async () => {
  const { router } = testRouter();
  const interaction = fakeButton('v1:gone:away:1') as Fake;
  assert.equal(await router.dispatch(interaction), true);
  assert.match(textOf(interaction.of('reply')[0]), /no longer works/);
});

test('backend failures become a notice with a code; the backend text stays in the log', async () => {
  const failing = defineModule({
    key: 'test',
    commands: [
      defineCommand({
        name: 'help',
        module: 'dashboard',
        description: 'help.command.description',
        access: member(),
        run: async () => {
          throw new ApiError(500, 'database exploded at row 12');
        },
      }),
    ],
  });
  const { router, logs } = testRouter({ modules: [failing] });
  const interaction = fakeCommand({ name: 'help' }) as Fake;
  await router.dispatch(interaction);
  const [edit] = interaction.of('editReply');
  const text = textOf(edit);
  assert.match(text, /❌ Something went wrong/);
  assert.match(text, /Code [0-9A-F]{4}-[0-9A-F]{2}/);
  assert.doesNotMatch(text, /database exploded/);
  assert.ok(logs.some((line) => line.includes('database exploded')));
});

test('a backend permission_denied maps to the denied notice', async () => {
  const module = defineModule({
    key: 'test',
    commands: [
      defineCommand({
        name: 'help',
        module: 'dashboard',
        description: 'help.command.description',
        access: member(),
        run: async () => {
          throw new ApiError(403, 'Missing permission: bank.view', 'permission_denied', { permission: 'bank.view', any_of: ['bank.view'] });
        },
      }),
    ],
  });
  const { router } = testRouter({ modules: [module] });
  const interaction = fakeCommand({ name: 'help' }) as Fake;
  await router.dispatch(interaction);
  assert.match(textOf(interaction.of('editReply')[0]), /needs the `bank\.view` permission/);
});

test('ctx.require refuses inside a handler with the same notice', async () => {
  const module = defineModule({
    key: 'test',
    commands: [
      defineCommand({
        name: 'help',
        module: 'dashboard',
        description: 'help.command.description',
        access: member(),
        run: async (ctx) => {
          await ctx.require(perm('admin.settings.manage'));
        },
      }),
    ],
  });
  const { router } = testRouter({ modules: [module] });
  const interaction = fakeCommand({ name: 'help' }) as Fake;
  await router.dispatch(interaction);
  assert.match(textOf(interaction.of('editReply')[0]), /admin\.settings\.manage/);
});

test('ctx.channel tells a handler which thread it was used in', async () => {
  const seen: unknown[] = [];
  const module = defineModule({
    key: 'test',
    commands: [
      defineCommand({
        name: 'help',
        module: 'dashboard',
        description: 'help.command.description',
        access: member(),
        run: async (ctx) => {
          seen.push(ctx.channel);
        },
      }),
    ],
  });
  const { router } = testRouter({ modules: [module] });
  await router.dispatch(fakeCommand({ name: 'help', channel: { id: '9', thread: true, parentId: '8', ownerId: '7' } }) as Fake);
  await router.dispatch(fakeCommand({ name: 'help' }) as Fake);
  assert.deepEqual(seen, [
    { id: '9', isThread: true, parentId: '8', ownerId: '7' },
    { id: '500000000000000001', isThread: false, parentId: null, ownerId: null },
  ]);
});

test('a destructive action waits for the confirm click, then re-checks and runs', async () => {
  const api = new FakeActorApi().on('POST', 'api/warns/{id}/revoke', { id: 57 });
  const { router, confirmations } = testRouter({ api, caps: { permissions: ['warns.issue'] } });
  const command = fakeCommand({ name: 'warn', sub: 'revoke', options: { id: 57 } }) as Fake;
  await router.dispatch(command);

  const [prompt] = command.of('reply');
  assert.match(textOf(prompt), /Revoke warn #57\?/);
  assert.match(textOf(prompt), /expires in 60 seconds/);
  assert.equal(api.writes().length, 0, 'nothing happens before the click');
  assert.equal(confirmations.size, 1);

  const confirmId = JSON.stringify(prompt).match(/v1:fw:confirm:[0-9a-f]{16}/)![0];
  const click = fakeButton(confirmId) as Fake;
  assert.equal(await router.dispatch(click), true);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/warns/57/revoke']);
  assert.match(textOf(click.of('editReply')[0]), /Warn #57 revoked/);

  // A second click on the same prompt does nothing more.
  const again = fakeButton(confirmId) as Fake;
  await router.dispatch(again);
  assert.equal(api.writes().length, 1);
  assert.match(textOf(again.of('update')[0]), /confirmation expired/);
});

test('a confirmation clicked after 60 seconds does nothing', async () => {
  let now = 0;
  const api = new FakeActorApi().on('POST', 'api/warns/{id}/revoke', { id: 57 });
  const { router } = testRouter({ api, caps: { permissions: ['warns.issue'] }, now: () => now });
  const command = fakeCommand({ name: 'warn', sub: 'revoke', options: { id: 57 } }) as Fake;
  await router.dispatch(command);
  const confirmId = JSON.stringify(command.of('reply')[0]).match(/v1:fw:confirm:[0-9a-f]{16}/)![0];
  now = 60_000;
  const click = fakeButton(confirmId) as Fake;
  await router.dispatch(click);
  assert.equal(api.writes().length, 0);
  assert.match(textOf(click.of('update')[0]), /confirmation expired/);
});

test('cancel leaves everything as it was', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: ['warns.issue'] } });
  const select = fakeSelect('v1:warn:revoke-pick', ['41']) as Fake;
  await router.dispatch(select);
  const cancelId = JSON.stringify(select.of('reply')[0]).match(/v1:fw:cancel:[0-9a-f]{16}/)![0];
  const click = fakeButton(cancelId) as Fake;
  await router.dispatch(click);
  assert.equal(api.calls.length, 0);
  assert.match(textOf(click.of('update')[0]), /Cancelled/);
});
