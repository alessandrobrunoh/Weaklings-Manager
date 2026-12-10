import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { isFlash, startTime, type EventView } from './api.js';
import type { PostContext } from './posts.js';

/**
 * The banner on top of an event announcement: a 1200×375 PNG drawn from an SVG.
 *
 * Left, on a dark ground tinted with the guild's primary colour: the guild and event type as a
 * small kicker, the event name big, an accent rule and the start date in the server's time zone.
 * Right, behind two diagonal cuts: a panel in the guild's brand gradient holding the Discord
 * server icon (its initial only when the server has no icon).
 *
 * A call to arms keeps the guild's colours and adds gold: a double gold frame with corner
 * ornaments, a "CALL TO ARMS" ribbon, a gold ring around the icon and gold accents.
 *
 * `bannerSvg` is pure, so it is tested as a string; `renderBanner` turns it into PNG bytes.
 */

export const BANNER_WIDTH = 1200;
export const BANNER_HEIGHT = 375;

/** The three brand colours as `#rrggbb`, defaults already applied. */
export interface BannerPalette {
  primary: string;
  secondary: string;
  tertiary: string;
}

/** The brand colours as the backend sends them: `null` for "product default". */
export interface BrandColorsInput {
  primary?: string | null;
  secondary?: string | null;
  tertiary?: string | null;
}

/** The website's defaults when a guild picked no colour (`frontend/src/styles.css`). */
export const DEFAULT_PALETTE: BannerPalette = { primary: '#5865f2', secondary: '#8b31a0', tertiary: '#eb459e' };

/** What the banner shows. The logo is passed apart: without it the panel shows the initial. */
export interface BannerInput {
  /** Small italic line above the name: `IRON WOLVES · ORGANIZED EVENT`, or the guild alone for a CTA. */
  kicker: string;
  /** The big line: the event type before ` - ` in the title, else the whole title. */
  headline: string;
  /** `MAR 8 DIC · 21:00`, already in the server's time zone and language. */
  date: string;
  /** Call to arms: gold frame, ribbon and accents. */
  cta: boolean;
  /** The ribbon text of a call to arms (`CALL TO ARMS`). */
  ribbon: string;
  /** The letter drawn when the server has no icon. */
  monogram: string;
  palette: BannerPalette;
}

/** A guild icon embedded in the SVG. */
export interface BannerLogo {
  data: Buffer;
  mime: string;
}

const WHITE = '#f7f5f0';
const GOLD_LIGHT = '#fbe7a1';
const GOLD = '#d4af37';
const GOLD_DARK = '#8a6a12';

/** Bold sans everywhere: DejaVu ships in the Docker image, the rest cover local runs. */
const FONT = "'DejaVu Sans', 'Helvetica Neue', Helvetica, Arial, sans-serif";

/** Width the headline may use before the first diagonal cut, with padding. */
const HEADLINE_WIDTH = 700;
const HEADLINE_MAX_SIZE = 104;
const HEADLINE_MIN_SIZE = 46;
/** A one-line headline smaller than this wraps into two lines instead. */
const TWO_LINE_BELOW = 66;
const TWO_LINE_MAX_SIZE = 64;
/** Average advance of a bold capital, as a share of the font size. */
const CAP_ADVANCE = 0.72;

/** Separators that split `Small Scale - Shitfight` into a type and a name. */
const TITLE_SEPARATOR = /\s+[-–—|:]\s+/;

// ── Colour ──────────────────────────────────────────────────────────────────

type Rgb = [number, number, number];

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** `#abc` / `#aabbcc` / `aabbcc` → lowercase `#aabbcc`, or `null` when it is not a colour. */
export function normalizeHex(value: string | null | undefined): string | null {
  const match = HEX.exec(value?.trim() ?? '');
  if (!match) return null;
  const digits = match[1].length === 3 ? [...match[1]].map((c) => c + c).join('') : match[1];
  return `#${digits.toLowerCase()}`;
}

function rgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('')}`;
}

/** `a` moved towards `b` by `amount` (0 = a, 1 = b). */
export function mix(a: string, b: string, amount: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return toHex([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * amount) as Rgb);
}

/** WCAG relative luminance. */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two colours (1 to 21). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** `color` lightened towards white just enough to reach `ratio` against `ground`. */
export function readableOn(color: string, ground: string, ratio = 4.5): string {
  for (let step = 0; step <= 20; step++) {
    const candidate = mix(color, '#ffffff', step / 20);
    if (contrast(candidate, ground) >= ratio) return candidate;
  }
  return '#ffffff';
}

/** The guild's colours with the website defaults for the ones it did not pick. */
export function resolvePalette(colors: BrandColorsInput | null | undefined): BannerPalette {
  return {
    primary: normalizeHex(colors?.primary) ?? DEFAULT_PALETTE.primary,
    secondary: normalizeHex(colors?.secondary) ?? DEFAULT_PALETTE.secondary,
    tertiary: normalizeHex(colors?.tertiary) ?? DEFAULT_PALETTE.tertiary,
  };
}

/** The colours the SVG draws with, derived from the palette with readable text on the ground. */
export function bannerColors(input: Pick<BannerInput, 'palette' | 'cta'>) {
  const { primary, secondary, tertiary } = input.palette;
  // A dark ground tinted with the primary, never lighter than a near-black.
  const ground = mix('#0b0b0e', primary, 0.12);
  const groundEdge = mix('#050507', primary, 0.04);
  const accent = readableOn(primary, ground, 3);
  return {
    ground,
    groundEdge,
    /** Stripe and rule: the primary, lifted when it would vanish on the ground. */
    accent,
    /** Kicker text: readable on the ground (4.5:1); gold for a call to arms. */
    kicker: input.cta ? GOLD_LIGHT : readableOn(primary, ground, 4.5),
    /** Rule under the name: gold for a call to arms. */
    rule: input.cta ? GOLD : accent,
    text: WHITE,
    panel: [primary, secondary, tertiary] as const,
    /** The monogram on the dark disc: the primary made readable on it. */
    monogram: readableOn(primary, '#0b0b0e', 4.5),
  };
}

// ── Text ────────────────────────────────────────────────────────────────────

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Drops emoji and control characters the banner fonts cannot draw. */
function drawable(text: string): string {
  return text
    .replace(/\p{Extended_Pictographic}|\p{Cc}|️|‍/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The type of event the title names (`Small Scale - Shitfight` → `Small Scale`), else the title. */
export function bannerHeadline(title: string): string {
  const clean = drawable(title);
  const [head] = clean.split(TITLE_SEPARATOR);
  return (head || clean).trim();
}

/** `MAR 8 DIC · 21:00` (`TUE 8 DEC · 21:00`) in `timeZone`. */
export function bannerDate(date: Date, timeZone: string, locale: 'en' | 'it'): string {
  const parts = new Intl.DateTimeFormat(locale === 'it' ? 'it-IT' : 'en-GB', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    (parts.find((part) => part.type === type)?.value ?? '').replace(/\./g, '');
  return `${get('weekday')} ${get('day')} ${get('month')} · ${get('hour')}:${get('minute')}`.toUpperCase();
}

const sizeFor = (text: string): number => Math.floor(HEADLINE_WIDTH / (Math.max(1, Array.from(text).length) * CAP_ADVANCE));

/** `text` cut with an ellipsis to what fits at `size`. */
function cutTo(text: string, size: number): string {
  const max = Math.floor(HEADLINE_WIDTH / (size * CAP_ADVANCE));
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

/** The two halves of `text` split at the space closest to its middle, or `null` without spaces. */
function balancedSplit(text: string): [string, string] | null {
  const words = text.split(' ');
  if (words.length < 2) return null;
  let best: [string, string] | null = null;
  for (let i = 1; i < words.length; i++) {
    const pair: [string, string] = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    if (!best || Math.max(pair[0].length, pair[1].length) < Math.max(best[0].length, best[1].length)) best = pair;
  }
  return best;
}

/**
 * The headline as one or two lines and the size that fits the left side. A short name stays on
 * one big line; a long one wraps into two; what still does not fit is cut with an ellipsis.
 */
export function fitHeadline(headline: string): { lines: string[]; size: number } {
  const upper = headline.toUpperCase();
  const single = sizeFor(upper);
  if (single >= TWO_LINE_BELOW) return { lines: [upper], size: Math.min(HEADLINE_MAX_SIZE, single) };
  const halves = balancedSplit(upper);
  if (halves) {
    const size = Math.min(TWO_LINE_MAX_SIZE, Math.max(HEADLINE_MIN_SIZE, Math.min(sizeFor(halves[0]), sizeFor(halves[1]))));
    return { lines: halves.map((half) => cutTo(half, size)), size };
  }
  const size = Math.max(HEADLINE_MIN_SIZE, single);
  return { lines: [cutTo(upper, size)], size };
}

// ── Input ───────────────────────────────────────────────────────────────────

/**
 * What the announcement banner of `event` shows, in the guild's colours; `null` for flash
 * masses, which have no banner.
 */
export function bannerInput(ctx: PostContext, event: EventView, colors?: BrandColorsInput | null): BannerInput | null {
  if (isFlash(event)) return null;
  const { kit } = ctx;
  const brand = drawable(kit.brand);
  const area = event.call_to_arms ? '' : kit.t('events.area.organized');
  return {
    kicker: drawable([brand, area].filter(Boolean).join(' · ')).toUpperCase(),
    headline: bannerHeadline(event.title) || drawable(kit.t('events.area.organized')),
    date: bannerDate(startTime(event), ctx.timezone, kit.locale),
    cta: event.call_to_arms,
    ribbon: drawable(kit.t('events.area.cta')).toUpperCase(),
    monogram: (Array.from(brand)[0] ?? '?').toUpperCase(),
    palette: resolvePalette(colors),
  };
}

/**
 * A short fingerprint of what the banner draws, used in the attachment name: an edit keeps the
 * attachment while the fingerprint is the same and uploads a new one when it changes. `logoKey`
 * names the server icon (guild id and icon hash), so a new icon draws a new banner.
 */
export function bannerKey(input: BannerInput, logoKey: string | null): string {
  return createHash('sha1')
    .update(JSON.stringify([input, logoKey ?? '']))
    .digest('hex')
    .slice(0, 10);
}

/** The attachment name the announcement's gallery points at. */
export function bannerFileName(eventId: number, key: string): string {
  return `event-${eventId}-${key}.png`;
}

// ── Drawing ─────────────────────────────────────────────────────────────────

const H = BANNER_HEIGHT;
const W = BANNER_WIDTH;
/** Centre of the icon disc in the right panel. */
const CX = 1066;
const CY = H / 2;

/** The four gold corner ornaments of a call to arms: an L bracket with a diamond at its corner. */
function cornerOrnaments(): string {
  const inset = 20;
  const arm = 46;
  const corners: Array<[number, number, number, number]> = [
    [inset, inset, 1, 1],
    [W - inset, inset, -1, 1],
    [inset, H - inset, 1, -1],
    [W - inset, H - inset, -1, -1],
  ];
  const diamond = (x: number, y: number, d: number) =>
    `<polygon points="${x},${y - d} ${x + d},${y} ${x},${y + d} ${x - d},${y}" fill="${GOLD_LIGHT}" stroke="${GOLD_DARK}" stroke-width="1"/>`;
  const midEdges = [diamond(W / 2 - 160, inset, 5), diamond(W / 2 - 160, H - inset, 5)].join('\n  ');
  return `${midEdges}\n  ${corners
    .map(([x, y, dx, dy]) => {
      const d = 9;
      return `<path d="M${x + dx * arm},${y} L${x},${y} L${x},${y + dy * arm}" fill="none" stroke="url(#gold)" stroke-width="4" stroke-linecap="square"/>
  ${diamond(x, y, d)}`;
    })
    .join('\n  ')}`;
}

/** The "CALL TO ARMS" ribbon: a gold banner with notched tails, top left above the kicker. */
function ribbon(text: string): string {
  const x = 84;
  const y = 52;
  const h = 40;
  const width = Math.round(Array.from(text).length * 17 + 84);
  const notch = 12;
  return `<polygon points="${x - 6},${y + 6} ${x + width + 6},${y + 6} ${x + width - notch + 6},${y + h / 2 + 6} ${x + width + 6},${y + h + 6} ${x - 6},${y + h + 6}" fill="#000" opacity="0.35"/>
  <polygon points="${x},${y} ${x + width},${y} ${x + width - notch},${y + h / 2} ${x + width},${y + h} ${x},${y + h}" fill="url(#gold)" stroke="${GOLD_DARK}" stroke-width="1.5"/>
  <line x1="${x + 8}" y1="${y + 6}" x2="${x + width - 14}" y2="${y + 6}" stroke="${GOLD_LIGHT}" stroke-width="1.5" opacity="0.8"/>
  <polygon points="${x + 22},${y + h / 2 - 6} ${x + 28},${y + h / 2} ${x + 22},${y + h / 2 + 6} ${x + 16},${y + h / 2}" fill="#1a1405"/>
  <text x="${x + 40}" y="${y + 28}" font-family="${FONT}" font-weight="700" font-size="21" letter-spacing="3" fill="#1a1405">${escapeXml(text)}</text>`;
}

export function bannerSvg(input: BannerInput, logo: BannerLogo | null = null): string {
  const colors = bannerColors(input);
  const headline = fitHeadline(input.headline);
  const kicker = escapeXml(Array.from(input.kicker).slice(0, 48).join(''));
  const date = escapeXml(input.date);

  // A CTA's ribbon takes the top: the text block starts lower and stays above the rule.
  const kickerY = input.cta ? (headline.lines.length > 1 ? 122 : 134) : headline.lines.length > 1 ? 96 : 128;
  const lineHeight = Math.round(headline.size * 1.06);
  const firstBaseline = kickerY + (input.cta && headline.lines.length > 1 ? 14 : 22) + Math.round(headline.size * 0.86);
  const headlineSize = input.cta && headline.lines.length > 1 ? Math.min(headline.size, 54) : headline.size;
  const headlineText = headline.lines
    .map(
      (line, index) =>
        `<text x="84" y="${firstBaseline + index * (input.cta && headline.lines.length > 1 ? Math.round(headlineSize * 1.06) : lineHeight)}" font-family="${FONT}" font-weight="700" font-size="${headlineSize}" letter-spacing="2" fill="${colors.text}" filter="url(#shadow)">${escapeXml(line)}</text>`,
    )
    .join('\n  ');
  const ruleY = input.cta ? 300 : 290;

  const ring = input.cta ? 'url(#gold)' : colors.text;
  const emblem = logo
    ? `<circle cx="${CX}" cy="${CY}" r="106" fill="#000" opacity="0.28"/>
  <circle cx="${CX}" cy="${CY}" r="100" fill="${colors.ground}"/>
  <image href="data:${logo.mime};base64,${logo.data.toString('base64')}" x="${CX - 92}" y="${CY - 92}" width="184" height="184" clip-path="url(#logo)" preserveAspectRatio="xMidYMid slice"/>
  <circle cx="${CX}" cy="${CY}" r="96" fill="none" stroke="${ring}" stroke-width="${input.cta ? 7 : 5}"/>`
    : `<circle cx="${CX}" cy="${CY}" r="106" fill="#000" opacity="0.28"/>
  <circle cx="${CX}" cy="${CY}" r="100" fill="#0b0b0e"/>
  <circle cx="${CX}" cy="${CY}" r="88" fill="none" stroke="${input.cta ? 'url(#gold)' : colors.monogram}" stroke-width="5"/>
  <text x="${CX}" y="${CY + 37}" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="104" fill="${input.cta ? GOLD : colors.monogram}">${escapeXml(input.monogram)}</text>`;

  const frame = input.cta
    ? `<rect x="5" y="5" width="${W - 10}" height="${H - 10}" fill="none" stroke="url(#gold)" stroke-width="10"/>
  <rect x="20" y="20" width="${W - 40}" height="${H - 40}" fill="none" stroke="${GOLD}" stroke-width="1.5" opacity="0.9"/>
  ${cornerOrnaments()}
  ${ribbon(input.ribbon)}`
    : '';
  const stripe = input.cta ? 'url(#gold)' : colors.accent;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <clipPath id="logo"><circle cx="${CX}" cy="${CY}" r="92"/></clipPath>
    <linearGradient id="ground" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${colors.ground}"/>
      <stop offset="1" stop-color="${colors.groundEdge}"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.16" cy="0.55" r="0.75">
      <stop offset="0" stop-color="${colors.accent}" stop-opacity="0.16"/>
      <stop offset="1" stop-color="${colors.accent}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="panel" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${colors.panel[0]}"/>
      <stop offset="0.6" stop-color="${colors.panel[1]}"/>
      <stop offset="1" stop-color="${colors.panel[2]}"/>
    </linearGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.18"/>
      <stop offset="0.5" stop-color="#ffffff" stop-opacity="0"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0.18"/>
    </linearGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${GOLD_LIGHT}"/>
      <stop offset="0.35" stop-color="${GOLD}"/>
      <stop offset="0.55" stop-color="${GOLD_DARK}"/>
      <stop offset="0.75" stop-color="${GOLD}"/>
      <stop offset="1" stop-color="${GOLD_LIGHT}"/>
    </linearGradient>
    <filter id="shadow" x="-5%" y="-20%" width="110%" height="140%">
      <feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#000" flood-opacity="0.55"/>
    </filter>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#ground)"/>
  <rect width="${W}" height="${H}" fill="url(#glow)"/>
  <polygon points="918,0 950,0 838,${H} 806,${H}" fill="${stripe}"/>
  <polygon points="984,0 ${W},0 ${W},${H} 872,${H}" fill="url(#panel)"/>
  <polygon points="984,0 ${W},0 ${W},${H} 872,${H}" fill="url(#sheen)"/>
  ${input.cta ? `<polygon points="984,0 992,0 880,${H} 872,${H}" fill="url(#gold)"/>` : ''}
  ${emblem}
  <text x="88" y="${kickerY}" font-family="${FONT}" font-weight="700" font-style="italic" font-size="28" letter-spacing="1.5" fill="${colors.kicker}">${kicker}</text>
  ${headlineText}
  <rect x="88" y="${ruleY - 8}" width="104" height="6" fill="${colors.rule}"/>
  <text x="218" y="${ruleY + 4}" font-family="${FONT}" font-weight="700" font-size="38" letter-spacing="3" fill="${colors.text}">${date}</text>
  ${frame}
</svg>`;
}

/** The banner as PNG bytes. */
export async function renderBanner(input: BannerInput, logo: BannerLogo | null = null): Promise<Buffer> {
  return sharp(Buffer.from(bannerSvg(input, logo))).png({ compressionLevel: 9 }).toBuffer();
}
