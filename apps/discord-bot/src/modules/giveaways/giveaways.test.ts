import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import { LOCALES, translator } from '../../copy/index.js';
import { FakeActorApi } from '../../testing/fake-api.js';
import { fakeGuild } from '../../testing/fake-guild.js';
import { fakeButton, fakeCommand, fakeModal, fakeSelect, type FakeRecord } from '../../testing/fake-interaction.js';
import { assertGolden } from '../../testing/golden.js';
import { testRouter } from '../../testing/harness.js';
import { createKit } from '../../ui/kit.js';
import type { GiveawayDetail } from './api.js';
import {
  giveawayCancel,
  giveawayCardMessage,
  giveawayDraw,
  giveawayFix,
  giveawayForm,
  giveawayJoin,
  giveawayLeave,
  giveawayMenu,
  giveawayNew,
  giveawayPage,
  giveawayPick,
  giveawayWinnerMessage,
  parseAmount,
} from './index.js';
import { closedView, createFormView, createdView, invalidView, listView, managerMenuView } from './view.js';
import { parseWhen } from './when.js';

type Fake = Interaction & FakeRecord;

const MEMBER = { id: '222222222222222222', username: 'nuovoao', globalName: 'NuovoAO' };
const OFFICER = { id: '100000000000000001', username: 'officer', globalName: 'Officer' };
const CHANNEL = '500000000000000020';
const CARD = '700000000000000020';
const text = (payload: unknown) => JSON.stringify(payload);

function detail(extra: Partial<GiveawayDetail> = {}): GiveawayDetail {
  return {
    id: 12,
    title: 'Set T8 da ZvZ',
    description: 'Per chi c’era a tutte le ZvZ di novembre.',
    ends_at: '2026-12-06T20:00:00Z',
    status: 'open',
    created_by: 1,
    created_by_username: 'Officer',
    created_at: '2026-11-30T10:00:00Z',
    silver_amount: '2000000',
    regear_request_bonus: 3,
    entry_count: 4,
    discord_channel_id: CHANNEL,
    discord_message_id: CARD,
    prizes: [{ id: 1, openalbion_item_id: 9, openalbion_item_name: 'Elder’s Bag', openalbion_item_tier: 'T8', openalbion_item_quality: 4, quantity: 1 }],
    entries: [],
    ...extra,
  };
}

function server() {
  return fakeGuild({
    channels: [{ id: CHANNEL, type: 'text' }],
    messages: [{ channelId: CHANNEL, id: CARD, payload: { embeds: [{ title: '🎁 Set T8 da ZvZ' }], components: [] } }],
  });
}

function confirmIdOf(interaction: Fake): string {
  const match = text(interaction.of('reply')[0]).match(/v1:fw:confirm:[0-9a-f]{16}/);
  assert.ok(match, 'a confirmation was shown');
  return match[0];
}

// ── Card ────────────────────────────────────────────────────────────────────

test('Join enters the member, refreshes the card in place and tells them privately, from a legacy card too', async () => {
  for (const id of ['giveaway:join:12', giveawayJoin.encode({ id: 12 })]) {
    const api = new FakeActorApi().on('POST', 'api/giveaways/12/enter', detail({ entry_count: 5 }));
    // A plain member: no giveaways.view, so the module is hidden from them, and they may still enter.
    const { router } = testRouter({ api, caps: { permissions: [], hidden: ['giveaways'] }, publicLocale: 'it' });
    const click = fakeButton(id, { user: MEMBER, roles: [] }) as Fake;
    await router.dispatch(click);
    assert.deepEqual(api.writes().map((c) => [c.method, c.path]), [['POST', 'api/giveaways/12/enter']], id);
    assert.equal(click.of('deferUpdate').length, 1, id);
    const card = click.of('editReply')[0] as Record<string, unknown>;
    assert.equal(card.content, null, 'an embed card becomes a V2 card');
    assert.deepEqual(card.embeds, []);
    assert.match(text(card), /\*\*5\*\* partecipanti/, 'the card is in the server language');
    const [privately] = click.of('followUp') as Array<{ flags: number }>;
    assert.ok(privately.flags & (1 << 6), 'the confirmation is private');
    assert.match(text(privately), /You are in/);
  }
});

test('Withdraw leaves the giveaway, from a legacy card too', async () => {
  for (const id of ['giveaway:leave:12', giveawayLeave.encode({ id: 12 })]) {
    const api = new FakeActorApi().on('DELETE', 'api/giveaways/12/enter', detail({ entry_count: 3 }));
    const { router } = testRouter({ api, caps: { permissions: [], hidden: ['giveaways'] } });
    const click = fakeButton(id, { user: MEMBER, roles: [] }) as Fake;
    await router.dispatch(click);
    assert.deepEqual(api.writes().map((c) => c.method), ['DELETE'], id);
    assert.match(text(click.of('followUp')[0]), /You withdrew/, id);
  }
});

test('the ⋯ menu is refused without giveaways.manage, before reading anything', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: ['giveaways.view', 'giveaways.create'] } });
  const click = fakeButton(giveawayMenu.encode({ id: 12 }), { user: MEMBER, roles: [] }) as Fake;
  await router.dispatch(click);
  assert.match(text(click.last()), /🔒[\s\S]*giveaways\.manage/);
  assert.equal(api.calls.length, 0);
});

test('the ⋯ menu offers Draw and Cancel privately to giveaways.manage', async () => {
  const api = new FakeActorApi().on('GET', 'api/giveaways/12', detail());
  const { router } = testRouter({ api, caps: { permissions: ['giveaways.manage'] } });
  const click = fakeButton(giveawayMenu.encode({ id: 12 }), { user: OFFICER }) as Fake;
  await router.dispatch(click);
  assert.deepEqual(click.of('deferReply'), [{ flags: 1 << 6 }]);
  const menu = text(click.of('editReply')[0]);
  assert.ok(menu.includes(giveawayDraw.encode({ id: 12 })) && menu.includes(giveawayCancel.encode({ id: 12 })));
});

test('Draw asks for confirmation, then draws and refreshes the card; the winner is announced by the poller', async () => {
  const guild = server();
  const api = new FakeActorApi()
    .on('GET', 'api/giveaways/12', detail())
    .on('POST', 'api/giveaways/12/draw', detail({ status: 'drawn', winner_discord_id: MEMBER.id, winner_username: 'nuovoao' }));
  const { router } = testRouter({ api, caps: { permissions: ['giveaways.manage'] } });
  const click = Object.assign(fakeButton(giveawayDraw.encode({ id: 12 }), { user: OFFICER }) as Fake, { guild: guild.guild });
  await router.dispatch(click);
  assert.equal(api.writes().length, 0, 'nothing before the confirmation');
  assert.match(text(click.of('reply')[0]), /Draw Set T8 da ZvZ now\?/);

  const confirm = Object.assign(fakeButton(confirmIdOf(click), { user: OFFICER }) as Fake, { guild: guild.guild });
  await router.dispatch(confirm);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/giveaways/12/draw']);
  const [edit] = guild.message(CARD)!.edits as Array<Record<string, unknown>>;
  assert.equal(edit.content, null);
  assert.match(text(edit), /### 🎉 <@222222222222222222> wins/);
  assert.doesNotMatch(text(edit), /giveaway:join/, 'a drawn card has no buttons');
  assert.match(text(confirm.last()), /🎉 <@222222222222222222> wins[\s\S]*announcement goes out/);
  assert.equal(guild.channel(CHANNEL)!.sent.length, 0, 'no winner message from the handler');
});

test('Cancel asks for confirmation first, then cancels and closes the card without buttons', async () => {
  const guild = server();
  const api = new FakeActorApi()
    .on('GET', 'api/giveaways/12', detail())
    .on('POST', 'api/giveaways/12/cancel', detail({ status: 'cancelled' }));
  const { router } = testRouter({ api, caps: { permissions: ['giveaways.manage'] } });
  const first = Object.assign(fakeButton(giveawayCancel.encode({ id: 12 }), { user: OFFICER }) as Fake, { guild: guild.guild });
  await router.dispatch(first);
  assert.equal(api.writes().length, 0);
  assert.match(text(first.of('reply')[0]), /Cancel Set T8 da ZvZ\?/);
  const confirm = Object.assign(fakeButton(confirmIdOf(first), { user: OFFICER }) as Fake, { guild: guild.guild });
  await router.dispatch(confirm);
  assert.deepEqual(api.writes().map((c) => c.path), ['api/giveaways/12/cancel']);
  const card = text(guild.message(CARD)!.edits[0]);
  assert.match(card, /Cancelled/);
  assert.doesNotMatch(card, /"type":2/, 'no buttons left');
});

test('Draw and Cancel are refused without giveaways.manage, before anything is read', async () => {
  for (const id of [giveawayDraw.encode({ id: 12 }), giveawayCancel.encode({ id: 12 })]) {
    const api = new FakeActorApi();
    const { router } = testRouter({ api, caps: { permissions: ['giveaways.view', 'giveaways.create'] } });
    const click = fakeButton(id, { user: MEMBER, roles: [] }) as Fake;
    await router.dispatch(click);
    assert.match(text(click.last()), /🔒[\s\S]*giveaways\.manage/, id);
    assert.equal(api.calls.length, 0, id);
  }
});

// ── The /giveaway panel ─────────────────────────────────────────────────────

function page(items: GiveawayDetail[], extra: Record<string, number> = {}) {
  return { items, total_items: items.length, total_pages: 1, current_page: 1, limit: 5, ...extra };
}

test('/giveaway is refused without giveaways.view, before reading anything', async () => {
  const api = new FakeActorApi();
  const { router } = testRouter({ api, caps: { permissions: ['giveaways.create'] } });
  const command = fakeCommand({ name: 'giveaway' }) as Fake;
  await router.dispatch(command);
  assert.match(text(command.last()), /🔒[\s\S]*giveaways\.view/);
  assert.equal(api.calls.length, 0);
});

test('/giveaway lists the open giveaways with a link to each card; viewers get neither New nor the select', async () => {
  const api = new FakeActorApi().on('GET', 'api/giveaways', page([detail()]));
  const { router } = testRouter({ api, caps: { permissions: ['giveaways.view'] } });
  const command = fakeCommand({ name: 'giveaway' }) as Fake;
  await router.dispatch(command);
  assert.deepEqual(api.calls[0].params, { status: 'open', page: 1, limit: 5 });
  const reply = text(command.of('editReply')[0]);
  assert.match(reply, /1 open giveaway/);
  assert.match(reply, /\*\*Set T8 da ZvZ\*\*/);
  assert.ok(reply.includes(`https://discord.com/channels/300000000000000001/${CHANNEL}/${CARD}`));
  assert.ok(!reply.includes(giveawayNew.encode({})), 'no New without giveaways.create');
  assert.ok(!reply.includes(giveawayPick.encode({})), 'no select without giveaways.manage');
});

test('/giveaway shows New to creators and the manage select to managers, with pages', async () => {
  const api = new FakeActorApi().on('GET', 'api/giveaways', page([detail(), detail({ id: 14, title: 'Mount' })], { total_items: 12, total_pages: 3 }));
  const { router } = testRouter({ api, caps: { permissions: ['giveaways.view', 'giveaways.create', 'giveaways.manage'] } });
  const command = fakeCommand({ name: 'giveaway' }) as Fake;
  await router.dispatch(command);
  const reply = text(command.of('editReply')[0]);
  assert.match(reply, /12 open giveaways/);
  assert.ok(reply.includes(giveawayNew.encode({})));
  assert.ok(reply.includes(giveawayPick.encode({})));
  assert.ok(reply.includes(giveawayPage.encode({ page: 2 })), 'next page');
  assert.match(reply, /"value":"14"/);
});

test('a page button shows that page in place', async () => {
  const api = new FakeActorApi().on('GET', 'api/giveaways', page([detail({ id: 20, title: 'Later' })], { total_items: 6, total_pages: 2, current_page: 2 }));
  const { router } = testRouter({ api, caps: { permissions: ['giveaways.view'] } });
  const click = fakeButton(giveawayPage.encode({ page: 2 })) as Fake;
  await router.dispatch(click);
  assert.deepEqual(api.calls[0].params, { status: 'open', page: 2, limit: 5 });
  assert.equal(click.of('deferUpdate').length, 1);
  assert.match(text(click.last()), /Later/);
});

test('picking a giveaway in the panel opens its manager menu, only for giveaways.manage', async () => {
  {
    const api = new FakeActorApi().on('GET', 'api/giveaways/12', detail());
    const { router } = testRouter({ api, caps: { permissions: ['giveaways.view', 'giveaways.manage'] } });
    const pick = fakeSelect(giveawayPick.encode({}), ['12'], { user: OFFICER }) as Fake;
    await router.dispatch(pick);
    assert.deepEqual(pick.of('deferReply'), [{ flags: 1 << 6 }]);
    const menu = text(pick.of('editReply')[0]);
    assert.ok(menu.includes(giveawayDraw.encode({ id: 12 })) && menu.includes(giveawayCancel.encode({ id: 12 })));
  }
  {
    const api = new FakeActorApi();
    const { router } = testRouter({ api, caps: { permissions: ['giveaways.view'] } });
    const pick = fakeSelect(giveawayPick.encode({}), ['12'], { user: MEMBER, roles: [] }) as Fake;
    await router.dispatch(pick);
    assert.match(text(pick.last()), /🔒[\s\S]*giveaways\.manage/);
    assert.equal(api.calls.length, 0);
  }
});

test('New on the panel opens the form with the server time zone, only for giveaways.create', async () => {
  {
    const { router, api } = testRouter({ caps: { permissions: ['giveaways.view', 'giveaways.create'] }, settings: { discord_event_timezone: 'Europe/London' } });
    const click = fakeButton(giveawayNew.encode({})) as Fake;
    await router.dispatch(click);
    const [modal] = click.of('showModal');
    assert.match(text(modal), /Europe\/London/);
    assert.ok(text(modal).includes(giveawayForm.encode({})));
    assert.equal(api.calls.length, 0);
  }
  {
    const { router } = testRouter({ caps: { permissions: ['giveaways.view'] }, settings: {} });
    const click = fakeButton(giveawayNew.encode({}), { user: MEMBER, roles: [] }) as Fake;
    await router.dispatch(click);
    assert.equal(click.of('showModal').length, 0);
    assert.match(text(click.last()), /🔒[\s\S]*giveaways\.create/);
  }
});

// ── Creating ────────────────────────────────────────────────────────────────

test('the giveaway form creates a silver and regear giveaway', async () => {
  const api = new FakeActorApi().on('POST', 'api/giveaways', (call) => ({ ...detail(), ...(call.body as object), id: 13 }));
  const { router } = testRouter({ api, caps: { permissions: ['giveaways.create'] }, settings: { discord_giveaways_channel_id: CHANNEL } });
  const submit = fakeModal(giveawayForm.encode({}), { title: 'Set T8', ends_at: '3d', silver: '2.000.000', regear: '3', description: '' }) as Fake;
  await router.dispatch(submit);
  const [call] = api.writes();
  const body = call.body as Record<string, unknown>;
  assert.equal(body.title, 'Set T8');
  assert.equal(body.silver_amount, '2000000');
  assert.equal(body.regear_request_bonus, 3);
  assert.equal(body.description, null);
  assert.deepEqual(body.prizes, []);
  const ends = Date.parse(body.ends_at as string);
  assert.ok(Math.abs(ends - (Date.now() + 3 * 86_400_000)) < 60_000);
  assert.match(text(submit.last()), new RegExp(`Giveaway created[\\s\\S]*<#${CHANNEL}>`));
});

test('the giveaway form refuses a giveaway with no prize, an unreadable time or a bad number, without writing', async () => {
  for (const [fields, expected] of [
    [{ title: 'x', ends_at: '3d', silver: '', regear: '' }, /Add a prize/],
    [{ title: 'x', ends_at: 'presto', silver: '5', regear: '' }, /I don’t understand “presto”/],
    [{ title: 'x', ends_at: '3d', silver: 'tanti', regear: '' }, /is not a whole number/],
  ] as const) {
    const api = new FakeActorApi();
    const { router } = testRouter({ api, caps: { permissions: ['giveaways.create'] }, settings: {} });
    const submit = fakeModal(giveawayForm.encode({}), { description: '', ...fields }) as Fake;
    await router.dispatch(submit);
    assert.match(text(submit.last()), expected);
    assert.match(text(submit.last()), /Fix/);
    assert.equal(api.writes().length, 0);
  }
});

test('Fix opens the refused form again with what the member typed', async () => {
  const { router } = testRouter({ caps: { permissions: ['giveaways.create'] }, settings: {} });
  const submit = fakeModal(giveawayForm.encode({}), { title: 'Set T8', ends_at: 'presto', silver: '2m', regear: '', description: 'Per tutti' }) as Fake;
  await router.dispatch(submit);
  const fixId = text(submit.last()).match(/v1:giveaway:fix:[0-9a-f]+/)?.[0];
  assert.ok(fixId, 'a Fix button');
  const fix = fakeButton(fixId) as Fake;
  await router.dispatch(fix);
  const [modal] = fix.of('showModal');
  const form = text(modal);
  assert.match(form, /"value":"Set T8"/);
  assert.match(form, /"value":"presto"/);
  assert.match(form, /"value":"2m"/);
  assert.match(form, /"value":"Per tutti"/);

  // An unknown or expired draft opens an empty form rather than failing.
  const stale = fakeButton(giveawayFix.encode({ token: 'gone' })) as Fake;
  await router.dispatch(stale);
  assert.doesNotMatch(text(stale.of('showModal')[0]), /"value"/);
});

// ── Parsing ─────────────────────────────────────────────────────────────────

test('amounts accept separators and k/m suffixes, and nothing else', () => {
  assert.equal(parseAmount('2.000.000'), 2_000_000);
  assert.equal(parseAmount('2,000,000'), 2_000_000);
  assert.equal(parseAmount('2 000 000'), 2_000_000);
  assert.equal(parseAmount('2m'), 2_000_000);
  assert.equal(parseAmount('500k'), 500_000);
  assert.equal(parseAmount('1.5m'), 1_500_000, 'before a suffix the dot is a decimal point');
  assert.equal(parseAmount('1,5m'), 1_500_000);
  assert.equal(parseAmount('-5'), null);
  assert.equal(parseAmount('tanti'), null);
});

test('draw times read relative, weekday, date, ISO and clock forms in the server zone', () => {
  // Monday 30 November 2026, 10:00 in Rome (09:00 UTC).
  const now = new Date('2026-11-30T09:00:00Z');
  const at = (input: string, zone = 'Europe/Rome') => {
    const result = parseWhen(input, now, zone);
    return 'at' in result ? result.at.toISOString() : result.error;
  };
  assert.equal(at('2d'), '2026-12-02T09:00:00.000Z');
  assert.equal(at('2g 3h'), '2026-12-02T12:00:00.000Z');
  assert.equal(at('3h30m'), '2026-11-30T12:30:00.000Z');
  assert.equal(at('sab 21:00'), '2026-12-05T20:00:00.000Z');
  assert.equal(at('saturday 21.00'), '2026-12-05T20:00:00.000Z');
  assert.equal(at('lun 09:00'), '2026-12-07T08:00:00.000Z', 'today\'s time already passed: next week');
  assert.equal(at('lunedì 11:00'), '2026-11-30T10:00:00.000Z', 'still ahead today');
  assert.equal(at('domani 21:00'), '2026-12-01T20:00:00.000Z', 'domani is tomorrow, not Sunday');
  assert.equal(at('24/12 21:00'), '2026-12-24T20:00:00.000Z');
  assert.equal(at('01/06/2027 21:00'), '2027-06-01T19:00:00.000Z', 'summer time');
  assert.equal(at('2026-12-24T21:00:00Z'), '2026-12-24T21:00:00.000Z');
  assert.equal(at('2026-12-24 21:00'), '2026-12-24T20:00:00.000Z');
  assert.equal(at('21:00'), '2026-11-30T20:00:00.000Z');
  assert.equal(at('08:00'), '2026-12-01T07:00:00.000Z', 'a passed time is tomorrow');
  assert.equal(at('21:00', 'Europe/London'), '2026-11-30T21:00:00.000Z');
  assert.equal(at('20/11/2026 21:00'), 'past');
  assert.equal(at('31/02 21:00'), 'unreadable');
  assert.equal(at('presto'), 'unreadable');
  assert.equal(at('25:00'), 'unreadable');
  assert.equal(at('21:00', 'Mars/Olympus'), 'zone');
});

// ── Goldens ─────────────────────────────────────────────────────────────────

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

for (const locale of LOCALES) {
  test(`golden: giveaway messages (${locale})`, () => {
    const ui = kit(locale);
    const name = (n: string) => `giveaways-${n}.${locale}`;
    const drawn = detail({ status: 'drawn', winner_discord_id: MEMBER.id, winner_username: 'nuovoao' });
    assertGolden(import.meta.url, name('card-announced'), giveawayCardMessage(ui, detail(), '600000000000000009'));
    assertGolden(import.meta.url, name('card-drawn'), giveawayCardMessage(ui, drawn));
    assertGolden(import.meta.url, name('card-cancelled'), giveawayCardMessage(ui, detail({ status: 'cancelled', prizes: [], silver_amount: null, regear_request_bonus: null })));
    assertGolden(import.meta.url, name('card-empty'), giveawayCardMessage(ui, detail({ status: 'expired_empty', entry_count: 0 })));
    assertGolden(import.meta.url, name('winner'), giveawayWinnerMessage(ui, drawn));
    assertGolden(import.meta.url, name('menu'), managerMenuView(ui, detail(), { draw: giveawayDraw.encode({ id: 12 }), cancel: giveawayCancel.encode({ id: 12 }) }));
    assertGolden(import.meta.url, name('drawn'), closedView(ui, drawn));
    const ids = { page: (n: number) => giveawayPage.encode({ page: n }), create: giveawayNew.encode({}), pick: giveawayPick.encode({}) };
    assertGolden(import.meta.url, name('list'), listView(ui, {
      items: [detail(), detail({ id: 14, title: 'Mount', discord_message_id: null, entry_count: 1 })],
      total: 12, page: 1, pages: 3, guildId: '1', canCreate: true, canManage: true, ids,
    }));
    assertGolden(import.meta.url, name('list-empty'), listView(ui, { items: [], total: 0, page: 1, pages: 1, guildId: '1', canCreate: true, canManage: true, ids }));
    assertGolden(import.meta.url, name('form'), createFormView(ui, giveawayForm.encode({}), 'Europe/Rome'));
    assertGolden(import.meta.url, name('created'), createdView(ui, detail(), CHANNEL));
    assertGolden(import.meta.url, name('invalid-when'), invalidView(ui, 'when', 'presto', giveawayFix.encode({ token: '0123456789ab' })));
  });
}
