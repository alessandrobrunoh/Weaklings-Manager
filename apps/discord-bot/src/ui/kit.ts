import type {
  APIActionRowComponent,
  APIButtonComponent,
  APIComponentInContainer,
  APIComponentInMessageActionRow,
} from 'discord.js';
import type { Locale, Translator } from '../copy/index.js';
import {
  button,
  capOptions,
  channelSelect,
  container,
  gallery,
  linkButton,
  roleSelect,
  userSelect,
  modal,
  row,
  section,
  selectField,
  selectRow,
  separator,
  stringSelect,
  text,
  textField,
  thumbnail,
  type TopLevel,
} from './components.js';
import { bar, mention, num, plain, silver, truncate, ts } from './format.js';
import { message, type Mentions, type UiMessage } from './message.js';
import { HEADER_GLYPH, TONES, type NoticeKind, type Tone } from './tones.js';

type ActionRow = APIActionRowComponent<APIComponentInMessageActionRow>;

export interface CardInput {
  /** Accent colour; `brand` for guild cards. */
  tone?: Tone;
  /** Area of the header line `-# ⚔ {brand} · {area}`; no header line without it. */
  area?: string;
  /** Extra header parts after the area (`Organized event · Scheduled`). */
  headerExtra?: readonly string[];
  /**
   * Header without the brand, `-# ⚔ {area}[ · extra…]`: private replies and follow-ups that
   * belong to something named in the area (`Castle Fight · Signup 1/2`).
   */
  compact?: boolean;
  /** Mentions placed on their own line under the header (the ping of an announcement). */
  ping?: string;
  title?: string;
  /** `###` (default) or `##` for a big figure such as a balance. */
  titleLevel?: 2 | 3;
  body?: string;
  /** Components before the header line: a banner image. */
  lead?: readonly APIComponentInContainer[];
  /** Components after the title block: sections, separators, more text, selects. */
  blocks?: readonly APIComponentInContainer[];
  /** Button or select rows at the bottom of the card. */
  actions?: readonly ActionRow[];
  /** Small grey line at the very end. */
  footer?: string;
  /** Who may be pinged; nothing is by default. */
  mentions?: Mentions;
  /** Without the coloured container (log lines posted to staff channels). */
  bare?: boolean;
}

export interface NoticeInput {
  title: string;
  body?: string;
  footer?: string;
  actions?: readonly ActionRow[];
  /** Prefix the title with the tone's icon (default true). */
  icon?: boolean;
  mentions?: Mentions;
}

export interface ConfirmInput {
  title: string;
  body: string;
  confirmLabel: string;
  confirmId: string;
  cancelId: string;
}

export interface PaginatorInput {
  page: number;
  pages: number;
  /** The custom id that shows `page`, from the module's own component codec. */
  customId: (page: number) => string;
}

export interface KitOptions {
  /** Tenant name for the header line. */
  brand: string;
  /** Copy in the message's language. */
  t: Translator;
  /** Website origin for deep links. */
  frontendUrl: string;
}

/**
 * The message kit, bound to one tenant brand and one language. `ctx.ui` is the kit in the
 * member's language (ephemeral replies); `ctx.uiPublic` the kit in the server's language.
 */
export interface Kit {
  readonly locale: Locale;
  readonly t: Translator;
  readonly brand: string;
  /** `-# ⚔ {brand} · {area}[ · extra…]` */
  header(area: string, ...extra: string[]): string;
  /** `-# ⚔ {area}[ · extra…]`, the header of a card with `compact`. */
  miniHeader(area: string, ...extra: string[]): string;
  card(input: CardInput): UiMessage;
  notice(kind: NoticeKind, input: NoticeInput): UiMessage;
  confirm(input: ConfirmInput): UiMessage;
  paginator(input: PaginatorInput): ActionRow;
  /** Absolute website URL for an app path, e.g. `/warns`. */
  deepLink(path: string): string;
  /** A link button to the website ("Open on the website" by default). */
  openOnSite(path: string, label?: string): APIButtonComponent;
  /** Lines joined by newlines, or `empty` when there are none. */
  list(lines: readonly string[], empty?: string): string;
  ts: typeof ts;
  silver(amount: number): string;
  num(value: number, digits?: number): string;
  bar: typeof bar;
  plain: typeof plain;
  truncate: typeof truncate;
  mention: typeof mention;
  message: typeof message;
  text: typeof text;
  separator: typeof separator;
  row: typeof row;
  button: typeof button;
  linkButton: typeof linkButton;
  /** Text beside a button or thumbnail (a list item with its own action). */
  section: typeof section;
  thumbnail: typeof thumbnail;
  gallery: typeof gallery;
  /** Discord's member picker (participants, targets); no 25-option cap. */
  userSelect: typeof userSelect;
  roleSelect: typeof roleSelect;
  channelSelect: typeof channelSelect;
  /** A string select; throws past 25 options (cut the list with {@link capOptions}). */
  select: typeof stringSelect;
  /** A string select alone in an action row. */
  selectRow: typeof selectRow;
  /** At most 25 items plus how many were left out. */
  capOptions: typeof capOptions;
  modal: typeof modal;
  textField: typeof textField;
  selectField: typeof selectField;
}

function joinUrl(origin: string, path: string): string {
  return `${origin.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

export function createKit(options: KitOptions): Kit {
  const { brand, t, frontendUrl } = options;

  const header = (area: string, ...extra: string[]): string =>
    `-# ${HEADER_GLYPH} ${[brand, area, ...extra].join(' · ')}`;
  const miniHeader = (area: string, ...extra: string[]): string =>
    `-# ${HEADER_GLYPH} ${[area, ...extra].join(' · ')}`;

  const card = (input: CardInput): UiMessage => {
    const head: string[] = [];
    if (input.area) head.push((input.compact ? miniHeader : header)(input.area, ...(input.headerExtra ?? [])));
    if (input.ping) head.push(input.ping);
    if (input.title) head.push(`${input.titleLevel === 2 ? '##' : '###'} ${input.title}`);
    if (input.body) head.push(input.body);

    const inner: APIComponentInContainer[] = [...(input.lead ?? [])];
    if (head.length > 0) inner.push(text(head.join('\n')));
    inner.push(...(input.blocks ?? []));
    inner.push(...(input.actions ?? []));
    if (input.footer) inner.push(text(`-# ${input.footer}`));

    const top: TopLevel[] = input.bare
      ? inner
      : [container(TONES[input.tone ?? 'brand'].color, inner)];
    return message(top, input.mentions);
  };

  const notice = (kind: NoticeKind, input: NoticeInput): UiMessage => {
    const icon = input.icon === false ? '' : TONES[kind].icon;
    return card({
      tone: kind,
      title: icon ? `${icon} ${input.title}` : input.title,
      body: input.body,
      actions: input.actions,
      footer: input.footer,
      mentions: input.mentions,
    });
  };

  const confirm = (input: ConfirmInput): UiMessage =>
    card({
      tone: 'error',
      title: input.title,
      body: input.body,
      footer: t('common.confirm.expires'),
      actions: [
        row(
          button({ label: input.confirmLabel, customId: input.confirmId, tone: 'danger' }),
          button({ label: t('common.confirm.back'), customId: input.cancelId }),
        ),
      ],
    });

  const paginator = (input: PaginatorInput): ActionRow => {
    const pages = Math.max(1, input.pages);
    const page = Math.min(Math.max(1, input.page), pages);
    return row(
      button({ label: '◀', customId: input.customId(page - 1), disabled: page <= 1 }),
      button({
        label: t('common.page.label', { page, pages }),
        customId: input.customId(page),
        disabled: true,
      }),
      button({ label: '▶', customId: input.customId(page + 1), disabled: page >= pages }),
    );
  };

  const deepLink = (path: string): string => joinUrl(frontendUrl, path);

  return {
    locale: t.locale,
    t,
    brand,
    header,
    miniHeader,
    card,
    notice,
    confirm,
    paginator,
    deepLink,
    openOnSite: (path, label) => linkButton(label ?? t('common.actions.openOnSite'), deepLink(path)),
    list: (lines, empty) => (lines.length > 0 ? lines.join('\n') : (empty ?? '')),
    ts,
    silver: (amount) => silver(amount, t.locale),
    num: (value, digits) => num(value, t.locale, digits),
    bar,
    plain,
    truncate,
    mention,
    message,
    text,
    separator,
    row,
    button,
    linkButton,
    section,
    thumbnail,
    gallery,
    userSelect,
    roleSelect,
    channelSelect,
    select: stringSelect,
    selectRow,
    capOptions,
    modal,
    textField,
    selectField,
  };
}
