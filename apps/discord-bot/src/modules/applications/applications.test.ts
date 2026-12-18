import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { LOCALES, translator } from '../../copy/index.js';
import { memberCapabilities } from '../../framework/capabilities.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeCapabilitiesDoc } from '../../testing/fake-caps.js';
import { fakeGuild, type FakeGuildOptions } from '../../testing/fake-guild.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, type FakeBase, type FakeRecord } from '../../testing/fake-interaction.js';
import { assertGolden } from '../../testing/golden.js';
import { testRouter } from '../../testing/harness.js';
import { createKit } from '../../ui/kit.js';
import type { TrialView } from './api.js';
import {
  applicationAccept,
  applicationCloseThread,
  applicationCommand,
  applicationAdminChannel,
  applicationAdminPost,
  applicationAdminToggle,
  applicationRoles,
  applicationClose,
  applicationDecline,
  applicationForm,
  applicationManage,
  applicationOpen,
  applicationsPanelMessage,
  applicationsStatusMessage,
  ticketClose,
  ticketOpen,
  trialExtend,
  trialKeep,
  trialNoticeMessage,
  trialRemove,
} from './index.js';
import {
  adminPanelView,
  applicationArchiveView,
  applicationFormView,
  decidedView,
  manageMenuView,
  resultView,
  ticketArchiveView,
  ticketWelcomeView,
  welcomeView,
} from './view.js';

type Fake = Interaction & FakeRecord;

const APPLICANT = { id: '222222222222222222', username: 'nuovoao', globalName: 'NuovoAO' };
const OFFICER = { id: '100000000000000001', username: 'officer', globalName: 'Officer' };
const PANEL = '500000000000000001';
const ARCHIVE = '500000000000000002';
const STATUS = '500000000000000003';
const THREAD = '500000000000000010';
const STAFF_ROLE = '600000000000000001';
const MEMBER_ROLE = '600000000000000002';
const TRIAL_ROLE = '600000000000000003';
const JOIN_ROLE = '600000000000000004';

const SETTINGS = {
  discord_applications_open: true,
  discord_applications_channel_id: PANEL,
  discord_applications_manage_role_id: STAFF_ROLE,
  discord_applications_status_channel_id: STATUS,
  discord_tickets_archive_channel_id: ARCHIVE,
  discord_auto_role_id: JOIN_ROLE,
};

function application(extra: Record<string, unknown> = {}) {
  return { id: 7, user_discord_id: APPLICANT.id, username: 'nuovoao', channel_id: THREAD, status: 'open', ingame_name: 'NuovoAO', ...extra };
}

function server(extra: FakeGuildOptions = {}) {
  return fakeGuild({
    channels: [
      { id: PANEL, type: 'text' },
      { id: ARCHIVE, type: 'text' },
      { id: STATUS, type: 'text' },
      { id: THREAD, type: 'thread', parentId: PANEL },
    ],
    roles: { [STAFF_ROLE]: [OFFICER.id] },
    ...extra,
  });
}

function inServer<T extends Fake>(interaction: T, guild: ReturnType<typeof fakeGuild>): T {
  return Object.assign(interaction, { guild: guild.guild });
}

const text = (payload: unknown) => JSON.stringify(payload);
const asApplicant: FakeBase = { user: APPLICANT, roles: [] };
// The Discord staff role on the member: it must not matter.
const asStaffWithoutPermission: FakeBase = { user: OFFICER, roles: [STAFF_ROLE] };

function confirmIdOf(interaction: Fake): string {
  const match = text(interaction.of('reply')[0]).match(/v1:fw:confirm:[0-9a-f]{16}/);
  assert.ok(match, 'a confirmation was shown');
  return match[0];
}

// ── Opening ─────────────────────────────────────────────────────────────────

test('Apply opens the form while applications are open, also from a panel posted before the overhaul', async () => {
  for (const id of [applicationOpen.encode({}), 'application:create']) {
    const { router, api } = testRouter({ settings: SETTINGS });
    const click = fakeButton(id, asApplicant) as Fake;
    await router.dispatch(click);
    const [modal] = click.of('showModal') as Array<{ custom_id: string }>;
    assert.equal(modal.custom_id, applicationForm.encode({}), id);
    assert.equal(api.calls.length, 0, 'opening the form reads nothing as the member');
  }
});

test('Apply answers privately while applications are closed', async () => {
  const { router } = testRouter({ settings: { ...SETTINGS, discord_applications_open: false } });
  const click = fakeButton('application:create', asApplicant) as Fake;
  await router.dispatch(click);
  assert.equal(click.of('showModal').length, 0);
  const [reply] = click.of('reply') as Array<{ flags: number }>;
  assert.ok(reply.flags & (1 << 6), 'ephemeral');
  assert.match(text(reply), /Applications are closed/);
});

test('the form opens a private thread, saves the application, links the character and welcomes the applicant', async () => {
  const guild = server();
  const api = new FakeActorApi()
    .on('GET', 'api/applications/active', null)
    .on('GET', 'api/applications/latest', null)
    .on('POST', 'api/applications', (call) => ({ ...application(), ...(call.body as object), id: 8 }))
    .on('GET', 'api/albion/search', { players: [{ id: 'p1', name: 'NuovoAO', in_guild: false }] })
    .on('POST', 'api/albion/link', { linked: true });
  const { router } = testRouter({ api, settings: SETTINGS, publicLocale: 'it' });
  // A form opened before the overhaul still has the legacy id.
  const submit = inServer(fakeModal('application:create', { ingame_name: '  NuovoAO ' }, asApplicant) as Fake, guild);
  await router.dispatch(submit);

  const [thread] = guild.threads;
  assert.ok(thread, 'a thread was created');
  assert.equal(thread.name, 'candidatura-nuovoao', 'named in the server language');
  assert.deepEqual(thread.added, [APPLICANT.id, OFFICER.id], 'the applicant and the staff role members');
  assert.deepEqual(
    api.writes().map((c) => [c.path, c.body]),
    [
      ['api/applications', { channel_id: thread.id, username: 'nuovoao', ingame_name: 'NuovoAO' }],
      ['api/albion/link', { albion_player_id: 'p1', albion_player_name: 'NuovoAO' }],
    ],
  );
  const welcome = text(thread.sent[0].payload);
  assert.match(welcome, /Candidatura · #8/);
  assert.match(welcome, new RegExp(`<@${APPLICANT.id}>`));
  assert.match(welcome, new RegExp(`<@&${STAFF_ROLE}>`));
  assert.match(welcome, /### 🧑 NuovoAO · collegato/);
  assert.ok(welcome.includes(applicationManage.encode({ id: 8 })) && welcome.includes(applicationClose.encode({ id: 8 })));
  assert.match(text(submit.of('editReply')[0]), /Application sent/);
});

test('a character that cannot be found does not cost the applicant their application', async () => {
  const guild = server();
  const api = new FakeActorApi()
    .on('GET', 'api/applications/active', null)
    .on('GET', 'api/applications/latest', null)
    .on('POST', 'api/applications', application({ id: 9 }))
    .on('GET', 'api/albion/search', { players: [] });
  const { router } = testRouter({ api, settings: SETTINGS });
  const submit = inServer(fakeModal(applicationForm.encode({}), { ingame_name: 'Nobody' }, asApplicant) as Fake, guild);
  await router.dispatch(submit);
  assert.match(text(guild.threads[0].sent[0].payload), /not found in Albion/);
  assert.equal(api.writes().length, 1);
});

test('an applicant with an open application is sent back to its thread', async () => {
  const guild = server();
  const api = new FakeActorApi().on('GET', 'api/applications/active', application());
  const { router } = testRouter({ api, settings: SETTINGS });
  const submit = inServer(fakeModal(applicationForm.encode({}), { ingame_name: 'NuovoAO' }, asApplicant) as Fake, guild);
  await router.dispatch(submit);
  assert.equal(guild.threads.length, 0);
  assert.equal(api.writes().length, 0);
  assert.match(text(submit.of('editReply')[0]), new RegExp(`You already have an open application[\\s\\S]*<#${THREAD}>`));
});

test('a returning applicant gets their archived thread back', async () => {
  const guild = server();
  guild.channel(THREAD)!.archived = true;
  const api = new FakeActorApi()
    .on('GET', 'api/applications/active', null)
    .on('GET', 'api/applications/latest', application({ status: 'declined' }))
    .on('POST', 'api/applications/7/reopen', application({ reopen_count: 1 }))
    .on('GET', 'api/albion/search', { players: [] });
  const { router } = testRouter({ api, settings: SETTINGS });
  const submit = inServer(fakeModal(applicationForm.encode({}), { ingame_name: 'NuovoAO' }, asApplicant) as Fake, guild);
  await router.dispatch(submit);
  assert.equal(guild.threads.length, 0, 'no new thread');
  const thread = guild.channel(THREAD)!;
  assert.equal(thread.archived, false);
  assert.match(text(thread.sent[0].payload), /Welcome back[\s\S]*Application reopened/);
  assert.match(text(submit.of('editReply')[0]), /Application reopened/);
});

// ── Deciding ────────────────────────────────────────────────────────────────

test('only applications.manage decides: the Discord staff role alone is refused before anything happens', async () => {
  for (const id of ['application:manage:7', 'application:accept:7', 'application:accept_trial:7', 'application:decline:7']) {
    const guild = server();
    const api = new FakeActorApi();
    const { router } = testRouter({ api, caps: { permissions: [] }, settings: SETTINGS });
    const click = inServer(fakeButton(id, asStaffWithoutPermission) as Fake, guild);
    await router.dispatch(click);
    const reply = text(click.last());
    assert.match(reply, /🔒/, id);
    assert.match(reply, /applications\.manage/, id);
    assert.equal(api.calls.length, 0, id);
    assert.equal(guild.posted().length, 0, id);
  }
});

test('Manage opens the private decision menu, from a legacy button too', async () => {
  for (const id of ['application:manage:7', applicationManage.encode({ id: 7 })]) {
    const { router } = testRouter({ caps: { permissions: ['applications.manage'] }, settings: SETTINGS });
    const click = fakeButton(id, { user: OFFICER }) as Fake;
    await router.dispatch(click);
    assert.deepEqual(click.of('deferReply'), [{ flags: 1 << 6 }], id);
    const menu = text(click.of('editReply')[0]);
    assert.match(menu, /Application #7/);
    for (const action of [
      applicationAccept.encode({ id: 7, trial: false }),
      applicationAccept.encode({ id: 7, trial: true }),
      applicationDecline.encode({ id: 7 }),
    ]) {
      assert.ok(menu.includes(action), action);
    }
  }
});

test('accepting gives the roles, posts the outcome, disables the thread buttons and notes it; the thread stays open', async () => {
  const welcome = applicationsWelcomePayload();
  const guild = server({
    roles: { [STAFF_ROLE]: [OFFICER.id], [MEMBER_ROLE]: [] },
    messages: [{ channelId: THREAD, id: '700000000000000001', payload: welcome }],
  });
  const api = new FakeActorApi().on('POST', 'api/applications/7/accept', application({ status: 'accepted', default_role_discord_id: MEMBER_ROLE }));
  const { router } = testRouter({ api, caps: { permissions: ['applications.manage'] }, settings: SETTINGS, publicLocale: 'it' });
  const click = inServer(fakeButton('application:accept:7', { user: OFFICER }) as Fake, guild);
  await router.dispatch(click);

  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [['api/applications/7/accept', {}]]);
  assert.deepEqual(guild.roleChanges, [
    { memberId: APPLICANT.id, change: `+${MEMBER_ROLE}` },
  ], 'the join role was not held, so only the member role is added');
  const thread = guild.channel(THREAD)!;
  const outcome = text(thread.sent[0].payload);
  assert.match(outcome, /## ✅ Accettata/);
  assert.match(outcome, new RegExp(`<@&${MEMBER_ROLE}>`));
  const [edit] = guild.message('700000000000000001')!.edits as Array<{ components: unknown }>;
  const disabled = text(edit.components);
  assert.ok(!/"disabled":false/.test(disabled) && /"disabled":true/.test(disabled), 'the legacy buttons are disabled');
  assert.notEqual(thread.archived, true, 'the thread stays open until the staff closes it');
  const closeThread = applicationCloseThread.encode({ id: 7, user: APPLICANT.id, outcome: 'accepted' });
  assert.ok(outcome.includes(closeThread), 'the outcome carries Close thread');
  assert.match(text(guild.channel(ARCHIVE)!.sent[0].payload), /Candidature · #7[\s\S]*### ✅ Accettata/);
  assert.equal(click.of('deferUpdate').length, 1, 'the menu is replaced');
  assert.match(text(click.last()), /Application accepted/);
});

test('Close thread archives a decided application as a second step, only for applications.manage', async () => {
  {
    const guild = server();
    const { router } = testRouter({ caps: { permissions: [] }, settings: SETTINGS });
    const id = applicationCloseThread.encode({ id: 7, user: APPLICANT.id, outcome: 'accepted' });
    const click = inServer(fakeButton(id, { ...asStaffWithoutPermission, channel: { id: THREAD, thread: true, parentId: PANEL } }) as Fake, guild);
    await router.dispatch(click);
    assert.match(text(click.last()), /🔒[\s\S]*applications\.manage/);
    assert.notEqual(guild.channel(THREAD)!.archived, true);
  }
  const guild = server();
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: ['applications.manage'] }, settings: SETTINGS, publicLocale: 'it' });
  const id = applicationCloseThread.encode({ id: 7, user: APPLICANT.id, outcome: 'trial' });
  const click = inServer(fakeButton(id, { user: OFFICER, channel: { id: THREAD, thread: true, parentId: PANEL } }) as Fake, guild);
  await router.dispatch(click);
  const thread = guild.channel(THREAD)!;
  assert.equal(api.writes().length, 0, 'the decision is already saved: nothing is asked of the backend');
  assert.match(text(thread.sent[0].payload), /Thread chiuso da <@100000000000000001>/);
  assert.equal(thread.locked, true);
  assert.equal(thread.archived, true);
  assert.match(text(click.last()), /Thread closed/);
});

test('accept on trial asks the backend for a trial, from the legacy id too', async () => {
  for (const id of ['application:accept_trial:7', applicationAccept.encode({ id: 7, trial: true })]) {
    const guild = server({ roles: { [STAFF_ROLE]: [], [MEMBER_ROLE]: [], [TRIAL_ROLE]: [] } });
    const api = new FakeActorApi().on(
      'POST',
      'api/applications/7/accept',
      application({ status: 'accepted', default_role_discord_id: MEMBER_ROLE, trial_role_discord_id: TRIAL_ROLE, trial_ends_at: '2026-12-15T00:00:00Z' }),
    );
    const { router } = testRouter({ api, caps: { permissions: ['applications.manage'] }, settings: SETTINGS });
    const click = inServer(fakeButton(id, { user: OFFICER }) as Fake, guild);
    await router.dispatch(click);
    assert.deepEqual(api.writes().map((c) => c.body), [{ as_trial: true }], id);
    assert.deepEqual(guild.roleChanges.map((r) => r.change), [`+${MEMBER_ROLE}`, `+${TRIAL_ROLE}`], id);
    assert.match(text(guild.channel(THREAD)!.sent[0].payload), /on trial until <t:\d+:/, id);
  }
});

test('a role Discord refuses is reported, and the decision stands', async () => {
  const guild = server({ lockedMembers: [APPLICANT.id] });
  const api = new FakeActorApi().on('POST', 'api/applications/7/accept', application({ status: 'accepted', default_role_discord_id: MEMBER_ROLE }));
  const { router } = testRouter({ api, caps: { permissions: ['applications.manage'] }, settings: SETTINGS });
  const click = inServer(fakeButton(applicationAccept.encode({ id: 7, trial: false }), { user: OFFICER }) as Fake, guild);
  await router.dispatch(click);
  const answer = text(click.last());
  assert.match(answer, /could not change the roles/);
  const retry = applicationRoles.encode({ id: 7, user: APPLICANT.id, role: MEMBER_ROLE, trial: '0' });
  assert.ok(answer.includes(retry), 'Retry carries the roles to give');
  assert.ok(answer.includes(`https://discord.com/channels/${guild.guild.id}/${THREAD}`), 'Outcome links to the thread');
  assert.notEqual(guild.channel(THREAD)!.archived, true);
});

test('Retry gives the roles again without asking the backend, and only to applications.manage', async () => {
  const retry = applicationRoles.encode({ id: 7, user: APPLICANT.id, role: MEMBER_ROLE, trial: '0' });
  {
    const guild = server({ roles: { [STAFF_ROLE]: [OFFICER.id], [MEMBER_ROLE]: [] } });
    const api = new FakeActorApi();
    const { router } = testRouter({ api, caps: { permissions: ['applications.manage'] }, settings: SETTINGS });
    const click = inServer(fakeButton(retry, { user: OFFICER }) as Fake, guild);
    await router.dispatch(click);
    assert.equal(api.calls.length, 0);
    assert.deepEqual(guild.roleChanges, [{ memberId: APPLICANT.id, change: `+${MEMBER_ROLE}` }], 'no trial role: only the member role');
    assert.equal(click.of('deferUpdate').length, 1, 'the warning is replaced');
    assert.match(text(click.last()), /Roles updated/);
  }
  {
    const guild = server({ lockedMembers: [APPLICANT.id] });
    const { router } = testRouter({ caps: { permissions: ['applications.manage'] }, settings: SETTINGS });
    const click = inServer(fakeButton(retry, { user: OFFICER }) as Fake, guild);
    await router.dispatch(click);
    assert.match(text(click.last()), /could not change the roles[\s\S]*Retry/);
  }
  {
    const guild = server();
    const { router } = testRouter({ caps: { permissions: [] }, settings: SETTINGS });
    const click = inServer(fakeButton(retry, asStaffWithoutPermission) as Fake, guild);
    await router.dispatch(click);
    assert.match(text(click.last()), /🔒[\s\S]*applications\.manage/);
    assert.equal(guild.roleChanges.length, 0);
  }
});

test('declining asks for confirmation first, then decides', async () => {
  const guild = server();
  const api = new FakeActorApi().on('POST', 'api/applications/7/decline', application({ status: 'declined' }));
  const { router } = testRouter({ api, caps: { permissions: ['applications.manage'] }, settings: SETTINGS });
  const click = inServer(fakeButton('application:decline:7', { user: OFFICER }) as Fake, guild);
  await router.dispatch(click);
  assert.equal(api.calls.length, 0, 'nothing before the confirmation');
  assert.match(text(click.of('reply')[0]), /Decline application #7\?/);

  const confirm = inServer(fakeButton(confirmIdOf(click), { user: OFFICER }) as Fake, guild);
  await router.dispatch(confirm);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/applications/7/decline']);
  const outcome = text(guild.channel(THREAD)!.sent[0].payload);
  assert.match(outcome, /## ✖ Declined/);
  assert.ok(outcome.includes(applicationCloseThread.encode({ id: 7, user: APPLICANT.id, outcome: 'declined' })));
  assert.notEqual(guild.channel(THREAD)!.archived, true, 'closing the thread is a separate step');
  assert.match(text(confirm.last()), /Application declined/);
});

test('the applicant can close their own application', async () => {
  const guild = server();
  const api = new FakeActorApi()
    .on('GET', 'api/applications/active', application())
    .on('POST', 'api/applications/7/close', application({ status: 'closed' }));
  const { router } = testRouter({ api, caps: { permissions: [] }, settings: SETTINGS });
  const click = inServer(fakeButton('application:close:7', asApplicant) as Fake, guild);
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/applications/7/close']);
  assert.match(text(guild.channel(THREAD)!.sent[0].payload), /Closed by <@222222222222222222>/);
  assert.equal(guild.roleChanges.length, 0, 'closing gives no role');
  assert.equal(guild.channel(THREAD)!.archived, true);
});

test('someone else\'s application cannot be closed without applications.manage', async () => {
  const guild = server();
  const api = new FakeActorApi().on('GET', 'api/applications/active', application({ id: 99 }));
  const { router } = testRouter({ api, caps: { permissions: [] }, settings: SETTINGS });
  const click = inServer(fakeButton(applicationClose.encode({ id: 7 }), asStaffWithoutPermission) as Fake, guild);
  await router.dispatch(click);
  assert.match(text(click.last()), /🔒[\s\S]*applications\.manage/);
  assert.equal(api.writes().length, 0);
  assert.equal(guild.posted().length, 0);
});

// ── Tickets ─────────────────────────────────────────────────────────────────

test('Open a ticket creates a private thread and welcomes its author, from the legacy button too', async () => {
  for (const id of ['ticket:create', ticketOpen.encode({})]) {
    const guild = server();
    const api = new FakeActorApi()
      .on('GET', 'api/tickets/active', null)
      .on('POST', 'api/tickets', (call) => ({ id: 3, user_discord_id: APPLICANT.id, username: 'nuovoao', thread_id: (call.body as { thread_id: string }).thread_id, status: 'open' }));
    const { router } = testRouter({ api, settings: SETTINGS });
    const click = inServer(fakeButton(id, asApplicant) as Fake, guild);
    await router.dispatch(click);
    const [thread] = guild.threads;
    assert.equal(thread.name, 'ticket-nuovoao', id);
    assert.deepEqual(api.writes().map((c) => c.body), [{ thread_id: thread.id, username: 'nuovoao' }], id);
    const welcome = text(thread.sent[0].payload);
    assert.match(welcome, /Support ticket · #3/, id);
    assert.ok(welcome.includes(ticketClose.encode({ id: 3 })), id);
    assert.match(text(click.last()), /Ticket opened/, id);
  }
});

test('the author closes their ticket: note in the thread, a line in the archive, thread archived', async () => {
  const guild = server();
  const ticket = { id: 3, user_discord_id: APPLICANT.id, username: 'nuovoao', thread_id: THREAD, status: 'open' };
  const api = new FakeActorApi()
    .on('GET', 'api/tickets/active', ticket)
    .on('POST', 'api/tickets/3/close', { ...ticket, status: 'closed' });
  const { router } = testRouter({ api, caps: { permissions: [] }, settings: SETTINGS });
  const click = inServer(fakeButton('ticket:close:3', asApplicant) as Fake, guild);
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/tickets/3/close']);
  assert.match(text(guild.channel(THREAD)!.sent[0].payload), /Ticket closed/);
  const note = text(guild.channel(ARCHIVE)!.sent[0].payload);
  assert.match(note, /Support ticket · #3[\s\S]*Ticket closed/);
  assert.match(note, /⏱️ 3 h/);
  assert.equal(guild.channel(THREAD)!.archived, true);
});

test('another member cannot close a ticket without applications.manage; staff with it can', async () => {
  const ticket = { id: 3, user_discord_id: APPLICANT.id, username: 'nuovoao', thread_id: THREAD, status: 'open' };
  {
    const api = new FakeActorApi().on('GET', 'api/tickets/active', null);
    const { router } = testRouter({ api, caps: { permissions: [] }, settings: SETTINGS });
    const click = inServer(fakeButton(ticketClose.encode({ id: 3 }), asStaffWithoutPermission) as Fake, server());
    await router.dispatch(click);
    assert.match(text(click.last()), /🔒/);
    assert.equal(api.writes().length, 0);
  }
  {
    const api = new FakeActorApi().on('POST', 'api/tickets/3/close', { ...ticket, status: 'closed' });
    const { router } = testRouter({ api, caps: { permissions: ['applications.manage'] }, settings: SETTINGS });
    const click = inServer(fakeButton(ticketClose.encode({ id: 3 }), { user: OFFICER }) as Fake, server());
    await router.dispatch(click);
    assert.deepEqual(api.writes().map((c) => c.path), ['api/tickets/3/close']);
  }
});

// ── /admin applications ─────────────────────────────────────────────────────

/**
 * Capabilities with `/admin applications` as the backend will list it. Until the catalogue
 * snapshot catches up it still names the old `applications panel|open|close` subcommands.
 */
function adminCaps(permissions: string[]) {
  const doc = fakeCapabilitiesDoc({ permissions });
  const accessible = permissions.includes('admin.settings.manage');
  doc.commands = doc.commands.map((command) =>
    command.name === 'admin'
      ? {
          ...command,
          accessible,
          subcommands: [
            {
              name: 'applications',
              module: 'applications',
              enabled: true,
              accessible,
              rule: 'permission',
              required_permissions: ['admin.settings.manage'],
              owner_permissions: [],
            },
          ],
        }
      : command,
  );
  return memberCapabilities(doc);
}

const PANEL_MESSAGE = '700000000000000009';
const OTHER_CHANNEL = '500000000000000004';
const asAdmin: FakeBase = { user: OFFICER };

function settingsApi(settings: Record<string, unknown>) {
  return new FakeActorApi()
    .on('GET', 'api/admin/settings', settings)
    .on('PUT', 'api/admin/settings', (call) => ({ ...settings, ...(call.body as object) }));
}

test('/admin applications is refused without admin.settings.manage, before anything is read', async () => {
  const guild = server();
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: adminCaps(['applications.manage']), settings: SETTINGS });
  const command = inServer(fakeCommand({ name: 'admin', sub: 'applications' }) as Fake, guild);
  await router.dispatch(command);
  assert.match(text(command.last()), /🔒[\s\S]*admin\.settings\.manage/);
  assert.equal(api.calls.length, 0);
  assert.equal(guild.posted().length, 0);
});

test('/admin applications opens the admin panel: state, Close, Repost and the channel picker', async () => {
  const settings = { ...SETTINGS, discord_applications_panel_message_id: PANEL_MESSAGE };
  const api = settingsApi(settings);
  const { router } = testRouter({ api, caps: adminCaps(['admin.settings.manage']), settings });
  const command = inServer(fakeCommand({ name: 'admin', sub: 'applications', user: OFFICER }) as Fake, server());
  await router.dispatch(command);
  assert.equal(api.writes().length, 0, 'opening the panel changes nothing');
  const panel = text(command.of('editReply')[0]);
  assert.match(panel, new RegExp(`🟢 \\*\\*Open\\*\\* · panel in <#${PANEL}>`));
  assert.ok(panel.includes(applicationAdminToggle.encode({ open: false })), 'Close');
  assert.ok(panel.includes(applicationAdminPost.encode({})), 'Repost');
  assert.match(panel, /Repost panel/);
  assert.ok(panel.includes(applicationAdminChannel.encode({})), 'channel picker');
  assert.match(panel, /"type":8/, 'a channel select');
});

test('the admin panel components are refused without admin.settings.manage', async () => {
  for (const make of [
    () => fakeButton(applicationAdminToggle.encode({ open: true }), asStaffWithoutPermission),
    () => fakeButton(applicationAdminPost.encode({}), asStaffWithoutPermission),
    () => fakeSelect(applicationAdminChannel.encode({}), [OTHER_CHANNEL], asStaffWithoutPermission),
  ]) {
    const guild = server();
    const api = new FakeActorApi();
    const { router } = testRouter({ api, caps: { permissions: ['applications.manage'] }, settings: SETTINGS });
    const click = inServer(make() as Fake, guild);
    await router.dispatch(click);
    assert.match(text(click.last()), /🔒[\s\S]*admin\.settings\.manage/);
    assert.equal(api.calls.length, 0);
    assert.equal(guild.posted().length, 0);
  }
});

test('Repost posts a fresh panel, saves its message id as the member and takes the old one down', async () => {
  const settings = { ...SETTINGS, discord_applications_panel_message_id: PANEL_MESSAGE };
  const guild = server({ messages: [{ channelId: PANEL, id: PANEL_MESSAGE, payload: { content: 'old panel' } }] });
  const api = settingsApi(settings);
  const state = testRouter({ api, caps: { permissions: ['admin.settings.manage'] }, settings });
  const click = inServer(fakeButton(applicationAdminPost.encode({}), asAdmin) as Fake, guild);
  await state.router.dispatch(click);
  const [panel] = guild.channel(PANEL)!.sent;
  assert.ok(text(panel.payload).includes(applicationOpen.encode({})));
  assert.deepEqual(api.writes().map((c) => [c.method, c.body]), [['PUT', { discord_applications_panel_message_id: panel.id }]]);
  assert.equal(state.settingsForgotten, 1);
  assert.equal(guild.message(PANEL_MESSAGE)!.deleted, true, 'the old panel is gone');
  assert.equal(click.of('deferUpdate').length, 1, 'the admin panel is updated in place');
  assert.match(text(click.last()), /Panel posted in/);
});

test('Post takes the panel down again when the backend refuses to save it', async () => {
  const guild = server();
  const api = new FakeActorApi().on('GET', 'api/admin/settings', SETTINGS).fail('PUT', 'api/admin/settings', 403, 'forbidden');
  const { router } = testRouter({ api, caps: { permissions: ['admin.settings.manage'] }, settings: SETTINGS });
  const click = inServer(fakeButton(applicationAdminPost.encode({}), asAdmin) as Fake, guild);
  await router.dispatch(click);
  assert.equal(guild.channel(PANEL)!.sent[0].deleted, true);
});

test('Post asks for a channel first when none is set, and posts nothing', async () => {
  const settings = { ...SETTINGS, discord_applications_channel_id: null };
  const guild = server();
  const api = settingsApi(settings);
  const { router } = testRouter({ api, caps: { permissions: ['admin.settings.manage'] }, settings });
  const click = inServer(fakeButton(applicationAdminPost.encode({}), asAdmin) as Fake, guild);
  await router.dispatch(click);
  assert.equal(guild.posted().length, 0);
  assert.equal(api.writes().length, 0);
  assert.match(text(click.last()), /Pick the panel channel below first/);
});

test('the channel picker moves the panel: posted there, channel and message saved, old panel deleted', async () => {
  const settings = { ...SETTINGS, discord_applications_panel_message_id: PANEL_MESSAGE };
  const guild = server({
    channels: [
      { id: PANEL, type: 'text' },
      { id: OTHER_CHANNEL, type: 'text' },
      { id: THREAD, type: 'thread', parentId: PANEL },
    ],
    messages: [{ channelId: PANEL, id: PANEL_MESSAGE, payload: { content: 'old panel' } }],
  });
  const api = settingsApi(settings);
  const { router } = testRouter({ api, caps: { permissions: ['admin.settings.manage'] }, settings });
  const pick = inServer(fakeSelect(applicationAdminChannel.encode({}), [OTHER_CHANNEL], asAdmin) as Fake, guild);
  await router.dispatch(pick);
  const [panel] = guild.channel(OTHER_CHANNEL)!.sent;
  assert.ok(panel, 'the panel is posted in the new channel');
  assert.deepEqual(api.writes().map((c) => c.body), [
    { discord_applications_channel_id: OTHER_CHANNEL, discord_applications_panel_message_id: panel.id },
  ]);
  assert.equal(guild.message(PANEL_MESSAGE)!.deleted, true);
  const reply = text(pick.last());
  assert.match(reply, new RegExp(`Panel moved to <#${OTHER_CHANNEL}>`));
  assert.match(reply, new RegExp(`panel in <#${OTHER_CHANNEL}>`));
});

test('the channel picker refuses a channel the bot cannot post in', async () => {
  const guild = server();
  const api = settingsApi(SETTINGS);
  const { router } = testRouter({ api, caps: { permissions: ['admin.settings.manage'] }, settings: SETTINGS });
  const pick = inServer(fakeSelect(applicationAdminChannel.encode({}), [THREAD], asAdmin) as Fake, guild);
  await router.dispatch(pick);
  assert.equal(guild.posted().length, 0);
  assert.equal(api.writes().length, 0);
  assert.match(text(pick.last()), /is not a text channel/);
});

test('Open saves the switch and turns a legacy panel into the new one in place; the poller announces', async () => {
  const closed = { ...SETTINGS, discord_applications_open: false, discord_applications_panel_message_id: PANEL_MESSAGE };
  const guild = server({ messages: [{ channelId: PANEL, id: PANEL_MESSAGE, payload: { content: '', embeds: [{ title: 'old' }] } }] });
  const api = settingsApi(closed);
  const state = testRouter({ api, caps: { permissions: ['admin.settings.manage'] }, settings: closed });
  const click = inServer(fakeButton(applicationAdminToggle.encode({ open: true }), asAdmin) as Fake, guild);
  await state.router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => c.body), [{ discord_applications_open: true }]);
  assert.equal(state.settingsForgotten, 1);
  const [edit] = guild.message(PANEL_MESSAGE)!.edits as Array<Record<string, unknown>>;
  assert.equal(edit.content, null);
  assert.deepEqual(edit.embeds, []);
  assert.match(text(edit), /🟢 Applications open/);
  const reply = text(click.last());
  assert.match(reply, /Applications opened/);
  assert.match(reply, new RegExp(`<#${STATUS}>`), 'says where the announcement goes');
  assert.ok(reply.includes(applicationAdminToggle.encode({ open: false })), 'the button now closes');
  assert.equal(guild.channel(STATUS)!.sent.length, 0, 'the announcement is the poller\'s job');
});

test('Close changes nothing when applications are already closed', async () => {
  const closed = { ...SETTINGS, discord_applications_open: false };
  const api = new FakeActorApi().on('GET', 'api/admin/settings', closed);
  const { router } = testRouter({ api, caps: { permissions: ['admin.settings.manage'] }, settings: closed });
  const click = inServer(fakeButton(applicationAdminToggle.encode({ open: false }), asAdmin) as Fake, server());
  await router.dispatch(click);
  assert.equal(api.writes().length, 0);
  assert.match(text(click.last()), /already closed/);
});

// ── Announcement ────────────────────────────────────────────────────────────

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

test('the status announcement pings the configured role, and only that role', () => {
  const message = applicationsStatusMessage(kit('en'), { ...SETTINGS, discord_applications_status_role_id: STAFF_ROLE } as never);
  assert.match(text(message), new RegExp(`<@&${STAFF_ROLE}>`));
  assert.doesNotMatch(text(message.components), /@everyone/);
  assert.deepEqual(message.allowedMentions, { parse: [], users: [], roles: [STAFF_ROLE] });
});

test('the status announcement pings @everyone when no role is set, or the setting is unknown', () => {
  for (const settings of [SETTINGS, { ...SETTINGS, discord_applications_status_role_id: null }, { ...SETTINGS, discord_applications_status_role_id: 'not-a-role' }]) {
    const message = applicationsStatusMessage(kit('en'), settings as never);
    assert.match(text(message.components), /@everyone/);
    assert.deepEqual(message.allowedMentions.parse, ['everyone']);
    assert.deepEqual(message.allowedMentions.roles, []);
  }
});

test('the panel disables Apply while applications are closed', () => {
  const closed = text(applicationsPanelMessage(kit('it'), { ...SETTINGS, discord_applications_open: false }));
  assert.match(closed, /🔴 Candidature chiuse/);
  assert.match(closed, /"disabled":true/);
});

test('admin templates replace the default copy; factory defaults do not', () => {
  const custom = text(applicationsPanelMessage(kit('it'), { ...SETTINGS, discord_applications_panel_title: 'Unisciti ai Lupi' } as never));
  assert.match(custom, /Unisciti ai Lupi/);
  assert.doesNotMatch(custom, /applicatione/);
});

// ── Goldens ─────────────────────────────────────────────────────────────────

function applicationsWelcomePayload(): Record<string, unknown> {
  // A welcome message posted before the overhaul: an embed and two legacy buttons.
  return {
    embeds: [{ title: 'Welcome' }],
    components: [
      {
        type: 1,
        components: [
          { type: 2, style: 1, custom_id: 'application:manage:7', label: 'Manage', disabled: false },
          { type: 2, style: 4, custom_id: 'application:close:7', label: 'Close', disabled: false },
        ],
      },
    ],
  };
}

for (const locale of LOCALES) {
  test(`golden: applications messages (${locale})`, () => {
    const ui = kit(locale);
    const name = (n: string) => `applications-${n}.${locale}`;
    assertGolden(import.meta.url, name('panel-open'), applicationsPanelMessage(ui, SETTINGS));
    assertGolden(import.meta.url, name('panel-closed'), applicationsPanelMessage(ui, { ...SETTINGS, discord_applications_open: false }));
    assertGolden(import.meta.url, name('status-open'), applicationsStatusMessage(ui, { ...SETTINGS, discord_applications_panel_message_id: '700000000000000009' } as never, '1'));
    assertGolden(import.meta.url, name('status-closed-role'), applicationsStatusMessage(ui, { ...SETTINGS, discord_applications_open: false, discord_applications_status_role_id: STAFF_ROLE } as never));
    assertGolden(import.meta.url, name('form'), applicationFormView(ui, applicationForm.encode({})));
    assertGolden(import.meta.url, name('welcome'), welcomeView(ui, {
      applicationId: 8, applicantId: APPLICANT.id, character: 'NuovoAO', link: 'linked', reopened: false,
      staffRoleId: STAFF_ROLE, settings: SETTINGS, manageId: applicationManage.encode({ id: 8 }), closeId: applicationClose.encode({ id: 8 }),
    }));
    assertGolden(import.meta.url, name('welcome-reopened'), welcomeView(ui, {
      applicationId: 8, applicantId: APPLICANT.id, character: null, link: null, reopened: true,
      staffRoleId: null, settings: SETTINGS, manageId: applicationManage.encode({ id: 8 }), closeId: applicationClose.encode({ id: 8 }),
    }));
    assertGolden(import.meta.url, name('manage'), manageMenuView(ui, {
      applicationId: 8, sentAt: Date.UTC(2026, 11, 1, 18, 0), settings: SETTINGS,
      acceptId: applicationAccept.encode({ id: 8, trial: false }), trialId: applicationAccept.encode({ id: 8, trial: true }), declineId: applicationDecline.encode({ id: 8 }),
    }));
    for (const outcome of ['accepted', 'trial', 'declined', 'closed'] as const) {
      assertGolden(import.meta.url, name(`result-${outcome}`), resultView(ui, {
        applicationId: 8, outcome, applicantId: APPLICANT.id, deciderId: OFFICER.id, roleId: outcome === 'declined' ? null : MEMBER_ROLE,
        trialUntil: outcome === 'trial' ? '2026-12-15T00:00:00Z' : null, settings: SETTINGS,
      }));
    }
    assertGolden(import.meta.url, name('decided-roles-failed'), decidedView(ui, {
      applicationId: 8, outcome: 'accepted', channelId: THREAD, applicantId: APPLICANT.id, rolesFailed: true,
      threadUrl: `https://discord.com/channels/1/${THREAD}`,
      retryId: applicationRoles.encode({ id: 8, user: APPLICANT.id, role: MEMBER_ROLE, trial: '0' }),
    }));
    assertGolden(import.meta.url, name('admin'), adminPanelView(ui, {
      open: true, channelId: PANEL, posted: true,
      ids: { toggle: applicationAdminToggle.encode({ open: false }), post: applicationAdminPost.encode({}), channel: applicationAdminChannel.encode({}) },
    }));
    assertGolden(import.meta.url, name('archive'), applicationArchiveView(ui, {
      applicationId: 8, outcome: 'trial', applicantId: APPLICANT.id, deciderId: OFFICER.id, threadUrl: `https://discord.com/channels/1/${THREAD}`,
    }));
    assertGolden(import.meta.url, name('ticket-welcome'), ticketWelcomeView(ui, {
      ticketId: 3, authorId: APPLICANT.id, staffRoleId: STAFF_ROLE, settings: SETTINGS, closeId: ticketClose.encode({ id: 3 }),
    }));
    assertGolden(import.meta.url, name('ticket-archive'), ticketArchiveView(ui, {
      ticketId: 3, authorId: APPLICANT.id, closerId: OFFICER.id, openForMs: 26 * 3_600_000, threadUrl: `https://discord.com/channels/1/${THREAD}`,
    }));
    assertGolden(import.meta.url, name('result-accepted-close-thread'), resultView(ui, {
      applicationId: 8, outcome: 'accepted', applicantId: APPLICANT.id, deciderId: OFFICER.id, roleId: MEMBER_ROLE, settings: SETTINGS,
      closeThreadId: applicationCloseThread.encode({ id: 8, user: APPLICANT.id, outcome: 'accepted' }),
    }));
    assertGolden(import.meta.url, name('trial-notice'), trialNoticeMessage(ui, trial(), STAFF_ROLE));
  });
}

// ── On a member's behalf ────────────────────────────────────────────────────

const MANAGER = { caps: { permissions: ['applications.manage'] }, settings: SETTINGS };

test('/application force and ticket are refused without applications.manage, before anything is read', async () => {
  for (const sub of ['force', 'ticket', 'trials']) {
    const guild = server();
    const api = new FakeActorApi();
    const { router } = testRouter({ api, caps: { permissions: [] }, settings: SETTINGS });
    const command = inServer(fakeCommand({ name: 'application', sub, options: { user: APPLICANT }, ...asStaffWithoutPermission }) as Fake, guild);
    await router.dispatch(command);
    assert.match(text(command.last()), /🔒[\s\S]*applications\.manage/, sub);
    assert.equal(api.calls.length, 0, sub);
    assert.equal(guild.threads.length, 0, sub);
  }
});

test('/application force opens the member\'s application thread as if they had applied, also while closed', async () => {
  const guild = server();
  const api = new FakeActorApi()
    .on('GET', `api/applications/members/${APPLICANT.id}/active`, null)
    .on('POST', `api/applications/members/${APPLICANT.id}`, (call) => ({ ...application(), ...(call.body as object), id: 12 }));
  const { router } = testRouter({ api, ...MANAGER, settings: { ...SETTINGS, discord_applications_open: false } });
  const command = inServer(
    fakeCommand({ name: 'application', sub: 'force', options: { user: APPLICANT, character: ' NuovoAO ' }, user: OFFICER }) as Fake,
    guild,
  );
  await router.dispatch(command);

  const [thread] = guild.threads;
  assert.ok(thread, 'a thread was created');
  assert.deepEqual(thread.added, [APPLICANT.id, OFFICER.id], 'the member and the staff');
  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [
    [`api/applications/members/${APPLICANT.id}`, { channel_id: thread.id, username: APPLICANT.username, ingame_name: 'NuovoAO' }],
  ], 'nobody\'s character is linked by the officer');
  const welcome = text(thread.sent[0].payload);
  assert.match(welcome, /#12/);
  assert.ok(welcome.includes(applicationManage.encode({ id: 12 })), 'the usual Manage button');
  assert.match(welcome, new RegExp(`Opened by <@${OFFICER.id}> on behalf of <@${APPLICANT.id}>`));
  assert.match(text(command.last()), /Application opened for/);
});

test('/application force sends the officer to an application the member already has open', async () => {
  const guild = server();
  const api = new FakeActorApi().on('GET', `api/applications/members/${APPLICANT.id}/active`, application());
  const { router } = testRouter({ api, ...MANAGER });
  const command = inServer(fakeCommand({ name: 'application', sub: 'force', options: { user: APPLICANT }, user: OFFICER }) as Fake, guild);
  await router.dispatch(command);
  assert.equal(guild.threads.length, 0);
  assert.equal(api.writes().length, 0);
  assert.match(text(command.last()), new RegExp(`already has an open application[\\s\\S]*<#${THREAD}>`));
});

test('/application force refuses a bot', async () => {
  const guild = server();
  const api = new FakeActorApi();
  const { router } = testRouter({ api, ...MANAGER });
  const bot = { id: '333333333333333333', username: 'somebot', bot: true };
  const command = inServer(fakeCommand({ name: 'application', sub: 'force', options: { user: bot }, user: OFFICER }) as Fake, guild);
  await router.dispatch(command);
  assert.match(text(command.last()), /is a bot/);
  assert.equal(api.calls.length, 0);
});

test('/application ticket opens a support ticket for the member', async () => {
  const guild = server();
  const api = new FakeActorApi()
    .on('GET', `api/tickets/members/${APPLICANT.id}/active`, null)
    .on('POST', `api/tickets/members/${APPLICANT.id}`, (call) => ({ id: 4, user_discord_id: APPLICANT.id, username: 'nuovoao', thread_id: (call.body as { thread_id: string }).thread_id, status: 'open' }));
  const { router } = testRouter({ api, ...MANAGER });
  const command = inServer(fakeCommand({ name: 'application', sub: 'ticket', options: { user: APPLICANT }, user: OFFICER }) as Fake, guild);
  await router.dispatch(command);
  const [thread] = guild.threads;
  assert.equal(thread.name, 'ticket-nuovoao');
  const welcome = text(thread.sent[0].payload);
  assert.ok(welcome.includes(ticketClose.encode({ id: 4 })));
  assert.match(welcome, new RegExp(`Opened by <@${OFFICER.id}>`));
  assert.match(text(command.last()), /Ticket opened for/);
});

// ── Trials ──────────────────────────────────────────────────────────────────

function trial(extra: Partial<TrialView> = {}): TrialView {
  return {
    id: 5,
    discord_id: APPLICANT.id,
    username: 'nuovoao',
    ingame_name: 'NuovoAO',
    started_at: '2026-12-01T18:00:00Z',
    ends_at: '2026-12-15T18:00:00Z',
    status: 'active',
    overdue: true,
    stats: {
      events_total: 6, events_attended: 4, attendance_rate: 66.7, fights: 9, kills: 14, deaths: 5,
      kill_fame: 1_250_000, death_fame: 400_000, avg_item_power: 1320, last_fight_at: '2026-12-14T20:00:00Z', character: 'NuovoAO',
    },
    ...extra,
  };
}

test('/application trials lists who is on trial with their record', async () => {
  const api = new FakeActorApi().on('GET', 'api/trials', [trial()]);
  const { router } = testRouter({ api, ...MANAGER });
  const command = inServer(fakeCommand({ name: 'application', sub: 'trials', user: OFFICER }) as Fake, server());
  await router.dispatch(command);
  const list = text(command.last());
  assert.match(list, /Members on trial/);
  assert.match(list, /4\/6 events \(67%\) · ⚔️ 9 fights · 14 kills \/ 5 deaths/);
});

test('Keep ends the trial and takes the trial role away when the backend could not', async () => {
  const guild = server({ roles: { [STAFF_ROLE]: [OFFICER.id], [TRIAL_ROLE]: [] } });
  const api = new FakeActorApi().on('POST', 'api/trials/5/keep', {
    trial: trial({ status: 'converted' }), trial_role_discord_id: TRIAL_ROLE, member_role_discord_id: MEMBER_ROLE, roles_updated: false,
  });
  const { router } = testRouter({ api, ...MANAGER });
  const click = inServer(fakeButton(trialKeep.encode({ id: 5 }), { user: OFFICER }) as Fake, guild);
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/trials/5/keep']);
  assert.equal(click.of('deferUpdate').length, 1, 'the notice is replaced');
  assert.match(text(click.last()), /nuovoao stays/);
  assert.ok(!guild.roleChanges.some((r) => r.change === `-${MEMBER_ROLE}`), 'the member role stays');
});

test('Do not keep asks for confirmation, then ends the trial', async () => {
  const guild = server();
  const api = new FakeActorApi().on('POST', 'api/trials/5/remove', {
    trial: trial({ status: 'removed' }), trial_role_discord_id: TRIAL_ROLE, member_role_discord_id: MEMBER_ROLE, roles_updated: true,
  });
  const { router } = testRouter({ api, ...MANAGER });
  const click = inServer(fakeButton(trialRemove.encode({ id: 5, user: APPLICANT.id }), { user: OFFICER }) as Fake, guild);
  await router.dispatch(click);
  assert.equal(api.calls.length, 0, 'nothing before the confirmation');
  const confirm = inServer(fakeButton(confirmIdOf(click), { user: OFFICER }) as Fake, guild);
  await router.dispatch(confirm);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/trials/5/remove']);
  assert.equal(guild.roleChanges.length, 0, 'the backend already changed the roles');
  assert.match(text(confirm.last()), /nuovoao not kept/);
});

test('the extension select extends the trial by the days picked', async () => {
  const api = new FakeActorApi().on('POST', 'api/trials/5/extend', {
    trial: trial({ ends_at: '2026-12-29T18:00:00Z', overdue: false }), roles_updated: true,
  });
  const { router } = testRouter({ api, ...MANAGER });
  const pick = inServer(fakeSelect(trialExtend.encode({ id: 5 }), ['14'], { user: OFFICER }) as Fake, server());
  await router.dispatch(pick);
  assert.deepEqual(api.writes().map((c) => c.body), [{ days: 14 }]);
  assert.match(text(pick.last()), /Trial of nuovoao extended/);
});
