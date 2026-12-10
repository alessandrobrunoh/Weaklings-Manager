import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { TranslateService } from '../../../core/services/translate.service';
import type { TranslationKey } from '../../../i18n/en';
import type {
  AlbionLogParseResult,
  AlbionLogRowError,
} from '../../utils/albion-log-import';

/**
 * Live preview of a pasted Albion log, under the import textarea.
 *
 * Shows the detected format, how many rows are ready, each row error with its line (rows) or
 * item (JSON) number, and the first parsed rows. Renders nothing while the text is empty.
 *
 * @example
 * <app-albion-log-preview [result]="parsed()" statusId="import-status" />
 */
@Component({
  selector: 'app-albion-log-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
    }
    .albion-log-preview {
      display: grid;
      gap: 0.5rem;
    }
    .albion-log-preview__status {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
      margin: 0;
      font-size: var(--ui-text-sm);
      color: var(--color-text-secondary);
    }
    .albion-log-preview__status--bad {
      color: var(--color-error);
    }
    .albion-log-preview__errors {
      display: grid;
      gap: 0.25rem;
      max-height: 9rem;
      overflow: auto;
      margin: 0;
      padding: 0.5rem 0.75rem;
      list-style: none;
      border: 1px solid var(--color-error);
      border-radius: var(--radius-inputs);
      font-size: var(--ui-text-xs);
      color: var(--color-text);
    }
    .albion-log-preview__where {
      font-weight: 600;
      color: var(--color-error);
    }
    .albion-log-preview__table {
      max-height: 12rem;
      overflow: auto;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-inputs);
    }
    .albion-log-preview__table td {
      white-space: nowrap;
    }
  `,
  template: `
    @if (result().format; as format) {
      <div class="albion-log-preview">
        <p
          class="albion-log-preview__status"
          [class.albion-log-preview__status--bad]="!ok()"
          role="status"
          [attr.id]="statusId() || null"
        >
          <span class="chip chip--neutral">{{ format === 'json' ? t('logImport.formatJson') : t('logImport.formatRows') }}</span>
          <span>{{ statusText() }}</span>
        </p>

        @if (shownErrors().length > 0) {
          <ul class="albion-log-preview__errors scrollbar-thin" [attr.aria-label]="t('logImport.errorsTitle')">
            @for (error of shownErrors(); track error.position) {
              <li>
                <span class="albion-log-preview__where">{{ where(error.position) }}</span>
                · {{ errorText(error) }}
              </li>
            }
            @if (hiddenErrors() > 0) {
              <li class="hint">{{ t('logImport.moreErrors', { count: hiddenErrors() }) }}</li>
            }
          </ul>
        }

        @if (sampleRows().length > 0) {
          <div class="albion-log-preview__table scrollbar-thin">
            <table class="table">
              <caption class="sr-only">{{ t('logImport.previewTitle') }}</caption>
              <thead>
                <tr>
                  <th scope="col">{{ t('common.date') }}</th>
                  <th scope="col">{{ t('common.player') }}</th>
                  <th scope="col">{{ t('logImport.reason') }}</th>
                  <th scope="col" class="num">{{ t('common.amount') }}</th>
                </tr>
              </thead>
              <tbody>
                @for (row of sampleRows(); track row.position) {
                  <tr>
                    <td class="num">{{ row.date }}</td>
                    <td>{{ row.player }}</td>
                    <td>{{ row.reason }}</td>
                    <td class="num">{{ amount(row.amount) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          @if (result().rows.length > sampleRows().length) {
            <p class="hint">{{ t('logImport.previewMore', { shown: sampleRows().length, count: result().rows.length }) }}</p>
          }
        }
      </div>
    }
  `,
})
export class AlbionLogPreview {
  private readonly translate = inject(TranslateService);

  readonly result = input.required<AlbionLogParseResult>();
  /** Id of the status line, so the textarea can point `aria-describedby` at it. */
  readonly statusId = input('');
  /** Parsed rows shown in the sample table. */
  readonly sampleSize = input(5);
  /** Row errors listed before "…and n more". */
  readonly errorLimit = input(20);

  protected readonly t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  protected readonly ok = computed(() => {
    const result = this.result();
    return !result.fatal && result.errors.length === 0 && result.rows.length > 0;
  });

  protected readonly statusText = computed(() => {
    const result = this.result();
    switch (result.fatal) {
      case 'invalidJson':
        return this.t('logImport.invalidJson');
      case 'notArray':
        return this.t('logImport.notArray');
      case 'tooManyRows':
        return this.t('logImport.tooManyRows', { max: result.maxRows ?? 0, count: result.total });
      default:
        break;
    }
    if (result.total === 0) {
      return this.t('logImport.noRows');
    }
    return result.errors.length > 0
      ? this.t('logImport.readyWithErrors', { count: result.rows.length, errors: result.errors.length })
      : this.t('logImport.ready', { count: result.rows.length });
  });

  protected readonly shownErrors = computed(() => this.result().errors.slice(0, this.errorLimit()));
  protected readonly hiddenErrors = computed(() => this.result().errors.length - this.shownErrors().length);
  protected readonly sampleRows = computed(() => this.result().rows.slice(0, this.sampleSize()));

  protected where(position: number): string {
    return this.result().format === 'json'
      ? this.t('logImport.item', { n: position })
      : this.t('logImport.line', { n: position });
  }

  protected errorText(error: AlbionLogRowError): string {
    const detail = error.detail ?? '';
    switch (error.code) {
      case 'columns':
        return this.t('logImport.error.columns', { count: detail });
      case 'notRow':
        return this.t('logImport.error.notRow');
      case 'missing':
        return this.t('logImport.error.missing', { field: detail });
      case 'date':
        return this.t('logImport.error.date', { value: detail });
      case 'amount':
        return this.t('logImport.error.amount', { value: detail });
      case 'zeroAmount':
        return this.t('logImport.error.zeroAmount');
      case 'playerLength':
        return this.t('logImport.error.playerLength');
      case 'reasonLength':
        return this.t('logImport.error.reasonLength');
    }
  }

  protected amount(value: string): string {
    const parsed = Number(value);
    return Number.isFinite(parsed)
      ? new Intl.NumberFormat(this.translate.locale(), { maximumFractionDigits: 2, signDisplay: 'exceptZero' }).format(parsed)
      : value;
  }
}
