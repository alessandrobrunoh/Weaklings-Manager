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
import { users } from './users.js';
import { albion } from './albion.js';
import { progression } from './progression.js';
import { audit } from './audit.js';
import { battles } from './battles.js';
import { comps } from './comps.js';
import { intel } from './intel.js';
import { notifications } from './notifications.js';

export const en = {
  applications,
  common,
  giveaways,
  help,
  warn,
  users,
  albion,
  progression,
  audit,
  battles,
  comps,
  intel,
  notifications,
} as const;
