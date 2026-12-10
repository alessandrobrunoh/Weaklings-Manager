import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import type { Attachment, Guild } from 'discord.js';
import sharp from 'sharp';
import { translator } from '../copy/index.js';
import type { EventDetail } from '../modules/events/api.js';
import { EVENT_IDS } from '../modules/events/index.js';
import { createKit } from '../ui/kit.js';
import {
  announcementEdit,
  announcementPost,
  clearBannerCaches,
  eventBanner,
  serverIcon,
  setIconDownloader,
  type BannerArt,
} from './event-banner.js';

const ctx = {
  kit: createKit({ brand: 'Weaklings', t: translator('it'), frontendUrl: 'https://guild.example' }),
  timezone: 'Europe/Rome',
  ids: EVENT_IDS,
};

const EVENT = {
  id: 42,
  title: 'Small Scale - Shitfight',
  call_to_arms: false,
  event_kind: 'organized',
  discord_role_ids: [],
  created_by_username: 'Officer',
  start_time_utc: '2026-12-08T20:00:00Z',
  mass_time_utc: '2026-12-08T19:30:00Z',
  participants: [],
} as unknown as EventDetail;

const ICON = { key: '1:abc', url: 'https://cdn.discordapp.com/icons/1/abc.png?size=256' };
const ART: BannerArt = { icon: ICON, colors: { primary: '#b3263a' } };
const NO_ICON: BannerArt = { icon: null, colors: null };

let downloads: string[] = [];
let failDownload = false;
let restore: Parameters<typeof setIconDownloader>[0];

beforeEach(async () => {
  clearBannerCaches();
  downloads = [];
  failDownload = false;
  const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: '#335577' } }).png().toBuffer();
  restore = setIconDownloader(async (url) => {
    downloads.push(url);
    if (failDownload) throw new Error('offline');
    return { data: png, mime: 'image/png' };
  });
});

afterEach(() => {
  setIconDownloader(restore);
});

const message = (names: string[]) => ({
  attachments: new Map(names.map((name, i) => [String(i), { id: String(i), name } as Attachment])),
});

/** Where the payload's gallery points. */
const galleryUrl = (payload: unknown): string | undefined =>
  JSON.stringify(payload).match(/"url":"(attachment:\/\/[^"]+)"/)?.[1];

test('serverIcon asks for a static 256 px PNG, also for animated icons, keyed by guild and hash', () => {
  const calls: unknown[] = [];
  const guild = {
    id: '1',
    icon: 'a_animated',
    iconURL: (options: unknown) => {
      calls.push(options);
      return 'https://cdn.discordapp.com/icons/1/a_animated.png?size=256';
    },
  } as unknown as Guild;
  assert.deepEqual(serverIcon(guild), { key: '1:a_animated', url: 'https://cdn.discordapp.com/icons/1/a_animated.png?size=256' });
  assert.deepEqual(calls, [{ extension: 'png', size: 256, forceStatic: true }]);
  assert.equal(serverIcon({ ...guild, icon: null } as unknown as Guild), null);
  assert.equal(serverIcon(null), null);
});

test('first post carries the banner with the server icon, downloaded once per guild and hash', async () => {
  const post = await announcementPost(ctx, EVENT, ART);
  const name = eventBanner(ctx, EVENT, ART)!.name;
  assert.equal(post.files?.length, 1);
  assert.equal(post.files?.[0].name, name);
  assert.equal(galleryUrl(post), `attachment://${name}`);
  await announcementPost(ctx, { ...EVENT, id: 43 }, ART);
  assert.deepEqual(downloads, [ICON.url]);
});

test('brand colours are part of the banner: new colours draw a new banner', () => {
  const gold = eventBanner(ctx, EVENT, { ...ART, colors: { primary: '#d4af37' } })!.name;
  assert.notEqual(eventBanner(ctx, EVENT, ART)!.name, gold);
});

test('edit keeps an unchanged banner without drawing or uploading it again', async () => {
  const name = eventBanner(ctx, EVENT, ART)!.name;
  const edit = await announcementEdit(message([name]), ctx, EVENT, ART, 'https://discord.com/channels/1/2');
  assert.equal(edit.files, undefined);
  assert.deepEqual(edit.attachments.map((a) => a.name), [name]);
  assert.equal(edit.content, null);
  assert.deepEqual(edit.embeds, []);
  assert.deepEqual(downloads, []);
});

test('edit replaces the banner when the event changed, and converts an old message', async () => {
  const moved = { ...EVENT, start_time_utc: '2026-12-09T20:00:00Z' };
  const name = eventBanner(ctx, moved, ART)!.name;
  const edit = await announcementEdit(message(['event-42-aaaaaaaaaa.png']), ctx, moved, ART);
  assert.deepEqual(edit.attachments, []);
  assert.equal(edit.files?.[0].name, name);
  assert.equal(galleryUrl(edit), `attachment://${name}`);

  const old = await announcementEdit({}, ctx, EVENT, NO_ICON);
  assert.equal(old.files?.length, 1);
});

test('an icon that fails to download is retried on the next edit, never kept as complete', async () => {
  failDownload = true;
  const complete = eventBanner(ctx, EVENT, ART)!.name;
  const post = await announcementPost(ctx, EVENT, ART);
  const incomplete = post.files?.[0].name;
  assert.equal(incomplete, complete.replace(/\.png$/, '-i.png'));

  // Still offline: the banner without the icon stays, nothing is uploaded again.
  const still = await announcementEdit(message([incomplete!]), ctx, EVENT, ART);
  assert.equal(still.files, undefined);
  assert.deepEqual(still.attachments.map((a) => a.name), [incomplete]);

  // Back online: the complete banner replaces it.
  failDownload = false;
  const fixed = await announcementEdit(message([incomplete!]), ctx, EVENT, ART);
  assert.equal(fixed.files?.[0].name, complete);
  assert.deepEqual(fixed.attachments, []);
  assert.equal(downloads.length, 3);
});

test('flash masses announce with their card and no banner', async () => {
  const flash = { ...EVENT, event_kind: 'flash' as const };
  const post = await announcementPost(ctx, flash, ART);
  assert.equal(post.files, undefined);
  const edit = await announcementEdit(message(['event-42-aaaaaaaaaa.png']), ctx, flash, ART);
  assert.deepEqual(edit.attachments, []);
  assert.equal(galleryUrl(edit), undefined);
});
