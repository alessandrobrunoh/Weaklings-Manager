import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { translator } from '../../copy/index.js';
import {
  defineCommand,
  defineUserMenu,
  describe,
  member,
  memberCapabilities,
  perm,
  type CommandCapability,
  type MemberCapabilities,
} from '../../framework/index.js';
import { fakeCapabilitiesDoc } from '../../testing/fake-caps.js';
import { fakeCommand, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { testRouter } from '../../testing/harness.js';
import { createKit } from '../../ui/kit.js';
import { helpDetailView, helpListing, helpOverview } from './view.js';

type Fake = Interaction & FakeRecord;
const ui = createKit({ brand: 'Iron Wolves', t: translator('en'), frontendUrl: 'https://guild.example' });
const it = createKit({ brand: 'Iron Wolves', t: translator('it'), frontendUrl: 'https://guild.example' });

// Commands of their own, so these tests do not move when another module changes its shape.
const run = async () => undefined;
const helpDef = defineCommand({ name: 'help', module: 'dashboard', description: 'help.command.description', access: member(), run });
/** A plain panel with options; the catalogue may still list it with subcommands. */
const auditDef = defineCommand({
  name: 'audit',
  module: 'audit',
  description: 'audit.command.description',
  access: perm('audit.view'),
  options: (b) =>
    b
      .addUserOption((o) => describe(o.setName('user'), 'help.menuUser'))
      .addStringOption((o) => describe(o.setName('text'), 'audit.search.label')),
  run,
});
/** A command that keeps subcommands. */
const notifyDef = defineCommand({
  name: 'notify',
  module: 'notifications',
  description: 'notifications.command.description',
  subcommands: {
    read: { description: 'help.intro', access: member(), run },
    send: { description: 'notifications.command.description', access: perm('notifications.broadcast'), run },
  },
});
const flagMenu = defineUserMenu({ name: 'Flag', nameKey: 'help.area', module: 'notifications', access: perm('notifications.broadcast'), run });
const COMMANDS = [helpDef, auditDef, notifyDef, flagMenu];

type Rule = { rule: 'member' } | { rule: 'permission'; any: string[] };

/** A capabilities document shaped like the backend's, for the commands above. */
function caps(permissions: string[], options: { auditSubs?: boolean; disabled?: string[] } = {}): MemberCapabilities {
  const has = (r: Rule) => r.rule === 'member' || r.any.some((p) => permissions.includes(p));
  const disabled = new Set(options.disabled ?? []);
  const shape = (r: Rule) => ({ rule: r.rule, required_permissions: r.rule === 'member' ? [] : r.any, owner_permissions: [] });
  const entry = (name: string, kind: string, module: string, rule: Rule, subs: Array<[string, Rule]> = []): CommandCapability => {
    const enabled = !disabled.has(module);
    const subcommands = subs.map(([sub, r]) => ({ name: sub, module, enabled, accessible: enabled && has(r), ...shape(r) }));
    return {
      name,
      kind,
      module,
      enabled,
      accessible: subcommands.length > 0 ? subcommands.some((s) => s.accessible) : enabled && has(rule),
      required_permission: null,
      subcommands,
      ...shape(rule),
    };
  };
  const doc = fakeCapabilitiesDoc({ permissions });
  doc.commands = [
    entry('help', 'slash', 'dashboard', { rule: 'member' }),
    options.auditSubs
      ? entry('audit', 'slash', 'audit', { rule: 'member' }, [['recent', { rule: 'permission', any: ['audit.view'] }]])
      : entry('audit', 'slash', 'audit', { rule: 'permission', any: ['audit.view'] }),
    entry('notify', 'slash', 'notifications', { rule: 'member' }, [
      ['read', { rule: 'member' }],
      ['send', { rule: 'permission', any: ['notifications.broadcast'] }],
    ]),
    entry('Flag', 'user', 'notifications', { rule: 'permission', any: ['notifications.broadcast'] }),
  ];
  return memberCapabilities(doc);
}

const labels = (listing: ReturnType<typeof helpListing>) => listing.commands.map((c) => [c.label, c.entries.map((e) => e.path)]);

test('/help keeps one row per command the member can use and counts the rest', () => {
  const plain = helpListing(COMMANDS, caps([]), ui);
  assert.deepEqual(labels(plain), [['/help', ['']], ['/notify', ['read']]]);
  assert.deepEqual(plain.menus, []);
  assert.equal(plain.hidden, 2, '/audit and Apps › Flag');

  const officer = helpListing(COMMANDS, caps(['audit.view', 'notifications.broadcast']), ui);
  // In the backend's module order (notifications before audit), not the order of the list.
  assert.deepEqual(labels(officer), [['/help', ['']], ['/notify', ['read', 'send']], ['/audit', ['']]]);
  assert.deepEqual(officer.menus.map((m) => m.label), ['Apps › Commands']);
  assert.equal(officer.hidden, 0);
  assert.deepEqual(officer.commands.map((c) => c.officer), [false, false, true]);
});

test('/help reads a plain command the catalogue still lists with subcommands from those subcommands', () => {
  assert.deepEqual(labels(helpListing(COMMANDS, caps([], { auditSubs: true }), ui)), [['/help', ['']], ['/notify', ['read']]]);
  const viewer = helpListing(COMMANDS, caps(['audit.view'], { auditSubs: true }), ui);
  const audit = viewer.commands.find((c) => c.name === 'audit');
  assert.deepEqual(audit?.entries.map((e) => e.path), ['']);
  assert.equal(audit?.officer, true, 'every accessible subcommand needs a permission');
});

test('/help leaves out a switched-off module instead of counting it as hidden', () => {
  const listing = helpListing(COMMANDS, caps([], { disabled: ['notifications', 'audit'] }), ui);
  assert.deepEqual(labels(listing), [['/help', ['']]]);
  assert.equal(listing.hidden, 0);
});

test('the overview is one line per panel for a member, two groups when permissions are involved', () => {
  const member = JSON.stringify(helpOverview(ui, { listing: helpListing(COMMANDS, caps([]), ui), roleName: null, detailId: 'v1:help:detail' }));
  assert.match(member, /## 📖 What you can do here\\n-# Only the commands you can use/);
  assert.match(member, /📖 `\/help` · Show the commands you can use in this server\\n📢 `\/notify` · Send a notification/);
  assert.match(member, /2 commands are hidden/);

  const officer = JSON.stringify(
    helpOverview(ui, { listing: helpListing(COMMANDS, caps(['audit.view']), ui), roleName: 'Officer', detailId: 'v1:help:detail' }),
  );
  assert.match(officer, /-# Commands your \*\*Officer\*\* role can use/);
  assert.match(officer, /\*\*Members\*\*\\n📖 `\/help` · 📢 `\/notify`/);
  assert.match(officer, /\*\*Officer\*\*\\n📜 `\/audit`/);
  assert.match(officer, /"value":"audit"/);
});

test('a context-menu entry without a slash command of its module gets its own row', () => {
  const listing = helpListing([helpDef, flagMenu], caps(['notifications.broadcast']), ui);
  const text = JSON.stringify(helpOverview(ui, { listing, roleName: null, detailId: 'v1:help:detail' }));
  assert.match(text, /🖱️ \*\*Apps › Commands\*\*/);
});

test('the details describe a plain panel from its options, in the member\'s language', () => {
  const listing = helpListing(COMMANDS, caps(['audit.view']), it);
  const text = JSON.stringify(helpDetailView(it, 'audit', listing));
  assert.match(text, /## 📜 \/audit/);
  assert.match(text, /### `\/audit user: text:` · `\/audit`/);
  assert.match(text, /📋 Le ultime azioni salvate nel registro/);
  assert.match(text, /👤 \*\*user:\*\* dal menu App su un membro/);
  assert.match(text, /🔹 \*\*text:\*\* Testo nell'azione/);
  assert.match(text, /Vedi solo le parti che puoi usare/);
});

test('the details list only the subcommands the member can use, and the menus of the module', () => {
  const member = JSON.stringify(helpDetailView(ui, 'notify', helpListing(COMMANDS, caps([]), ui)));
  assert.match(member, /`\/notify read` · Only the commands you can use/);
  assert.doesNotMatch(member, /notify send/);
  assert.doesNotMatch(member, /Apps ›/);

  const officer = JSON.stringify(helpDetailView(ui, 'notify', helpListing(COMMANDS, caps(['notifications.broadcast']), ui)));
  assert.match(officer, /`\/notify send`/);
  assert.match(officer, /🖱️ \*\*Apps › Commands\*\* · from the Apps menu on a member/);
});

test('the details of a command the member cannot use say there is nothing', () => {
  const text = JSON.stringify(helpDetailView(ui, 'audit', helpListing(COMMANDS, caps([]), ui)));
  assert.match(text, /No command is available to you here yet/);
});

test('/help answers privately with the registered panels, without calling the backend', async () => {
  const { router, api } = testRouter({ caps: { permissions: ['audit.view'] } });
  const interaction = fakeCommand({ name: 'help' }) as Fake;
  await router.dispatch(interaction);
  assert.deepEqual(interaction.of('deferReply'), [{ flags: 1 << 6 }]);
  const text = JSON.stringify(interaction.of('editReply')[0]);
  assert.match(text, /⚔ Iron Wolves · Commands/);
  assert.match(text, /📜 `\/audit`/);
  assert.match(text, /v1:help:detail/);
  assert.equal(api.calls.length, 0);

  const plain = fakeCommand({ name: 'help' }) as Fake;
  await testRouter().router.dispatch(plain);
  assert.doesNotMatch(JSON.stringify(plain.of('editReply')[0]), /`\/audit`/);
});

test('the details select answers with the chosen command', async () => {
  const { router } = testRouter({ caps: { permissions: ['audit.view'] } });
  const interaction = fakeSelect('v1:help:detail', ['audit'], { locale: 'it' }) as Fake;
  await router.dispatch(interaction);
  const text = JSON.stringify(interaction.of('editReply')[0]);
  assert.match(text, /## 📜 \/audit/);
  assert.match(text, /Le ultime azioni salvate nel registro/);
});
