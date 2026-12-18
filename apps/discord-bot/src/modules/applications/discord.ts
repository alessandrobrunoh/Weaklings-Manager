import {
  ChannelType,
  ComponentType,
  type Guild,
  type GuildBasedChannel,
  type Message,
  type TextChannel,
  type ThreadChannel,
} from 'discord.js';
import type { UiMessage } from '../../ui/index.js';

/**
 * The Discord side of applications and tickets: private threads, their members, the archive.
 * Everything here acts on the server the member is in and never decides access; the handlers
 * call it only after the backend accepted the action.
 */

/** Cache first, then the API; `null` for a deleted or unknown channel. */
export async function fetchChannel(guild: Guild, channelId: string | null | undefined): Promise<GuildBasedChannel | null> {
  if (!channelId) return null;
  return guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId).catch(() => null));
}

export function isThread(channel: GuildBasedChannel | null): channel is GuildBasedChannel & ThreadChannel {
  return Boolean(channel && typeof channel.isThread === 'function' && channel.isThread());
}

/** The configured parent channel of application and ticket threads, when it is a text channel. */
export async function parentChannel(guild: Guild, channelId: string | null | undefined): Promise<TextChannel | null> {
  const channel = await fetchChannel(guild, channelId);
  return channel && channel.type === ChannelType.GuildText ? (channel as TextChannel) : null;
}

/** `candidatura-nuovoao`: a safe, bounded thread name. */
export function threadName(prefix: string, username: string, fallback: string): string {
  const safe = username
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80 - prefix.length - 1);
  return `${prefix}-${safe || fallback}`.slice(0, 100);
}

/**
 * Adds the applicant and the members of the staff role to a private thread. The role is only a
 * way to reach the staff in Discord: it grants nothing in the app.
 */
export async function addThreadMembers(
  thread: ThreadChannel,
  guild: Guild,
  memberId: string,
  staffRoleId: string | null,
): Promise<void> {
  await thread.members.add(memberId);
  if (!staffRoleId) return;
  const role = await guild.roles.fetch(staffRoleId).catch(() => null);
  for (const staffId of role?.members.keys() ?? []) {
    await thread.members.add(staffId).catch(() => undefined);
  }
}

/** Creates a private thread for one member; deletes it again if they cannot be added. */
export async function createPrivateThread(
  parent: TextChannel,
  guild: Guild,
  input: { name: string; memberId: string; staffRoleId: string | null; reason: string },
): Promise<ThreadChannel> {
  const thread = await parent.threads.create({
    name: input.name,
    type: ChannelType.PrivateThread,
    invitable: false,
    autoArchiveDuration: 1440,
    reason: input.reason,
  });
  try {
    await addThreadMembers(thread, guild, input.memberId, input.staffRoleId);
  } catch (error) {
    await thread.delete('Could not add the member to the thread').catch(() => undefined);
    throw error;
  }
  return thread;
}

/** Brings an archived thread back for its applicant. Best effort: the backend row is what counts. */
export async function reopenThread(thread: ThreadChannel, guild: Guild, memberId: string, staffRoleId: string | null): Promise<void> {
  await thread.setArchived(false, 'Application reopened').catch(() => undefined);
  await thread.setLocked(false, 'Application reopened').catch(() => undefined);
  await addThreadMembers(thread, guild, memberId, staffRoleId).catch(() => undefined);
}

/** Locks and archives a thread. Best effort. */
export async function archiveThread(thread: ThreadChannel, reason: string): Promise<void> {
  await thread.setLocked(true, reason).catch(() => undefined);
  await thread.setArchived(true, reason).catch(() => undefined);
}

/**
 * An edit that turns a message posted before Components V2 (embeds, plain content) into the new
 * card: Discord refuses the V2 flag while the old content or embeds stay.
 */
export function inPlace(message: UiMessage): UiMessage & { content: null; embeds: [] } {
  return { ...message, content: null, embeds: [] };
}

interface ComponentJson {
  type: number;
  custom_id?: string;
  disabled?: boolean;
  components?: ComponentJson[];
  accessory?: ComponentJson;
}

function disableMatching(node: ComponentJson, matches: (customId: string) => boolean): boolean {
  let changed = false;
  if (node.type === ComponentType.Button && node.custom_id && matches(node.custom_id) && !node.disabled) {
    node.disabled = true;
    changed = true;
  }
  for (const child of node.components ?? []) changed = disableMatching(child, matches) || changed;
  if (node.accessory) changed = disableMatching(node.accessory, matches) || changed;
  return changed;
}

/**
 * Disables, in the last 100 messages of a channel, every button whose custom id `matches`. A
 * reopened application has one welcome message per round, legacy or Components V2: every one of
 * them stops inviting clicks that can only fail.
 */
export async function disableButtons(
  channel: { messages: { fetch(options: { limit: number }): Promise<{ values(): IterableIterator<Message> }> } },
  matches: (customId: string) => boolean,
): Promise<void> {
  const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
  for (const message of messages?.values() ?? []) {
    const components = message.components.map((component) => component.toJSON() as unknown as ComponentJson);
    let changed = false;
    for (const component of components) changed = disableMatching(component, matches) || changed;
    if (!changed) continue;
    await message.edit({ components: components as never }).catch(() => undefined);
  }
}

/** Posts in a configured channel of the server; `null` when it is missing or refuses. */
export async function postIn(guild: Guild, channelId: string | null | undefined, message: UiMessage): Promise<Message | null> {
  const channel = await fetchChannel(guild, channelId);
  if (!channel || !channel.isTextBased() || !('send' in channel)) return null;
  return channel.send(message).catch(() => null);
}

/**
 * Gives an accepted applicant their roles: drops the join role, adds the member role and the trial
 * role. `false` when Discord refused one of them (usually the bot role sits too low).
 */
export async function applyAcceptRoles(
  guild: Guild,
  memberId: string,
  roles: { remove: string | null; add: ReadonlyArray<string | null | undefined> },
): Promise<boolean> {
  try {
    const member = await guild.members.fetch(memberId);
    if (roles.remove && member.roles.cache.has(roles.remove)) await member.roles.remove(roles.remove, 'Application accepted');
    for (const roleId of roles.add) {
      if (roleId) await member.roles.add(roleId, 'Application accepted');
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Takes roles away from a member after a trial decision. `false` when Discord refused one of them;
 * a member who already left counts as done.
 */
export async function removeRoles(guild: Guild, memberId: string, roleIds: ReadonlyArray<string | null | undefined>, reason: string): Promise<boolean> {
  const wanted = roleIds.filter((roleId): roleId is string => Boolean(roleId));
  if (wanted.length === 0) return true;
  const member = await guild.members.fetch(memberId).catch(() => null);
  if (!member) return true;
  try {
    for (const roleId of wanted) {
      if (member.roles.cache.has(roleId)) await member.roles.remove(roleId, reason);
    }
    return true;
  } catch {
    return false;
  }
}

/** The web link of a channel or thread, for a link button. */
export function channelUrl(guildId: string, channelId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}`;
}
