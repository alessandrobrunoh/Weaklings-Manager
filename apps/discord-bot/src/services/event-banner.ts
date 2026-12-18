import { AttachmentBuilder, type Attachment, type Guild } from 'discord.js';
import {
  bannerFileName,
  bannerInput,
  bannerKey,
  renderBanner,
  type BannerLogo,
  type BrandColorsInput,
} from '../modules/events/banner.js';
import type { EventDetail } from '../modules/events/api.js';
import { announcement, asEdit, type PostContext } from '../modules/events/posts.js';
import type { UiMessage } from '../ui/index.js';

/**
 * Sends and edits event announcements together with their banner file.
 *
 * The banner is drawn in the tenant's brand colours with the Discord server icon. Its attachment
 * name carries a fingerprint of what it draws (title, date, type, guild name, colours and icon),
 * so an edit keeps the attachment already on the message while nothing changed, and a roster bump
 * never re-uploads it. Drawing is best effort: when it fails the announcement goes out without it
 * (or keeps the banner it already has) instead of failing.
 */

/** The server icon: who it belongs to, its hash and where to download it as a static PNG. */
export interface ServerIcon {
  /** `{guildId}:{iconHash}`: the cache key, and part of the banner fingerprint. */
  key: string;
  url: string;
}

/** What the banner is drawn with besides the event: the server icon and the brand colours. */
export interface BannerArt {
  icon: ServerIcon | null;
  colors: BrandColorsInput | null;
}

/**
 * The server icon of `guild` as a static 256 px PNG, or `null` when the server has none.
 * Animated icons (`a_…`) are asked for as their static PNG frame.
 */
export function serverIcon(guild: Pick<Guild, 'id' | 'icon' | 'iconURL'> | null | undefined): ServerIcon | null {
  if (!guild?.icon) return null;
  const url = guild.iconURL({ extension: 'png', size: 256, forceStatic: true });
  return url ? { key: `${guild.id}:${guild.icon}`, url } : null;
}

/** Banners drawn recently, by attachment name; enough for the events of a busy week. */
const CACHE_LIMIT = 64;
const pngCache = new Map<string, Buffer>();
/** Server icons by `{guildId}:{iconHash}`: a new icon has a new hash, so entries never go stale. */
const iconCache = new Map<string, BannerLogo>();
const ICON_TIMEOUT_MS = 5000;

function remember<V>(cache: Map<string, V>, key: string, value: V): void {
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

/** Test seam: the downloader of server icons. */
let download: (url: string) => Promise<BannerLogo | null> = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(ICON_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return { data: Buffer.from(await response.arrayBuffer()), mime: 'image/png' };
};

/** Replaces the icon downloader (tests); returns the previous one. */
export function setIconDownloader(next: typeof download): typeof download {
  const previous = download;
  download = next;
  return previous;
}

/** Drops the drawn banners and downloaded icons (tests). */
export function clearBannerCaches(): void {
  pngCache.clear();
  iconCache.clear();
}

/**
 * The bytes of an icon (a server icon or a member's avatar) to draw in a banner's disc; `null`
 * when it cannot be downloaded. Cached by `icon.key`.
 */
export function fetchBannerLogo(icon: ServerIcon | null): Promise<BannerLogo | null> {
  return fetchIcon(icon);
}

/** The server icon's bytes. A failed download is not cached, so the next draw tries again. */
async function fetchIcon(icon: ServerIcon | null): Promise<BannerLogo | null> {
  if (!icon) return null;
  const cached = iconCache.get(icon.key);
  if (cached) return cached;
  try {
    const logo = await download(icon.url);
    if (logo) remember(iconCache, icon.key, logo);
    return logo;
  } catch (error) {
    console.warn(`[EventBanner] Could not download the server icon ${icon.key}:`, error);
    return null;
  }
}

/** A drawn banner and the name it is attached under. */
export interface DrawnBanner {
  name: string;
  png: Buffer;
}

/** The banner an announcement of `event` carries: its attachment name and how to draw it. */
export interface EventBanner {
  /** The name of the complete banner (server icon included). */
  name: string;
  /**
   * Draws it. When the server icon could not be downloaded the banner shows the initial and is
   * named `…-i.png`, so the next edit sees it is not the complete one and tries the icon again.
   */
  draw(): Promise<DrawnBanner | null>;
}

/** Suffix of a banner drawn without the server icon it should show. */
const INCOMPLETE = '-i';

/** `null` for flash masses, which announce with their card. */
export function eventBanner(ctx: PostContext, event: EventDetail, art: BannerArt): EventBanner | null {
  const input = bannerInput(ctx, event, art.colors);
  if (!input) return null;
  const name = bannerFileName(event.id, bannerKey(input, art.icon?.key ?? null));
  return {
    name,
    async draw() {
      const cached = pngCache.get(name);
      if (cached) return { name, png: cached };
      try {
        const logo = await fetchIcon(art.icon);
        const png = await renderBanner(input, logo);
        if (art.icon && !logo) return { name: name.replace(/\.png$/, `${INCOMPLETE}.png`), png };
        remember(pngCache, name, png);
        return { name, png };
      } catch (error) {
        console.warn(`[EventBanner] Could not draw the banner of event #${event.id}:`, error);
        return null;
      }
    },
  };
}

type WithFiles = UiMessage & { files?: AttachmentBuilder[] };

/** The first post of an announcement, with its banner file when it could be drawn. */
export async function announcementPost(
  ctx: PostContext,
  event: EventDetail,
  art: BannerArt,
  threadUrl?: string | null,
): Promise<WithFiles> {
  const drawn = await eventBanner(ctx, event, art)?.draw();
  if (!drawn) return announcement(ctx, event, threadUrl);
  return {
    ...announcement(ctx, event, threadUrl, { banner: drawn.name }),
    files: [new AttachmentBuilder(drawn.png, { name: drawn.name })],
  };
}

/** A message the announcement edit reads its current attachments from. */
export interface AnnouncedMessage {
  attachments?: { values(): IterableIterator<Attachment> } | null;
}

const BANNER_NAME = /^event-\d+-[0-9a-f]+(?:-i)?\.png$/;

/**
 * An edit that turns `message` into the current announcement. It keeps the banner attachment
 * when it is unchanged, replaces it when the event changed, and converts an older message (text,
 * embeds, no banner) in place. Other attachments are dropped: the announcement shows none.
 */
export async function announcementEdit(
  message: AnnouncedMessage,
  ctx: PostContext,
  event: EventDetail,
  art: BannerArt,
  threadUrl?: string | null,
): Promise<ReturnType<typeof asEdit> & { attachments: Attachment[]; files?: AttachmentBuilder[] }> {
  const current = Array.from(message.attachments?.values() ?? []);
  const banner = eventBanner(ctx, event, art);
  if (!banner) return { ...asEdit(announcement(ctx, event, threadUrl)), attachments: [] };

  const keep = (attachment: Attachment) => ({
    ...asEdit(announcement(ctx, event, threadUrl, { banner: attachment.name })),
    attachments: [attachment],
  });
  const same = current.find((attachment) => attachment.name === banner.name);
  if (same) return keep(same);

  const drawn = await banner.draw();
  if (drawn) {
    // Still without the icon, as already posted: nothing new to upload.
    const posted = current.find((attachment) => attachment.name === drawn.name);
    if (posted) return keep(posted);
    return {
      ...asEdit(announcement(ctx, event, threadUrl, { banner: drawn.name })),
      attachments: [],
      files: [new AttachmentBuilder(drawn.png, { name: drawn.name })],
    };
  }
  // Drawing failed: an outdated banner is better than none until the next edit draws it.
  const previous = current.find((attachment) => BANNER_NAME.test(attachment.name));
  if (previous) return keep(previous);
  return { ...asEdit(announcement(ctx, event, threadUrl)), attachments: [] };
}
