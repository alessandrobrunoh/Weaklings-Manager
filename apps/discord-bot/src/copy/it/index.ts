/**
 * The Italian dictionary. Each file is typed against the English one (`Copy['module']`), so a
 * missing or extra key is a compile error; `copy.test.ts` checks the placeholders match.
 */
import type { Copy } from '../schema.js';
import { bank } from './bank.js';
import { common } from './common.js';
import { help } from './help.js';
import { regear } from './regear.js';
import { split } from './split.js';
import { warn } from './warn.js';

export const it: Copy = {
  common,
  help,
  warn,
  bank,
  split,
  regear,
};
