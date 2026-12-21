import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import type {
  BuildVerdict,
  GuildRosterMember,
  GuildRosterView,
  RosterAbsentMember,
  RosterItem,
} from '../../../core/models/api.models';
import { ApiService } from '../../../core/services/api.service';
import { TranslateService } from '../../../core/services/translate.service';
import { DataTable, type DataTableColumn } from '../../../shared/components/data-table/data-table';
import { DataTableCell } from '../../../shared/components/data-table/data-table-cell';
import { Dialog } from '../../../shared/components/dialog/dialog';
import { EquipmentGrid } from '../../../shared/components/equipment-grid/equipment-grid';
import { ErrorState } from '../../../shared/components/error-state/error-state';
import { Loading } from '../../../shared/components/loading/loading';
import { StatusChip } from '../../../shared/components/status-chip/status-chip';
import { SummaryBand, type SummaryItem } from '../../../shared/components/summary-band/summary-band';
import { Tabs, type TabOption } from '../../../shared/components/tabs/tabs';
import { SLOT_LABEL_KEYS } from '../../comps/build-loadouts';
import { CombatPanel } from '../combat-ui/combat-panel';
import {
  SOURCE_LABEL_KEYS,
  STRIP_SLOTS,
  VERDICT_HINT_KEYS,
  VERDICT_LABEL_KEYS,
  VERDICT_ORDER,
  buildCompliancePercent,
  filterMembers,
  itemDisplayName,
  itemIconUrl,
  itemLabel,
  missingBattleCount,
  slotItem,
  toEquipmentSlots,
  verdictTone,
} from './guild-roster.logic';

/** Which roster to show: one battle, or every battle of a fight. */
export interface GuildRosterSource {
  readonly kind: 'battle' | 'fight';
  readonly id: number;
}

/**
 * Our guild's roster of a battle or a fight: who was there, what they did, the build they were
 * seen in, and, when the battle belongs to an event, how that build compares with their seat.
 *
 * Shared by the battle and fight detail pages so both read the same way; the fight version adds
 * how many of the fight's battles each member was in.
 */
@Component({
  selector: 'app-guild-roster',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    CombatPanel,
    DataTable,
    DataTableCell,
    Dialog,
    EquipmentGrid,
    ErrorState,
    Loading,
    StatusChip,
    SummaryBand,
    Tabs,
  ],
  template: `
    @if (loading()) {
      <app-loading [variant]="'table'" [label]="t('common.loading')" />
    } @else if (failed() || !roster()) {
      <app-error-state [message]="t('roster.loadFailed')" [retryLabel]="t('common.retry')" (retry)="load()" />
    } @else if (roster(); as roster) {
      <div class="gr">
        <app-combat-panel
          headingId="guild-roster-summary"
          [heading]="t('roster.title')"
          [hint]="roster.event ? t('roster.hintEvent') : t('roster.hint')"
        >
          @if (roster.event; as event) {
            <a panelActions class="chip" [routerLink]="['/events', event.id]">
              {{ t('roster.comparedWith', { event: event.title }) }}
            </a>
          }
          <app-summary-band [ariaLabel]="t('roster.title')" [items]="summary()" />
          @if (missingBattles() > 0) {
            <p class="gr__notice" role="status">{{ t('roster.notSynced', { count: missingBattles() }) }}</p>
          }
        </app-combat-panel>

        <section class="gr__section" aria-labelledby="guild-roster-members">
          <div class="gr__head">
            <h2 id="guild-roster-members" class="section-title">{{ t('roster.members') }}</h2>
            <p class="hint">{{ t('roster.membersHint') }}</p>
          </div>
          @if (roster.event) {
            <app-tabs
              [variant]="'segmented'"
              [ariaLabel]="t('roster.verdictFilter')"
              [options]="verdictTabs()"
              [active]="verdictFilter()"
              (activeChange)="setVerdictFilter($event)"
            />
          }
          <app-data-table
            [columns]="columns()"
            [rows]="visibleMembers()"
            [trackBy]="trackMember"
            [pageSize]="25"
            [syncUrl]="false"
            [mobileLayout]="'stack'"
            [rowClickable]="true"
            (rowClick)="selected.set($event)"
            [emptyLabel]="'roster.empty'"
            [exportFileName]="exportName()"
            [ariaLabel]="t('roster.members')"
          >
            <ng-template dataTableCell="member" let-row>
              <span class="block min-w-0">
                <span class="font-semibold">{{ row.name }}</span>
                <span class="block hint">{{ row.username ?? t('roster.unlinked') }}</span>
              </span>
            </ng-template>

            <ng-template dataTableCell="build" let-row>
              @if (row.loadout.length > 0) {
                <span class="gr__strip" [attr.aria-label]="buildAria(row.loadout)">
                  @for (slot of stripSlots; track slot) {
                    @if (slotItemOf(row.loadout, slot); as item) {
                      <img
                        class="gr__icon"
                        [class.gr__icon--off]="row.mismatched_slots.includes(slot)"
                        [src]="iconOf(item)"
                        [alt]="labelOf(item)"
                        [title]="t(slotLabels[slot]) + ': ' + labelOf(item)"
                        width="32"
                        height="32"
                        loading="lazy"
                      />
                    } @else {
                      <span class="gr__icon gr__icon--empty" aria-hidden="true"></span>
                    }
                  }
                </span>
              } @else {
                <span class="hint">{{ t('roster.noBuild') }}</span>
              }
            </ng-template>

            <ng-template dataTableCell="assigned" let-row>
              @if (row.assigned; as assigned) {
                <span class="block min-w-0">
                  <span>{{ assigned.name }}</span>
                  @if (assigned.party_name) {
                    <span class="block hint">{{ assigned.party_name }}</span>
                  }
                </span>
              } @else {
                <span class="hint">—</span>
              }
            </ng-template>

            <ng-template dataTableCell="verdict" let-row>
              <span class="block min-w-0">
                <app-status-chip
                  [value]="row.verdict"
                  [label]="verdictLabel(row.verdict)"
                  [toneOverride]="toneOf(row.verdict)"
                />
                @if (row.matched_build) {
                  <span class="block hint">{{ t('roster.usedBuild', { name: row.matched_build.name }) }}</span>
                } @else if (row.verdict === 'similar') {
                  <span class="block hint">{{ t('roster.differsIn', { slots: slotNames(row.mismatched_slots) }) }}</span>
                }
              </span>
            </ng-template>

            <ng-template dataTableCell="kda" let-row>
              <span class="num">{{ row.kills }} / {{ row.deaths }} / {{ row.assists }}</span>
            </ng-template>

            <ng-template dataTableCell="fame" let-row>
              <span class="num">{{ compact(row.kill_fame) }}</span>
            </ng-template>

            <ng-template dataTableCell="ip" let-row>
              <span class="num">{{ row.item_power > 0 ? round(row.item_power) : '—' }}</span>
            </ng-template>

            <ng-template dataTableCell="battles" let-row>
              <span class="num">{{ row.battles_present }} / {{ roster.stored_battle_ids.length }}</span>
            </ng-template>
          </app-data-table>
        </section>

        @if (roster.absent.length > 0) {
          <section class="gr__section" aria-labelledby="guild-roster-absent">
            <div class="gr__head">
              <h2 id="guild-roster-absent" class="section-title">{{ t('roster.absent') }}</h2>
              <p class="hint">{{ t('roster.absentHint') }}</p>
            </div>
            <app-data-table
              [columns]="absentColumns"
              [rows]="roster.absent"
              [trackBy]="trackAbsent"
              [pageSize]="25"
              [hideSearch]="true"
              [syncUrl]="false"
              [mobileLayout]="'stack'"
              [ariaLabel]="t('roster.absent')"
            />
          </section>
        }
      </div>

      @if (selected(); as member) {
        <app-dialog
          [title]="member.name"
          [subtitle]="member.username ?? t('roster.unlinked')"
          size="lg"
          (closed)="selected.set(null)"
        >
          <div class="gr__detail">
            <p class="gr__verdict">
              <app-status-chip
                [value]="member.verdict"
                [label]="verdictLabel(member.verdict)"
                [toneOverride]="toneOf(member.verdict)"
              />
              <span>{{ t(verdictHints[member.verdict]) }}</span>
            </p>
            @if (member.weapons_seen.length > 1) {
              <p class="hint">{{ t('roster.weaponsSeen', { weapons: weaponNames(member.weapons_seen) }) }}</p>
            }
            <div class="gr__gear">
              <app-combat-panel
                [level]="3"
                [heading]="t('roster.observed')"
                [hint]="member.loadout_source ? t(sourceLabels[member.loadout_source], { count: member.observations }) : t('roster.noBuild')"
              >
                @if (member.loadout.length > 0) {
                  <app-equipment-grid [items]="slotsOf(member.loadout)" />
                } @else {
                  <p class="hint">{{ t('roster.noBuildHint') }}</p>
                }
              </app-combat-panel>
              @if (member.assigned; as assigned) {
                <app-combat-panel
                  [level]="3"
                  [heading]="t('roster.planned')"
                  [hint]="assigned.party_name ? assigned.name + ' · ' + assigned.party_name : assigned.name"
                >
                  <app-equipment-grid [items]="slotsOf(assigned.items)" />
                </app-combat-panel>
              }
            </div>
          </div>
        </app-dialog>
      }
    }
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    @layer components {
      .gr {
        display: flex;
        flex-direction: column;
        gap: 1.5rem;
        min-width: 0;
      }
      .gr__section {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        min-width: 0;
      }
      .gr__head {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }
      .gr__notice {
        margin: 0;
        color: var(--color-text-muted);
        font-size: var(--ui-text-sm);
      }
      .gr__strip {
        display: inline-flex;
        gap: 0.25rem;
      }
      .gr__icon {
        display: inline-block;
        width: 2rem;
        height: 2rem;
        border: 1px solid transparent;
        border-radius: var(--radius-sm, 6px);
        background: var(--color-surface-muted, var(--color-surface));
      }
      /* A slot the seat's build planned differently: outlined, with the slot named beside the verdict. */
      .gr__icon--off {
        border-color: var(--color-warning);
      }
      .gr__icon--empty {
        border: 1px dashed var(--color-border);
        background: transparent;
      }
      .gr__detail {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }
      .gr__verdict {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem;
        margin: 0;
      }
      .gr__gear {
        display: grid;
        gap: 1rem;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr));
      }
    }
  `,
})
export class GuildRoster {
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);
  protected readonly t = this.translate.t.bind(this.translate);

  /** Whether {@link entityId} is a battle id or a fight id. */
  readonly kind = input.required<GuildRosterSource['kind']>();
  readonly entityId = input.required<number>();

  private readonly source = computed<GuildRosterSource>(
    () => ({ kind: this.kind(), id: this.entityId() }),
    { equal: (a, b) => a.kind === b.kind && a.id === b.id },
  );

  protected readonly roster = signal<GuildRosterView | null>(null);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly verdictFilter = signal<BuildVerdict | 'all'>('all');
  protected readonly selected = signal<GuildRosterMember | null>(null);

  protected readonly stripSlots = STRIP_SLOTS;
  protected readonly slotLabels = SLOT_LABEL_KEYS;
  protected readonly verdictHints = VERDICT_HINT_KEYS;
  protected readonly sourceLabels = SOURCE_LABEL_KEYS;
  protected readonly iconOf = itemIconUrl;
  protected readonly labelOf = itemLabel;
  protected readonly slotItemOf = slotItem;
  protected readonly slotsOf = toEquipmentSlots;
  protected readonly toneOf = verdictTone;

  private loadSeq = 0;

  constructor() {
    effect(() => {
      const source = this.source();
      untracked(() => void this.load(source));
    });
  }

  async load(source: GuildRosterSource = this.source()): Promise<void> {
    const seq = ++this.loadSeq;
    this.loading.set(true);
    this.failed.set(false);
    const path =
      source.kind === 'battle' ? `api/battles/${source.id}/roster` : `api/fights/${source.id}/roster`;
    try {
      const roster = await firstValueFrom(this.api.get<GuildRosterView>(path));
      if (seq !== this.loadSeq) return;
      this.roster.set(roster);
      this.verdictFilter.set('all');
    } catch {
      if (seq !== this.loadSeq) return;
      this.failed.set(true);
    } finally {
      if (seq === this.loadSeq) this.loading.set(false);
    }
  }

  protected readonly visibleMembers = computed(() =>
    filterMembers(this.roster()?.members ?? [], this.verdictFilter()),
  );

  protected readonly missingBattles = computed(() => {
    const roster = this.roster();
    return roster ? missingBattleCount(roster) : 0;
  });

  protected readonly summary = computed<SummaryItem[]>(() => {
    const roster = this.roster();
    if (!roster) return [];
    const members = roster.members;
    const kills = members.reduce((sum, m) => sum + m.kills, 0);
    const deaths = members.reduce((sum, m) => sum + m.deaths, 0);
    const seen = members.filter((m) => m.loadout.length > 0).length;
    const items: SummaryItem[] = [
      { label: this.t('roster.present'), value: members.length },
      { label: this.t('battles.kills'), value: kills },
      { label: this.t('roster.deaths'), value: deaths },
      {
        label: this.t('roster.buildsSeen'),
        value: `${seen} / ${members.length}`,
        hint: this.t('roster.buildsSeenHint'),
      },
    ];
    if (roster.event) {
      const compliance = buildCompliancePercent(roster.verdicts);
      items.push(
        {
          label: this.t('roster.compliance'),
          value: compliance === null ? '—' : `${compliance}%`,
          hint: this.t('roster.complianceHint', {
            right: roster.verdicts.exact + roster.verdicts.similar,
            wrong: roster.verdicts.other_build + roster.verdicts.wrong,
          }),
          tone: compliance === null ? 'default' : compliance >= 80 ? 'success' : compliance >= 50 ? 'warning' : 'danger',
        },
        {
          label: this.t('roster.absent'),
          value: roster.absent.length,
          hint: this.t('roster.noSeatCount', { count: roster.verdicts.no_seat }),
          tone: roster.absent.length > 0 ? 'warning' : 'default',
        },
      );
    }
    return items;
  });

  protected readonly verdictTabs = computed<TabOption[]>(() => {
    const roster = this.roster();
    if (!roster) return [];
    return [
      { id: 'all', label: this.t('roster.allVerdicts'), count: roster.members.length },
      ...VERDICT_ORDER.filter((verdict) => roster.verdicts[verdict] > 0).map((verdict) => ({
        id: verdict,
        label: this.t(VERDICT_LABEL_KEYS[verdict]),
        count: roster.verdicts[verdict],
      })),
    ];
  });

  protected setVerdictFilter(id: string): void {
    this.verdictFilter.set(id === 'all' ? 'all' : (id as BuildVerdict));
  }

  protected readonly columns = computed<readonly DataTableColumn<GuildRosterMember>[]>(() => {
    const roster = this.roster();
    const columns: DataTableColumn<GuildRosterMember>[] = [
      {
        key: 'member',
        label: 'common.player',
        sortable: true,
        searchable: true,
        accessor: (m) => `${m.name} ${m.username ?? ''}`.trim(),
        exportValue: (m) => m.name,
        comparator: (a, b) => a.name.localeCompare(b.name),
      },
      {
        key: 'build',
        label: 'roster.build',
        exportValue: (m) => m.loadout.map((item) => item.item_type).join(' '),
      },
    ];
    if (roster?.event) {
      columns.push(
        {
          key: 'assigned',
          label: 'roster.seat',
          sortable: true,
          searchable: true,
          accessor: (m) => m.assigned?.name ?? '',
        },
        {
          key: 'verdict',
          label: 'roster.verdictColumn',
          sortable: true,
          accessor: (m) => this.t(VERDICT_LABEL_KEYS[m.verdict]),
          comparator: (a, b) => VERDICT_ORDER.indexOf(a.verdict) - VERDICT_ORDER.indexOf(b.verdict),
        },
      );
    }
    columns.push(
      {
        key: 'kda',
        label: 'roster.kda',
        sortable: true,
        align: 'right',
        accessor: (m) => m.kills,
        exportValue: (m) => `${m.kills}/${m.deaths}/${m.assists}`,
      },
      { key: 'fame', label: 'battles.fame', sortable: true, align: 'right', accessor: (m) => m.kill_fame },
      { key: 'ip', label: 'roster.itemPower', sortable: true, align: 'right', accessor: (m) => Math.round(m.item_power) },
    );
    if (this.source().kind === 'fight') {
      columns.push({
        key: 'battles',
        label: 'roster.battles',
        sortable: true,
        align: 'right',
        accessor: (m) => m.battles_present,
      });
    }
    return columns;
  });

  protected readonly absentColumns: readonly DataTableColumn<RosterAbsentMember>[] = [
    {
      key: 'username',
      label: 'common.username',
      sortable: true,
      accessor: (m) => m.username,
      comparator: (a, b) => a.username.localeCompare(b.username),
    },
    { key: 'build', label: 'roster.seat', sortable: true, accessor: (m) => m.build_name ?? '—' },
    { key: 'party', label: 'roster.party', sortable: true, accessor: (m) => m.party_name ?? '—' },
  ];

  protected readonly exportName = computed(() => {
    const source = this.source();
    return `${source.kind}-${source.id}-roster`;
  });

  protected readonly trackMember = (m: GuildRosterMember) => m.albion_player_id ?? m.name;
  protected readonly trackAbsent = (m: RosterAbsentMember) => m.user_id;

  protected verdictLabel(verdict: BuildVerdict): string {
    return this.t(VERDICT_LABEL_KEYS[verdict]);
  }

  protected buildAria(items: readonly RosterItem[]): string {
    return items
      .filter((item) => (STRIP_SLOTS as readonly string[]).includes(item.slot))
      .map((item) => itemLabel(item))
      .join(', ');
  }

  protected slotNames(slots: readonly string[]): string {
    return slots
      .map((slot) => this.t(SLOT_LABEL_KEYS[slot as keyof typeof SLOT_LABEL_KEYS]))
      .join(', ');
  }

  protected weaponNames(weapons: readonly string[]): string {
    return weapons.map(itemDisplayName).join(', ');
  }

  protected compact(value: number): string {
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
    if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
    return value.toLocaleString();
  }

  protected round(value: number): number {
    return Math.round(value);
  }
}
