/**
 * The English dictionary: the source every other language is checked against.
 *
 * One file per module. A new module adds its file next to these and one line below; the
 * Italian index gets the same line.
 */
import { common } from './common.js';
import { events } from './events.js';
import { help } from './help.js';
import { warn } from './warn.js';

export const en = {
  common,
  events,
  help,
  warn,
} as const;
