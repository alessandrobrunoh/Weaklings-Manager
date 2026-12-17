import { createHash } from 'node:crypto';
import { AttachmentBuilder, type APIComponentInContainer } from 'discord.js';
import type { ActorApi } from '../../framework/index.js';
import { fetchBannerLogo, type ServerIcon } from '../../services/event-banner.js';
import { gallery, type Kit, type UiMessage } from '../../ui/index.js';
import { bannerDate, bannerHeadline, renderBanner, resolvePalette, type BannerInput, type BrandColorsInput } from '../events/banner.js';

/**
 * The banner of an application thread, drawn like the event announcements (`events/banner.ts`):
 * the guild's colours, the applicant's name big and, in the disc, their Discord avatar (the
 * server icon when they have none). The welcome shows "APPLICATION"; an accept adds the gold
 * frame and a ribbon ("ACCEPTED", "ON TRIAL"). Drawing is best effort: without it the message
 * goes out as before.
 */

export type BannerKind = 'application' | 'ticket' | 'accepted' | 'trial';

export interface ApplicationBannerInput {
  kind: BannerKind;
  /** The applicant's character, else their Discord name. */
  name: string;
  /** When the thread was opened or the decision taken. */
  at: Date;
  timezone: string;
  colors: BrandColorsInput | null;
  /** The avatar (or server icon) drawn in the disc. */
  icon: ServerIcon | null;
}

const KICKER_KEY = {
  application: 'applications.banner.application',
  ticket: 'applications.banner.ticket',
  accepted: 'applications.banner.application',
  trial: 'applications.banner.application',
} as const;

const RIBBON_KEY = {
  application: 'applications.banner.application',
  ticket: 'applications.banner.ticket',
  accepted: 'applications.banner.accepted',
  trial: 'applications.banner.trial',
} as const;

/** What the SVG shows, in the server's language. Pure, so it is tested as data. */
export function applicationBannerInput(ui: Kit, input: ApplicationBannerInput): BannerInput {
  const brand = bannerHeadline(ui.brand);
  const decided = input.kind === 'accepted' || input.kind === 'trial';
  return {
    kicker: [brand, bannerHeadline(ui.t(KICKER_KEY[input.kind]))].filter(Boolean).join(' · ').toUpperCase(),
    // `bannerHeadline` cuts at ` - `: a name is drawn whole, only emoji are dropped.
    headline: bannerHeadline(input.name.replace(/\s+[-–—|:]\s+/g, ' ')) || bannerHeadline(ui.t(KICKER_KEY[input.kind])),
    date: bannerDate(input.at, input.timezone, ui.locale),
    cta: decided,
    ribbon: bannerHeadline(ui.t(RIBBON_KEY[input.kind])).toUpperCase(),
    monogram: (Array.from(brand)[0] ?? '?').toUpperCase(),
    palette: resolvePalette(input.colors),
  };
}

/** The attachment name: kind, a fingerprint of what is drawn. */
export function applicationBannerName(kind: BannerKind, banner: BannerInput, iconKey: string | null): string {
  const key = createHash('sha1').update(JSON.stringify([banner, iconKey ?? ''])).digest('hex').slice(0, 10);
  return `${kind}-${key}.png`;
}

/** A drawn banner: the file to send and the gallery block that shows it. */
export interface DrawnApplicationBanner {
  file: AttachmentBuilder;
  block: APIComponentInContainer;
}

/** Draws the banner; `null` when drawing fails, so the message goes out without it. */
export async function drawApplicationBanner(ui: Kit, input: ApplicationBannerInput): Promise<DrawnApplicationBanner | null> {
  try {
    const banner = applicationBannerInput(ui, input);
    const name = applicationBannerName(input.kind, banner, input.icon?.key ?? null);
    const logo = await fetchBannerLogo(input.icon);
    const png = await renderBanner(banner, logo);
    return {
      file: new AttachmentBuilder(png, { name }),
      block: gallery([{ url: `attachment://${name}`, description: input.name }]),
    };
  } catch (error) {
    console.warn('[Applications] Could not draw the banner:', error);
    return null;
  }
}

/** The tenant's brand colours as the member reads them; `null` (website defaults) when unreadable. */
export async function brandColors(api: ActorApi): Promise<BrandColorsInput | null> {
  try {
    const view = await api.get<BrandColorsInput | null>('api/admin/branding');
    return view ?? null;
  } catch {
    return null;
  }
}

/** A member's avatar as a static PNG, keyed by its hash; `null` without a custom avatar. */
export function avatarIcon(user: { id: string; avatar?: string | null; displayAvatarURL?: (options: object) => string }): ServerIcon | null {
  if (!user.avatar || typeof user.displayAvatarURL !== 'function') return null;
  const url = user.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true });
  return url ? { key: `user:${user.id}:${user.avatar}`, url } : null;
}

/** `message` with the banner on top and its file attached; unchanged without a banner. */
export function withBanner(message: UiMessage, banner: DrawnApplicationBanner | null): UiMessage & { files?: AttachmentBuilder[] } {
  return banner ? { ...message, files: [banner.file] } : message;
}
