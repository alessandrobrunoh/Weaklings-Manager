import type { components } from '../../core/models/api.gen';

/**
 * Progression admin contracts, taken straight from the generated OpenAPI schemas so the level-anchored
 * ranks, the Guild Pass and the forecast stay in step with the backend.
 */
type Schemas = components['schemas'];

export type ProgressionSettings = Schemas['ProgressionSettingsView'];
export type ProgressionSettingsUpdate = Schemas['UpdateProgressionSettingsRequest'];
/** A guild rank; `min_level` is the anchor and `min_xp` is derived from the curve on output. */
export type GuildRank = Schemas['GuildRankView'];
export type ForecastActivityView = Schemas['ForecastActivityView'];
export type ForecastMemberActivity = Schemas['ForecastMemberActivity'];
export type PassReward = Schemas['PassRewardView'];
export type PassRewardUpsert = Schemas['UpsertPassRewardRequest'];
export type PassDeliveryQueueItem = Schemas['PassDeliveryQueueItem'];
export type PassDeliveryRecord = Schemas['RecordPassDeliveryRequest'];
export type BuffDefinition = Schemas['BuffDefinitionView'];
export type AchievementDefinition = Schemas['AchievementDefinitionView'];
export type SeasonReward = Schemas['SeasonRewardView'];
export type SeasonRewardUpsert = Schemas['UpsertSeasonRewardRequest'];
export type GrantSeasonRewards = Schemas['GrantSeasonRewardsView'];
export type InventoryItem = Schemas['InventoryItemView'];
export type InventoryItemCreate = Schemas['CreateInventoryItemRequest'];
export type InventoryItemUpdate = Schemas['UpdateInventoryItemRequest'];

/** Reward kinds the backend accepts (`pass.rs`, `KINDS`). */
export const PASS_REWARD_KINDS = [
  'item',
  'regear',
  'build',
  'silver',
  'title',
  'discord_role',
  'buff',
  'achievement',
  'other',
] as const;

export type PassRewardKind = (typeof PASS_REWARD_KINDS)[number];

/** Kinds that name an Albion item (`item_identifier`) and a quantity. */
export const ITEM_REWARD_KINDS: readonly string[] = ['item', 'regear'];

/** How a reward reaches the member: by an officer, or applied by the system. */
export type RewardDelivery = 'manual' | 'automatic';

/**
 * Kinds an officer may switch to automatic delivery (`inventory.rs`, `AUTO_APPLY_KINDS`): the title
 * is recorded, the Discord role assigned, the regears credited and the silver paid.
 */
export const AUTO_APPLY_KINDS: readonly string[] = ['silver', 'title', 'discord_role', 'regear'];

/**
 * Kinds the backend always delivers automatically, whatever the editor sends: Guild Pass buffs and
 * achievements are granted when the level is reached, without a claim.
 */
export const ALWAYS_AUTOMATIC_KINDS: readonly string[] = ['buff', 'achievement'];

/**
 * Delivery a reward gets when its kind is picked: regears and silver are applied by the system, a
 * Discord role once a role is chosen, titles and everything else stay manual.
 */
export function defaultDelivery(kind: string, discordRoleId = ''): RewardDelivery {
  if (ALWAYS_AUTOMATIC_KINDS.includes(kind) || kind === 'regear' || kind === 'silver') {
    return 'automatic';
  }
  return kind === 'discord_role' && discordRoleId.trim() !== '' ? 'automatic' : 'manual';
}

/** The delivery a saved reward reads as; unknown values fall back to manual. */
export function toDelivery(value: string | null | undefined): RewardDelivery {
  return value === 'automatic' ? 'automatic' : 'manual';
}

/** Season-end reward kinds (`season_rewards.rs`). */
export const SEASON_REWARD_KINDS = [
  'item',
  'regear',
  'build',
  'silver',
  'buff',
  'title',
  'discord_role',
  'other',
] as const;

/** Inventory item kinds (`inventory.rs`, `KINDS`). */
export const INVENTORY_KINDS = [
  'item',
  'regear',
  'build',
  'silver',
  'title',
  'discord_role',
  'buff',
  'other',
] as const;

/** Inventory statuses: available → requested (by the owner) → delivered (by an officer). */
export const INVENTORY_STATUSES = ['available', 'requested', 'delivered'] as const;

/** Stand-in for "no last level" (`max_level = 0`), matching the backend's internal cap. */
export const UNLIMITED_LEVEL = 100_000;

/** Highest level a rank or reward may use: the saved cap, or no practical limit when it is `0`. */
export function levelCap(maxLevel: number): number {
  return maxLevel > 0 ? maxLevel : UNLIMITED_LEVEL;
}

/** Albion item id as the backend accepts it: letters, digits, `_` and `@`, at most 80, upper-cased. */
export function normalizeItemId(value: string): string {
  return value.trim().toUpperCase();
}

export function isItemId(value: string): boolean {
  return /^[A-Z0-9_@]{1,80}$/.test(value);
}

/** Discord snowflake as the backend validates it: 17-20 digits. */
export const SNOWFLAKE_PATTERN = '^[0-9]{17,20}$';

export function isSnowflake(value: string): boolean {
  return /^[0-9]{17,20}$/.test(value);
}
