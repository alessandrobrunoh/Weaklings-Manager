import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { CombatPanel } from './combat-panel';

@Component({
  imports: [CombatPanel],
  template: `
    <app-combat-panel heading="Matchup" hint="Both sides" headingId="matchup">
      <button panelActions type="button">Act</button>
      <p class="body">Body</p>
    </app-combat-panel>
    <app-combat-panel [level]="3" heading="Inner" [flush]="true">x</app-combat-panel>
    <app-combat-panel>Plain</app-combat-panel>
  `,
})
class Host {}

describe('CombatPanel', () => {
  it('labels the section with its heading and projects actions and body', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const [first, second, third] = [...fixture.nativeElement.querySelectorAll('section')] as HTMLElement[];

    expect(first.getAttribute('aria-labelledby')).toBe('matchup');
    expect(first.querySelector('h2#matchup')?.textContent?.trim()).toBe('Matchup');
    expect(first.querySelector('.cp__hint')?.textContent?.trim()).toBe('Both sides');
    expect(first.querySelector('.cp__actions button')).not.toBeNull();
    expect(first.querySelector('.cp__body .body')).not.toBeNull();

    expect(second.querySelector('h3')).not.toBeNull();
    expect(second.classList).toContain('cp--flush');
    expect(second.getAttribute('aria-labelledby')).toBe(second.querySelector('h3')?.id);

    expect(third.getAttribute('aria-labelledby')).toBeNull();
    expect(third.querySelector('.cp__head')).toBeNull();
  });
});
