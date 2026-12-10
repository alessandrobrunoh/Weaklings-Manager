import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';

import { TranslateService } from '../../core/services/translate.service';
import type { TranslationKey } from '../../i18n/en';
import { PageHeader } from '../../shared/components/page-header/page-header';
import { Tabs, type TabOption } from '../../shared/components/tabs/tabs';
import { IntelPeriodState } from './intel-period';

/** Tab ids, in display order. The id doubles as the child route path. */
const TABS = ['overview', 'fights', 'mass', 'players', 'comps', 'opponents', 'killboard', 'alliance'] as const;
type IntelTab = (typeof TABS)[number];

/** The path segment under `/intel` for each tab; the overview is the index route. */
const TAB_PATH: Record<IntelTab, string> = {
  overview: '',
  fights: 'fights',
  mass: 'mass',
  players: 'players',
  comps: 'comps',
  opponents: 'opponents',
  killboard: 'killboard',
  alliance: 'alliance',
};

const TAB_LABEL: Record<IntelTab, TranslationKey> = {
  overview: 'intel.hub.tab.overview',
  fights: 'intel.hub.tab.fights',
  mass: 'intel.hub.tab.mass',
  players: 'intel.hub.tab.players',
  comps: 'intel.hub.tab.comps',
  opponents: 'intel.hub.tab.opponents',
  killboard: 'intel.hub.tab.killboard',
  alliance: 'intel.hub.tab.alliance',
};

/**
 * Intel: one section, eight questions. Each statistic lives on exactly one tab.
 *
 * - Overview: how are we doing, and what changed?
 * - Fights: what wins and loses a fight (size, numbers, gear, first blood, healers, flow)?
 * - Mass: when do we play, how many turn up, and who comes?
 * - Players: how is each member doing?
 * - Comps: which comps do well, and against whom?
 * - Opponents: who are we facing, and what do they field?
 * - Kills & deaths: who kills, who dies, with what, and at what gear gap?
 * - Alliance: how much does each guild of our side weigh, and are we better together?
 *
 * The shell owns the page header, the tabs and the shared period; each tab is a child route.
 */
@Component({
  selector: 'app-intel-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageHeader, RouterOutlet, Tabs],
  providers: [IntelPeriodState],
  styles: `
    :host {
      display: block;
      color: var(--color-text);
    }
  `,
  template: `
    <app-page-header [title]="t('intel.hub.title')" [subtitle]="t('intel.hub.subtitle')">
      <app-tabs pageTabs [options]="tabs()" [active]="active()" [ariaLabel]="t('intel.hub.title')" />
    </app-page-header>
    <router-outlet />
  `,
})
export class IntelShell {
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);
  private readonly period = inject(IntelPeriodState);

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );

  protected readonly active = computed<IntelTab>(() => {
    const path = this.url().split('?')[0].split('#')[0];
    const segment = path.replace(/^\/intel\/?/, '').split('/')[0];
    return TABS.find((tab) => TAB_PATH[tab] === segment) ?? 'overview';
  });

  /** Routed tabs: every one is a link, so middle-click and "open in new tab" work. */
  protected readonly tabs = computed<TabOption[]>(() =>
    TABS.map((tab) => ({
      id: tab,
      label: this.t(TAB_LABEL[tab]),
      link: TAB_PATH[tab] === '' ? ['/intel'] : ['/intel', TAB_PATH[tab]],
      queryParams: this.period.queryParams(),
    })),
  );

  protected t = (key: TranslationKey) => this.translate.t(key);
}
