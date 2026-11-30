/**
 * The English dictionary: the source every other language is checked against.
 *
 * One file per module. A new module adds its file next to these and one line below; the
 * Italian index gets the same line.
 */
import { applications } from './applications.js';
import { common } from './common.js';
import { giveaways } from './giveaways.js';
import { help } from './help.js';
import { warn } from './warn.js';

export const en = {
  applications,
  common,
  giveaways,
  help,
  warn,
} as const;
