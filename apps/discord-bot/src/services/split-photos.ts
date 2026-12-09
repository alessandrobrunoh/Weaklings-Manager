import type { ApiClient } from "../api/client.js";

/**
 * Records the photos members post in a split's Forum post, so the split page on the website can
 * show them. Only Discord references go to the backend; nothing is downloaded. The backend maps
 * the thread to its split and refreshes the signed CDN URLs when they expire.
 */

/** The parts of a Discord attachment the backend stores. */
export interface PhotoAttachment {
  id: string;
  url: string;
  name: string;
  contentType: string | null;
  width: number | null;
  height: number | null;
  size: number | null;
}

/** A message, reduced to what the recorder needs (discord.js `Message` fits it). */
export interface PhotoMessage {
  id: string;
  guildId: string | null;
  createdAt: Date;
  author: { id: string; bot: boolean };
  /** The thread's parent channel, or `null` outside a thread. */
  parentId: string | null;
  channelId: string;
  attachments: readonly PhotoAttachment[];
}

/** A deleted message: discord.js may hand over only its ids. */
export interface DeletedPhotoMessage {
  id: string;
  guildId: string | null;
  parentId: string | null;
}

export interface SplitPhotoDeps {
  isRegistered(guildId: string): Promise<boolean>;
  splitsForumChannelId(guildId: string): Promise<string | null>;
  api(guildId: string): Pick<ApiClient, "post" | "delete">;
}

export interface RecordSplitPhotosBody {
  thread_id: string;
  message_id: string;
  author_discord_id: string;
  posted_at: string;
  attachments: Array<{
    id: string;
    url: string;
    filename: string;
    content_type: string | null;
    width: number | null;
    height: number | null;
    size: number | null;
  }>;
}

export function isImage(attachment: PhotoAttachment): boolean {
  return attachment.contentType?.startsWith("image/") ?? false;
}

/** The backend body for a message, or `null` when it carries no image. */
export function photoBody(message: PhotoMessage): RecordSplitPhotosBody | null {
  const images = message.attachments.filter(isImage);
  if (images.length === 0) return null;
  return {
    thread_id: message.channelId,
    message_id: message.id,
    author_discord_id: message.author.id,
    posted_at: message.createdAt.toISOString(),
    attachments: images.map((image) => ({
      id: image.id,
      url: image.url,
      filename: image.name,
      content_type: image.contentType,
      width: image.width,
      height: image.height,
      size: image.size,
    })),
  };
}

/** Is the message's thread a post of the guild's split Forum? */
async function inSplitForum(deps: SplitPhotoDeps, guildId: string, parentId: string | null): Promise<boolean> {
  if (!parentId) return false;
  if (!(await deps.isRegistered(guildId))) return false;
  const forumId = await deps.splitsForumChannelId(guildId);
  return forumId !== null && forumId === parentId;
}

/** Sends the images of a new message posted in a split's Forum post. Returns whether it sent them. */
export async function recordSplitPhotos(deps: SplitPhotoDeps, message: PhotoMessage): Promise<boolean> {
  if (message.author.bot || !message.guildId) return false;
  const body = photoBody(message);
  if (!body) return false;
  if (!(await inSplitForum(deps, message.guildId, message.parentId))) return false;
  await deps.api(message.guildId).post("api/splits/discord-photos", body);
  return true;
}

/** Forgets the photos of a message deleted from a split's Forum post. Returns whether it asked. */
export async function forgetSplitPhotos(deps: SplitPhotoDeps, message: DeletedPhotoMessage): Promise<boolean> {
  if (!message.guildId) return false;
  if (!(await inSplitForum(deps, message.guildId, message.parentId))) return false;
  await deps.api(message.guildId).delete(`api/splits/discord-photos/messages/${encodeURIComponent(message.id)}`);
  return true;
}
