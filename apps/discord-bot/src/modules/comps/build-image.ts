import sharp from 'sharp';
import type { components } from '../../api/gen.js';

/** The fields of a build item the collage reads. */
export type BuildItem = Pick<
  components['schemas']['BuildItemView'],
  'loadout' | 'slot' | 'openalbion_item_name' | 'openalbion_item_icon'
>;

/** The words drawn on the tiles, in the language of the message the image goes with. */
export interface CollageLabels {
  /** A slot's name (`weapon` → `Weapon`); unknown slots are drawn as stored. */
  slot(slot: string): string;
  main: string;
  swap: string;
}

const DEFAULT_LABELS: CollageLabels = {
  slot: (slot) => slot.replace('_', ' '),
  main: 'Main',
  swap: 'Swap',
};

const TILE_SIZE = 160;
const ICON_SIZE = 100;
const GRID_COLUMNS = 5;
const GRID_GAP = 16;
const GRID_PADDING = 24;

const SLOT_ORDER = [
  'head',
  'armor',
  'shoes',
  'weapon',
  'off_hand',
  'cape',
  'bag',
  'mount',
  'food',
  'potion',
] as const;

/**
 * Downloads and composes the item icons into one PNG attachment for Discord.
 *
 * Icons are supplied by the backend's OpenAlbion catalog. A failed or missing
 * icon becomes a labelled placeholder so one bad catalog URL cannot prevent a
 * build from being shown.
 */
export async function createBuildImage(
  items: readonly BuildItem[],
  labels: CollageLabels = DEFAULT_LABELS,
): Promise<Buffer> {
  if (items.length === 0) {
    throw new Error('This build has no items to display.');
  }

  const orderedItems = [...items].sort(compareItems);
  const rows = Math.ceil(orderedItems.length / GRID_COLUMNS);
  const width =
    GRID_PADDING * 2 + GRID_COLUMNS * TILE_SIZE + (GRID_COLUMNS - 1) * GRID_GAP;
  const height =
    GRID_PADDING * 2 + rows * TILE_SIZE + (rows - 1) * GRID_GAP;

  const layers = await Promise.all(
    orderedItems.map(async (item, index) => {
      const column = index % GRID_COLUMNS;
      const row = Math.floor(index / GRID_COLUMNS);
      const x = GRID_PADDING + column * (TILE_SIZE + GRID_GAP);
      const y = GRID_PADDING + row * (TILE_SIZE + GRID_GAP);
      const icon = await loadIcon(item);

      return [
        {
          input: tileSvg(item, labels),
          left: x,
          top: y,
        },
        {
          input: icon,
          left: x + Math.floor((TILE_SIZE - ICON_SIZE) / 2),
          top: y + 8,
        },
      ];
    }),
  );

  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 24, g: 27, b: 34, alpha: 1 },
    },
  })
    .composite(layers.flat())
    .png()
    .toBuffer();
}

function compareItems(left: BuildItem, right: BuildItem): number {
  const loadoutOrder = left.loadout === right.loadout ? 0 : left.loadout === 'main' ? -1 : 1;
  if (loadoutOrder !== 0) return loadoutOrder;

  const leftSlot = SLOT_ORDER.indexOf(left.slot as (typeof SLOT_ORDER)[number]);
  const rightSlot = SLOT_ORDER.indexOf(right.slot as (typeof SLOT_ORDER)[number]);
  return (leftSlot === -1 ? SLOT_ORDER.length : leftSlot) -
    (rightSlot === -1 ? SLOT_ORDER.length : rightSlot);
}

/** The only host item icons are ever fetched from: Albion's public render service. */
const ICON_HOST = 'render.albiononline.com';

/**
 * Whether the bot may fetch this icon. Icons are stored by the backend, but the bot must not
 * trust that blindly: anything other than an https URL on the Albion render host is refused so
 * a hostile or corrupt row cannot make the bot request an internal address.
 */
export function isAllowedIconUrl(iconUrl: string | null | undefined): iconUrl is string {
  if (!iconUrl) return false;
  try {
    const url = new URL(iconUrl);
    return (
      url.protocol === 'https:' &&
      url.hostname.toLowerCase() === ICON_HOST &&
      url.username === '' &&
      url.password === '' &&
      (url.port === '' || url.port === '443')
    );
  } catch {
    return false;
  }
}

async function loadIcon(item: BuildItem): Promise<Buffer> {
  const iconUrl = item.openalbion_item_icon;
  if (!isAllowedIconUrl(iconUrl)) {
    return placeholderIcon();
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      const response = await fetch(iconUrl, {
        signal: controller.signal,
        // A redirect could leave the allow-listed host.
        redirect: 'error',
      });
      if (!response.ok) return placeholderIcon();

      const source = Buffer.from(await response.arrayBuffer());
      return await sharp(source)
        .resize(ICON_SIZE, ICON_SIZE, { fit: 'contain' })
        .png()
        .toBuffer();
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    return placeholderIcon();
  }
}

function placeholderIcon(): Buffer {
  return Buffer.from(
    `<svg width="${ICON_SIZE}" height="${ICON_SIZE}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" rx="12" fill="#3b414d"/>
      <path d="M22 72 42 48l15 14 10-12 21 22H22Z" fill="#87909f"/>
      <circle cx="70" cy="35" r="8" fill="#c5a059"/>
    </svg>`,
  );
}

function tileSvg(item: BuildItem, labels: CollageLabels): Buffer {
  const slot = escapeXml(labels.slot(item.slot).toUpperCase().slice(0, 22));
  const name = escapeXml(item.openalbion_item_name.slice(0, 22));
  const loadout = escapeXml((item.loadout === 'swap' ? labels.swap : labels.main).toUpperCase());

  return Buffer.from(
    `<svg width="${TILE_SIZE}" height="${TILE_SIZE}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" rx="14" fill="#313640" stroke="#c5a059" stroke-width="2"/>
      <text x="80" y="124" fill="#f1f3f5" font-size="12" text-anchor="middle"
        font-family="Arial, sans-serif">${slot}</text>
      <text x="80" y="141" fill="#aeb6c2" font-size="10" text-anchor="middle"
        font-family="Arial, sans-serif">${name}</text>
      <text x="148" y="16" fill="#c5a059" font-size="9" text-anchor="end"
        font-family="Arial, sans-serif">${loadout}</text>
    </svg>`,
  );
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}
