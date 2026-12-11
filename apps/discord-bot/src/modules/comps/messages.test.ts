import test from 'node:test';
import { LOCALES, translator } from '../../copy/index.js';
import { assertGolden } from '../../testing/golden.js';
import { createKit } from '../../ui/kit.js';
import type { BuildDetail, CompDetail } from './api.js';
import { buildView, compView, pickView } from './view.js';

/** Golden snapshots of `/build` and `/comp` in both languages (`UPDATE_GOLDEN=1 npm test`). */

const kit = (locale: 'en' | 'it') => createKit({ brand: 'Iron Wolves', t: translator(locale), frontendUrl: 'https://guild.example' });

function summary(id: number, name: string, role: string) {
  return {
    id, name, role, category_id: 3, category_name: 'ZvZ', created_by_id: 4, created_by_username: 'Nyx',
    updated_at: '2026-11-01T00:00:00Z', item_count: 2, main_item_count: 2, version: 1,
  };
}

const BUILD = {
  ...summary(12, 'Hallowfall', 'healer'),
  items: [
    { loadout: 'swap', slot: 'weapon', openalbion_item_type: 'weapon', openalbion_item_id: 2, openalbion_item_name: 'Blight Staff', openalbion_item_quality: 1, openalbion_item_enchantment: 0 },
    { loadout: 'main', slot: 'off_hand', openalbion_item_type: 'offhand', openalbion_item_id: 1, openalbion_item_name: 'Sacred **Scepter**', openalbion_item_quality: 1, openalbion_item_enchantment: 0 },
  ],
} as unknown as BuildDetail;

const COMP = {
  id: 8, name: 'Brawl 20', category_id: 1, category_name: 'ZvZ', created_by_id: 4, created_by_username: 'Kaelthar',
  created_at: '2026-11-01T00:00:00Z', build_count: 5, total_quantity: 20, version: 1,
  builds: [
    { build_id: 1, quantity: 2, build: summary(1, 'Hand of Justice', 'tank') },
    { build_id: 2, quantity: 4, build: summary(2, 'Hallowfall', 'healer') },
    { build_id: 3, quantity: 10, build: summary(3, 'Spirithunter', 'dps') },
    { build_id: 4, quantity: 2, build: summary(4, 'Grailseeker', 'tank') },
    { build_id: 5, quantity: 2, build: summary(5, 'Oathkeepers', 'support') },
  ],
} as unknown as CompDetail;

for (const locale of LOCALES) {
  test(`golden: comps messages (${locale})`, () => {
    const ui = kit(locale);
    const name = (n: string) => `comps-${n}.${locale}`;
    assertGolden(import.meta.url, name('build'), buildView(ui, { build: BUILD, imageName: 'build.png', switchId: 'v1:comps:build-text:12' }));
    assertGolden(import.meta.url, name('build-text'), buildView(ui, { build: { ...BUILD, category_name: null }, imageName: null, switchId: 'v1:comps:build-image:12' }));
    assertGolden(import.meta.url, name('build-not-found'), pickView(ui, {
      kind: 'build',
      reason: 'none',
      options: [{ id: 1, label: 'Hallowfall Healer Nyx', description: 'Healer' }, { id: 2, label: 'Hallowfall ZvZ Kael', description: 'Healer' }],
      total: 2,
      pickId: 'v1:comps:build-pick',
    }));
    assertGolden(import.meta.url, name('build-not-found-bare'), pickView(ui, { kind: 'build', reason: 'none', options: [], total: 0, pickId: 'v1:comps:build-pick' }));
    assertGolden(import.meta.url, name('build-many'), pickView(ui, {
      kind: 'build',
      reason: 'many',
      options: Array.from({ length: 30 }, (_, i) => ({ id: i + 1, label: `Fire ZvZ Player${i}`, description: 'DPS' })),
      total: 30,
      pickId: 'v1:comps:build-pick',
    }));
    assertGolden(import.meta.url, name('comp'), compView(ui, COMP, { openBuildId: 'v1:comps:comp-build' }));
    assertGolden(import.meta.url, name('comp-empty'), compView(ui, { ...COMP, builds: [], total_quantity: 0, category_name: null }, { openBuildId: 'v1:comps:comp-build' }));
  });
}
