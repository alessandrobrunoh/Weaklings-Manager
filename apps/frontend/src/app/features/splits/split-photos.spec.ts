import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { type Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type { SplitPhoto } from '../../core/models/api.models';
import { ApiService } from '../../core/services/api.service';
import { TranslateService } from '../../core/services/translate.service';
import { SplitPhotos } from './split-photos';

function photo(id: number, author: string | null): SplitPhoto {
  return {
    id,
    url: `https://cdn.discordapp.com/attachments/1/${id}/loot-${id}.png?ex=1`,
    filename: `loot-${id}.png`,
    width: 800,
    height: 600,
    author_discord_id: author ? '42' : null,
    author_username: author,
    posted_at: '2026-12-09T10:00:00Z',
    message_id: '700',
    thread_id: '900',
  };
}

/** jsdom has no `<dialog>` modal API. */
function stubDialogApi(): void {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

async function render(response: Observable<SplitPhoto[]>) {
  stubDialogApi();
  const get = vi.fn().mockReturnValue(response);
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [SplitPhotos],
    providers: [provideZonelessChangeDetection(), { provide: ApiService, useValue: { get } }, TranslateService],
  }).compileComponents();
  TestBed.inject(TranslateService).use('en');
  const fixture = TestBed.createComponent(SplitPhotos);
  fixture.componentRef.setInput('splitId', 7);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, get, el: fixture.nativeElement as HTMLElement };
}

describe('SplitPhotos', () => {
  it('loads the split photos and shows one thumbnail each', async () => {
    const { el, get } = await render(of([photo(1, 'galvdon'), photo(2, null)]));
    expect(get).toHaveBeenCalledWith('api/splits/7/photos');
    const images = el.querySelectorAll('.sp-thumb img');
    expect(images).toHaveLength(2);
    expect(images[0].getAttribute('src')).toContain('loot-1.png');
    expect(el.textContent).toContain('galvdon');
    expect(el.textContent).toContain('Unknown member');
  });

  it('explains where photos come from when there are none', async () => {
    const { el } = await render(of([]));
    expect(el.textContent).toContain("Post them in the split's Discord thread");
  });

  it('says so when the photos cannot be loaded', async () => {
    const { el } = await render(throwError(() => new Error('boom')));
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('could not be loaded');
  });

  it('opens a photo in the viewer and steps to the next one', async () => {
    const { el, fixture } = await render(of([photo(1, 'a'), photo(2, 'b')]));
    (el.querySelector('.sp-thumb') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el.querySelector('.sp-view img')?.getAttribute('src')).toContain('loot-1.png');

    const next = Array.from(el.querySelectorAll<HTMLButtonElement>('.sp-view__actions button')).find(
      (button) => button.textContent?.includes('Next'),
    );
    next?.click();
    fixture.detectChanges();
    expect(el.querySelector('.sp-view img')?.getAttribute('src')).toContain('loot-2.png');
  });
});
