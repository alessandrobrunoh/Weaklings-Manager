import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { parseAlbionLog } from '../../utils/albion-log-import';
import { AlbionLogPreview } from './albion-log-preview';

@Component({
  imports: [AlbionLogPreview],
  template: `<app-albion-log-preview [result]="result()" statusId="status" [sampleSize]="1" [errorLimit]="1" />`,
})
class Host {
  readonly result = signal(parseAlbionLog(''));
  set(text: string): void {
    this.result.set(parseAlbionLog(text));
  }
}

function render(text: string): HTMLElement {
  TestBed.configureTestingModule({ imports: [Host], providers: [provideZonelessChangeDetection()] });
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.set(text);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

const ROW = '2026-11-16 23:10:00\tGalvdon\tWithdrawal\t-7,414,881';

describe('AlbionLogPreview', () => {
  it('renders nothing for empty text', () => {
    expect(render('   ').querySelector('[role="status"]')).toBeNull();
  });

  it('shows the format, the ready count and a sample of the rows', () => {
    const element = render([ROW, ROW].join('\n'));
    const status = element.querySelector('[role="status"]');
    expect(status?.id).toBe('status');
    expect(status?.textContent).toContain('2');
    expect(element.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(element.querySelector('tbody')?.textContent).toContain('Galvdon');
    expect(element.querySelector('ul')).toBeNull();
  });

  it('lists row errors with their line and folds the rest', () => {
    const element = render([ROW, 'bad\tGalvdon\tWithdrawal\t1', 'x\ty'].join('\n'));
    const items = element.querySelectorAll('ul li');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('2');
    expect(items[0].textContent).toContain('bad');
  });

  it('explains broken JSON without a table', () => {
    const element = render('[{"Date":');
    expect(element.querySelector('[role="status"]')?.textContent).toContain('JSON');
    expect(element.querySelector('table')).toBeNull();
  });
});
