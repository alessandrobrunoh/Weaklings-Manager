import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TranslateService } from '../../../core/services/translate.service';
import { DateInput } from './date-input';

@Component({
  imports: [DateInput],
  template: `
    <label for="from">From</label>
    <app-date-input
      inputId="from"
      placeholder="Pick a day"
      [value]="value()"
      [min]="min()"
      [max]="max()"
      [required]="required()"
      (valueChange)="changes.push($event); value.set($event)"
    />
  `,
})
class Host {
  readonly value = signal('2026-03-15');
  readonly min = signal('');
  readonly max = signal('');
  readonly required = signal(false);
  readonly changes: string[] = [];
}

@Component({
  imports: [DateInput, ReactiveFormsModule],
  template: `<app-date-input inputId="due" [formControl]="control" />`,
})
class FormHost {
  readonly control = new FormControl('2026-01-02', { nonNullable: true });
}

describe('DateInput', () => {
  let fixture: ComponentFixture<Host>;
  let root: HTMLElement;

  async function render(language: 'en' | 'it' = 'en'): Promise<void> {
    TestBed.configureTestingModule({ imports: [Host], providers: [provideZonelessChangeDetection()] });
    TestBed.inject(TranslateService).use(language);
    fixture = TestBed.createComponent(Host);
    root = fixture.nativeElement;
    document.body.appendChild(root);
    fixture.detectChanges();
    await fixture.whenStable();
  }

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const trigger = () => root.querySelector<HTMLButtonElement>('#from')!;
  const panel = () => root.querySelector<HTMLElement>('.picker__panel');
  const day = (iso: string) => root.querySelector<HTMLButtonElement>(`.cal__day[data-iso="${iso}"]`);

  beforeEach(() => TestBed.resetTestingModule());
  afterEach(() => {
    TestBed.inject(TranslateService).use('en');
    root?.remove();
  });

  it('renders a labelled trigger with the localized value and no native date input', async () => {
    await render();

    expect(root.querySelector('input[type="date"]')).toBeNull();
    expect(trigger().tagName).toBe('BUTTON');
    expect(trigger().getAttribute('aria-haspopup')).toBe('dialog');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(trigger().textContent).toContain('2026');
    expect(trigger().textContent).toContain('15');
  });

  it('opens a calendar on the selected month and picks a day', async () => {
    await render();

    trigger().click();
    await settle();

    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(panel()?.getAttribute('role')).toBe('dialog');
    expect(day('2026-03-15')?.getAttribute('aria-pressed')).toBe('true');
    expect(day('2026-03-15')?.tabIndex).toBe(0);

    day('2026-03-20')!.click();
    await settle();

    expect(fixture.componentInstance.changes).toEqual(['2026-03-20']);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('moves the active day with the arrow keys and PageDown', async () => {
    await render();
    trigger().click();
    await settle();

    const grid = root.querySelector<HTMLElement>('table[role="grid"]')!;
    grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await settle();
    expect(day('2026-03-16')?.tabIndex).toBe(0);

    grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }));
    await settle();
    expect(day('2026-04-16')?.tabIndex).toBe(0);
    expect(fixture.componentInstance.changes).toEqual([]);
  });

  it('closes on Escape, returns focus to the trigger and keeps the event from enclosing dialogs', async () => {
    await render();
    trigger().click();
    await settle();

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    let reachedParent = false;
    const listener = () => (reachedParent = true);
    root.addEventListener('keydown', listener);
    day('2026-03-15')!.dispatchEvent(escape);
    root.removeEventListener('keydown', listener);
    await settle();

    expect(panel()).toBeNull();
    expect(escape.defaultPrevented).toBe(true);
    expect(reachedParent).toBe(false);
    expect(document.activeElement).toBe(trigger());
  });

  it('disables days outside min and max', async () => {
    await render();
    fixture.componentInstance.min.set('2026-03-10');
    fixture.componentInstance.max.set('2026-03-20');
    await settle();
    trigger().click();
    await settle();

    expect(day('2026-03-09')?.disabled).toBe(true);
    expect(day('2026-03-21')?.disabled).toBe(true);
    expect(day('2026-03-12')?.disabled).toBe(false);
  });

  it('starts weeks on Sunday for en-US and on Monday for other locales', async () => {
    await render('en');
    trigger().click();
    await settle();
    expect(root.querySelector('th')?.getAttribute('abbr')).toBe('Sunday');
    root.remove();

    TestBed.resetTestingModule();
    await render('it');
    trigger().click();
    await settle();
    expect(root.querySelector('th')?.getAttribute('abbr')).toBe('lunedì');
  });

  it('clears an optional value with the inline clear button but not a required one', async () => {
    await render();

    const clear = root.querySelector<HTMLButtonElement>('.picker__clear');
    expect(clear?.getAttribute('aria-label')).toBe('Clear');
    clear!.click();
    await settle();
    expect(fixture.componentInstance.changes).toEqual(['']);

    fixture.componentInstance.value.set('2026-03-15');
    fixture.componentInstance.required.set(true);
    await settle();
    expect(root.querySelector('.picker__clear')).toBeNull();
    expect(trigger().getAttribute('aria-required')).toBe('true');
  });

  it('works as a form control', async () => {
    TestBed.configureTestingModule({ imports: [FormHost], providers: [provideZonelessChangeDetection()] });
    const form = TestBed.createComponent(FormHost);
    form.detectChanges();
    await form.whenStable();
    const button = (form.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('#due')!;
    expect(button.textContent).toContain('2026');

    form.componentInstance.control.disable();
    form.detectChanges();
    expect(button.disabled).toBe(true);
  });
});
