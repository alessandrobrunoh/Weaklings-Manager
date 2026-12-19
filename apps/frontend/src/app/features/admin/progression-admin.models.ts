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

/** Kinds the system grants on its own when the level is reached; the rest are claimed. */
export const AUTOMATIC_REWARD_KINDS: readonly PassRewardKind[] = ['buff', 'achievement'];

/** Kinds that name an Albion item (`item_identifier`) and a quantity. */
export const ITEM_REWARD_KINDS: readonly string[] = ['item', 'regear'];

/** Season-end reward kinds (`season_rewards.rs`). */
export const SEASON_REWARD_KINDS = ['item', 'regear', 'build', 'silver', 'buff', 'title', 'other'] as const;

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
