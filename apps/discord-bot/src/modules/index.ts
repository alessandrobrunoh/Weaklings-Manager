import type { CommandDef, FrameworkModule } from '../framework/index.js';
import { applicationsModule } from './applications/index.js';
import { giveawaysModule } from './giveaways/index.js';
import { bankModule } from './bank/index.js';
import { createHelpModule } from './help/index.js';
import { regearModule } from './regear/index.js';
import { splitsModule } from './splits/index.js';
import { eventsModule } from './events/index.js';
import { warnModule } from './warn/index.js';
import { usersModule } from './users/index.js';
import { albionModule } from './albion/index.js';
import { progressionModule } from './progression/index.js';
import { auditModule } from './audit/index.js';
import { battlesModule } from './battles/index.js';
import { compsModule } from './comps/index.js';
import { intelModule } from './intel/index.js';
import { notificationsModule } from './notifications/index.js';

/**
 * Feature modules on the framework. A slice that migrates a module adds one line here (and
 * deletes the legacy command files it replaces).
 */
const featureModules: readonly FrameworkModule[] = [
  warnModule,
  eventsModule,
  usersModule,
  albionModule,
  progressionModule,
  battlesModule,
  intelModule,
  compsModule,
  notificationsModule,
  auditModule,
  applicationsModule,
  giveawaysModule,
  bankModule,
  splitsModule,
  regearModule,
];

/** Every framework command, `/help` included. */
export function frameworkCommands(): readonly CommandDef[] {
  return frameworkModules.flatMap((module) => module.commands);
}

/** Every framework module, in registration order. */
export const frameworkModules: readonly FrameworkModule[] = [
  createHelpModule(frameworkCommands),
  ...featureModules,
];
