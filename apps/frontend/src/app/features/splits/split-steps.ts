import type { SplitSummary } from '../../core/models/api.models';

/** An open split older than this many days is flagged on the list. */
export const STALE_AFTER_DAYS = 5;

const DEFAULT_SPLIT_FEE = 15;

/** The four things an open split needs before it can be paid out. */
export interface SplitSteps {
  readonly tab: boolean;
  readonly value: boolean;
  readonly people: boolean;
  readonly event: boolean;
}

/** The one thing to do next on an open split, from the caller's point of view. */
export type SplitNextAction = 'wait-event' | 'assign-tab' | 'set-value' | 'add-people' | 'finish' | 'open';

type SplitMoney = Pick<
  SplitSummary,
  'net_value' | 'estimated_market_value' | 'market_tax' | 'repair_value' | 'bags_value' | 'fee'
>;

/** Net shared by the participants: the stored net, or `(loot × (1 − tax) − repairs + bags) × (1 − fee)`. */
export function splitNet(split: SplitMoney): number {
  if (split.net_value !== null && split.net_value !== undefined) {
    return Number(split.net_value);
  }
  const loot = Number(split.estimated_market_value) * (1 - Number(split.market_tax ?? 0) / 100);
  return Math.max(
    0,
    (loot - Number(split.repair_value) + Number(split.bags_value)) *
      (1 - Number(split.fee ?? DEFAULT_SPLIT_FEE) / 100),
  );
}

export function splitSteps(
  split: SplitMoney & Pick<SplitSummary, 'island_tab_id' | 'status' | 'participant_count'>,
  participantCount = split.participant_count,
): SplitSteps {
  return {
    tab: !!split.island_tab_id,
    value: splitNet(split) > 0,
    people: participantCount > 0,
    event: split.status !== 'awaiting_event',
  };
}

/**
 * What to do next on an open split. Waiting for the event comes first (nothing can be paid
 * before it ends); then the missing tab, value and people, in that order; then finishing.
 * Someone who may not act on the split can only open it.
 */
export function nextSplitAction(steps: SplitSteps, canAct: boolean): SplitNextAction {
  if (!steps.event) return 'wait-event';
  if (!canAct) return 'open';
  if (!steps.tab) return 'assign-tab';
  if (!steps.value) return 'set-value';
  if (!steps.people) return 'add-people';
  return 'finish';
}

/** Whole days between `iso` and `now`; 0 for an invalid date. */
export function ageInDays(iso: string, now: number = Date.now()): number {
  const time = new Date(iso).getTime();
  return Number.isNaN(time) ? 0 : Math.max(0, Math.floor((now - time) / 86_400_000));
}

/** The largest whole unit (day, hour, minute) between `time` and `now`. */
function ageParts(time: number, now: number): [number, 'day' | 'hour' | 'minute'] {
  const minutes = Math.max(0, Math.floor((now - time) / 60_000));
  if (minutes >= 1440) return [Math.floor(minutes / 1440), 'day'];
  if (minutes >= 60) return [Math.floor(minutes / 60), 'hour'];
  return [Math.max(1, minutes), 'minute'];
}

function formatAgeIn(
  iso: string,
  locale: string,
  now: number,
  unitDisplay: 'long' | 'narrow',
): string {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return '—';
  const [value, unit] = ageParts(time, now);
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay }).format(value);
}

/** `6 days`, `1 day`, `4 hours`, `12 minutes`: how long ago `iso` was, without "ago". */
export function formatAge(iso: string, locale: string, now: number = Date.now()): string {
  return formatAgeIn(iso, locale, now, 'long');
}

/** `6d`, `3h`, `12m`: the compact age used on tab cards. */
export function formatShortAge(iso: string, locale: string, now: number = Date.now()): string {
  return formatAgeIn(iso, locale, now, 'narrow');
}

/** `18.2m`, `950k`, `1.4b`: a compact silver amount for summaries. */
export function formatCompactSilver(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 })
    .format(value)
    .toLowerCase();
}

/** `Dec 3`, the short date used on split rows. */
export function formatShortDate(iso: string | null | undefined, locale: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}
