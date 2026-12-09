import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { Interaction } from 'discord.js';
import { FrameworkRegistry } from '../../framework/registry.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import type { UiMessage } from '../../ui/index.js';
import {
  eventsModule,
  evBuild,
  evGuild,
  evJoin,
  evLeave,
  evPage,
  evRemind,
  evRole,
  flashForm,
  flashUndo,
} from './index.js';
import { setEventsRuntime, type EventsRuntime } from './runtime.js';
import { FIELDS } from './view.js';

type Fake = Interaction & FakeRecord;

const SETTINGS = {
  discord_events_channel_id: '600000000000000001',
  discord_flash_mass_channel_id: '600000000000000002',
  discord_event_role_id: '700000000000000001',
  discord_event_timezone: 'Europe/Rome',
};

function text(payload: unknown): string {
  return JSON.stringify(payload);
}

function event(extra: Record<string, unknown> = {}) {
  return {
    id: 42,
    title: 'Castle Fight',
    description: null,
    call_to_arms: false,
    event_kind: 'organized',
    discord_role_ids: ['700000000000000001'],
    comp_id: 7,
    comp_name: 'Main ZvZ',
    created_by: 1,
    created_by_username: 'Officer',
    event_date_utc: '2030-01-01T20:00:00Z',
    start_time_utc: '2030-01-01T20:00:00Z',
    mass_time_utc: '2030-01-01T19:30:00Z',
    created_at: '2029-12-01T10:00:00Z',
    updated_at: '2029-12-01T10:00:00Z',
    status: 'scheduled',
    started_at: null,
    stopped_at: null,
    discord_voice_channel_id: null,
    active_comp_id: 7,
    active_comp_name: 'Main ZvZ',
    active_comp_capacity: 2,
    comp_builds: [{ build_id: 10, name: 'Main Tank', quantity: 1 }],
    participants: [],
    ...extra,
  };
}

/** Records what the module asked of the poller. */
function fakeRuntime(overrides: Partial<EventsRuntime> = {}) {
  const calls: string[] = [];
  const posted: UiMessage[] = [];
  const runtime: EventsRuntime = {
    refresh: async () => void calls.push('refresh'),
    addToThread: async (_g, id, user) => void calls.push(`addToThread:${id}:${user}`),
    eventForThread: () => null,
    postInThread: async (_g, id, message, fallback) => {
      calls.push(`postInThread:${id}:${fallback ?? ''}`);
      posted.push(message);
      return true;
    },
    started: async (_g, id) => void calls.push(`started:${id}`),
    stopped: async (_g, id) => void calls.push(`stopped:${id}`),
    refreshCalendars: async () => null,
    ...overrides,
  };
  setEventsRuntime(runtime);
  return { calls, posted };
}

afterEach(() => setEventsRuntime(null));

// ── Legacy custom ids ───────────────────────────────────────────────────────

test('buttons and menus on cards posted before the migration reach the new components', () => {
  const registry = new FrameworkRegistry([eventsModule]);
  const route = (id: string, kind: 'button' | 'select' | 'modal') => {
    const found = registry.component(id, kind);
    return found?.def ? [found.def.id, found.params] : found;
  };
  assert.deepEqual(route('event:join:42', 'button'), [evJoin.id, { event: 42 }]);
  assert.deepEqual(route('event:leave:42', 'button'), [evLeave.id, { event: 42 }]);
  assert.deepEqual(route('event:ping:42', 'button'), [evRemind.id, { event: 42 }]);
  assert.deepEqual(route('event:undo-flash:42', 'button'), [flashUndo.id, { event: 42 }]);
  assert.deepEqual(route('events:next:2', 'button'), [evPage.id, { page: 3 }]);
  assert.deepEqual(route('events:prev:1', 'button'), [evPage.id, { page: 1 }]);
  assert.deepEqual(route('event:join_role:42:400:300000000000000009', 'select'), [evRole.id, { event: 42, guild: '300000000000000009' }]);
  assert.deepEqual(route('event:join_build:42:400:', 'select'), [evBuild.id, { event: 42, guild: '' }]);
  assert.deepEqual(route('event:join_guild:42:400:flash', 'select'), [evGuild.id, { event: 42, build: -1 }]);
  assert.deepEqual(route('event:join_guild:42:400:10', 'select'), [evGuild.id, { event: 42, build: 10 }]);
  assert.deepEqual(route('event:join_guild:42:400:', 'select'), [evGuild.id, { event: 42, build: 0 }]);
  assert.equal(route('event:join:42', 'select'), undefined, 'a legacy id only matches its own kind');
  assert.equal(route('event:join:x', 'button'), undefined);
  assert.equal(route('giveaway:join:42', 'button'), undefined, 'other modules keep their legacy handlers');
});

test('a legacy Join button runs the new signup, with the same checks', async () => {
  fakeRuntime();
  const api = new FakeActorApi()
    .on('GET', 'api/events/42', event({ event_kind: 'flash', comp_id: null, comp_builds: [] }))
    .on('POST', 'api/events/42/participate', event());
  const { router } = testRouter({ api });
  const click = fakeButton('event:join:42') as Fake;
  assert.equal(await router.dispatch(click), true);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [
    ['api/events/42/participate', { primary_build_id: null, secondary_build_id: null }],
  ]);
  assert.match(text(click.last()), /You are signed up for Castle Fight/);
});

// ── Signup ──────────────────────────────────────────────────────────────────

test('Join on an organized event answers with the website link and signs nobody up', async () => {
  fakeRuntime();
  const api = new FakeActorApi().on('GET', 'api/events/42', event());
  const { router } = testRouter({ api });
  const click = fakeButton(evJoin.encode({ event: 42 })) as Fake;
  await router.dispatch(click);
  const reply = text(click.last());
  assert.match(reply, /Sign up for Castle Fight on the website/);
  assert.match(reply, /https:\/\/guild\.example\/events\/42/);
  assert.equal(api.writes().length, 0);
});

test('a build select still open from before website-only signups signs nobody up', async () => {
  const { calls } = fakeRuntime();
  const api = new FakeActorApi()
    .on('GET', 'api/events/42', event())
    .on('GET', 'api/events/42/signup-options', {
      is_already_registered: false,
      builds: [{ build_id: 10, name: 'Main Tank', role: 'tank', availability: 'allowed' }],
    });
  const { router } = testRouter({ api });
  const pick = fakeSelect(evBuild.encode({ event: 42, guild: '' }), ['10']) as Fake;
  await router.dispatch(pick);
  assert.equal(api.writes().length, 0);
  assert.match(text(pick.last()), /on the website/);
  assert.ok(!calls.includes('refresh'));
});

test('a closed flash mass takes no signups', async () => {
  fakeRuntime();
  const api = new FakeActorApi().on('GET', 'api/events/42', event({ event_kind: 'flash', comp_id: null, comp_builds: [], status: 'stopped' }));
  const { router } = testRouter({ api });
  const click = fakeButton(evJoin.encode({ event: 42 })) as Fake;
  await router.dispatch(click);
  assert.match(text(click.last()), /Signups are closed/);
  assert.equal(api.writes().length, 0);
});

test('/join outside an event thread says where to use it', async () => {
  fakeRuntime();
  const api = new FakeActorApi();
  const { router } = testRouter({ api });
  const command = fakeCommand({ name: 'join' }) as Fake;
  await router.dispatch(command);
  assert.match(text(command.last()), /Use it in an event thread/);
  assert.equal(api.calls.length, 0);
});

test('/event leave typed in an event thread acts on that flash mass', async () => {
  fakeRuntime({ eventForThread: (_g, thread) => (thread === '800000000000000001' ? 42 : null) });
  const api = new FakeActorApi()
    .on('GET', 'api/events/42', event({ event_kind: 'flash', comp_id: null, comp_builds: [], participants: [{ user_id: 5, username: 'officer', discord_id: '100000000000000001', primary_build_id: null, primary_build_name: 'Fill' }] }))
    .on('DELETE', 'api/events/42/participate', null);
  const { router } = testRouter({ api });
  const command = fakeCommand({ name: 'event', sub: 'leave', channel: { id: '800000000000000001', thread: true } }) as Fake;
  await router.dispatch(command);
  assert.deepEqual(api.writes().map((c) => [c.method, c.path]), [['DELETE', 'api/events/42/participate']]);
  assert.match(text(command.last()), /You left Castle Fight/);
});

test('/leave on an organized event links to the website instead of leaving', async () => {
  fakeRuntime({ eventForThread: (_g, thread) => (thread === '800000000000000001' ? 42 : null) });
  const api = new FakeActorApi().on('GET', 'api/events/42', event());
  const { router } = testRouter({ api });
  const command = fakeCommand({ name: 'leave', channel: { id: '800000000000000001', thread: true } }) as Fake;
  await router.dispatch(command);
  assert.equal(api.writes().length, 0);
  assert.match(text(command.last()), /Leave Castle Fight on the website/);
  assert.match(text(command.last()), /Manage your signup on the website/);
});

// ── Management ──────────────────────────────────────────────────────────────

test('Ping on a card is refused to members who neither organize nor manage events', async () => {
  fakeRuntime();
  const api = new FakeActorApi().on('GET', 'api/events/42/management-authority', { can_manage: false });
  const { router } = testRouter({ api, caps: { permissions: ['events.create'] } });
  const click = fakeButton(evRemind.encode({ event: 42 })) as Fake;
  await router.dispatch(click);
  assert.match(text(click.last()), /events\.manage/);
  assert.equal(api.writes().length, 0);
});

test('Ping records the reminder, then posts it in the thread in the server language', async () => {
  const { calls, posted } = fakeRuntime();
  const api = new FakeActorApi()
    .on('GET', 'api/events/42/management-authority', { can_manage: true })
    .on('GET', 'api/events/42', event())
    .on('POST', 'api/events/42/remind', event());
  const { router } = testRouter({ api, caps: { permissions: ['events.manage'] }, publicLocale: 'it' });
  const click = fakeButton(evRemind.encode({ event: 42 }), { channel: { id: '800000000000000001', thread: true } }) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/events/42/remind']);
  assert.deepEqual(calls, ['postInThread:42:800000000000000001']);
  assert.match(text(posted[0]), /Promemoria: Castle Fight/);
  assert.deepEqual(posted[0].allowedMentions.roles, ['700000000000000001']);
  assert.match(text(click.last()), /Reminder sent/);
});

test('/event stop stops the event, then hands the Discord side to the poller', async () => {
  const { calls } = fakeRuntime();
  const api = new FakeActorApi()
    .on('GET', 'api/events/42/management-authority', { can_manage: true })
    .on('GET', 'api/events/42', event({ status: 'live' }))
    .on('POST', 'api/events/42/stop', event({ status: 'stopped' }));
  const { router } = testRouter({ api, caps: { permissions: ['events.manage'] } });
  const command = fakeCommand({ name: 'event', sub: 'stop', options: { id: 42 } }) as Fake;
  await router.dispatch(command);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(api.writes().map((c) => c.path), ['api/events/42/stop']);
  assert.deepEqual(calls, ['stopped:42']);
  assert.match(text(command.last()), /Stopped Castle Fight/);
});

test('/event start on a running event says it is not possible now', async () => {
  fakeRuntime();
  const api = new FakeActorApi()
    .on('GET', 'api/events/42/management-authority', { can_manage: true })
    .on('GET', 'api/events/42', event({ status: 'live' }));
  const { router } = testRouter({ api, caps: { permissions: ['events.manage'] } });
  const command = fakeCommand({ name: 'event', sub: 'start', options: { id: 42 } }) as Fake;
  await router.dispatch(command);
  assert.match(text(command.last()), /Not possible right now/);
  assert.equal(api.writes().length, 0);
});

// ── Flash masses ────────────────────────────────────────────────────────────

test('the flash form reads the server settings and creates the mass', async () => {
  const { calls } = fakeRuntime();
  const api = new FakeActorApi().on('POST', 'api/events', (call) => ({
    ...event({ event_kind: 'flash' }),
    ...(call.body as object),
    id: 43,
    created_at: new Date().toISOString(),
  }));
  const { router } = testRouter({ api, caps: { permissions: ['events.create'] }, settings: SETTINGS });
  const form = fakeModal(flashForm.encode({}), { [FIELDS.title]: 'Castle dive', [FIELDS.when]: '45m', [FIELDS.notes]: '' }) as Fake;
  await router.dispatch(form);
  const [create] = api.writes();
  const body = create.body as Record<string, string | string[]>;
  assert.equal(body.event_kind, 'flash');
  assert.deepEqual(body.discord_role_ids, ['700000000000000001']);
  assert.equal(Date.parse(body.start_time_utc as string) - Date.parse(body.mass_time_utc as string), 30 * 60_000);
  assert.ok(calls.includes('refresh'));
  const reply = text(form.last());
  assert.match(reply, /Flash mass ready/);
  assert.match(reply, /v1:flash:undo:43/);
});

test('without a flash channel the form refuses before creating anything', async () => {
  fakeRuntime();
  const api = new FakeActorApi();
  const { router } = testRouter({
    api,
    caps: { permissions: ['events.create'] },
    // A flash channel equal to the events channel is not routed, so it counts as unset.
    settings: { ...SETTINGS, discord_flash_mass_channel_id: SETTINGS.discord_events_channel_id },
  });
  const form = fakeModal(flashForm.encode({}), { [FIELDS.title]: 'Castle dive', [FIELDS.when]: '45m', [FIELDS.notes]: '' }) as Fake;
  await router.dispatch(form);
  assert.match(text(form.last()), /No flash mass channel/);
  assert.equal(api.writes().length, 0);
});

test('a flash time it cannot read is refused with the reason', async () => {
  fakeRuntime();
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: ['events.create'] }, settings: SETTINGS });
  const form = fakeModal(flashForm.encode({}), { [FIELDS.title]: 'Castle dive', [FIELDS.when]: '14h', [FIELDS.notes]: '' }) as Fake;
  await router.dispatch(form);
  assert.match(text(form.last()), /within 12 hours/);
  assert.equal(api.writes().length, 0);
});

test('Call it off cancels a flash mass only inside the undo window', async () => {
  fakeRuntime();
  const fresh = new FakeActorApi()
    .on('GET', 'api/events/43', event({ id: 43, event_kind: 'flash', created_at: new Date().toISOString() }))
    .on('POST', 'api/events/43/cancel', event({ id: 43, status: 'cancelled' }));
  const { router } = testRouter({ api: fresh, caps: { permissions: ['events.create'] } });
  const undo = fakeButton(flashUndo.encode({ event: 43 })) as Fake;
  await router.dispatch(undo);
  assert.deepEqual(fresh.writes().map((c) => c.path), ['api/events/43/cancel']);
  assert.match(text(undo.last()), /Flash mass called off/);

  const late = new FakeActorApi().on('GET', 'api/events/43', event({ id: 43, event_kind: 'flash', created_at: '2020-01-01T00:00:00Z' }));
  const second = testRouter({ api: late, caps: { permissions: ['events.create'] } });
  const tooLate = fakeButton(flashUndo.encode({ event: 43 })) as Fake;
  await second.router.dispatch(tooLate);
  assert.equal(late.writes().length, 0);
  assert.match(text(tooLate.last()), /Too late to call it off/);
});

// ── VOD ─────────────────────────────────────────────────────────────────────

test('/event vod works only inside a forum post, and records where it was posted', async () => {
  fakeRuntime();
  const api = new FakeActorApi().on('POST', 'api/vods', { id: 1 });
  const { router } = testRouter({ api, caps: { permissions: ['vod.submit'] } });
  const outside = fakeCommand({ name: 'event', sub: 'vod', options: { url: 'https://youtu.be/x' } }) as Fake;
  await router.dispatch(outside);
  assert.match(text(outside.last()), /Use it in your VOD forum post/);
  assert.equal(api.writes().length, 0);

  const inside = fakeCommand({
    name: 'event',
    sub: 'vod',
    options: { url: 'https://youtu.be/x' },
    channel: { id: '800000000000000009', thread: true, parentId: '800000000000000008', ownerId: '100000000000000001' },
  }) as Fake;
  await router.dispatch(inside);
  assert.deepEqual(api.writes().map((c) => c.body), [{
    url: 'https://youtu.be/x',
    discord_thread_id: '800000000000000009',
    discord_message_id: '',
    forum_channel_id: '800000000000000008',
    thread_owner_discord_id: '100000000000000001',
  }]);
  assert.match(text(inside.last()), /VOD submitted/);
});
