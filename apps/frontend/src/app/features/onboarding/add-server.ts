import { COMPACT_FEATURE_STYLES } from '../compact-feature.styles';
import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import type { RegisterableGuild } from '../../core/models/api.models';
import { discordGuildIconUrl } from '../../core/models/api.models';
import { AuthService } from '../../core/services/auth.service';
import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { EmptyState } from '../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../shared/components/error-state/error-state';
import { Icon, type IconName } from '../../shared/components/icon/icon';
import { Loading } from '../../shared/components/loading/loading';
import { PageHeader } from '../../shared/components/page-header/page-header';

/** One step of the setup wizard. */
interface Step {
  readonly icon: IconName;
  readonly titleKey: TranslationKey;
  readonly bodyKey: TranslationKey;
}

const STEPS: readonly Step[] = [
  { icon: 'discord', titleKey: 'addServer.step1.title', bodyKey: 'addServer.step1.body' },
  { icon: 'plus', titleKey: 'addServer.step2.title', bodyKey: 'addServer.step2.body' },
  { icon: 'shield', titleKey: 'addServer.step3.title', bodyKey: 'addServer.step3.body' },
  { icon: 'sparkles', titleKey: 'addServer.step4.title', bodyKey: 'addServer.step4.body' },
  { icon: 'users', titleKey: 'addServer.step5.title', bodyKey: 'addServer.step5.body' },
];

const FAQ: readonly { readonly q: TranslationKey; readonly a: TranslationKey }[] = [
  { q: 'addServer.faq.q1', a: 'addServer.faq.a1' },
  { q: 'addServer.faq.q2', a: 'addServer.faq.a2' },
  { q: 'addServer.faq.q3', a: 'addServer.faq.a3' },
];

/**
 * "Add a server" wizard, reached from the server switcher. Drawn in the auth pages' visual
 * language (big rounded rows, one red action, the Discord button for the invite).
 *
 * One step is shown at a time. Desktop: a vertical stepper (number + title) on the left of
 * the wizard card and the step panel on the right, with the requirements and FAQ in a side
 * column. Phone: the stepper becomes a row of numbered 44px dots above the panel. Step 1
 * invites the bot, step 2 lists the Discord servers the session can register (clicking one
 * opens the tenant wizard), and the last steps point at the modules and members. Load
 * failures are shown with a retry, never as an empty list.
 */
@Component({
  selector: 'app-add-server',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, ErrorState, Icon, Loading, PageHeader, RouterLink],
  styles: [COMPACT_FEATURE_STYLES, `
    :host {
      display: block;
    }

    .layout {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 1.5rem;
      align-items: start;
    }

    .side {
      display: flex;
      flex-direction: column;
      gap: 1.5rem;
      min-width: 0;
    }

    .panel {
      box-sizing: border-box;
      min-width: 0;
      padding: 1.25rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-panels, 16px);
      background: var(--color-surface);
    }

    .eyebrow-label {
      margin: 0;
      font-size: var(--ui-text-xs);
      font-weight: 700;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--color-primary-text, var(--color-primary));
    }

    .card-title {
      margin: 0;
      font-size: 1.125rem;
      font-weight: 700;
      color: var(--color-text);
    }

    /* Wizard ------------------------------------------------------------------------- */

    .wizard {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 1.25rem;
    }

    .progress-head {
      display: flex;
      flex-direction: column;
      gap: 0.625rem;
    }

    .progress {
      height: 0.25rem;
      border-radius: var(--radius-full, 999px);
      background: var(--color-surface-3, var(--color-surface-2));
      overflow: hidden;
    }

    .progress__fill {
      display: block;
      height: 100%;
      border-radius: inherit;
      background: var(--color-primary);
      transition: width 200ms ease;
    }

    .steps {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    /* Each step is a 44px tap target; the title shows next to the number from 48rem. */
    .step-dot {
      display: inline-flex;
      align-items: center;
      gap: 0.75rem;
      min-width: 2.75rem;
      min-height: 2.75rem;
      padding: 0;
      border: 0;
      border-radius: var(--radius-cards);
      background: transparent;
      color: var(--color-text-secondary);
      font: inherit;
      text-align: left;
      cursor: pointer;
    }

    .step-dot__num {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      width: 2.75rem;
      height: 2.75rem;
      box-sizing: border-box;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-full, 999px);
      background: var(--color-surface-2);
      font-size: var(--ui-text-md);
      font-weight: 700;
      transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
    }

    .step-dot__title {
      display: none;
      min-width: 0;
      font-size: var(--ui-text-md);
      font-weight: 600;
    }

    .step-dot:hover .step-dot__num {
      border-color: var(--color-border-strong, var(--color-border));
      color: var(--color-text);
    }

    .step-dot:focus-visible {
      outline: var(--focus-ring);
      outline-offset: 2px;
    }

    .step-dot--done .step-dot__num {
      border-color: color-mix(in oklab, var(--color-success) 45%, transparent);
      background: var(--color-success-container);
      color: var(--color-success);
    }

    .step-dot--current {
      color: var(--color-text);
    }

    .step-dot--current .step-dot__num {
      border-color: var(--color-primary);
      background: var(--color-primary);
      color: var(--color-on-primary);
    }

    .step-panel {
      display: flex;
      flex-direction: column;
      gap: 1.25rem;
      min-width: 0;
    }

    .step__head {
      display: flex;
      align-items: flex-start;
      gap: 0.875rem;
    }

    .step__icon {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      width: 2.75rem;
      height: 2.75rem;
      border-radius: var(--radius-md, 10px);
      background: var(--color-surface-2);
      color: var(--color-primary-text, var(--color-primary));
    }

    .step__title {
      margin: 0;
      font-size: 1.375rem;
      font-weight: 700;
      line-height: 1.25;
      color: var(--color-text);
    }

    .step__body {
      margin: 0.375rem 0 0;
      font-size: 1rem;
      font-weight: 500;
      line-height: 1.55;
      color: var(--color-text-secondary);
    }

    .invite {
      min-height: 3.25rem;
      padding: 0.875rem 1.375rem;
      border-radius: 0.875rem;
      font-size: 1rem;
    }

    .step-nav {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 0.5rem;
      padding-top: 1.25rem;
      border-top: 1px solid var(--color-border);
    }

    /* Server rows ---------------------------------------------------------------------- */

    .guild-list {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .guild-row {
      display: flex;
      align-items: center;
      gap: 0.875rem;
      box-sizing: border-box;
      width: 100%;
      min-height: 3.75rem;
      padding: 0.75rem 1rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-cards);
      background: var(--color-surface-2);
      color: var(--color-text);
      font: inherit;
      text-align: left;
      cursor: pointer;
      transition: background-color 120ms ease, border-color 120ms ease;
    }

    .guild-row:hover {
      border-color: var(--color-border-strong, var(--color-border));
      background: var(--color-surface-3, var(--color-surface-2));
    }

    .guild-row:focus-visible {
      outline: var(--focus-ring);
      outline-offset: 2px;
    }

    .guild-row__avatar {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      width: 2.5rem;
      height: 2.5rem;
      overflow: hidden;
      border-radius: var(--radius-md, 10px);
      background: var(--color-surface);
      font-weight: 700;
      color: var(--color-text-secondary);
    }

    .guild-row__avatar img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }

    .guild-row__name {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 1rem;
      font-weight: 600;
    }

    .guild-row__action {
      display: inline-flex;
      flex: none;
      align-items: center;
      gap: 0.25rem;
      font-size: var(--ui-text-md);
      font-weight: 700;
      color: var(--color-primary-text, var(--color-primary));
    }

    /* Side column ---------------------------------------------------------------------- */

    .checks {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      margin: 1rem 0 0;
      padding: 0;
      list-style: none;
    }

    .checks li {
      display: flex;
      align-items: flex-start;
      gap: 0.625rem;
      font-size: var(--ui-text-md);
      font-weight: 500;
      line-height: 1.45;
      color: var(--color-text-secondary);
    }

    .checks__icon {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      width: 1.375rem;
      height: 1.375rem;
      border-radius: var(--radius-full, 999px);
      background: var(--color-success-container);
      color: var(--color-success);
    }

    .faq {
      border-top: 1px solid var(--color-border);
    }

    .faq:first-of-type {
      margin-top: 0.75rem;
    }

    .faq summary {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      min-height: 2.75rem;
      cursor: pointer;
      font-size: var(--ui-text-md);
      font-weight: 600;
      color: var(--color-text);
      list-style: none;
    }

    .faq summary::-webkit-details-marker {
      display: none;
    }

    .faq summary:focus-visible {
      outline: var(--focus-ring);
      outline-offset: 2px;
    }

    .faq__chevron {
      flex: none;
      color: var(--color-text-tertiary);
      transition: transform 150ms ease;
    }

    .faq[open] .faq__chevron {
      transform: rotate(180deg);
    }

    .faq__answer {
      margin: 0 0 0.875rem;
      font-size: var(--ui-text-md);
      line-height: 1.55;
      color: var(--color-text-secondary);
    }

    @media (min-width: 48rem) {
      .panel {
        padding: 1.5rem;
      }

      .wizard {
        grid-template-columns: 13.5rem minmax(0, 1fr);
        gap: 2rem;
      }

      .progress-head {
        grid-column: 1 / -1;
      }

      .steps {
        flex-direction: column;
        flex-wrap: nowrap;
        gap: 0.375rem;
      }

      .step-dot {
        width: 100%;
        padding-right: 0.5rem;
      }

      .step-dot--current {
        background: var(--color-surface-2);
      }

      .step-dot__title {
        display: block;
      }
    }

    @media (min-width: 80rem) {
      .layout {
        grid-template-columns: minmax(0, 1fr) 22rem;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .step-dot__num,
      .guild-row,
      .progress__fill,
      .faq__chevron {
        transition: none;
      }
    }
  `],
  template: `
    <div class="flex flex-col gap-6 pb-8">
      <app-page-header [title]="t('addServer.title')" [subtitle]="t('addServer.intro')" />

      <div class="layout">
        <section class="panel" aria-labelledby="add-server-steps-title">
          <div class="wizard">
            <div class="progress-head">
              <h2 id="add-server-steps-title" class="eyebrow-label">{{ t('addServer.stepsTitle') }}</h2>
              <div
                class="progress"
                role="progressbar"
                [attr.aria-label]="t('addServer.progressLabel')"
                aria-valuemin="1"
                [attr.aria-valuemax]="steps.length"
                [attr.aria-valuenow]="current() + 1"
                [attr.aria-valuetext]="progressText()"
              >
                <span class="progress__fill" [style.width.%]="progressPercent()"></span>
              </div>
              <p class="m-0 text-sm font-medium text-[var(--color-text-secondary)]">{{ progressText() }}</p>
            </div>

            <nav [attr.aria-label]="t('addServer.progressLabel')">
              <ol class="steps">
                @for (step of steps; track step.titleKey; let i = $index) {
                  <li>
                    <button
                      type="button"
                      class="step-dot"
                      [class.step-dot--done]="i < current()"
                      [class.step-dot--current]="i === current()"
                      [attr.aria-current]="i === current() ? 'step' : null"
                      [attr.aria-label]="stepLabel(i)"
                      (click)="goTo(i)"
                    >
                      <span class="step-dot__num" aria-hidden="true">
                        @if (i < current()) {
                          <app-icon name="check" size="1rem" />
                        } @else {
                          {{ i + 1 }}
                        }
                      </span>
                      <span class="step-dot__title" aria-hidden="true">{{ t(step.titleKey) }}</span>
                    </button>
                  </li>
                }
              </ol>
            </nav>

            <article class="step-panel" aria-labelledby="add-server-step-title">
              <div class="step__head">
                <span class="step__icon" aria-hidden="true">
                  <app-icon [name]="activeStep().icon" size="1.25rem" />
                </span>
                <div class="min-w-0">
                  <h3 id="add-server-step-title" class="step__title">{{ t(activeStep().titleKey) }}</h3>
                  <p class="step__body">{{ t(activeStep().bodyKey) }}</p>
                </div>
              </div>

              @switch (current()) {
                @case (0) {
                  @if (inviteUrl(); as url) {
                    <div>
                      <a class="btn btn--discord invite" [href]="url" target="_blank" rel="noopener noreferrer">
                        <app-icon name="discord" size="1.25rem" />
                        {{ t('addServer.inviteCta') }}
                        <app-icon name="arrow-right" size="1rem" />
                      </a>
                    </div>
                  } @else if (inviteError()) {
                    <app-error-state
                      [message]="t('addServer.inviteUnavailable')"
                      [retryLabel]="t('common.retry')"
                      (retry)="retryInvite()"
                    />
                  } @else {
                    <p class="m-0 text-sm text-[var(--color-text-tertiary)]" aria-live="polite">
                      {{ t('common.loading') }}
                    </p>
                  }
                }

                @case (1) {
                  @if (loadingGuilds()) {
                    <app-loading variant="lines" [rows]="3" />
                  } @else if (guildsFailed()) {
                    <app-error-state
                      [message]="t('addServer.guildsError')"
                      [retryLabel]="t('common.retry')"
                      (retry)="reloadGuilds()"
                    />
                  } @else if (guilds().length === 0) {
                    <app-empty-state compact icon="users" [message]="t('addServer.noGuilds')" />
                  } @else {
                    <div class="flex flex-col gap-2">
                      <p class="label m-0">{{ t('addServer.yourServers') }}</p>
                      <ul class="guild-list" role="list">
                        @for (guild of guilds(); track guild.id) {
                          <li>
                            <button type="button" class="guild-row" (click)="register(guild)">
                              <span class="guild-row__avatar" aria-hidden="true">
                                @if (iconUrl(guild); as src) {
                                  <img [src]="src" alt="" />
                                } @else {
                                  {{ initial(guild.name) }}
                                }
                              </span>
                              <span class="guild-row__name">{{ guild.name }}</span>
                              <span class="guild-row__action">
                                {{ t('addServer.registerAction') }}
                                <app-icon name="arrow-right" size="0.875rem" />
                              </span>
                            </button>
                          </li>
                        }
                      </ul>
                    </div>
                  }
                }

                @case (3) {
                  <div class="flex flex-wrap gap-2">
                    <a class="btn btn--soft" routerLink="/admin/features">{{ t('nav.admin.features') }}</a>
                    <a class="btn btn--soft" routerLink="/admin/roles">{{ t('nav.admin.roles') }}</a>
                    <a class="btn btn--soft" routerLink="/admin/discord">{{ t('nav.admin.discord') }}</a>
                  </div>
                }
              }

              <div class="step-nav">
                <button
                  type="button"
                  class="btn btn--ghost"
                  [disabled]="current() === 0"
                  (click)="previous()"
                >
                  <app-icon name="chevron-left" size="1rem" />
                  {{ t('addServer.back') }}
                </button>
                @if (isLast()) {
                  <a class="btn btn--primary" routerLink="/dashboard">
                    {{ t('addServer.finish') }}
                    <app-icon name="arrow-right" size="1rem" />
                  </a>
                } @else {
                  <button type="button" class="btn btn--primary" (click)="next()">
                    {{ t('common.next') }}
                    <app-icon name="chevron-right" size="1rem" />
                  </button>
                }
              </div>
            </article>
          </div>
        </section>

        <aside class="side">
          <section class="panel" aria-labelledby="add-server-requirements">
            <h2 id="add-server-requirements" class="card-title">{{ t('addServer.requirements.title') }}</h2>
            <ul class="checks" role="list">
              @for (key of requirementKeys; track key) {
                <li>
                  <span class="checks__icon" aria-hidden="true"><app-icon name="check" size="0.8125rem" /></span>
                  <span>{{ t(key) }}</span>
                </li>
              }
            </ul>
          </section>

          <section class="panel" aria-labelledby="add-server-faq">
            <h2 id="add-server-faq" class="card-title">{{ t('addServer.faq.title') }}</h2>
            @for (entry of faq; track entry.q) {
              <details class="faq">
                <summary>
                  {{ t(entry.q) }}
                  <app-icon class="faq__chevron" name="chevron-down" size="1rem" />
                </summary>
                <p class="faq__answer">{{ t(entry.a) }}</p>
              </details>
            }
          </section>
        </aside>
      </div>
    </div>
  `,
})
export class AddServer implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);

  protected readonly steps = STEPS;
  protected readonly faq = FAQ;
  protected readonly requirementKeys: readonly TranslationKey[] = [
    'addServer.requirements.manageGuild',
    'addServer.requirements.albionGuild',
    'addServer.requirements.oneTenant',
  ];

  /** Index of the step on screen (0-based). */
  protected readonly current = signal(0);
  protected readonly activeStep = computed(() => STEPS[this.current()]);
  protected readonly isLast = computed(() => this.current() === STEPS.length - 1);
  protected readonly progressPercent = computed(() => ((this.current() + 1) / STEPS.length) * 100);
  protected readonly progressText = computed(() =>
    this.t('addServer.progress', { current: this.current() + 1, total: STEPS.length }),
  );

  protected readonly guilds = signal<RegisterableGuild[]>([]);
  protected readonly loadingGuilds = signal(true);
  protected readonly guildsFailed = signal(false);
  protected readonly inviteUrl = signal<string | null>(null);
  protected readonly inviteError = signal(false);

  protected t = (key: TranslationKey, params?: Record<string, string | number>) =>
    this.translate.t(key, params);

  async ngOnInit(): Promise<void> {
    await Promise.all([this.loadGuilds(), this.loadInvite()]);
  }

  protected goTo(index: number): void {
    if (index >= 0 && index < STEPS.length) {
      this.current.set(index);
    }
  }

  protected next(): void {
    this.goTo(this.current() + 1);
  }

  protected previous(): void {
    this.goTo(this.current() - 1);
  }

  protected stepLabel(index: number): string {
    const step = STEPS[index];
    return this.t('addServer.stepAria', { n: index + 1, title: this.t(step.titleKey) });
  }

  protected iconUrl(guild: RegisterableGuild): string | null {
    return discordGuildIconUrl(guild.id, guild.icon_hash);
  }

  protected initial(name: string): string {
    const trimmed = name.trim();
    return trimmed ? trimmed.charAt(0).toUpperCase() : '?';
  }

  protected async register(guild: RegisterableGuild): Promise<void> {
    await this.router.navigate(['/register-tenant'], {
      queryParams: { guild: guild.id, name: guild.name },
    });
  }

  protected async reloadGuilds(): Promise<void> {
    this.loadingGuilds.set(true);
    this.guildsFailed.set(false);
    await this.loadGuilds();
  }

  protected async retryInvite(): Promise<void> {
    this.inviteError.set(false);
    await this.loadInvite();
  }

  private async loadGuilds(): Promise<void> {
    try {
      this.guilds.set(await this.auth.registerableGuilds());
    } catch {
      this.guilds.set([]);
      this.guildsFailed.set(true);
    } finally {
      this.loadingGuilds.set(false);
    }
  }

  private async loadInvite(): Promise<void> {
    try {
      this.inviteUrl.set((await this.auth.botInvite()).url);
    } catch {
      this.inviteError.set(true);
    }
  }
}
