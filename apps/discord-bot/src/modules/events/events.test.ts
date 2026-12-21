import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { Interaction } from 'discord.js';
import { memberCapabilities } from '../../framework/capabilities.js';
import { FrameworkRegistry } from '../../framework/registry.js';
import { fakeCapabilitiesDoc } from '../../testing/fake-caps.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import type { UiMessage } from '../../ui/index.js';
import {
  eventsModule,
  evAction,
  evAdd,
  evBuild,
  evCalendar,
  evChange,
  evGuild,
  evJoin,
  evLeave,
  evManage,
  evOpen,
  evPage,
  evRemind,
  evRemove,
  evRole,
  evRoleBack,
  evSignup,
  flashForm,
  flashUndo,
} from './index.js';
import { setEventsRuntime, type EventsRuntime } from './runtime.js';
import { FIELDS } from './view.js';

type Fake = Interaction & FakeRecord;

const SETTINGS = {
  discord_events_channel_id: '600000000000000001',
  discord_community_events_channel_id: '600000000000000002',
  discord_event_role_id: '700000000000000001',
  discord_community_role_id: '700000000000000002',
  discord_event_timezone: 'Europe/Rome',
};

function text(payload: unknown): string {
  return JSON.stringify(payload);
}

const OFFICER = { user_id: 5, username: 'officer', discord_id: '100000000000000001', primary_build_id: 10, primary_build_name: 'Main Tank' };
const REK = { user_id: 6, username: 'rek', discord_id: '222222222222222222', primary_build_id: null, primary_build_name: 'Fill' };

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
    active_comp_capacity: 3,
    comp_builds: [
      { build_id: 10, name: 'Main Tank', quantity: 1 },
      { build_id: 11, name: 'Holy Healer', quantity: 2 },
    ],
    participants: [],
    ...extra,
  };
}

const flashEvent = (extra: Record<string, unknown> = {}) => event({ event_kind: 'flash', comp_id: null, comp_builds: [], ...extra });

const SIGNUP_OPTIONS = {
  is_already_registered: false,
  builds: [
    { build_id: 10, name: 'Main Tank', role: 'tank', quantity: 1, availability: 'allowed' },
    { build_id: 11, name: 'Holy Healer', role: 'healer', quantity: 2, availability: 'allowed' },
    { build_id: 12, name: 'Locked', role: 'healer', quantity: 1, availability: 'locked' },
  ],
};

/** Records what the module asked of the poller. */
function fakeRuntime(overrides: Partial<EventsRuntime> = {}) {
  const calls: string[] = [];
  const posted: UiMessage[] = [];
  const runtime: EventsRuntime = {
    refresh: async () => void calls.push('refresh'),
    addToThread: async (_g, id, user) => void calls.push(`addToThread:${id}:${user}`),
    eventForThread: () => null,
    threadFor: () => null,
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

/** Members Discord's picker can return; anyone else is not in the server. */
function withMembers(interaction: Fake, members: Record<string, { username: string; bot?: boolean }>): Fake {
  const guild = (interaction as unknown as { guild: Record<string, unknown> }).guild;
  guild.members = {
    fetch: async (id: string) => {
      const found = members[id];
      if (!found) throw new Error('Unknown Member');
      return { user: { id, username: found.username, bot: found.bot ?? false } };
    },
  };
  return interaction;
}

const confirmIdOf = (payload: unknown): string => text(payload).match(/v1:fw:confirm:[0-9a-f]{16}/)![0];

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
    .on('GET', 'api/events/42', flashEvent())
    .on('POST', 'api/events/42/participate', flashEvent());
  const { router } = testRouter({ api });
  const click = fakeButton('event:join:42') as Fake;
  assert.equal(await router.dispatch(click), true);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [
    ['api/events/42/participate', { primary_build_id: null, secondary_build_id: null }],
  ]);
  assert.match(text(click.last()), /You are in/);
});

// ── Signup ──────────────────────────────────────────────────────────────────

test('Join on an organized event asks for the role, with the free seats in each option', async () => {
  fakeRuntime();
  const api = new FakeActorApi()
    .on('GET', 'api/events/42', event({ participants: [OFFICER] }))
    .on('GET', 'api/events/42/signup-options', SIGNUP_OPTIONS);
  const { router } = testRouter({ api });
  const click = fakeButton(evJoin.encode({ event: 42 })) as Fake;
  await router.dispatch(click);
  const reply = text(click.last());
  assert.match(reply, /Castle Fight · Signup 1\/2/);
  assert.match(reply, /Pick your role/);
  assert.match(reply, /🛡️ Tank · full/);
  assert.match(reply, /💚 Healer · 2 free/);
  assert.match(reply, /v1:ev:role:42:/);
  assert.equal(api.writes().length, 0, 'nothing is signed up before the build is picked');
});

test('Join on the announcement or the reminder runs the same signup', async () => {
  fakeRuntime();
  const api = new FakeActorApi()
    .on('GET', 'api/events/42', event())
    .on('GET', 'api/events/42/signup-options', SIGNUP_OPTIONS);
  const { router } = testRouter({ api });
  const click = fakeButton(evSignup.encode({ event: 42 })) as Fake;
  await router.dispatch(click);
  assert.match(text(click.last()), /Pick your role/);
});

test('picking a role shows step 2: its builds with free seats and a way back', async () => {
  fakeRuntime();
  const api = new FakeActorApi()
    .on('GET', 'api/events/42', event())
    .on('GET', 'api/events/42/signup-options', SIGNUP_OPTIONS);
  const { router } = testRouter({ api });
  const pick = fakeSelect(evRole.encode({ event: 42, guild: '' }), ['healer']) as Fake;
  await router.dispatch(pick);
  const reply = text(pick.of('editReply')[0]);
  assert.match(reply, /Signup 2\/2/);
  assert.match(reply, /💚 Pick your Healer build/);
  assert.match(reply, /Holy Healer · 2 free/);
  assert.doesNotMatch(reply, /Locked/, 'builds the member cannot pick are not offered');
  assert.match(reply, /v1:ev:build:42:/);
  assert.match(reply, new RegExp(evRoleBack.encode({ event: 42, guild: '' })));

  const back = fakeButton(evRoleBack.encode({ event: 42, guild: '' })) as Fake;
  await router.dispatch(back);
  assert.match(text(back.of('editReply')[0]), /Pick your role/);
  assert.equal(api.writes().length, 0);
});

test('picking a build signs up, invites to the thread and refreshes the card', async () => {
  const { calls } = fakeRuntime({ threadFor: () => '800000000000000001' });
  const api = new FakeActorApi()
    .on('GET', 'api/events/42', event())
    .on('GET', 'api/events/42/signup-options', SIGNUP_OPTIONS)
    .on('POST', 'api/events/42/participate', event());
  const { router } = testRouter({ api });
  const pick = fakeSelect(evBuild.encode({ event: 42, guild: '' }), ['11']) as Fake;
  await router.dispatch(pick);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [['api/events/42/participate', { primary_build_id: 11 }]]);
  const reply = text(pick.last());
  assert.match(reply, /You are signed up/);
  assert.match(reply, /💚 Playing \*\*Holy Healer\*\*/);
  assert.match(reply, new RegExp(evChange.encode({ event: 42 })));
  assert.match(reply, new RegExp(evLeave.encode({ event: 42 })));
  assert.match(reply, /discord\.com\/channels\/300000000000000001\/800000000000000001/);
  assert.ok(calls.includes('addToThread:42:100000000000000001'));
  assert.ok(calls.includes('refresh'));
});

test('Fill signs up at once, without a build', async () => {
  fakeRuntime();
  const api = new FakeActorApi()
    .on('GET', 'api/events/42', event())
    .on('POST', 'api/events/42/participate', event());
  const { router } = testRouter({ api });
  const pick = fakeSelect(evRole.encode({ event: 42, guild: '' }), ['fill']) as Fake;
  await router.dispatch(pick);
  assert.deepEqual(api.writes().map((c) => c.body), [{ primary_build_id: null }]);
  assert.match(text(pick.last()), /🎲 Playing \*\*Fill\*\*/);
});

test('Change build reopens the role step for someone already signed up', async () => {
  fakeRuntime();
  const api = new FakeActorApi()
    .on('GET', 'api/events/42', event({ participants: [OFFICER] }))
    .on('GET', 'api/events/42/signup-options', { ...SIGNUP_OPTIONS, is_already_registered: true });
  const { router } = testRouter({ api });
  const click = fakeButton(evChange.encode({ event: 42 })) as Fake;
  await router.dispatch(click);
  assert.match(text(click.last()), /already signed up: pick a role to change build/);
  assert.equal(api.writes().length, 0);
});

test('an alliance event asks for the guild first', async () => {
  fakeRuntime();
  const api = new FakeActorApi()
    .on('GET', 'api/events/42', event())
    .on('GET', 'api/events/42/participation-guilds', [
      { tenant_id: 'g1', name: 'Iron Wolves' },
      { tenant_id: 'g2', name: 'Night Owls' },
    ]);
  const doc = fakeCapabilitiesDoc();
  const caps = memberCapabilities({ ...doc, tenant: { ...doc.tenant!, kind: 'alliance' } });
  const { router } = testRouter({ api, caps });
  const click = fakeButton(evJoin.encode({ event: 42 })) as Fake;
  await router.dispatch(click);
  const reply = text(click.last());
  assert.match(reply, /Which guild are you joining with/);
  assert.match(reply, /v1:ev:guild:42:0/);
});

test('a closed event takes no signups', async () => {
  fakeRuntime();
  const api = new FakeActorApi().on('GET', 'api/events/42', event({ status: 'stopped' }));
  const { router } = testRouter({ api });
  const click = fakeButton(evJoin.encode({ event: 42 })) as Fake;
  await router.dispatch(click);
  assert.match(text(click.last()), /Signups are closed/);
  assert.equal(api.writes().length, 0);
});

test('Leave takes a member off the roster; someone not on it gets a short notice', async () => {
  fakeRuntime();
  const api = new FakeActorApi()
    .on('GET', 'api/events/42', event({ participants: [OFFICER] }))
    .on('DELETE', 'api/events/42/participate', null);
  const { router } = testRouter({ api });
  const click = fakeButton(evLeave.encode({ event: 42 })) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => [c.method, c.path]), [['DELETE', 'api/events/42/participate']]);
  assert.match(text(click.last()), /You left Castle Fight/);

  const notSigned = new FakeActorApi().on('GET', 'api/events/42', event({ participants: [REK] }));
  const second = testRouter({ api: notSigned });
  const again = fakeButton(evLeave.encode({ event: 42 })) as Fake;
  await second.router.dispatch(again);
  assert.match(text(again.last()), /You are not signed up/);
  assert.equal(notSigned.writes().length, 0);
});

// ── /event view ─────────────────────────────────────────────────────────────

test('/event view without an event opens the list: Join per row, an Open select and pages', async () => {
  fakeRuntime();
  const api = new FakeActorApi()
    .on('GET', 'api/events', { items: [event(), flashEvent({ id: 43, title: 'Castle dive' })], total_pages: 2, current_page: 1 })
    .on('GET', 'api/events/42', event({ participants: [OFFICER, REK] }))
    .on('GET', 'api/events/43', flashEvent({ id: 43, title: 'Castle dive' }));
  const { router } = testRouter({ api });
  const command = fakeCommand({ name: 'event', sub: 'view' }) as Fake;
  await router.dispatch(command);
  const reply = text(command.last());
  assert.match(reply, /Upcoming events/);
  assert.match(reply, /👥 2\/3/);
  assert.match(reply, new RegExp(evJoin.encode({ event: 42 })));
  assert.match(reply, new RegExp(evJoin.encode({ event: 43 })));
  assert.match(reply, /✅ Coming/);
  assert.match(reply, new RegExp(evOpen.encode({})));
  assert.match(reply, /v1:ev:page:2/);
  assert.doesNotMatch(reply, new RegExp(evCalendar.encode({})), 'no calendar refresh without events.edit');
  assert.equal(api.writes().length, 0);
});

test('the list offers Refresh calendars to members with events.edit', async () => {
  fakeRuntime({
    refreshCalendars: async () => ({ eventCount: 4, configuredChannels: 1, updatedChannels: ['600000000000000001'], failedChannels: [] }),
  });
  const api = new FakeActorApi().on('GET', 'api/events', { items: [], total_pages: 1, current_page: 1 });
  const { router } = testRouter({ api, caps: { permissions: ['events.edit'] } });
  const command = fakeCommand({ name: 'event', sub: 'view' }) as Fake;
  await router.dispatch(command);
  assert.match(text(command.last()), new RegExp(evCalendar.encode({})));

  const click = fakeButton(evCalendar.encode({})) as Fake;
  await router.dispatch(click);
  assert.match(text(click.last()), /Calendars refreshed/);
});

test('Refresh calendars is refused without events.edit', async () => {
  const { router, api } = testRouter({ api: new FakeActorApi() });
  const click = fakeButton(evCalendar.encode({})) as Fake;
  await router.dispatch(click);
  assert.match(text(click.last()), /events\.edit/);
  assert.equal(api.writes().length, 0);
});

test('/event view with an event opens its card privately, and so does the Open select', async () => {
  fakeRuntime();
  const api = new FakeActorApi().on('GET', 'api/events/42', event({ participants: [OFFICER] }));
  const { router } = testRouter({ api });
  const command = fakeCommand({ name: 'event', sub: 'view', options: { event: 42 } }) as Fake;
  await router.dispatch(command);
  const card = text(command.last());
  assert.match(card, /## ⚔️ Castle Fight/);
  assert.match(card, new RegExp(evJoin.encode({ event: 42 })));
  assert.match(card, new RegExp(evManage.encode({ event: 42 })));
  assert.equal((command.of('deferReply')[0] as { flags?: number }).flags, 64);

  const pick = fakeSelect(evOpen.encode({}), ['42']) as Fake;
  await router.dispatch(pick);
  assert.match(text(pick.last()), /## ⚔️ Castle Fight/);
});

test('the card names the minimum sets and the regear when the event has them', async () => {
  for (const [extra, sets, regear] of [
    [{ min_sets: '1+2', regear: true }, true, true],
    [{ min_sets: null, regear: false }, false, false],
  ] as const) {
    fakeRuntime();
    const api = new FakeActorApi().on('GET', 'api/events/42', event(extra));
    const { router } = testRouter({ api });
    const command = fakeCommand({ name: 'event', sub: 'view', options: { event: 42 } }) as Fake;
    await router.dispatch(command);
    const card = text(command.last());
    assert.equal(card.includes('Minimum sets **1+2**'), sets);
    assert.equal(card.includes('Regear on'), regear);
  }
});

// ── Management ──────────────────────────────────────────────────────────────

const manager = () =>
  new FakeActorApi().on('GET', 'api/events/42/management-authority', { can_manage: true });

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
  const api = manager().on('GET', 'api/events/42', event()).on('POST', 'api/events/42/remind', event());
  const { router } = testRouter({ api, caps: { permissions: ['events.manage'] }, publicLocale: 'it' });
  const click = fakeButton(evRemind.encode({ event: 42 }), { channel: { id: '800000000000000001', thread: true } }) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/events/42/remind']);
  assert.deepEqual(calls, ['postInThread:42:800000000000000001']);
  assert.match(text(posted[0]), /Castle Fight · Promemoria/);
  assert.match(text(posted[0]), /✅ Iscriviti/);
  assert.match(text(posted[0]), new RegExp(evSignup.encode({ event: 42 })), 'the reminder is never mistaken for the card');
  assert.deepEqual(posted[0].allowedMentions.roles, ['700000000000000001']);
  assert.match(text(click.last()), /Reminder sent/);
});

test('Manage opens one panel: the status actions, the member picker, removal and cancel', async () => {
  fakeRuntime();
  const api = manager().on('GET', 'api/events/42', event({ participants: [OFFICER, REK] }));
  const { router } = testRouter({ api, caps: { permissions: ['events.manage'] } });
  const click = fakeButton(evManage.encode({ event: 42 })) as Fake;
  await router.dispatch(click);
  const reply = text(click.last());
  assert.match(reply, /Manage Castle Fight/);
  assert.match(reply, new RegExp(evAction.encode({ event: 42 })));
  assert.match(reply, /✏️ Edit.*🔔 Ping signups.*▶️ Start/);
  assert.match(reply, new RegExp(`"type":5,"custom_id":"${evAdd.encode({ event: 42 })}"`));
  assert.match(reply, new RegExp(`"custom_id":"${evRemove.encode({ event: 42 })}"`));
  assert.match(reply, /"max_values":2/);
  assert.match(reply, /v1:ev:cancel:42/);
  assert.doesNotMatch(reply, /v1:ev:archive:42/, 'a scheduled event cannot be archived');
  assert.doesNotMatch(reply, new RegExp(evCalendar.encode({})));
});

test('the action select stops a live event, then hands the Discord side to the poller', async () => {
  const { calls } = fakeRuntime();
  const api = manager().on('GET', 'api/events/42', event({ status: 'live' })).on('POST', 'api/events/42/stop', event({ status: 'stopped' }));
  const { router } = testRouter({ api, caps: { permissions: ['events.manage'] } });
  const pick = fakeSelect(evAction.encode({ event: 42 }), ['stop']) as Fake;
  await router.dispatch(pick);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(api.writes().map((c) => c.path), ['api/events/42/stop']);
  assert.deepEqual(calls, ['stopped:42']);
  assert.match(text(pick.of('reply')[0]), /Stopped Castle Fight/);
});

test('the action select refuses Start on a running event', async () => {
  fakeRuntime();
  const api = manager().on('GET', 'api/events/42', event({ status: 'live' }));
  const { router } = testRouter({ api, caps: { permissions: ['events.manage'] } });
  const pick = fakeSelect(evAction.encode({ event: 42 }), ['start']) as Fake;
  await router.dispatch(pick);
  assert.match(text(pick.last()), /Not possible right now/);
  assert.equal(api.writes().length, 0);
});

test('Edit in the action select opens the form prefilled', async () => {
  fakeRuntime();
  const api = manager().on('GET', 'api/events/42', event());
  const { router } = testRouter({ api, caps: { permissions: ['events.manage'] }, settings: SETTINGS });
  const pick = fakeSelect(evAction.encode({ event: 42 }), ['edit']) as Fake;
  await router.dispatch(pick);
  const modal = text(pick.of('showModal')[0]);
  assert.match(modal, /v1:ev:edit-form:42/);
  assert.match(modal, /2030-01-01 21:00/);
});

test('the action select is refused to members who neither organize nor manage events', async () => {
  fakeRuntime();
  const api = new FakeActorApi().on('GET', 'api/events/42/management-authority', { can_manage: false });
  const { router } = testRouter({ api });
  const pick = fakeSelect(evAction.encode({ event: 42 }), ['start']) as Fake;
  await router.dispatch(pick);
  assert.match(text(pick.last()), /events\.manage/);
  assert.equal(api.writes().length, 0);
});

test('the member picker adds members as Fill and skips who is on the roster or not in the server', async () => {
  const { calls } = fakeRuntime();
  const api = manager()
    .on('GET', 'api/events/42', event({ participants: [OFFICER] }))
    .on('POST', 'api/members/ensure', { user_id: 9, created: false, active: true })
    .on('POST', 'api/events/42/participants', event());
  const { router } = testRouter({ api, caps: { permissions: ['events.manage'] } });
  const pick = withMembers(
    fakeSelect(evAdd.encode({ event: 42 }), ['222222222222222222', '100000000000000001', '333333333333333333']) as Fake,
    { '222222222222222222': { username: 'rek' } },
  );
  await router.dispatch(pick);
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [
    ['api/members/ensure', { discord_id: '222222222222222222', username: 'rek' }],
    ['api/events/42/participants', { user_id: 9, primary_build_id: null, secondary_build_id: null }],
  ]);
  const reply = text(pick.last());
  assert.match(reply, /Added: <@222222222222222222>/);
  assert.match(reply, /Already on the roster: <@100000000000000001>/);
  assert.match(reply, /skipped: <@333333333333333333>/);
  assert.ok(calls.includes('addToThread:42:222222222222222222'));
});

test('removing participants asks first, then removes every one picked', async () => {
  fakeRuntime();
  const api = manager()
    .on('GET', 'api/events/42', event({ participants: [OFFICER, REK] }))
    .on('DELETE', 'api/events/42/participants/{id}', null);
  const { router } = testRouter({ api, caps: { permissions: ['events.manage'] } });
  const pick = fakeSelect(evRemove.encode({ event: 42 }), ['5', '6']) as Fake;
  await router.dispatch(pick);
  assert.match(text(pick.of('reply')[0]), /Remove officer, rek from Castle Fight\?/);
  assert.equal(api.writes().length, 0);
  const confirm = fakeButton(confirmIdOf(pick.of('reply')[0])) as Fake;
  await router.dispatch(confirm);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/events/42/participants/5', 'api/events/42/participants/6']);
  assert.match(text(confirm.last()), /Removed from Castle Fight: officer, rek/);
});

// ── Flash masses ────────────────────────────────────────────────────────────

function flashCreateApi(): FakeActorApi {
  return new FakeActorApi().on('POST', 'api/events', (call) => ({
    ...event({ event_kind: 'flash' }),
    ...(call.body as object),
    id: 43,
    created_at: new Date().toISOString(),
  }));
}

test('the flash form reads the server settings and creates a Guild mass with one timer', async () => {
  const { calls } = fakeRuntime();
  const api = flashCreateApi();
  const { router } = testRouter({ api, caps: { permissions: ['events.create'] }, settings: SETTINGS });
  const before = Date.now();
  const form = fakeModal(flashForm.encode({}), { [FIELDS.title]: 'Castle dive', [FIELDS.when]: '45m', [FIELDS.notes]: '' }) as Fake;
  await router.dispatch(form);
  const [create] = api.writes();
  const body = create.body as Record<string, string | string[]>;
  assert.equal(body.event_kind, 'flash');
  // No audience picked reads as Guild: the guild event role is pinged.
  assert.deepEqual(body.discord_role_ids, ['700000000000000001']);
  // One timer: the start. Mass and start are the same instant, 45 minutes from now.
  assert.equal(body.mass_time_utc, body.start_time_utc);
  const startIn = Date.parse(body.start_time_utc as string) - before;
  assert.ok(startIn >= 44 * 60_000 && startIn <= 46 * 60_000, `start in ${startIn} ms`);
  assert.ok(calls.includes('refresh'));
  const reply = text(form.last());
  assert.match(reply, /Flash mass ready/);
  assert.match(reply, /v1:flash:undo:43/);
});

test('a Community flash asks for the Community audience, which the backend widens to every role', async () => {
  fakeRuntime();
  const api = flashCreateApi();
  const { router } = testRouter({ api, caps: { permissions: ['events.create'] }, settings: SETTINGS });
  const form = fakeModal(flashForm.encode({}), {
    [FIELDS.title]: 'Homie roam',
    [FIELDS.when]: '30m',
    [FIELDS.notes]: '',
    [FIELDS.audience]: ['community'],
  }) as Fake;
  await router.dispatch(form);
  const [create] = api.writes();
  const body = create.body as Record<string, unknown>;
  // The bot names the audience and the Community role; the backend adds the Guild and Alliance roles.
  assert.equal(body.audience, 'community');
  assert.deepEqual(body.discord_role_ids, ['700000000000000002']);
});

test('the Edit form offers Call to Arms only on a Guild event', async () => {
  for (const [audience, offered] of [['guild', true], ['community', false]] as const) {
    fakeRuntime();
    const api = manager().on('GET', 'api/events/42', event({ audience }));
    const { router } = testRouter({ api, caps: { permissions: ['events.manage'] }, settings: SETTINGS });
    const pick = fakeSelect(evAction.encode({ event: 42 }), ['edit']) as Fake;
    await router.dispatch(pick);
    const modal = text(pick.of('showModal')[0]);
    assert.equal(modal.includes(`"custom_id":"${FIELDS.cta}"`), offered, `${audience} event`);
  }
});

test('without the channel or role of the chosen audience the form refuses before creating anything', async () => {
  const cases: Array<{ settings: Record<string, unknown>; audience: string; message: RegExp }> = [
    { settings: { ...SETTINGS, discord_events_channel_id: null }, audience: 'guild', message: /No guild events channel/ },
    { settings: { ...SETTINGS, discord_event_role_id: null }, audience: 'guild', message: /No event role/ },
    // A Community channel equal to the guild channel is not routed, so it counts as unset.
    {
      settings: { ...SETTINGS, discord_community_events_channel_id: SETTINGS.discord_events_channel_id },
      audience: 'community',
      message: /No Community events channel/,
    },
    { settings: { ...SETTINGS, discord_community_role_id: null }, audience: 'community', message: /No Community role/ },
  ];
  for (const { settings, audience, message } of cases) {
    fakeRuntime();
    const api = new FakeActorApi();
    const { router } = testRouter({ api, caps: { permissions: ['events.create'] }, settings });
    const form = fakeModal(flashForm.encode({}), {
      [FIELDS.title]: 'Castle dive',
      [FIELDS.when]: '45m',
      [FIELDS.notes]: '',
      [FIELDS.audience]: [audience],
    }) as Fake;
    await router.dispatch(form);
    assert.match(text(form.last()), message);
    assert.equal(api.writes().length, 0);
  }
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
