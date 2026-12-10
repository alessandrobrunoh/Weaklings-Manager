import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TranslateService } from '../../../core/services/translate.service';
import { TimeInput } from './time-input';

@Component({
  imports: [TimeInput],
  template: `
    <label for="start">Start</label>
    <app-time-input
      inputId="start"
      [value]="value()"
      [min]="min()"
      [max]="max()"
      [stepMinutes]="15"
      (valueChange)="changes.push($event); value.set($event)"
    />
  `,
})
class Host {
  readonly value = signal('09:30');
  readonly min = signal('');
  readonly max = signal('');
  readonly changes: string[] = [];
}

@Component({
  imports: [TimeInput, ReactiveFormsModule],
  template: `<app-time-input inputId="at" [formControl]="control" />`,
})
class FormHost {
  readonly control = new FormControl('18:45', { nonNullable: true });
}

describe('TimeInput', () => {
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

  const text = () => root.querySelector<HTMLInputElement>('#start')!;
  const openButton = () => root.querySelector<HTMLButtonElement>('.picker__open')!;
  const panel = () => root.querySelector<HTMLElement>('.picker__panel');
  const option = (column: 0 | 1, value: number) =>
    root
      .querySelectorAll<HTMLElement>('[role="listbox"]')
      [column]?.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`);

  async function type(value: string): Promise<void> {
    text().value = value;
    text().dispatchEvent(new Event('input'));
    text().dispatchEvent(new Event('blur'));
    await settle();
  }

  beforeEach(() => TestBed.resetTestingModule());
  afterEach(() => root?.remove());

  it('is a labelled text box with the value and no native time input', async () => {
    await render();

    expect(root.querySelector('input[type="time"]')).toBeNull();
    expect(text().type).toBe('text');
    expect(text().value).toBe('09:30');
    expect(text().labels?.[0].textContent).toBe('Start');
    expect(text().placeholder).toBe('hh:mm');
    expect(openButton().getAttribute('aria-label')).toBe('Choose time');
  });

  it('normalises typed times and reverts text that is not a valid time', async () => {
    await render();

    await type('745');
    expect(text().value).toBe('07:45');
    await type('9.5');
    expect(text().value).toBe('09:05');
    await type('25:99');
    expect(text().value).toBe('09:05');
    expect(fixture.componentInstance.changes).toEqual(['07:45', '09:05']);
  });

  it('rejects a typed time outside min and max', async () => {
    await render();
    fixture.componentInstance.min.set('08:00');
    fixture.componentInstance.max.set('17:00');
    await settle();

    await type('18:00');
    expect(text().value).toBe('09:30');
    expect(fixture.componentInstance.changes).toEqual([]);
  });

  it('picks the hour then the minute from the columns, in steps of stepMinutes', async () => {
    await render();
    openButton().click();
    await settle();

    expect(panel()?.getAttribute('role')).toBe('dialog');
    expect(option(0, 9)?.getAttribute('aria-selected')).toBe('true');
    expect(option(1, 15)).not.toBeNull();
    expect(option(1, 5)).toBeNull();

    option(0, 14)!.click();
    await settle();
    expect(fixture.componentInstance.changes.at(-1)).toBe('14:30');
    expect(panel()).not.toBeNull();

    option(1, 45)!.click();
    await settle();
    expect(fixture.componentInstance.changes.at(-1)).toBe('14:45');
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(text());
  });

  it('closes the columns on Escape and returns focus to the text box', async () => {
    await render();
    openButton().click();
    await settle();

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    option(0, 9)!.dispatchEvent(escape);
    await settle();

    expect(panel()).toBeNull();
    expect(escape.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(text());
  });

  it('works as a form control', async () => {
    TestBed.configureTestingModule({ imports: [FormHost], providers: [provideZonelessChangeDetection()] });
    const form = TestBed.createComponent(FormHost);
    form.detectChanges();
    await form.whenStable();
    form.detectChanges();
    const input = (form.nativeElement as HTMLElement).querySelector<HTMLInputElement>('#at')!;
    expect(input.value).toBe('18:45');

    input.value = '6:05';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('blur'));
    expect(form.componentInstance.control.value).toBe('06:05');
    expect(form.componentInstance.control.touched).toBe(true);
  });
});
