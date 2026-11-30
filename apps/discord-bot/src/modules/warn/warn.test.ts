import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, fakeUserMenu, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { warnAck, warnForm, warnPage } from './index.js';

type Fake = Interaction & FakeRecord;

const REK = { id: '222222222222222222', username: 'rek', globalName: 'Rek' };
const OFFICER = ['warns.issue', 'warns.view', 'progression.view'];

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

test('/warn issue records the warn, then DMs the member in the server language', async () => {
  const api = issuingApi();
  const { router } = testRouter({ api, caps: { permissions: OFFICER }, publicLocale: 'it' });
  const interaction = fakeCommand({
    name: 'warn',
    sub: 'issue',
    options: { user: REK, reason: 'absent at the ZvZ', severity: 'strike' },
    members: [REK.id],
  }) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(
    api.writes().map((c) => [c.path, c.body]),
    [
      ['api/members/ensure', { discord_id: REK.id, username: 'rek' }],
      ['api/warns', { user_id: 41, reason: 'absent at the ZvZ', severity: 'strike' }],
    ],
  );
  const reply = textOf(interaction.of('editReply')[0]);
  assert.match(reply, /Warn recorded for <@222222222222222222>/);
  assert.match(reply, /active warns \*\*2 of 3\*\*/);
  assert.match(reply, /We sent them a direct message/);
  assert.match(reply, /\/warn revoke id:57/);

  assert.equal(interaction.dms.length, 1);
  const dm = textOf(interaction.dms[0].payload);
  assert.match(dm, /⚔ Iron Wolves · Moderazione/);
  assert.match(dm, /Hai ricevuto un warn/);
  assert.match(dm, /Warn attivi \*\*2 su 3\*\*\. A 3 gli officer valutano il tuo caso\./);
  assert.doesNotMatch(dm, /automatic|automatica/i, 'the DM does not promise automatic sanctions');
});

test('/warn issue says so when the member has closed DMs, and keeps the warn', async () => {
  const api = issuingApi();
  const { router } = testRouter({ api, caps: { permissions: OFFICER } });
  const interaction = fakeCommand({
    name: 'warn',
    sub: 'issue',
    options: { user: REK, reason: 'spam' },
    members: [REK.id],
    closedDms: [REK.id],
  }) as Fake;
  await router.dispatch(interaction);
  assert.equal(api.writes().length, 2);
  assert.match(textOf(interaction.of('editReply')[0]), /direct messages are closed/);
});

test('/warn issue refuses someone outside the server without writing', async () => {
  const api = issuingApi();
  const { router } = testRouter({ api, caps: { permissions: OFFICER } });
  const interaction = fakeCommand({ name: 'warn', sub: 'issue', options: { user: REK, reason: 'x' }, members: [] }) as Fake;
  await router.dispatch(interaction);
  assert.equal(api.writes().length, 0);
  assert.match(textOf(interaction.of('editReply')[0]), /is not in this server/);
});

test('/warn list user: shows the revoke select only to members who can revoke', async () => {
  const api = new FakeActorApi()
    .on('POST', 'api/members/ensure', { user_id: 41, created: false, active: true })
    .on('GET', 'api/warns', (call) =>
      call.params?.revoked === false
        ? { items: [warnRow(57)], total_items: 1, total_pages: 1, current_page: 1, limit: 1 }
        : { items: [warnRow(57), warnRow(41, { revoked_at: '2026-12-02T00:00:00Z' })], total_items: 2, total_pages: 1, current_page: 1, limit: 10 },
    );

  const viewer = testRouter({ api, caps: { permissions: ['warns.view'] } });
  const asViewer = fakeCommand({ name: 'warn', sub: 'list', options: { user: REK }, members: [REK.id] }) as Fake;
  await viewer.router.dispatch(asViewer);
  const seen = textOf(asViewer.of('editReply')[0]);
  assert.match(seen, /Warns of <@222222222222222222> · 1 active/);
  assert.match(seen, /~~#41~~/);
  assert.doesNotMatch(seen, /revoke-pick/);

  const officer = testRouter({ api, caps: { permissions: ['warns.view', 'warns.issue'] } });
  const asOfficer = fakeCommand({ name: 'warn', sub: 'list', options: { user: REK }, members: [REK.id] }) as Fake;
  await officer.router.dispatch(asOfficer);
  assert.match(textOf(asOfficer.of('editReply')[0]), /v1:warn:revoke-pick/);
});

test('/warn list without a member lists escalations; "Take charge" needs the ack permission', async () => {
  const api = new FakeActorApi()
    .on('GET', 'api/warns/escalations', { items: [{ id: 9, user_id: 41, username: 'rek', threshold_at_time: 3, warn_count_at_time: 3, opened_at: '2026-12-01T00:00:00Z' }], total_items: 1, total_pages: 1, current_page: 1, limit: 25 })
    .on('GET', 'api/warns', { items: [warnRow(57)], total_items: 1, total_pages: 1, current_page: 1, limit: 5 });

  const viewer = testRouter({ api, caps: { permissions: ['warns.view'] } });
  const asViewer = fakeCommand({ name: 'warn', sub: 'list' }) as Fake;
  await viewer.router.dispatch(asViewer);
  const seen = textOf(asViewer.of('editReply')[0]);
  assert.match(seen, /Threshold reached · 1 member/);
  assert.match(seen, /guild\.example\/users\/41/);
  assert.doesNotMatch(seen, /v1:warn:ack/);

  const settings = testRouter({ api, caps: { permissions: ['warns.view', 'progression.settings.manage'] } });
  const asSettings = fakeCommand({ name: 'warn', sub: 'list' }) as Fake;
  await settings.router.dispatch(asSettings);
  assert.match(textOf(asSettings.of('editReply')[0]), new RegExp(warnAck.encode({ id: 9 })));
});

test('"Take charge" acknowledges, and a second officer is told it is already handled', async () => {
  const api = new FakeActorApi().on('POST', 'api/warns/escalations/{id}/ack', {
    id: 9, user_id: 41, username: 'rek', threshold_at_time: 3, warn_count_at_time: 3, opened_at: '',
  });
  const { router } = testRouter({ api, caps: { permissions: ['warns.view', 'warns.issue'] } });
  const first = fakeButton(warnAck.encode({ id: 9 })) as Fake;
  await router.dispatch(first);
  assert.match(textOf(first.of('editReply')[0]), /Taken in charge/);

  const conflictApi = new FakeActorApi().fail('POST', 'api/warns/escalations/{id}/ack', 409);
  const second = testRouter({ api: conflictApi, caps: { permissions: ['warns.issue'] } });
  const late = fakeButton(warnAck.encode({ id: 9 })) as Fake;
  await second.router.dispatch(late);
  assert.match(textOf(late.of('editReply')[0]), /Already taken in charge/);
});

test('page buttons re-read the page and replace the message', async () => {
  const api = new FakeActorApi().on('GET', 'api/warns', (call) =>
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

test('the "Warn" user menu opens the form, and the form issues the warn', async () => {
  const api = issuingApi();
  const { router } = testRouter({ api, caps: { permissions: OFFICER } });
  const menu = fakeUserMenu({ name: 'Warn', target: REK }) as Fake;
  await router.dispatch(menu);
  const [form] = menu.of('showModal') as Array<{ custom_id: string; title: string }>;
  assert.equal(form.custom_id, warnForm.encode({ discord: REK.id, username: 'rek' }));
  assert.equal(form.title, 'Warn Rek');
  assert.equal(api.calls.length, 0, 'opening the form writes nothing');

  const submit = fakeModal(form.custom_id, { reason: '  late to the mass ', severity: ['note'] }) as Fake;
  await router.dispatch(submit);
  assert.deepEqual(api.writes()[1].body, { user_id: 41, reason: 'late to the mass', severity: 'note' });
  assert.match(textOf(submit.of('editReply')[0]), /Warn recorded/);
});

test('the "Warn" user menu refuses a target outside the server', async () => {
  const { router, api } = testRouter({ caps: { permissions: OFFICER } });
  const menu = fakeUserMenu({ name: 'Warn', target: REK, targetIsMember: false }) as Fake;
  await router.dispatch(menu);
  assert.equal(menu.of('showModal').length, 0);
  assert.match(textOf(menu.of('reply')[0]), /is not in this server/);
  assert.equal(api.calls.length, 0);
});

test('the revoke select confirms first, naming the warn', async () => {
  const api = new FakeActorApi().on('POST', 'api/warns/{id}/revoke', { id: 41 });
  const { router } = testRouter({ api, caps: { permissions: ['warns.issue'] } });
  const select = fakeSelect('v1:warn:revoke-pick', ['41']) as Fake;
  await router.dispatch(select);
  assert.match(textOf(select.of('reply')[0]), /Revoke warn #41\?/);
  assert.equal(api.calls.length, 0);
  const confirmId = textOf(select.of('reply')[0]).match(/v1:fw:confirm:[0-9a-f]{16}/)![0];
  const click = fakeButton(confirmId) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/warns/41/revoke']);
});
