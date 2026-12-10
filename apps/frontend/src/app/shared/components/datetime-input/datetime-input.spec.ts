import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TranslateService } from '../../../core/services/translate.service';
import { DateTimeInput } from './datetime-input';

@Component({
  imports: [DateTimeInput],
  template: `
    <label for="starts">Starts</label>
    <app-datetime-input
      inputId="starts"
      [value]="value()"
      [min]="min()"
      [max]="max()"
      [required]="required()"
      (valueChange)="changes.push($event); value.set($event)"
    />
  `,
})
class Host {
  readonly value = signal('2026-05-10T18:30');
  readonly min = signal('');
  readonly max = signal('');
  readonly required = signal(false);
  readonly changes: string[] = [];
}

@Component({
  imports: [DateTimeInput, ReactiveFormsModule],
  template: `<app-datetime-input inputId="ends" required [formControl]="control" />`,
})
class FormHost {
  readonly control = new FormControl('', { nonNullable: true });
}

describe('DateTimeInput', () => {
  let fixture: ComponentFixture<Host>;
  let root: HTMLElement;

  async function render(): Promise<void> {
    TestBed.configureTestingModule({ imports: [Host], providers: [provideZonelessChangeDetection()] });
    TestBed.inject(TranslateService).use('en');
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

  const trigger = () => root.querySelector<HTMLButtonElement>('#starts')!;
  const panel = () => root.querySelector<HTMLElement>('.picker__panel');
  const day = (iso: string) => root.querySelector<HTMLButtonElement>(`.cal__day[data-iso="${iso}"]`);
  const option = (column: 0 | 1, value: number) =>
    root
      .querySelectorAll<HTMLElement>('[role="listbox"]')
      [column]?.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`);
  const button = (text: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('.picker__footer button')].find(
      (candidate) => candidate.textContent?.trim() === text,
    );

  beforeEach(() => TestBed.resetTestingModule());
  afterEach(() => root?.remove());

  it('renders a labelled trigger with the localized date and time and no native input', async () => {
    await render();

    expect(root.querySelector('input[type="datetime-local"]')).toBeNull();
    expect(trigger().tagName).toBe('BUTTON');
    expect(trigger().textContent).toContain('2026');
    expect(trigger().textContent).toMatch(/6:30|18:30/);
  });

  it('keeps the time when a day is picked and the day when a time is picked', async () => {
    await render();
    trigger().click();
    await settle();

    expect(panel()?.getAttribute('aria-label')).toBe('Choose date and time');
    day('2026-05-12')!.click();
    await settle();
    expect(fixture.componentInstance.changes.at(-1)).toBe('2026-05-12T18:30');
    // The popover stays open for the time.
    expect(panel()).not.toBeNull();

    option(0, 20)!.click();
    await settle();
    option(1, 15)!.click();
    await settle();
    expect(fixture.componentInstance.changes.at(-1)).toBe('2026-05-12T20:15');

    button('Done')!.click();
    await settle();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('clamps the value into min and max and limits the time only on the edge days', async () => {
    await render();
    fixture.componentInstance.min.set('2026-05-10T12:00');
    fixture.componentInstance.max.set('2026-05-20T09:00');
    await settle();
    trigger().click();
    await settle();

    expect(day('2026-05-09')?.disabled).toBe(true);
    expect(day('2026-05-21')?.disabled).toBe(true);
    // 2026-05-10 is the first allowed day, so hours before noon are off.
    expect(option(0, 11)?.disabled).toBe(true);

    day('2026-05-20')!.click();
    await settle();
    // 18:30 on the last day is past the 09:00 limit.
    expect(fixture.componentInstance.changes.at(-1)).toBe('2026-05-20T09:00');
  });

  it('closes on Escape and returns focus to the trigger', async () => {
    await render();
    trigger().click();
    await settle();

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    day('2026-05-10')!.dispatchEvent(escape);
    await settle();

    expect(panel()).toBeNull();
    expect(escape.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(trigger());
  });

  it('offers Clear only when the field is optional', async () => {
    await render();
    trigger().click();
    await settle();
    expect(button('Clear')).toBeDefined();

    button('Clear')!.click();
    await settle();
    expect(fixture.componentInstance.changes.at(-1)).toBe('');

    fixture.componentInstance.required.set(true);
    trigger().click();
    await settle();
    expect(button('Clear')).toBeUndefined();
  });

  it('works as a required form control', async () => {
    TestBed.configureTestingModule({ imports: [FormHost], providers: [provideZonelessChangeDetection()] });
    const form = TestBed.createComponent(FormHost);
    form.detectChanges();
    await form.whenStable();
    const host = form.nativeElement as HTMLElement;
    expect(host.querySelector<HTMLInputElement>('.picker__ghost')?.required).toBe(true);
    expect(host.querySelector('#ends')?.getAttribute('aria-required')).toBe('true');

    form.componentInstance.control.setValue('2026-12-24T20:00');
    form.detectChanges();
    expect(host.querySelector('#ends')?.textContent).toContain('2026');
  });
});
