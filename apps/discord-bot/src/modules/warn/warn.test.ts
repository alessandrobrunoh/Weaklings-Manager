import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, fakeUserMenu, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { warnAck, warnEscalationsPage, warnForm, warnNew, warnOpen, warnPage, warnRevoke } from './index.js';

type Fake = Interaction & FakeRecord;

const REK = { id: '222222222222222222', username: 'rek', globalName: 'Rek' };
const OFFICER = ['warns.issue', 'warns.view', 'progression.view'];
const TICKETS = '500000000000000009';

function textOf(payload: unknown): string {
  return JSON.stringify(payload);
}

function warnRow(id: number, extra: Record<string, unknown> = {}) {
  return { id, user_id: 41, username: 'rek', reason: `reason ${id}`, severity: 'warn', created_at: '2026-12-01T20:30:00Z', ...extra };
}

function issuingApi(): FakeActorApi {
  return new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('POST', 'api/warns', (call) => ({ ...warnRow(57), ...(call.body as object) }))
    .on('GET', 'api/warns', { items: [warnRow(57)], total_items: 2, total_pages: 2, current_page: 1, limit: 1 })
    .on('GET', 'api/progression/settings', { warn_threshold: 3 });
}

/** A member list for the member picker: `members.fetch` answers for these ids only. */
function withMembers<T extends Fake>(interaction: T, members: Array<{ id: string; username: string; bot?: boolean }>): T {
  const guild = {
    id: '300000000000000001',
    members: {
      fetch: async (id: string) => {
        const found = members.find((m) => m.id === id);
        if (!found) throw new Error('Unknown Member');
        return { id, user: { id, username: found.username, bot: found.bot ?? false } };
      },
    },
  };
  return Object.assign(interaction, { guild });
}

function confirmIdOf(payload: unknown): string {
  const match = textOf(payload).match(/v1:fw:confirm:[0-9a-f]{16}/);
  assert.ok(match, 'a confirmation was shown');
  return match[0];
}

// ── Issuing ─────────────────────────────────────────────────────────────────

test('the form records the warn, then DMs the member in the server language with a ticket button', async () => {
  const api = issuingApi();
  const { router } = testRouter({ api, caps: { permissions: OFFICER }, publicLocale: 'it', settings: { discord_applications_channel_id: TICKETS } });
  const submit = fakeModal(warnForm.encode({ discord: REK.id, username: 'rek' }), { reason: ' absent at the ZvZ ', severity: ['strike'] }) as Fake;
  await router.dispatch(submit);

  assert.deepEqual(
    api.writes().map((c) => [c.path, c.body]),
    [
      ['api/members/ensure', { discord_id: REK.id, username: 'rek' }],
      ['api/warns', { user_id: 41, reason: 'absent at the ZvZ', severity: 'strike' }],
    ],
  );
  const reply = textOf(submit.of('editReply')[0]);
  assert.match(reply, /✅ Warn #57 recorded/);
  assert.match(reply, /<@222222222222222222> · 🔴 strike · \*\*2\/3\*\* active/);
  assert.match(reply, /✉️ told privately/);
  assert.match(reply, new RegExp(warnRevoke.encode({ id: 57 })), 'Revoke is a button, not a command to type');
  assert.match(reply, /guild\.example\/users\/41/);

  assert.equal(submit.dms.length, 1);
  const dm = textOf(submit.dms[0].payload);
  assert.match(dm, /⚔ Iron Wolves · Moderazione/);
  assert.match(dm, /## ⚠️ Hai ricevuto un warn/);
  assert.match(dm, /### 🔴 Grave · 2 su 3/);
  assert.match(dm, /A 3 warn attivi gli officer valutano il tuo caso\./);
  assert.match(dm, new RegExp(`discord\\.com/channels/300000000000000001/${TICKETS}`));
  assert.doesNotMatch(dm, /automatic|automatica/i, 'the DM does not promise automatic sanctions');
});

test('the form says so when the member has closed DMs, and keeps the warn', async () => {
  const api = issuingApi();
  const { router } = testRouter({ api, caps: { permissions: OFFICER } });
  const submit = fakeModal(warnForm.encode({ discord: REK.id, username: 'rek' }), { reason: 'spam', severity: [] }, { closedDms: [REK.id] }) as Fake;
  await router.dispatch(submit);
  assert.equal(api.writes().length, 2);
  assert.match(textOf(submit.of('editReply')[0]), /direct messages closed: not told/);
});

test('the form sends the XP multiplier and its duration, and refuses a bad value before writing', async () => {
  const api = issuingApi();
  const { router } = testRouter({ api, caps: { permissions: OFFICER } });
  const form = warnForm.encode({ discord: REK.id, username: 'rek' });
  const submit = fakeModal(form, { reason: 'late', severity: ['warn'], multiplier: '0,5', days: '7' }) as Fake;
  await router.dispatch(submit);
  const body = api.writes()[1].body as Record<string, unknown>;
  assert.equal(body.multiplier, 0.5);
  assert.match(String(body.multiplier_expires_at), /^\d{4}-\d{2}-\d{2}T/);

  const bad = testRouter({ api: issuingApi(), caps: { permissions: OFFICER } });
  const wrong = fakeModal(form, { reason: 'late', severity: ['warn'], multiplier: '9', days: '' }) as Fake;
  await bad.router.dispatch(wrong);
  assert.equal(bad.api.calls.length, 0);
  const notice = textOf(wrong.of('editReply')[0]);
  assert.match(notice, /from \*\*0\*\* to \*\*5\*\*/);
  assert.match(notice, new RegExp(warnNew.encode({ discord: REK.id, username: 'rek' })), '"✏️ Fix" opens the form again');
});

test('"⚠️ New warn" opens the form on the member, writing nothing', async () => {
  const { router, api } = testRouter({ caps: { permissions: OFFICER } });
  const click = fakeButton(warnNew.encode({ discord: REK.id, username: 'rek' })) as Fake;
  await router.dispatch(click);
  const [form] = click.of('showModal') as Array<{ custom_id: string; title: string }>;
  assert.equal(form.custom_id, warnForm.encode({ discord: REK.id, username: 'rek' }));
  assert.equal(form.title, '⚠️ Warn rek');
  assert.equal(api.calls.length, 0);
});

test('the "Warn" user menu opens the form, and the form issues the warn', async () => {
  const api = issuingApi();
  const { router } = testRouter({ api, caps: { permissions: OFFICER } });
  const menu = fakeUserMenu({ name: 'Warn', target: REK }) as Fake;
  await router.dispatch(menu);
  const [form] = menu.of('showModal') as Array<{ custom_id: string; title: string }>;
  assert.equal(form.custom_id, warnForm.encode({ discord: REK.id, username: 'rek' }));
  assert.equal(form.title, '⚠️ Warn Rek');
  assert.equal(api.calls.length, 0, 'opening the form writes nothing');

  const submit = fakeModal(form.custom_id, { reason: '  late to the mass ', severity: ['note'] }) as Fake;
  await router.dispatch(submit);
  assert.deepEqual(api.writes()[1].body, { user_id: 41, reason: 'late to the mass', severity: 'note' });
  assert.match(textOf(submit.of('editReply')[0]), /Warn #57 recorded/);
});

test('the "Warn" user menu refuses a target outside the server', async () => {
  const { router, api } = testRouter({ caps: { permissions: OFFICER } });
  const menu = fakeUserMenu({ name: 'Warn', target: REK, targetIsMember: false }) as Fake;
  await router.dispatch(menu);
  assert.equal(menu.of('showModal').length, 0);
  assert.match(textOf(menu.of('reply')[0]), /is not in this server/);
  assert.equal(api.calls.length, 0);
});

// ── The panel ───────────────────────────────────────────────────────────────

function memberApi(): FakeActorApi {
  return new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('GET', 'api/progression/settings', { warn_threshold: 3 })
    .on('GET', 'api/warns', (call) =>
      call.params?.revoked === false
        ? { items: [warnRow(57)], total_items: 1, total_pages: 1, current_page: 1, limit: 1 }
        : { items: [warnRow(57), warnRow(41, { revoked_at: '2026-12-02T00:00:00Z' })], total_items: 2, total_pages: 1, current_page: 1, limit: 10 },
    );
}

test('/warn user: shows the warns; New warn and the revoke select only to members who may issue', async () => {
  const api = memberApi();
  const viewer = testRouter({ api, caps: { permissions: ['warns.view'] } });
  const asViewer = fakeCommand({ name: 'warn', options: { user: REK }, members: [REK.id] }) as Fake;
  await viewer.router.dispatch(asViewer);
  const seen = textOf(asViewer.of('editReply')[0]);
  assert.match(seen, /## ⚠️ Warns of <@222222222222222222>/);
  assert.match(seen, /### 1 active of 3/);
  assert.match(seen, /~~`#41` 🟡 warning · .*~~ · revoked/);
  assert.doesNotMatch(seen, /revoke-pick|v1:warn:new/);

  const officer = testRouter({ api, caps: { permissions: ['warns.view', 'warns.issue'] } });
  const asOfficer = fakeCommand({ name: 'warn', options: { user: REK }, members: [REK.id] }) as Fake;
  await officer.router.dispatch(asOfficer);
  const full = textOf(asOfficer.of('editReply')[0]);
  assert.match(full, /v1:warn:revoke-pick/);
  assert.match(full, new RegExp(warnNew.encode({ discord: REK.id, username: 'rek' })));
});

test('/warn user: refuses someone outside the server without writing', async () => {
  const api = memberApi();
  const { router } = testRouter({ api, caps: { permissions: OFFICER } });
  const interaction = fakeCommand({ name: 'warn', options: { user: REK }, members: [] }) as Fake;
  await router.dispatch(interaction);
  assert.equal(api.writes().length, 0);
  assert.match(textOf(interaction.of('editReply')[0]), /is not in this server/);
});

test('/warn user: for a member who may issue but not read offers only New warn, reading nothing', async () => {
  const api = memberApi();
  const { router } = testRouter({ api, caps: { permissions: ['warns.issue'] } });
  const interaction = fakeCommand({ name: 'warn', options: { user: REK }, members: [REK.id] }) as Fake;
  await router.dispatch(interaction);
  const reply = textOf(interaction.of('editReply')[0]);
  assert.match(reply, /cannot read their warns/);
  assert.match(reply, new RegExp(warnNew.encode({ discord: REK.id, username: 'rek' })));
  assert.equal(api.calls.length, 0);
});

const ESCALATION = { id: 9, user_id: 41, username: 'rek', threshold_at_time: 3, warn_count_at_time: 3, opened_at: '2026-12-01T00:00:00Z' };

function escalationsApi(pages = 1): FakeActorApi {
  return new FakeActorApi()
    .on('GET', 'api/warns/escalations', { items: [ESCALATION], total_items: pages === 1 ? 1 : pages * 5, total_pages: pages, current_page: 1, limit: 5 })
    .on('GET', 'api/warns', { items: [warnRow(57)], total_items: 1, total_pages: 1, current_page: 1, limit: 5 })
    .on('GET', 'api/progression/settings', { warn_threshold: 3 });
}

test('/warn without a member lists escalations; "Take charge" needs the ack permission, revoke needs issue', async () => {
  const api = escalationsApi();
  const viewer = testRouter({ api, caps: { permissions: ['warns.view'] } });
  const asViewer = fakeCommand({ name: 'warn' }) as Fake;
  await viewer.router.dispatch(asViewer);
  const seen = textOf(asViewer.of('editReply')[0]);
  assert.match(seen, /## ⚠️ Threshold reached · 1/);
  assert.match(seen, /\*\*rek\*\* · 🔴 3\/3/);
  assert.match(seen, /guild\.example\/users\/41/, 'without Take charge the line links the profile');
  assert.doesNotMatch(seen, /v1:warn:ack|revoke-pick/);
  assert.match(seen, new RegExp(warnOpen.encode({})), 'a member picker opens one member');

  const settings = testRouter({ api, caps: { permissions: ['warns.view', 'progression.settings.manage'] } });
  const asSettings = fakeCommand({ name: 'warn' }) as Fake;
  await settings.router.dispatch(asSettings);
  assert.match(textOf(asSettings.of('editReply')[0]), new RegExp(warnAck.encode({ id: 9 })));

  const issuer = testRouter({ api, caps: { permissions: ['warns.view', 'warns.issue'] } });
  const asIssuer = fakeCommand({ name: 'warn' }) as Fake;
  await issuer.router.dispatch(asIssuer);
  assert.match(textOf(asIssuer.of('editReply')[0]), /v1:warn:revoke-pick/);
});

test('/warn without a member, for one who may only issue: a member picker, nothing read', async () => {
  const api = escalationsApi();
  const { router } = testRouter({ api, caps: { permissions: ['warns.issue'] } });
  const interaction = fakeCommand({ name: 'warn' }) as Fake;
  await router.dispatch(interaction);
  const reply = textOf(interaction.of('editReply')[0]);
  assert.match(reply, /Pick a member to record a warn/);
  assert.match(reply, new RegExp(warnOpen.encode({})));
  assert.equal(api.calls.length, 0);
});

test('the escalation page buttons read the next page in place', async () => {
  const api = escalationsApi(3);
  const { router } = testRouter({ api, caps: { permissions: ['warns.view'] } });
  const click = fakeButton(warnEscalationsPage.encode({ page: 2 })) as Fake;
  await router.dispatch(click);
  assert.equal(click.of('deferUpdate').length, 1);
  assert.deepEqual(api.calls.find((c) => c.path === 'api/warns/escalations')!.params, { open_only: true, page: 2, limit: 5 });
  assert.match(textOf(click.of('editReply')[0]), /Page 2 of 3/);
});

test('the member picker opens the picked member, and refuses someone outside the server', async () => {
  const api = memberApi();
  const { router } = testRouter({ api, caps: { permissions: OFFICER } });
  const pick = withMembers(fakeSelect(warnOpen.encode({}), [REK.id]) as Fake, [REK]);
  await router.dispatch(pick);
  assert.match(textOf(pick.of('editReply')[0]), /Warns of <@222222222222222222>/);

  const stranger = withMembers(fakeSelect(warnOpen.encode({}), ['999999999999999999']) as Fake, [REK]);
  await router.dispatch(stranger);
  assert.match(textOf(stranger.of('editReply')[0]), /is not in this server/);
});

test('page buttons re-read the page and replace the message', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/progression/settings', { warn_threshold: 3 })
    .on('GET', 'api/warns', (call) =>
      call.params?.revoked === false
        ? { items: [], total_items: 12, total_pages: 12, current_page: 1, limit: 1 }
        : { items: [warnRow(30)], total_items: 12, total_pages: 2, current_page: 2, limit: 10 },
    );
  const { router } = testRouter({ api, caps: { permissions: ['warns.view'] } });
  const click = fakeButton(warnPage.encode({ user: 41, discord: REK.id, page: 2 })) as Fake;
  await router.dispatch(click);
  assert.equal(click.of('deferUpdate').length, 1);
  assert.deepEqual(api.calls[0].params, { user_id: 41, page: 2, limit: 10 });
  assert.match(textOf(click.of('editReply')[0]), /Page 2 of 2/);
});

// ── Revoke and take charge ──────────────────────────────────────────────────

test('"↩ Revoke" on a new warn confirms first, then revokes and links the member card', async () => {
  const api = new FakeActorApi().on('POST', 'api/warns/{id}/revoke', warnRow(57, { revoked_at: '2026-12-02T00:00:00Z' }));
  const { router } = testRouter({ api, caps: { permissions: ['warns.issue'] } });
  const click = fakeButton(warnRevoke.encode({ id: 57 })) as Fake;
  await router.dispatch(click);
  assert.match(textOf(click.of('reply')[0]), /Revoke warn #57\?/);
  assert.equal(api.calls.length, 0);
  const confirm = fakeButton(confirmIdOf(click.of('reply')[0])) as Fake;
  await router.dispatch(confirm);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/warns/57/revoke']);
  const done = textOf(confirm.last());
  assert.match(done, /↩ Warn #57 revoked/);
  assert.match(done, /guild\.example\/users\/41/);
});

test('the revoke select confirms first, naming the warn', async () => {
  const api = new FakeActorApi().on('POST', 'api/warns/{id}/revoke', { id: 41 });
  const { router } = testRouter({ api, caps: { permissions: ['warns.issue'] } });
  const select = fakeSelect('v1:warn:revoke-pick', ['41']) as Fake;
  await router.dispatch(select);
  assert.match(textOf(select.of('reply')[0]), /Revoke warn #41\?/);
  assert.equal(api.calls.length, 0);
  const click = fakeButton(confirmIdOf(select.of('reply')[0])) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/warns/41/revoke']);
});

test('"Take charge" acknowledges, and a second officer is told it is already handled', async () => {
  const api = new FakeActorApi().on('POST', 'api/warns/escalations/{id}/ack', { ...ESCALATION, opened_at: '' });
  const { router } = testRouter({ api, caps: { permissions: ['warns.view', 'warns.issue'] } });
  const first = fakeButton(warnAck.encode({ id: 9 })) as Fake;
  await router.dispatch(first);
  const done = textOf(first.of('editReply')[0]);
  assert.match(done, /✅ Taken in charge/);
  assert.match(done, /\*\*rek\*\* is now marked as handled by you/);

  const conflictApi = new FakeActorApi().fail('POST', 'api/warns/escalations/{id}/ack', 409);
  const second = testRouter({ api: conflictApi, caps: { permissions: ['warns.issue'] } });
  const late = fakeButton(warnAck.encode({ id: 9 })) as Fake;
  await second.router.dispatch(late);
  assert.match(textOf(late.of('editReply')[0]), /Already taken in charge/);
});
