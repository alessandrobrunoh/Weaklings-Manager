import type { SplitSummary } from '../../core/models/api.models';

export function canActOnSplit(
  split: Pick<SplitSummary, 'created_by_id'>,
  currentUserId: number | undefined,
  hasGlobalPermission: boolean,
): boolean {
  return hasGlobalPermission || (currentUserId !== undefined && split.created_by_id === currentUserId);
}

/** An open split with no tab yet: it can be requested, but not completed until it gets one. */
export function needsTab(
  split: Pick<SplitSummary, 'status' | 'archived_at' | 'island_tab_id'>,
): boolean {
  return (
    (split.status === 'pending' || split.status === 'awaiting_event') &&
    !split.archived_at &&
    !split.island_tab_id
  );
}

/** Pending splits the caller can complete now: theirs (or any with `splits.edit`), stored in a tab. */
export function actionablePendingSplits<
  T extends Pick<
    SplitSummary,
    'created_by_id' | 'status' | 'archived_at' | 'origin_read_only' | 'island_tab_id'
  >,
>(
  splits: readonly T[],
  currentUserId: number | undefined,
  hasGlobalPermission: boolean,
  isAllianceTenant: boolean,
): T[] {
  return splits.filter(
    (split) =>
      !isAllianceTenant &&
      !split.origin_read_only &&
      split.status === 'pending' &&
      !split.archived_at &&
      !!split.island_tab_id &&
      canActOnSplit(split, currentUserId, hasGlobalPermission),
  );
}
