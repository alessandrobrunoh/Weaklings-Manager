import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { translator } from '../../copy/index.js';
import { fakeCapabilities } from '../../testing/fake-caps.js';
import { fakeCommand, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { createKit } from '../../ui/kit.js';
import { frameworkCommands as allCommands } from '../index.js';
import { helpListing } from './view.js';

type Fake = Interaction & FakeRecord;
const ui = createKit({ brand: 'Iron Wolves', t: translator('en'), frontendUrl: 'https://guild.example' });
/** /help and /warn only, so feature modules added later do not change these counts. */
const frameworkCommands = () => allCommands().filter((c) => c.module === 'dashboard' || c.module === 'warns');

test('/help lists only what the member can use and counts the rest', () => {
  const member = helpListing(frameworkCommands(), fakeCapabilities(), ui);
  assert.deepEqual(member.items.map((i) => i.label), ['/help']);
  // /warn issue, list, revoke, ack and Apps › Warn.
  assert.equal(member.hidden, 5);

  const viewer = helpListing(frameworkCommands(), fakeCapabilities({ permissions: ['warns.view'] }), ui);
  assert.deepEqual(viewer.items.map((i) => i.label), ['/help', '/warn list']);
  assert.equal(viewer.hidden, 4);

  const settings = helpListing(frameworkCommands(), fakeCapabilities({ permissions: ['progression.settings.manage'] }), ui);
  assert.deepEqual(settings.items.map((i) => i.label), ['/help', '/warn ack'], 'any-of rules list for either permission');
});

test('/help leaves out a switched-off module instead of counting it as hidden', () => {
  const listing = helpListing(frameworkCommands(), fakeCapabilities({ disabled: ['warns'] }), ui);
  assert.deepEqual(listing.items.map((i) => i.label), ['/help']);
  assert.equal(listing.hidden, 0);
});

test('/help answers privately with the grouped list, without calling the backend', async () => {
  const { router, api } = testRouter({ caps: { permissions: ['warns.view', 'warns.issue'] } });
  const interaction = fakeCommand({ name: 'help' }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(interaction.of('deferReply'), [{ flags: 1 << 6 }]);
  const text = JSON.stringify(interaction.of('editReply')[0]);
  assert.match(text, /⚔ Iron Wolves · Commands/);
  assert.match(text, /\*\*Moderation\*\*/);
  assert.match(text, /`\/warn issue`/);
  assert.match(text, /v1:help:detail/);
  assert.equal(api.calls.length, 0);
});

test('the details select describes the command in the member\'s language', async () => {
  const { router } = testRouter({ caps: { permissions: ['warns.view'] } });
  const interaction = fakeSelect('v1:help:detail', ['warn'], { locale: 'it' }) as Fake;
  await router.dispatch(interaction);
  const text = JSON.stringify(interaction.of('editReply')[0]);
  assert.match(text, /`\/warn list` · Mostra i warn di un membro/);
  assert.doesNotMatch(text, /warn issue/);
});
