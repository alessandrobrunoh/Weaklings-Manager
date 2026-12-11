import { randomBytes } from 'node:crypto';
import {
  defineCommand,
  defineComponent,
  defineModule,
  int,
  member,
  perm,
  str,
  type BaseCtx,
  type ComponentCtx,
} from '../../framework/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import { closeGiveaway, createGiveaway, giveaway, openGiveaways, setEntered, type Giveaway } from './api.js';
import {
  FORM_FIELDS,
  cancelConfirmCopy,
  closedView,
  createFormView,
  createdView,
  drawConfirmCopy,
  giveawayCardView,
  giveawayWinnerView,
  invalidView,
  joinedView,
  listView,
  managerMenuView,
  type FormValues,
} from './view.js';
import { DEFAULT_ZONE, parseWhen } from './when.js';

const VIEW = perm('giveaways.view');
const CREATE = perm('giveaways.create');
/** Drawing and cancelling; the backend checks the same permission. */
const MANAGE = perm('giveaways.manage');

/** The legacy id `giveaway:{action}:{id}` as params. */
function legacyId(action: string): (customId: string) => { id: number } | undefined {
  const pattern = new RegExp(`^giveaway:${action}:(\\d{1,15})$`);
  return (customId) => {
    const id = Number(pattern.exec(customId)?.[1] ?? 0);
    return id > 0 ? { id } : undefined;
  };
}

/**
 * An edit that also turns a card posted before Components V2 (an embed) into the new one:
 * Discord refuses the V2 flag while the old content or embeds stay.
 */
function inPlace(message: UiMessage): UiMessage {
  return { ...message, content: null, embeds: [] } as UiMessage;
}

// ── The card ────────────────────────────────────────────────────────────────

async function enter(ctx: ComponentCtx, id: number, entered: boolean): Promise<UiMessage> {
  const updated = await setEntered(ctx.api, id, entered);
  await ctx.followUp(joinedView(ctx.ui, updated, entered));
  // The click came from the public card: refresh it for everyone, in the server language.
  return inPlace(giveawayCardMessage(ctx.uiPublic, updated));
}

/** "Join" on the card (legacy `giveaway:join:{id}`). */
export const giveawayJoin = defineComponent({
  id: 'giveaway:join',
  module: 'giveaways',
  kind: 'button',
  params: { id: int() },
  access: member(),
  ackMode: 'update',
  // Any member may enter; `giveaways.view` (listing them) is an officer permission.
  withoutModuleView: true,
  legacy: legacyId('join'),
  run: async (ctx, { id }) => enter(ctx, id, true),
});

/** "Withdraw" on the card (legacy `giveaway:leave:{id}`). */
export const giveawayLeave = defineComponent({
  id: 'giveaway:leave',
  module: 'giveaways',
  kind: 'button',
  params: { id: int() },
  access: member(),
  ackMode: 'update',
  withoutModuleView: true,
  legacy: legacyId('leave'),
  run: async (ctx, { id }) => enter(ctx, id, false),
});

/** Edits the posted card after a draw or a cancel. Best effort: the poller edits it too. */
async function refreshCard(ctx: BaseCtx, updated: Giveaway): Promise<void> {
  const guild = ctx.guild;
  const channelId = updated.discord_channel_id;
  const messageId = updated.discord_message_id;
  if (!guild || !channelId || !messageId) return;
  const channel = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId).catch(() => null));
  if (!channel || !channel.isTextBased() || !('messages' in channel)) return;
  const message = await channel.messages.fetch(messageId).catch(() => null);
  await message?.edit(inPlace(giveawayCardMessage(ctx.uiPublic, updated))).catch(() => undefined);
}

/**
 * Draws or cancels, then refreshes the card. The winner announcement stays with the poller, so it
 * goes out once whether the draw came from Discord, the website or the deadline.
 */
async function close(ctx: BaseCtx, id: number, action: 'draw' | 'cancel'): Promise<UiMessage> {
  const updated = await closeGiveaway(ctx.api, id, action);
  await refreshCard(ctx, updated);
  return closedView(ctx.ui, updated);
}

const titleOf = async (ctx: BaseCtx, id: number) => ctx.ui.plain((await giveaway(ctx.api, id)).title, 120);

export const giveawayDraw = defineComponent({
  id: 'giveaway:draw',
  module: 'giveaways',
  kind: 'button',
  params: { id: int() },
  access: MANAGE,
  ackMode: 'update',
  confirm: { render: async (ctx, { id }) => drawConfirmCopy(ctx.t, await titleOf(ctx, id)) },
  run: async (ctx, { id }) => close(ctx, id, 'draw'),
});

export const giveawayCancel = defineComponent({
  id: 'giveaway:cancel',
  module: 'giveaways',
  kind: 'button',
  params: { id: int() },
  access: MANAGE,
  ackMode: 'update',
  confirm: { render: async (ctx, { id }) => cancelConfirmCopy(ctx.t, await titleOf(ctx, id)) },
  run: async (ctx, { id }) => close(ctx, id, 'cancel'),
});

async function menuFor(ctx: BaseCtx, id: number): Promise<UiMessage> {
  return managerMenuView(ctx.ui, await giveaway(ctx.api, id), {
    draw: giveawayDraw.encode({ id }),
    cancel: giveawayCancel.encode({ id }),
  });
}

/** "⋯" on the card: the private manager menu. */
export const giveawayMenu = defineComponent({
  id: 'giveaway:menu',
  module: 'giveaways',
  kind: 'button',
  params: { id: int() },
  access: MANAGE,
  ackMode: 'reply',
  run: async (ctx, { id }) => menuFor(ctx, id),
});

// ── Creating ────────────────────────────────────────────────────────────────

async function zoneAndChannel(ctx: BaseCtx): Promise<{ zone: string; channelId: string | null }> {
  const settings = await ctx.settings.read().catch(() => null);
  return {
    zone: settings?.discord_event_timezone?.trim() || DEFAULT_ZONE,
    channelId: settings?.discord_giveaways_channel_id ?? null,
  };
}

/**
 * `2.000.000`, `2,000,000`, `2 000 000`, `2m`, `1,5m`, `500k`; `null` when not a whole amount.
 * Before `k` or `m` a dot or comma is a decimal point, so `1.5m` is 1,500,000, not 15,000,000.
 */
export function parseAmount(raw: string): number | null {
  const value = raw.trim().toLowerCase();
  const scaled = /^(\d{1,9}(?:[.,]\d{1,6})?) ?([km])$/.exec(value);
  if (scaled) {
    const amount = Math.round(Number(scaled[1].replace(',', '.')) * (scaled[2] === 'm' ? 1_000_000 : 1_000));
    return Number.isSafeInteger(amount) ? amount : null;
  }
  const compact = value.replace(/[\s.,'’_]/g, '');
  return /^\d{1,15}$/.test(compact) && Number.isSafeInteger(Number(compact)) ? Number(compact) : null;
}

/**
 * What a member typed in a form the bot refused, so "Fix" can open it again filled in. Kept in
 * memory for a quarter of an hour: after a restart "Fix" opens an empty form.
 */
const DRAFT_TTL_MS = 15 * 60_000;
const drafts = new Map<string, { values: FormValues; expires: number }>();

function saveDraft(values: FormValues): string {
  const now = Date.now();
  for (const [key, draft] of drafts) if (draft.expires <= now) drafts.delete(key);
  const token = randomBytes(6).toString('hex');
  drafts.set(token, { values, expires: now + DRAFT_TTL_MS });
  return token;
}

function draft(token: string): FormValues {
  const found = drafts.get(token);
  return found && found.expires > Date.now() ? found.values : {};
}

async function showCreateForm(ctx: BaseCtx & { showModal: ComponentCtx['showModal'] }, values: FormValues = {}): Promise<void> {
  const { zone } = await zoneAndChannel(ctx);
  await ctx.showModal(createFormView(ctx.ui, giveawayForm.encode({}), zone, values));
}

export const giveawayForm = defineComponent({
  id: 'giveaway:form',
  module: 'giveaways',
  kind: 'modal',
  params: {},
  access: CREATE,
  ackMode: 'reply',
  run: async (ctx): Promise<UiMessage> => {
    const field = (id: string) => {
      try {
        return ctx.fields?.getTextInputValue(id).trim() ?? '';
      } catch {
        return '';
      }
    };
    const values: FormValues = Object.fromEntries(Object.values(FORM_FIELDS).map((id) => [id, field(id)]));
    const refuse = (reason: Parameters<typeof invalidView>[1], value = '') =>
      invalidView(ctx.ui, reason, value, reason === 'zone' ? null : giveawayFix.encode({ token: saveDraft(values) }));

    const { zone, channelId } = await zoneAndChannel(ctx);
    const whenText = field(FORM_FIELDS.when);
    const when = parseWhen(whenText, new Date(), zone);
    if ('error' in when) return refuse(when.error === 'unreadable' ? 'when' : when.error, whenText);

    const silverText = field(FORM_FIELDS.silver);
    const silver = silverText ? parseAmount(silverText) : 0;
    if (silver === null) return refuse('number', silverText);
    const regearText = field(FORM_FIELDS.regear);
    const regear = regearText ? parseAmount(regearText) : 0;
    if (regear === null || regear > 1000) return refuse('number', regearText);
    if (silver === 0 && regear === 0) return refuse('prize');

    const created = await createGiveaway(ctx.api, {
      title: field(FORM_FIELDS.prize),
      description: field(FORM_FIELDS.description) || null,
      ends_at: when.at.toISOString(),
      silver_amount: silver > 0 ? String(silver) : null,
      regear_request_bonus: regear > 0 ? regear : null,
      prizes: [],
    });
    return createdView(ctx.ui, created, channelId);
  },
});

/** "Fix" under a refused form: the form again, with what the member typed. */
export const giveawayFix = defineComponent({
  id: 'giveaway:fix',
  module: 'giveaways',
  kind: 'button',
  params: { token: str() },
  access: CREATE,
  ackMode: 'modal',
  run: async (ctx, { token }) => showCreateForm(ctx, draft(token)),
});

/** "New giveaway" on the panel: the creation form. */
export const giveawayNew = defineComponent({
  id: 'giveaway:new',
  module: 'giveaways',
  kind: 'button',
  params: {},
  access: CREATE,
  ackMode: 'modal',
  run: async (ctx) => showCreateForm(ctx),
});

// ── /giveaway ───────────────────────────────────────────────────────────────

/** One page of the panel; what the member may do decides New and the manage select. */
async function panel(ctx: BaseCtx, page: number): Promise<UiMessage> {
  const list = await openGiveaways(ctx.api, page);
  return listView(ctx.ui, {
    ...list,
    guildId: ctx.guildId,
    canCreate: await ctx.can(CREATE),
    canManage: await ctx.can(MANAGE),
    ids: {
      page: (n) => giveawayPage.encode({ page: n }),
      create: giveawayNew.encode({}),
      pick: giveawayPick.encode({}),
    },
  });
}

/** ◀ / ▶ on the panel. */
export const giveawayPage = defineComponent({
  id: 'giveaway:page',
  module: 'giveaways',
  kind: 'button',
  params: { page: int() },
  access: VIEW,
  ackMode: 'update',
  run: async (ctx, { page }): Promise<UiMessage> => panel(ctx, Math.max(1, page)),
});

/** "Manage a giveaway…" on the panel: the same private menu as ⋯ on the card. */
export const giveawayPick = defineComponent({
  id: 'giveaway:pick',
  module: 'giveaways',
  kind: 'select',
  params: {},
  access: MANAGE,
  ackMode: 'reply',
  run: async (ctx): Promise<UiMessage> => menuFor(ctx, Number(ctx.values[0])),
});

export const giveawayCommand = defineCommand({
  name: 'giveaway',
  module: 'giveaways',
  description: 'giveaways.command.description',
  access: VIEW,
  run: async (ctx) => panel(ctx, 1),
});

// ── Public messages (also posted by the poller) ─────────────────────────────

/** The giveaway card; `pingRoleId` only on the first announcement. */
export function giveawayCardMessage(ui: Kit, item: Giveaway, pingRoleId: string | null = null): UiMessage {
  return giveawayCardView(
    ui,
    item,
    {
      join: giveawayJoin.encode({ id: item.id }),
      leave: giveawayLeave.encode({ id: item.id }),
      menu: giveawayMenu.encode({ id: item.id }),
    },
    pingRoleId,
  );
}

/** The winner announcement under the card. */
export function giveawayWinnerMessage(ui: Kit, item: Giveaway): UiMessage {
  return giveawayWinnerView(ui, item);
}

export const giveawaysModule = defineModule({
  key: 'giveaways',
  commands: [giveawayCommand],
  components: [
    giveawayJoin,
    giveawayLeave,
    giveawayMenu,
    giveawayDraw,
    giveawayCancel,
    giveawayForm,
    giveawayFix,
    giveawayNew,
    giveawayPage,
    giveawayPick,
  ],
});
