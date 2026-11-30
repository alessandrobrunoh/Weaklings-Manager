import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** `UPDATE_GOLDEN=1 npm test` rewrites the snapshots instead of comparing. */
export const UPDATE_GOLDEN = process.env.UPDATE_GOLDEN === '1';

/**
 * The `__golden__` folder next to a test's source file. Tests run from `dist/`, snapshots live
 * in `src/` so they are reviewed with the code.
 */
export function goldenDir(testUrl: string): string {
  const file = fileURLToPath(testUrl);
  const source = file.replace(/([\\/])dist([\\/])/, '$1src$2');
  return join(dirname(source), '__golden__');
}

/**
 * Compares `value` (as pretty JSON) with `__golden__/{name}.json`. A missing snapshot fails
 * unless `UPDATE_GOLDEN=1`, so a new message is reviewed before it is accepted.
 */
export function assertGolden(testUrl: string, name: string, value: unknown): void {
  const path = join(goldenDir(testUrl), `${name}.json`);
  const actual = `${JSON.stringify(value, null, 2)}\n`;
  if (UPDATE_GOLDEN) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, actual);
    return;
  }
  assert.ok(existsSync(path), `missing golden ${path}: run UPDATE_GOLDEN=1 npm test and review it`);
  assert.equal(actual, readFileSync(path, 'utf8'), `golden ${name} changed: run UPDATE_GOLDEN=1 npm test and review the diff`);
}
