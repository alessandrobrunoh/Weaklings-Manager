/**
 * The Italian dictionary. Each file is typed against the English one (`Copy['module']`), so a
 * missing or extra key is a compile error; `copy.test.ts` checks the placeholders match.
 */
import type { Copy } from '../schema.js';
import { applications } from './applications.js';
import { bank } from './bank.js';
import { common } from './common.js';
import { events } from './events.js';
import { giveaways } from './giveaways.js';
import { help } from './help.js';
import { regear } from './regear.js';
import { split } from './split.js';
import { warn } from './warn.js';
import { users } from './users.js';
import { albion } from './albion.js';
import { progression } from './progression.js';
import { audit } from './audit.js';
import { battles } from './battles.js';
import { comps } from './comps.js';
import { intel } from './intel.js';
import { notifications } from './notifications.js';

export const it: Copy = {
  applications,
  common,
  events,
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
  bank,
  split,
  regear,
};
