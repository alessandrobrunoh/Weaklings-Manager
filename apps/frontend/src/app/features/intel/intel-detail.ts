import { DecimalPipe } from '@angular/common';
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

import { AuthService } from '../../core/services/auth.service';
import { IntelService } from '../../core/services/intel.service';
import { ToastService } from '../../core/services/toast.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import type { ScoutedCompDetail, SimilarityHit } from '../../core/models/api.models';
import { Checkbox } from '../../shared/components/checkbox/checkbox';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { Meter } from '../../shared/components/meter/meter';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { RoleTag, roleLabelKey, toObservedRole } from '../../shared/components/role-tag/role-tag';
import { StatusChip } from '../../shared/components/status-chip/status-chip';
import { WeaponIcon } from '../../shared/components/weapon-icon/weapon-icon';
import { IntelFormat } from './intel-format';
import { IntelStats, type IntelStatItem } from './intel-stats';

/**
 * Dossier for one scouted enemy composition.
 *
 * Reads as an intelligence brief rather than a data dump: what they field,
 * what has actually beaten them, and how confident any of it is. Where the
 * kill feed only sampled part of the enemy force, that is stated on the page
 * instead of being smoothed over — an officer picking a counter needs to know
 * whether they are reading evidence or inference.
 */
@Component({
  selector: 'app-intel-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Checkbox,
    DecimalPipe,
    EmptyState,
    ErrorState,
    Icon,
    IntelStats,
    Loading,
    Meter,
    PageHeader,
    RoleTag,
    RouterLink,
    StatusChip,
    WeaponIcon,
  ],
  styleUrls: ['./intel-ui.css'],
  styles: `
    .battle-chip {
      color: var(--color-text-secondary);
      text-decoration: none;
      transition:
        background-color 150ms ease,
        color 150ms ease;
    }
    .battle-chip:hover {
      background: var(--color-surface-3, var(--color-surface-2));
      color: var(--color-text);
    }
    .battle-chip:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .recommended {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      margin-bottom: 1rem;
      padding: 1rem;
      border: 1px solid color-mix(in oklab, var(--color-success) 40%, transparent);
      border-radius: var(--radius-lg);
      background: var(--color-success-container);
    }
    .recommended__label {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      color: var(--color-success);
      font-size: var(--ui-text-2xs, 0.6875rem);
      font-weight: 700;
      letter-spacing: 0.09em;
      text-transform: uppercase;
    }
    .edit-grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 1rem;
    }
    @media (min-width: 40rem) {
      .edit-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .edit-grid__wide {
        grid-column: 1 / -1;
      }
    }
    .check-row {
      display: inline-flex;
      align-items: center;
      gap: 0.625rem;
      align-self: end;
      min-height: 2.75rem;
      font-size: var(--ui-text-md, 0.875rem);
      font-weight: 600;
    }
  `,
  template: `
    @if (loading()) {
      <app-loading />
    } @else if (loadFailed()) {
      <app-error-state [message]="t('common.error')" [retryLabel]="t('common.retry')" (retry)="load()" />
    } @else if (!scout()) {
      <app-empty-state icon="alert" [message]="t('intel.detail.notFound')" />
    } @else {
      @if (scout(); as s) {
        <a class="i-back" routerLink="/intel/opponents">
          <app-icon name="chevron-left" size="1rem" />
          {{ t('intel.opponents.back') }}
        </a>

        <app-page-header [title]="s.opponent_guild_name" [subtitle]="s.name">
          <span headerActions class="inline-flex flex-wrap items-center gap-2">
            <app-status-chip [value]="s.category" />
            @if (s.is_archived) {
              <span class="chip">{{ t('intel.detail.archived') }}</span>
            }
          </span>
          <!-- The header does not project nested control-flow blocks, so they sit in one projected container. -->
          <ng-container ngProjectAs="[pageActions]">
            @if (canManage()) {
              @if (editing()) {
                <button type="button" class="btn btn--ghost" [disabled]="saving()" (click)="cancelEdit()">
                  {{ t('common.cancel') }}
                </button>
                <button type="button" class="btn btn--primary" [disabled]="saving()" (click)="saveEdit()">
                  <app-icon name="check" size="1rem" />
                  {{ t('common.save') }}
                </button>
              } @else {
                <button type="button" class="btn btn--soft" (click)="startEdit()">
                  <app-icon name="edit" size="1rem" />
                  {{ t('common.edit') }}
                </button>
              }
            }
          </ng-container>
        </app-page-header>

        <div class="i-page">
          @if (editing()) {
            <section class="i-card" [attr.aria-label]="t('common.edit')">
              <div class="edit-grid">
                <label class="i-field">
                  <span class="i-field__label">{{ t('common.name') }}</span>
                  <input class="input" type="text" [value]="draftName()" (input)="onDraftName($event)" />
                </label>
                <div class="check-row">
                  <app-checkbox
                    inputId="intel-detail-archived"
                    [label]="t('intel.detail.archive')"
                    [checked]="draftArchived()"
                    (checkedChange)="draftArchived.set($event)"
                  />
                </div>
                <label class="i-field edit-grid__wide">
                  <span class="i-field__label">{{ t('intel.detail.notes') }}</span>
                  <textarea class="textarea" rows="3" [value]="draftNotes()" (input)="onDraftNotes($event)"></textarea>
                </label>
              </div>
            </section>
          } @else if (s.notes) {
            <section class="i-card" aria-labelledby="intel-sd-notes">
              <div class="i-card__head">
                <h2 class="i-card__title" id="intel-sd-notes">{{ t('intel.detail.notes') }}</h2>
              </div>
              <p class="i-note whitespace-pre-wrap">{{ s.notes }}</p>
            </section>
          }

          <app-intel-stats [items]="stats(s)" />

          @if (!s.full_weapon_coverage) {
            <p class="i-callout i-callout--warning" role="note">
              <app-icon name="alert" size="1rem" class="mt-0.5 shrink-0" />
              <span>
                {{ t('intel.partialCoverage') }} — {{ s.weapon_sample_size }}/{{ s.player_count }}.
                {{ t('intel.partialCoverageHint') }}
              </span>
            </p>
          }

          @if (s.source_battle_ids && s.source_battle_ids.length > 0) {
            <section class="i-card" aria-labelledby="intel-sd-battles">
              <div class="i-card__head">
                <h2 class="i-card__title" id="intel-sd-battles">{{ t('intel.detail.battles') }}</h2>
                <span class="i-note i-note--small tabular-nums">
                  {{ t('intel.detail.battlesLinked', { n: s.source_battle_ids.length }) }}
                </span>
              </div>
              <ul class="i-chips">
                @for (battleId of s.source_battle_ids; track battleId) {
                  <li>
                    <a class="chip battle-chip tabular-nums" [routerLink]="['/battles', battleId]">
                      <app-icon name="swords" size="0.75rem" />
                      #{{ battleId }}
                    </a>
                  </li>
                }
              </ul>
            </section>
          }

          <div class="i-grid i-grid--2">
            <section class="i-card" aria-labelledby="intel-sd-roles">
              <div class="i-card__head">
                <h2 class="i-card__title" id="intel-sd-roles">{{ t('intel.detail.roles') }}</h2>
              </div>
              <div class="i-meters">
                @for (role of roleRows(); track role.name) {
                  <app-meter
                    [label]="roleName(role.name)"
                    [value]="role.count"
                    [max]="s.player_count"
                    [display]="role.count.toString()"
                  />
                }
              </div>
            </section>

            <section class="i-card" aria-labelledby="intel-sd-weapons">
              <div class="i-card__head">
                <h2 class="i-card__title" id="intel-sd-weapons">{{ t('intel.detail.weapons') }}</h2>
              </div>
              @if (weaponRows().length === 0) {
                <p class="i-empty">—</p>
              } @else {
                <div class="i-meters">
                  @for (weapon of weaponRows(); track weapon.name) {
                    <app-meter
                      [label]="prettyWeapon(weapon.name)"
                      [value]="weapon.count"
                      [max]="s.weapon_sample_size || 1"
                      [display]="weapon.count.toString()"
                      tone="neutral"
                    />
                  }
                </div>
              }
            </section>

            <section class="i-card" aria-labelledby="intel-sd-counters">
              <div class="i-card__head">
                <h2 class="i-card__title" id="intel-sd-counters">{{ t('intel.detail.counters') }}</h2>
              </div>
              @if (s.recommended_counter; as best) {
                <div class="recommended">
                  <span class="recommended__label">
                    <app-icon name="check" size="0.75rem" />
                    {{ t('intel.detail.recommended') }}
                  </span>
                  <a class="i-link" [routerLink]="['/comps', best.comp_id]">{{ best.comp_name }}</a>
                  <span class="i-row__meta tabular-nums">
                    {{ best.wins }}–{{ best.losses }} · {{ best.win_rate | number: '1.0-0' }}%
                  </span>
                </div>
              } @else {
                <div class="mb-4">
                  <p class="i-empty">{{ t('intel.detail.noCounter') }}</p>
                </div>
              }

              <ul class="i-rows">
                @for (row of s.matchups; track row.our_comp_id) {
                  <li>
                    <a class="i-row" [routerLink]="['/comps', row.our_comp_id]">
                      <span class="i-row__title">{{ row.our_comp_name }}</span>
                      <span class="i-row__value">
                        <span class="i-good">{{ row.wins }}</span>
                        <span class="i-faint"> / </span>
                        <span class="i-bad">{{ row.losses }}</span>
                      </span>
                    </a>
                  </li>
                }
              </ul>
            </section>

            <section class="i-card" aria-labelledby="intel-sd-similar">
              <div class="i-card__head">
                <h2 class="i-card__title" id="intel-sd-similar">{{ t('intel.detail.similar') }}</h2>
              </div>
              @if (similar().length === 0) {
                <p class="i-empty">—</p>
              } @else {
                <ul class="i-rows">
                  @for (hit of similar(); track hit.id) {
                    <li>
                      <a class="i-row" [routerLink]="['/intel/opponents/scouts', hit.id]">
                        <span class="i-row__title">{{ hit.name }}</span>
                        <span class="i-row__value" [style.color]="simColor(hit)">
                          {{ hit.score }}%{{ hit.full_weapon_coverage ? '' : '*' }}
                        </span>
                      </a>
                    </li>
                  }
                </ul>
                @if (hasSampledSimilarity()) {
                  <p class="i-note i-note--small mt-3">* {{ t('intel.partialCoverage') }}</p>
                }
              }
            </section>
          </div>

          <section class="i-section" aria-labelledby="intel-sd-roster">
            <div class="i-section__head">
              <h2 class="i-section__title" id="intel-sd-roster">{{ t('intel.detail.roster') }}</h2>
            </div>
            <div class="i-card">
              <div class="i-table">
                <table class="table">
                  <thead>
                    <tr>
                      <th scope="col">{{ t('common.player') }}</th>
                      <th scope="col">{{ t('common.role') }}</th>
                      <th scope="col">{{ t('intel.detail.weapons') }}</th>
                      <th scope="col" class="i-num">{{ t('intel.detail.itemPower') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (player of s.players; track player.name) {
                      <tr>
                        <th scope="row">{{ player.name }}</th>
                        <td>
                          <span class="inline-flex items-center gap-1">
                            @if (knownRole(player.role)) {
                              <app-role-tag [role]="observed(player.role)" />
                            } @else {
                              <span class="capitalize">{{ player.role.replace('_', ' ') }}</span>
                            }
                            @if (player.role_inferred) {
                              <!-- decorative=false: the default hides the icon from
                                   the accessibility tree via aria-hidden, which
                                   would silently swallow this aria-label too — the
                                   "inferred, not observed" signal is real content
                                   here, not decoration. -->
                              <app-icon
                                name="info"
                                size="0.875rem"
                                class="i-faint"
                                [decorative]="false"
                                [attr.aria-label]="t('intel.detail.inferredRole')"
                              />
                            }
                          </span>
                        </td>
                        <td>
                          @if (player.weapon) {
                            <span class="i-weapon i-muted">
                              <app-weapon-icon size="sm" [weaponKey]="player.weapon" [fallback]="prettyWeapon(player.weapon).charAt(0)" />
                              {{ prettyWeapon(player.weapon) }}
                            </span>
                          } @else {
                            <span class="i-faint">—</span>
                          }
                        </td>
                        <td class="i-num">{{ player.item_power | number: '1.0-0' }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </div>
      }
    }
  `,
})
export class IntelDetailPage {
  private readonly auth = inject(AuthService);
  private readonly intel = inject(IntelService);
  private readonly toasts = inject(ToastService);
  private readonly translate = inject(TranslateService);

  /** Bound from the route via `withComponentInputBinding`. */
  readonly scoutId = input.required<string>();

  protected readonly loading = signal(true);
  protected readonly loadFailed = signal(false);
  protected readonly scout = signal<ScoutedCompDetail | null>(null);
  protected readonly similar = signal<SimilarityHit[]>([]);
  protected readonly editing = signal(false);
  protected readonly saving = signal(false);
  protected readonly draftName = signal('');
  protected readonly draftNotes = signal('');
  protected readonly draftArchived = signal(false);

  protected readonly canManage = computed(() => this.auth.hasPermission('intel.edit'));

  private readonly fmt = inject(IntelFormat);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly observed = toObservedRole;

  protected knownRole(role: string): boolean {
    return toObservedRole(role) !== 'unknown';
  }

  /** A role key of the scout's role tally as a readable name (`battle_mount` becomes "Battle mount"). */
  protected roleName(role: string): string {
    return this.knownRole(role) ? this.t(roleLabelKey(toObservedRole(role))) : this.fmt.role(role);
  }

  /** Players, average IP, threat and source fights, as stat cards. */
  protected stats(scout: ScoutedCompDetail): readonly IntelStatItem[] {
    return [
      { label: this.t('intel.players'), value: this.fmt.int(scout.player_count) },
      { label: this.t('intel.avgIp'), value: this.fmt.int(scout.avg_ip) },
      { label: this.t('intel.threat'), value: scout.threat_score, tone: 'danger' },
      {
        label: this.t('intel.fights'),
        value: this.fmt.int(scout.source_battle_count),
        hint: `${this.t('intel.detail.lastSeen')} ${this.fmt.date(scout.saved_at)}`,
      },
    ];
  }

  protected readonly roleRows = computed(() =>
    Object.entries(this.scout()?.roles ?? {})
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
  );

  protected readonly weaponRows = computed(() =>
    Object.entries(this.scout()?.weapons ?? {})
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
  );

  protected readonly hasSampledSimilarity = computed(() =>
    this.similar().some((hit) => !hit.full_weapon_coverage),
  );

  /** Banding mirrors the reference: strong, plausible, weak. */
  protected simColor(hit: SimilarityHit): string {
    if (hit.score >= 70) {
      return 'var(--color-success)';
    }
    if (hit.score >= 45) {
      return 'var(--color-warning)';
    }
    return 'var(--color-text-secondary)';
  }

  protected prettyWeapon(id: string): string {
    return id
      .replace(/^(MAIN|2H|OFF)_/, '')
      .split('_')
      .map((part) => part.charAt(0) + part.slice(1).toLowerCase())
      .join(' ');
  }

  /**
   * `scoutId` is a route-bound input, not a one-time constructor param.
   * Angular's default route-reuse strategy keeps this component instance
   * alive across navigations within the same route config (e.g. clicking a
   * "similar comp" link from one dossier to another) — without watching
   * the signal here, the URL and `scoutId()` change but the page keeps
   * showing the previous scout until a hard refresh.
   */
  constructor() {
    effect(() => {
      this.scoutId();
      untracked(() => {
        this.editing.set(false);
        void this.load();
      });
    });
  }

  protected startEdit(): void {
    const current = this.scout();
    if (!current || !this.canManage()) {
      return;
    }
    this.draftName.set(current.name);
    this.draftNotes.set(current.notes ?? '');
    this.draftArchived.set(current.is_archived);
    this.editing.set(true);
  }

  protected cancelEdit(): void {
    this.editing.set(false);
  }

  protected onDraftName(event: Event): void {
    this.draftName.set((event.target as HTMLInputElement).value);
  }

  protected onDraftNotes(event: Event): void {
    this.draftNotes.set((event.target as HTMLTextAreaElement).value);
  }


  protected async saveEdit(): Promise<void> {
    const current = this.scout();
    if (!current || !this.canManage()) {
      return;
    }
    this.saving.set(true);
    try {
      const updated = await firstValueFrom(
        this.intel.updateScout(current.id, {
          name: this.draftName().trim() || current.name,
          notes: this.draftNotes(),
          is_archived: this.draftArchived(),
        }),
      );
      this.scout.set(updated);
      this.editing.set(false);
      this.toasts.success(this.t('intel.detail.saved'));
    } catch (error) {
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async load(): Promise<void> {
    const id = Number(this.scoutId());
    if (!Number.isFinite(id)) {
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const detail = await firstValueFrom(this.intel.getScout(id));
      this.scout.set(detail);
      // Secondary and non-blocking: a failure here must not blank the dossier.
      try {
        this.similar.set(await firstValueFrom(this.intel.similarScouts(id)));
      } catch {
        this.similar.set([]);
      }
    } catch (error) {
      this.loadFailed.set(true);
      this.toasts.error(error instanceof Error ? error.message : this.t('common.error'));
      this.scout.set(null);
    } finally {
      this.loading.set(false);
    }
  }
}
