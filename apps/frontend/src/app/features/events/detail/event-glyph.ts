import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * Icons the event detail design uses that the shared `app-icon` set does not ship (role glyphs,
 * the sign-up and roster actions). Same drawing rules as `app-icon`: a 24px lucide viewBox,
 * `currentColor` strokes, decorative by default.
 */
export type EventGlyphName =
  | 'arrow-left'
  | 'crown'
  | 'heart-pulse'
  | 'megaphone'
  | 'send'
  | 'shuffle'
  | 'star'
  | 'timer'
  | 'wand'
  | 'shield'
  | 'sparkles'
  | 'swords'
  | 'zap'
  | 'mount'
  | 'circle-check'
  | 'grip'
  | 'users'
  | 'ellipsis';

const ROLE_GLYPHS: Readonly<Record<string, EventGlyphName>> = {
  tank: 'shield',
  healer: 'heart-pulse',
  support: 'sparkles',
  dps: 'swords',
  brawler: 'zap',
  battle_mount: 'mount',
};

/** The glyph drawn for a role; unknown roles share the DPS swords. */
export function roleGlyphName(role: string): EventGlyphName {
  return ROLE_GLYPHS[role] ?? 'swords';
}

@Component({
  selector: 'app-event-glyph',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[style.display]': "'inline-flex'",
    '[style.flex-shrink]': "'0'",
    '[style.width]': 'size()',
    '[style.height]': 'size()',
    'aria-hidden': 'true',
  },
  template: `
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      width="100%"
      height="100%"
    >
      @switch (name()) {
        @case ('arrow-left') {
          <path d="m12 19-7-7 7-7" />
          <path d="M19 12H5" />
        }
        @case ('crown') {
          <path d="M11.6 3.3a.5.5 0 0 1 .8 0l3 5.6a1 1 0 0 0 1.5.3l4.3-3.7a.5.5 0 0 1 .8.5l-2.8 10.3a1 1 0 0 1-1 .7H5.8a1 1 0 0 1-1-.7L2 6a.5.5 0 0 1 .8-.5l4.3 3.7a1 1 0 0 0 1.5-.3z" />
          <path d="M5 21h14" />
        }
        @case ('heart-pulse') {
          <path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z" />
          <path d="M3.2 12h6.3l.5-1 2 4.5 2-7 1.5 3.5h5.3" />
        }
        @case ('megaphone') {
          <path d="m3 11 18-5v12L3 14v-3z" />
          <path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" />
        }
        @case ('send') {
          <path d="m22 2-7 20-4-9-9-4Z" />
          <path d="M22 2 11 13" />
        }
        @case ('shuffle') {
          <path d="m18 14 4 4-4 4" />
          <path d="m18 2 4 4-4 4" />
          <path d="M2 18h2a4 4 0 0 0 3.3-1.7l5.4-8.6A4 4 0 0 1 16 6h6" />
          <path d="M2 6h2a4 4 0 0 1 3.6 2.2" />
          <path d="M22 18h-6a4 4 0 0 1-3.3-1.8l-.4-.5" />
        }
        @case ('star') {
          <path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z" />
        }
        @case ('timer') {
          <path d="M10 2h4" />
          <path d="m12 14 3-3" />
          <circle cx="12" cy="14" r="8" />
        }
        @case ('wand') {
          <path d="m21.6 2.4-1.2-1.2a1.2 1.2 0 0 0-1.7 0L2.4 17.4a1.2 1.2 0 0 0 0 1.7l1.2 1.2a1.2 1.2 0 0 0 1.7 0L21.6 4.1a1.2 1.2 0 0 0 0-1.7Z" />
          <path d="m14 7 3 3" />
          <path d="M5 6v4" />
          <path d="M19 14v4" />
          <path d="M10 2v2" />
          <path d="M7 8H3" />
          <path d="M21 16h-4" />
        }
        @case ('shield') {
          <path d="M20 13c0 5-3.5 7.5-7.7 9a1 1 0 0 1-.6 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.2-2.7a1.2 1.2 0 0 1 1.6 0C14.5 3.8 17 5 19 5a1 1 0 0 1 1 1z" />
        }
        @case ('sparkles') {
          <path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3Z" />
          <path d="M20 3v4" />
          <path d="M22 5h-4" />
          <path d="M4 17v2" />
          <path d="M5 18H3" />
        }
        @case ('swords') {
          <path d="M14.5 17.5 3 6V3h3l11.5 11.5" />
          <path d="m13 19 6-6" />
          <path d="m16 16 4 4" />
          <path d="m19 21 2-2" />
          <path d="M14.5 6.5 18 3h3v3l-3.5 3.5" />
          <path d="m5 14 4 4" />
          <path d="m7 17-3 3" />
          <path d="m3 19 2 2" />
        }
        @case ('zap') {
          <path d="M4 14a1 1 0 0 1-.8-1.6l9.9-10.2a.5.5 0 0 1 .9.5l-1.9 6A1 1 0 0 0 13 10h7a1 1 0 0 1 .8 1.6l-9.9 10.2a.5.5 0 0 1-.9-.5l1.9-6A1 1 0 0 0 11 14z" />
        }
        @case ('mount') {
          <path d="M3 21h18" />
          <path d="M5 21V10l7-6 7 6v11" />
          <path d="M9 21v-6h6v6" />
        }
        @case ('circle-check') {
          <circle cx="12" cy="12" r="10" />
          <path d="m9 12 2 2 4-4" />
        }
        @case ('grip') {
          <circle cx="9" cy="5" r="1" />
          <circle cx="9" cy="12" r="1" />
          <circle cx="9" cy="19" r="1" />
          <circle cx="15" cy="5" r="1" />
          <circle cx="15" cy="12" r="1" />
          <circle cx="15" cy="19" r="1" />
        }
        @case ('users') {
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.9" />
          <path d="M16 3.1a4 4 0 0 1 0 7.8" />
        }
        @case ('ellipsis') {
          <circle cx="12" cy="12" r="1" />
          <circle cx="19" cy="12" r="1" />
          <circle cx="5" cy="12" r="1" />
        }
      }
    </svg>
  `,
})
export class EventGlyph {
  readonly name = input.required<EventGlyphName>();
  readonly size = input('1rem');
}
