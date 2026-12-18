import type { SplitSummary } from '../../core/models/api.models';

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

/**
 * Pending splits the caller can complete now, stored in a tab. Completing needs `splits.edit`:
 * having created the split (by hand or through an event) gives no right over it.
 */
export function actionablePendingSplits<
  T extends Pick<SplitSummary, 'status' | 'archived_at' | 'origin_read_only' | 'island_tab_id'>,
>(splits: readonly T[], canEdit: boolean, isAllianceTenant: boolean): T[] {
  if (!canEdit || isAllianceTenant) return [];
  return splits.filter(
    (split) =>
      !split.origin_read_only &&
      split.status === 'pending' &&
      !split.archived_at &&
      !!split.island_tab_id,
  );
}
