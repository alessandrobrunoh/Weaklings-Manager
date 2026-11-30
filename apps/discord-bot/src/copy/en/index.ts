/**
 * The English dictionary: the source every other language is checked against.
 *
 * One file per module. A new module adds its file next to these and one line below; the
 * Italian index gets the same line.
 */
import { bank } from './bank.js';
import { common } from './common.js';
import { help } from './help.js';
import { regear } from './regear.js';
import { split } from './split.js';
import { warn } from './warn.js';

export const en = {
  common,
  help,
  warn,
  bank,
  split,
  regear,
} as const;
