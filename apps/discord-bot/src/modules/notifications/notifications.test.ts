import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { LOCALES, translator } from '../../copy/index.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeCommand, fakeModal, type FakeRecord } from '../../testing/fake-interaction.js';
import { assertGolden } from '../../testing/golden.js';
import { testRouter } from '../../testing/harness.js';
import { createKit } from '../../ui/kit.js';
import { notifyForm } from './index.js';
import { FORM_FIELDS, broadcastEmptyView, broadcastFormView, broadcastSentView } from './view.js';

type Fake = Interaction & FakeRecord;

const EPHEMERAL = 1 << 6;

function text(payload: unknown): string {
  return JSON.stringify(payload);
}

test('/notify broadcast opens the form and sends nothing yet', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: ['notifications.broadcast'] } });
  const interaction = fakeCommand({ name: 'notify', sub: 'broadcast', locale: 'it' }) as Fake;
  await router.dispatch(interaction);

  assert.deepEqual(api.calls, []);
  assert.deepEqual(interaction.responses.map((r) => r.kind), ['showModal']);
  const modal = interaction.of('showModal')[0] as { custom_id: string; title: string };
  assert.equal(modal.custom_id, notifyForm.encode({}));
  assert.equal(modal.title, 'Notifica a tutti i membri');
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
  assert.match(done, /✅ Notification sent/);
  assert.match(done, /reaches 84 members in the website notifications/);
});

test('a form with only spaces sends nothing', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: ['notifications.broadcast'] } });
  const submit = fakeModal(notifyForm.encode({}), { [FORM_FIELDS.title]: '   ', [FORM_FIELDS.body]: 'x' }) as Fake;
  await router.dispatch(submit);
  assert.deepEqual(api.calls, []);
  assert.match(text(submit.of('editReply')[0]), /The notification is empty/);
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
    assertGolden(import.meta.url, `notify-sent-one.${locale}`, broadcastSentView(ui, 'Hi', 1));
    assertGolden(import.meta.url, `notify-empty.${locale}`, broadcastEmptyView(ui));
  });
}
