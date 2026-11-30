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

/** Reward kinds the backend accepts (`pass.rs`, `KINDS`). */
export const PASS_REWARD_KINDS = [
  'title',
  'discord_role',
  'silver',
  'item',
  'buff',
  'achievement',
  'other',
] as const;

export type PassRewardKind = (typeof PASS_REWARD_KINDS)[number];

/** Kinds the system grants on its own when the level is reached; the rest go to the queue. */
export const AUTOMATIC_REWARD_KINDS: readonly PassRewardKind[] = ['buff', 'achievement'];

/** Discord snowflake as the backend validates it: 17-20 digits. */
export const SNOWFLAKE_PATTERN = '^[0-9]{17,20}$';

export function isSnowflake(value: string): boolean {
  return /^[0-9]{17,20}$/.test(value);
}
