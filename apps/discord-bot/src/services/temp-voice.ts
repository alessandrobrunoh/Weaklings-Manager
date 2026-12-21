import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ChannelType,
  DiscordAPIError,
  OverwriteType,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  type CategoryChannel,
  type Guild,
  type GuildMember,
  type OverwriteData,
  type VoiceBasedChannel,
  type VoiceState,
} from 'discord.js';
import type { VoiceHub } from '../api/types.js';

/**
 * Temporary voice channels ("join to create").
 *
 * Each hub of `guild_settings.discord_voice_hubs` names a trigger voice channel and a category.
 * A member who joins the trigger gets a voice channel of their own in that category and is moved
 * into it. The channel copies the category's permission overwrites, so the category decides who
 * can see and join it, and the member gets an overwrite on top to manage it: rename, limit,
 * lock, move, mute and edit its permissions. The bot deletes the channel when no human is left.
 *
 * The channels the bot created are remembered per guild in `temp-voice-<guildId>.json` beneath
 * the state directory, so a restart still knows which channels to clean up and never deletes a
 * channel it did not create.
 */

/** Discord's channel name limit. */
const MAX_CHANNEL_NAME = 100;

/** What the owner may do in their channel, on top of what the category allows. */
const OWNER_ALLOW =
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.Connect |
  PermissionFlagsBits.Speak |
  PermissionFlagsBits.Stream |
  PermissionFlagsBits.UseVAD |
  PermissionFlagsBits.PrioritySpeaker |
  PermissionFlagsBits.ManageChannels |
  PermissionFlagsBits.MoveMembers |
  PermissionFlagsBits.MuteMembers |
  PermissionFlagsBits.DeafenMembers;

/**
 * "Manage Permissions" in the channel. Granting it needs the bot to hold Manage Roles itself;
 * when Discord refuses, the channel is created without it rather than not at all.
 */
const OWNER_MANAGE_PERMISSIONS = PermissionFlagsBits.ManageRoles;

/** One overwrite as the channel create call takes it. */
export interface OverwriteSpec {
  id: string;
  type: OverwriteType;
  allow: bigint;
  deny: bigint;
}

/** A channel the bot created for a member. */
export interface TempChannelRecord {
  owner_id: string;
  trigger_channel_id: string;
}

/** The hub whose trigger is `channelId`, if any. */
export function hubForTrigger(hubs: readonly VoiceHub[], channelId: string): VoiceHub | undefined {
  return hubs.find((hub) => hub.trigger_channel_id === channelId);
}

/**
 * The channel name for a member: `{user}` becomes their display name, cut to Discord's limit.
 * A template that leaves nothing (only spaces) falls back to the display name.
 */
export function tempChannelName(template: string, displayName: string): string {
  const name = (template || '{user}').replaceAll('{user}', displayName).trim();
  return [...(name || displayName || 'Voice')].slice(0, MAX_CHANNEL_NAME).join('');
}

/**
 * The category's overwrites with the owner's on top: their own overwrite in the category, if
 * any, keeps what it allows and loses any deny of what the owner is given.
 */
export function tempChannelOverwrites(
  category: readonly OverwriteSpec[],
  ownerId: string,
  managePermissions: boolean,
): OverwriteSpec[] {
  const grant = managePermissions ? OWNER_ALLOW | OWNER_MANAGE_PERMISSIONS : OWNER_ALLOW;
  const own = category.find((overwrite) => overwrite.id === ownerId);
  return [
    ...category.filter((overwrite) => overwrite.id !== ownerId),
    {
      id: ownerId,
      type: OverwriteType.Member,
      allow: (own?.allow ?? 0n) | grant,
      deny: (own?.deny ?? 0n) & ~grant,
    },
  ];
}

/**
 * The temporary channels of every guild, kept in one small JSON file per guild. A file that
 * cannot be read starts empty: the worst case is a channel left for an admin to delete.
 */
export class TempVoiceStore {
  private readonly guilds = new Map<string, Map<string, TempChannelRecord>>();

  constructor(private readonly directory: string) {}

  /** The guild's channels by channel id. */
  channels(guildId: string): ReadonlyMap<string, TempChannelRecord> {
    return this.load(guildId);
  }

  get(guildId: string, channelId: string): TempChannelRecord | undefined {
    return this.load(guildId).get(channelId);
  }

  /** The channel a member owns from one hub, if the bot still knows of one. */
  ownedBy(guildId: string, ownerId: string, triggerChannelId: string): string | undefined {
    for (const [channelId, record] of this.load(guildId)) {
      if (record.owner_id === ownerId && record.trigger_channel_id === triggerChannelId) {
        return channelId;
      }
    }
    return undefined;
  }

  add(guildId: string, channelId: string, record: TempChannelRecord): void {
    this.load(guildId).set(channelId, record);
    this.save(guildId);
  }

  /** Forgets a channel; `false` when it was not one of the bot's. */
  remove(guildId: string, channelId: string): boolean {
    const removed = this.load(guildId).delete(channelId);
    if (removed) this.save(guildId);
    return removed;
  }

  private file(guildId: string): string {
    return join(this.directory, `temp-voice-${guildId}.json`);
  }

  private load(guildId: string): Map<string, TempChannelRecord> {
    let channels = this.guilds.get(guildId);
    if (channels) return channels;
    channels = new Map();
    try {
      const parsed = JSON.parse(readFileSync(this.file(guildId), 'utf-8')) as {
        channels?: Record<string, TempChannelRecord>;
      };
      for (const [channelId, record] of Object.entries(parsed.channels ?? {})) {
        if (typeof record?.owner_id === 'string' && typeof record.trigger_channel_id === 'string') {
          channels.set(channelId, {
            owner_id: record.owner_id,
            trigger_channel_id: record.trigger_channel_id,
          });
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`[TempVoice] Could not read the channels of ${guildId}; starting empty:`, err);
      }
    }
    this.guilds.set(guildId, channels);
    return channels;
  }

  /** Written through a temporary file and a rename, so a crash never leaves half a file. */
  private save(guildId: string): void {
    const file = this.file(guildId);
    try {
      mkdirSync(this.directory, { recursive: true });
      writeFileSync(
        `${file}.tmp`,
        JSON.stringify({ channels: Object.fromEntries(this.load(guildId)) }, null, 2),
      );
      renameSync(`${file}.tmp`, file);
    } catch (err) {
      console.error(`[TempVoice] Could not save the channels of ${guildId}:`, err);
    }
  }
}

export interface TempVoiceDeps {
  store: TempVoiceStore;
  /** Whether the guild finished onboarding; others get no temporary channels. */
  isRegistered(guildId: string): Promise<boolean>;
  /** The guild's hubs from its settings. */
  hubs(guildId: string): Promise<readonly VoiceHub[]>;
}

/** Creates, hands over and deletes temporary voice channels. */
export class TempVoiceService {
  /** Members whose channel is being made, so a double join creates one channel. */
  private readonly pending = new Set<string>();

  constructor(private readonly deps: TempVoiceDeps) {}

  /** `VoiceStateUpdate`: a member left a channel, joined one, or both. */
  async onVoiceStateUpdate(before: VoiceState, after: VoiceState): Promise<void> {
    if (before.channelId === after.channelId) return;
    if (before.channel && this.deps.store.get(before.guild.id, before.channel.id)) {
      await this.deleteIfEmpty(before.channel);
    }
    if (after.channelId && after.member && !after.member.user.bot) {
      await this.onJoin(after.member, after.channelId);
    }
  }

  /** `ChannelDelete`: an owner or an admin deleted a temporary channel by hand. */
  onChannelDelete(guildId: string, channelId: string): void {
    this.deps.store.remove(guildId, channelId);
  }

  /**
   * After a restart or a new guild: forget channels that are gone, delete the empty ones, and
   * serve members already waiting in a trigger channel.
   */
  async sweep(guild: Guild): Promise<void> {
    for (const channelId of [...this.deps.store.channels(guild.id).keys()]) {
      const channel = await guild.channels.fetch(channelId).catch(() => null);
      if (!channel?.isVoiceBased()) {
        this.deps.store.remove(guild.id, channelId);
        continue;
      }
      await this.deleteIfEmpty(channel);
    }
    if (!(await this.deps.isRegistered(guild.id))) return;
    for (const hub of await this.deps.hubs(guild.id)) {
      const trigger = guild.channels.cache.get(hub.trigger_channel_id);
      if (!trigger?.isVoiceBased()) continue;
      for (const member of trigger.members.values()) {
        if (!member.user.bot) await this.onJoin(member, trigger.id);
      }
    }
  }

  private async onJoin(member: GuildMember, channelId: string): Promise<void> {
    const guild = member.guild;
    if (!(await this.deps.isRegistered(guild.id))) return;
    const hub = hubForTrigger(await this.deps.hubs(guild.id), channelId);
    if (!hub) return;

    const key = `${guild.id}:${member.id}`;
    if (this.pending.has(key)) return;
    this.pending.add(key);
    try {
      // Back to the channel the member already owns, instead of a second one.
      const ownedId = this.deps.store.ownedBy(guild.id, member.id, hub.trigger_channel_id);
      const owned = ownedId ? guild.channels.cache.get(ownedId) : undefined;
      if (ownedId && owned?.isVoiceBased()) {
        await member.voice.setChannel(owned, 'Back to their temporary voice channel');
        return;
      }
      if (ownedId) this.deps.store.remove(guild.id, ownedId);

      const category = guild.channels.cache.get(hub.category_id);
      if (category?.type !== ChannelType.GuildCategory) {
        console.warn(
          `[TempVoice] Category ${hub.category_id} of the hub ${hub.trigger_channel_id} in ${guild.id} is missing.`,
        );
        return;
      }
      const channel = await this.create(category, member, hub);
      this.deps.store.add(guild.id, channel.id, {
        owner_id: member.id,
        trigger_channel_id: hub.trigger_channel_id,
      });
      try {
        await member.voice.setChannel(channel, 'Moved into their temporary voice channel');
      } catch (err) {
        // The member left before the move: nobody will ever join the channel.
        console.warn(`[TempVoice] Could not move ${member.id} into ${channel.id}:`, err);
        await this.deleteIfEmpty(channel);
      }
    } catch (err) {
      console.error(`[TempVoice] Could not create a channel for ${member.id} in ${guild.id}:`, err);
    } finally {
      this.pending.delete(key);
    }
  }

  private async create(
    category: CategoryChannel,
    member: GuildMember,
    hub: VoiceHub,
  ): Promise<VoiceBasedChannel> {
    const inherited: OverwriteSpec[] = [...category.permissionOverwrites.cache.values()].map(
      (overwrite) => ({
        id: overwrite.id,
        type: overwrite.type,
        allow: overwrite.allow.bitfield,
        deny: overwrite.deny.bitfield,
      }),
    );
    const attempt = (manage: boolean) =>
      category.guild.channels.create({
        name: tempChannelName(hub.name_template, member.displayName),
        type: ChannelType.GuildVoice,
        parent: category.id,
        permissionOverwrites: tempChannelOverwrites(inherited, member.id, manage) as OverwriteData[],
        reason: `Temporary voice channel for ${member.user.tag}`,
      });
    try {
      return await attempt(true);
    } catch (err) {
      if (!(err instanceof DiscordAPIError) || err.code !== RESTJSONErrorCodes.MissingPermissions) {
        throw err;
      }
      console.warn(
        `[TempVoice] The bot cannot grant Manage Permissions in ${category.id}; the owner gets the other rights.`,
      );
      return attempt(false);
    }
  }

  /**
   * Deletes a temporary channel nobody but bots is in, and forgets it. A delete Discord refuses
   * keeps the record, so the next leave or the next sweep tries again.
   */
  private async deleteIfEmpty(channel: VoiceBasedChannel): Promise<void> {
    const guildId = channel.guild.id;
    if (!this.deps.store.get(guildId, channel.id)) return;
    if (channel.members.some((member) => !member.user.bot)) return;
    try {
      await channel.delete('Temporary voice channel is empty');
    } catch (err) {
      if (!(err instanceof DiscordAPIError && err.code === RESTJSONErrorCodes.UnknownChannel)) {
        console.warn(`[TempVoice] Could not delete ${channel.id} in ${guildId}:`, err);
        return;
      }
    }
    this.deps.store.remove(guildId, channel.id);
  }
}
