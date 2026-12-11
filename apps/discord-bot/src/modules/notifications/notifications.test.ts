import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { LOCALES, translator } from '../../copy/index.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeButton, fakeCommand, fakeModal, type FakeRecord } from '../../testing/fake-interaction.js';
import { assertGolden } from '../../testing/golden.js';
import { testRouter } from '../../testing/harness.js';
import { createKit } from '../../ui/kit.js';
import { notifyForm, notifyRetry } from './index.js';
import { FORM_FIELDS, broadcastEmptyView, broadcastFormView, broadcastSentView } from './view.js';

type Fake = Interaction & FakeRecord;

const EPHEMERAL = 1 << 6;

function text(payload: unknown): string {
  return JSON.stringify(payload);
}

test('/notify opens the form and sends nothing yet', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: ['notifications.broadcast'] } });
  const interaction = fakeCommand({ name: 'notify', locale: 'it' }) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(api.calls, []);
  assert.deepEqual(interaction.responses.map((r) => r.kind), ['showModal']);
  const modal = interaction.of('showModal')[0] as { custom_id: string; title: string };
  assert.equal(modal.custom_id, notifyForm.encode({}));
  assert.equal(modal.title, '📢 Notifica a tutti i membri');
  assert.match(text(modal), /"max_length":120/);
  assert.match(text(modal), /"max_length":2000/);
});

test('submitting the form broadcasts the trimmed text and confirms privately', async () => {
  const api = new FakeActorApi().on('POST', 'api/notifications/broadcast', { id: 3, recipient_count: 84 });
  const { router } = testRouter({ api, caps: { permissions: ['notifications.broadcast'] } });
  const submit = fakeModal(notifyForm.encode({}), {
    [FORM_FIELDS.title]: '  Website maintenance on Saturday  ',
    [FORM_FIELDS.body]: ' Back at 12:00. ',
  }) as Fake;
  await router.dispatch(submit);

  assert.deepEqual(api.writes().map((c) => [c.path, c.body]), [
    ['api/notifications/broadcast', { title: 'Website maintenance on Saturday', body: 'Back at 12:00.' }],
  ]);
  assert.deepEqual(submit.of('deferReply'), [{ flags: EPHEMERAL }]);
  const done = text(submit.of('editReply')[0]);
  assert.match(done, /-# ⚔ Notifications\\n### ✅ Notification sent/);
  assert.match(done, /📢 “Website maintenance on Saturday” · 👥 84 members/);
});

test('a form with only spaces sends nothing and offers to rewrite it', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: ['notifications.broadcast'] } });
  const submit = fakeModal(notifyForm.encode({}), { [FORM_FIELDS.title]: '   ', [FORM_FIELDS.body]: 'x' }) as Fake;
  await router.dispatch(submit);
  assert.deepEqual(api.calls, []);
  const reply = text(submit.of('editReply')[0]);
  assert.match(reply, /The notification is empty/);
  assert.match(reply, new RegExp(`"custom_id":"${notifyRetry.encode({})}"`));
});

test('Rewrite opens the form again', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: ['notifications.broadcast'] } });
  const click = fakeButton(notifyRetry.encode({})) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.calls, []);
  assert.deepEqual(click.responses.map((r) => r.kind), ['showModal']);
  assert.equal((click.of('showModal')[0] as { custom_id: string }).custom_id, notifyForm.encode({}));
});

test('/notify needs notifications.broadcast before opening the form', async () => {
  const { router } = testRouter({ caps: { permissions: [] } });
  const interaction = fakeCommand({ name: 'notify' }) as Fake;
  await router.dispatch(interaction);
  assert.equal(interaction.of('showModal').length, 0);
  assert.match(text(interaction.last()), /notifications\.broadcast/);
});

test('the permission is checked again when the form is submitted', async () => {
  // The member lost the permission between opening the form and sending it.
  const api = new FakeActorApi().on('POST', 'api/notifications/broadcast', { id: 3, recipient_count: 84 });
  const { router } = testRouter({ api, caps: { permissions: [] } });
  const submit = fakeModal(notifyForm.encode({}), { [FORM_FIELDS.title]: 'Hi', [FORM_FIELDS.body]: 'There' }) as Fake;
  await router.dispatch(submit);
  assert.deepEqual(api.calls, []);
  assert.match(text(submit.last()), /notifications\.broadcast/);
});

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

for (const locale of LOCALES) {
  test(`golden: notification messages (${locale})`, () => {
    const ui = kit(locale);
    assertGolden(import.meta.url, `notify-form.${locale}`, broadcastFormView(ui, 'v1:notify:broadcast'));
    assertGolden(import.meta.url, `notify-sent.${locale}`, broadcastSentView(ui, 'Website maintenance on *Saturday*', 84));
    assertGolden(import.meta.url, `notify-empty.${locale}`, broadcastEmptyView(ui, 'v1:notify:retry'));
  });
}
