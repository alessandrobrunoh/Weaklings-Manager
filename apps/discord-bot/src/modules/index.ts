import type { CommandDef, FrameworkModule } from '../framework/index.js';
import { applicationsModule } from './applications/index.js';
import { giveawaysModule } from './giveaways/index.js';
import { createHelpModule } from './help/index.js';
import { warnModule } from './warn/index.js';

/**
 * Feature modules on the framework. A slice that migrates a module adds one line here (and
 * deletes the legacy command files it replaces).
 */
const featureModules: readonly FrameworkModule[] = [
  warnModule,
  applicationsModule,
  giveawaysModule,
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
