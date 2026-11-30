import type { CommandDef, FrameworkModule } from '../framework/index.js';
import { createHelpModule } from './help/index.js';
import { eventsModule } from './events/index.js';
import { warnModule } from './warn/index.js';

/**
 * Feature modules on the framework. A slice that migrates a module adds one line here (and
 * deletes the legacy command files it replaces).
 */
const featureModules: readonly FrameworkModule[] = [
  warnModule,
  eventsModule,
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
