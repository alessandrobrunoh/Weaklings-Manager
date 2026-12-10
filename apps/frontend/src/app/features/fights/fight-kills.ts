import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import type { FightKillParticipant, FightKillView } from '../../core/models/api.models';
import { TranslateService } from '../../core/services/translate.service';
import { CombatPanel } from '../battles/combat-ui/combat-panel';
import { DataTable, type DataTableColumn } from '../../shared/components/data-table/data-table';
import { DataTableCell } from '../../shared/components/data-table/data-table-cell';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { RoleTag, roleGlyph, toObservedRole } from '../../shared/components/role-tag/role-tag';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { normalizeAlbionEquipmentName } from '../../shared/data/albion-equipment-catalog';
import { type KillFeedFilter, filterKillFeed, killersOfUs } from './fight-combat';

/**
 * The fight's kills: who killed us most, then the full feed.
 *
 * The killer is the backend's credited killer (top damage of the killing
 * side), so support players who only landed the last hit are not blamed; the
 * last hit stays visible as a hint when it differs.
 */
@Component({
  selector: 'app-fight-kills',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CombatPanel, DataTable, DataTableCell, EmptyState, RoleTag, Tabs, WeaponIcon],
  styles: `
    :host {
      display: grid;
      gap: var(--page-gap);
    }
    .kill-party {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      min-width: 0;
    }
    .kill-party__text {
      min-width: 0;
    }
    .kill-party__name {
      display: block;
      overflow: hidden;
      font-weight: 600;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .kill-party__name--ours {
      color: var(--color-primary);
    }
    .kill-party__guild {
      display: block;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .kill-feed {
      display: flex;
      flex-direction: column;
      gap: 1rem;
      min-width: 0;
    }
    .kill-feed__head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 0.75rem 1rem;
    }
    .kill-feed__titles {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      min-width: 0;
    }
  `,
  template: `
    <app-combat-panel
      headingId="fight-killers-title"
      [heading]="t('fights.killers.title')"
      [hint]="t('fights.killers.hint')"
    >
      @if (killers().length > 0) {
        <div class="table-scroll">
          <table class="table">
            <thead>
              <tr>
                <th scope="col">{{ t('common.player') }}</th>
                <th scope="col">{{ t('fights.killers.weapon') }}</th>
                <th scope="col" class="num">{{ t('fights.killers.kills') }}</th>
                <th scope="col" class="num">{{ t('fights.killers.share') }}</th>
              </tr>
            </thead>
            <tbody>
              @for (row of killers(); track row.key) {
                <tr>
                  <th scope="row">
                    <span class="kill-party__name">{{ row.name }}</span>
                    <span class="kill-party__guild hint">{{ row.guildName ?? '—' }}</span>
                  </th>
                  <td>
                    <span class="kill-party">
                      <app-weapon-icon
                        [weaponKey]="row.weapon"
                        size="sm"
                        [fallback]="glyph(row.role)"
                        [alt]="weaponName(row.weapon)"
                      />
                      <app-role-tag [role]="row.role" />
                    </span>
                  </td>
                  <td class="num font-semibold">{{ row.kills }}</td>
                  <td class="num">{{ row.share.toFixed(0) }}%</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      } @else {
        <app-empty-state compact [message]="t('fights.killers.empty')" />
      }
    </app-combat-panel>

    <section class="kill-feed" aria-labelledby="fight-feed-title">
      <div class="kill-feed__head">
        <div class="kill-feed__titles">
          <h2 id="fight-feed-title" class="section-title">{{ t('battles.kill_feed') }}</h2>
          <p class="hint">{{ t('fights.feed.hint') }}</p>
        </div>
        <app-tabs
          [variant]="'segmented'"
          [ariaLabel]="t('fights.feed.filterAria')"
          [options]="filterOptions()"
          [active]="filter()"
          (activeChange)="onFilter($event)"
        />
      </div>

      <app-data-table
        [columns]="columns"
        [rows]="rows()"
        [trackBy]="trackKill"
        [pageSize]="25"
        [hideSearch]="true"
        [syncUrl]="false"
        [ariaLabel]="t('battles.kill_feed')"
        [emptyTitle]="t('fights.feed.empty')"
      >
        <ng-template dataTableCell="time" let-row>
          <span class="num hint">{{ time(row.time) }}</span>
        </ng-template>
        <ng-template dataTableCell="killer" let-row>
          <span class="kill-party">
            <app-weapon-icon
              [weaponKey]="row.killer.weapon"
              size="sm"
              [fallback]="glyph(row.killer.role)"
              [alt]="weaponName(row.killer.weapon)"
            />
            <span class="kill-party__text">
              <span class="kill-party__name" [class.kill-party__name--ours]="row.killer.side === 'friendly'">
                {{ row.killer.name }}
              </span>
              <span class="kill-party__guild hint">
                {{ guildText(row.killer) }}
                @if (row.last_hit) {
                  · {{ t('fights.feed.lastHit', { name: row.last_hit }) }}
                }
              </span>
            </span>
          </span>
        </ng-template>
        <ng-template dataTableCell="victim" let-row>
          <span class="kill-party">
            <app-weapon-icon
              [weaponKey]="row.victim.weapon"
              size="sm"
              [fallback]="glyph(row.victim.role)"
              [alt]="weaponName(row.victim.weapon)"
            />
            <span class="kill-party__text">
              <span class="kill-party__name" [class.kill-party__name--ours]="row.victim.side === 'friendly'">
                {{ row.victim.name }}
              </span>
              <span class="kill-party__guild hint">{{ guildText(row.victim) }}</span>
            </span>
          </span>
        </ng-template>
        <ng-template dataTableCell="item_power" let-row>
          <span class="num">{{ row.victim_item_power > 0 ? row.victim_item_power.toFixed(0) : '—' }}</span>
        </ng-template>
        <ng-template dataTableCell="fame" let-row>
          <span class="num">{{ compact(row.total_kill_fame) }}</span>
        </ng-template>
      </app-data-table>
    </section>
  `,
})
export class FightKills {
  private readonly translate = inject(TranslateService);

  /** `FightDetail.kills`, in time order. */
  readonly kills = input.required<readonly FightKillView[]>();

  protected readonly t = this.translate.t.bind(this.translate);
  protected readonly filter = signal<KillFeedFilter>('all');

  protected readonly killers = computed(() => killersOfUs(this.kills()));
  protected readonly rows = computed(() => filterKillFeed(this.kills(), this.filter()));

  protected readonly filterOptions = computed<readonly TabOption[]>(() => {
    const kills = this.kills();
    return [
      { id: 'all', label: this.t('fights.feed.all'), count: kills.length },
      { id: 'ours', label: this.t('fights.feed.ours'), count: filterKillFeed(kills, 'ours').length },
      { id: 'theirs', label: this.t('fights.feed.theirs'), count: filterKillFeed(kills, 'theirs').length },
    ];
  });

  protected readonly columns: readonly DataTableColumn<FightKillView>[] = [
    {
      key: 'time',
      label: 'fights.feed.time',
      sortable: true,
      accessor: (kill) => kill.time,
      comparator: (a, b) => a.time.localeCompare(b.time),
    },
    {
      key: 'killer',
      label: 'fights.feed.killer',
      sortable: true,
      accessor: (kill) => `${kill.killer.name} ${kill.killer.guild_name ?? ''}`,
      comparator: (a, b) => a.killer.name.localeCompare(b.killer.name),
    },
    {
      key: 'victim',
      label: 'fights.feed.victim',
      sortable: true,
      accessor: (kill) => `${kill.victim.name} ${kill.victim.guild_name ?? ''}`,
      comparator: (a, b) => a.victim.name.localeCompare(b.victim.name),
    },
    {
      key: 'item_power',
      label: 'battles.item_power',
      sortable: true,
      accessor: (kill) => Math.round(kill.victim_item_power),
      comparator: (a, b) => a.victim_item_power - b.victim_item_power,
      align: 'right',
    },
    {
      key: 'fame',
      label: 'battles.kill_fame',
      sortable: true,
      accessor: (kill) => kill.total_kill_fame,
      comparator: (a, b) => a.total_kill_fame - b.total_kill_fame,
      align: 'right',
    },
  ];

  protected readonly trackKill = (kill: FightKillView): number => kill.event_id;

  protected onFilter(id: string): void {
    this.filter.set(id === 'ours' || id === 'theirs' ? id : 'all');
  }

  protected glyph(role: string): string {
    return roleGlyph(toObservedRole(role));
  }

  protected weaponName(weapon: string | null | undefined): string {
    return weapon ? normalizeAlbionEquipmentName(weapon) : '';
  }

  protected guildText(party: FightKillParticipant): string {
    const guild = party.guild_name ?? '—';
    return party.alliance_name ? `${guild} [${party.alliance_name}]` : guild;
  }

  protected time(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return new Intl.DateTimeFormat(this.translate.locale(), { timeStyle: 'medium' }).format(date);
  }

  protected compact(value: number): string {
    return new Intl.NumberFormat(this.translate.locale(), { notation: 'compact', maximumFractionDigits: 1 }).format(
      value,
    );
  }
}
