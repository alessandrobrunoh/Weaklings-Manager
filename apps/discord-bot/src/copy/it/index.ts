/**
 * The Italian dictionary. Each file is typed against the English one (`Copy['module']`), so a
 * missing or extra key is a compile error; `copy.test.ts` checks the placeholders match.
 */
import type { Copy } from '../schema.js';
import { applications } from './applications.js';
import { common } from './common.js';
import { giveaways } from './giveaways.js';
import { help } from './help.js';
import { warn } from './warn.js';

export const it: Copy = {
  applications,
  common,
  giveaways,
  help,
  warn,
};
