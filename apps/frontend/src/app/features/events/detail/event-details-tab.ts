import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import type { EventDetailView } from '../../../core/models/api.models';
import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import { StatusChip } from '../../../shared/components/status-chip/status-chip';

/**
 * "Details" tab: the event's description and facts (date, mass and start time, comp, caller,
 * status, regear, call to arms, player cap). Managers get the party structure editor projected
 * below the facts.
 */
@Component({
  selector: 'app-event-details-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [StatusChip],
  template: `
    @let detail = event();
    <section class="details" aria-labelledby="details-title">
      <h2 id="details-title" class="details__title">{{ t('events.page.detailsTitle') }}</h2>
      <div class="details__card">
        @if (detail.description) {
          <p class="details__description">{{ detail.description }}</p>
        }
        <dl class="details__facts">
          <div>
            <dt>{{ t('events.lobby.date') }}</dt>
            <dd>{{ day(detail.start_time_utc ?? detail.event_date_utc) }}</dd>
          </div>
          <div>
            <dt>{{ t('events.lobby.mass') }}</dt>
            <dd>{{ time(detail.mass_time_utc ?? detail.event_date_utc) }}</dd>
          </div>
          <div>
            <dt>{{ t('events.lobby.start') }}</dt>
            <dd>{{ time(detail.start_time_utc ?? detail.event_date_utc) }}</dd>
          </div>
          <div>
            <dt>{{ t('events.lobby.comp') }}</dt>
            <dd>{{ detail.active_comp_name || detail.comp_name || t('events.detail.no_comp_linked') }}</dd>
          </div>
          <div data-event-caller>
            <dt>{{ t('events.caller.label') }}</dt>
            <dd>
              {{ callerLabel() }}
              <span class="details__hint">{{ t('events.caller.hint') }}</span>
            </dd>
          </div>
          <div>
            <dt>{{ t('common.status') }}</dt>
            <dd><app-status-chip [value]="detail.status" /></dd>
          </div>
          @if (countdown()) {
            <div>
              <dt>{{ t('events.page.whenLabel') }}</dt>
              <dd>{{ countdown() }}</dd>
            </div>
          }
          <div>
            <dt>{{ t('events.regear') }}</dt>
            <dd>{{ detail.regear ? t('common.yes') : t('common.no') }}</dd>
          </div>
          <div>
            <dt>{{ t('events.call_to_arms') }}</dt>
            <dd>{{ detail.call_to_arms ? t('common.yes') : t('common.no') }}</dd>
          </div>
          @if (detail.min_sets) {
            <div>
              <dt>{{ t('events.create.minSets') }}</dt>
              <dd class="num">{{ detail.min_sets }}</dd>
            </div>
          }
          @if (detail.player_cap) {
            <div>
              <dt>{{ t('events.page.playerCap') }}</dt>
              <dd>{{ detail.player_cap }}</dd>
            </div>
          }
          <div>
            <dt>{{ t('events.page.signedUp') }}</dt>
            <dd>{{ detail.participants.length }}</dd>
          </div>
        </dl>
      </div>
    </section>
    <ng-content />
  `,
  styles: `
    :host {
      display: grid;
      gap: 2.5rem;
    }
    .details {
      display: grid;
      gap: 1rem;
    }
    .details__title {
      margin: 0;
      color: var(--color-text);
      font-size: 1.375rem;
      font-weight: 700;
    }
    .details__card {
      display: grid;
      gap: 1.25rem;
      padding: 1.5rem;
      border-radius: var(--radius-panels);
      background: var(--color-surface);
    }
    .details__description {
      margin: 0;
      color: var(--color-text-secondary);
      font-size: 1rem;
      white-space: pre-line;
    }
    .details__facts {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
      gap: 1.25rem 1.5rem;
      margin: 0;
    }
    .details__facts dt {
      color: var(--color-text-tertiary);
      font-size: 0.75rem;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .details__facts dd {
      margin: 0.25rem 0 0;
      color: var(--color-text);
      font-size: 0.9375rem;
      font-weight: 600;
    }
    .details__hint {
      display: block;
      margin-top: 0.25rem;
      color: var(--color-text-secondary);
      font-size: 0.75rem;
      font-weight: 500;
    }
  `,
})
export class EventDetailsTab {
  private readonly translate = inject(TranslateService);

  readonly event = input.required<EventDetailView>();
  readonly callerLabel = input('');
  /** "Starts in …" while scheduled; empty otherwise. */
  readonly countdown = input('');

  protected day(iso: string): string {
    return new Date(iso).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  }

  protected time(iso: string): string {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);
}
