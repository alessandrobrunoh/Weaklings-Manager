import type { CommandKind } from './capabilities.js';
import type { CommandDef } from './command.js';
import type { ComponentDef, ComponentKind } from './component.js';
import { splitCustomId, type ParamSchema, type Params } from './custom-id.js';

/** One bot module: its commands and the components its messages carry. */
export interface FrameworkModule {
  /** Catalogue module key, or a group of them (`warn` covers `warns`). */
  readonly key: string;
  readonly commands: readonly CommandDef[];
  readonly components: readonly ComponentDef<ParamSchema>[];
}

/** Groups a module's definitions. `components` may be omitted. */
export function defineModule(module: {
  key: string;
  commands: readonly CommandDef[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  components?: readonly ComponentDef<any>[];
}): FrameworkModule {
  return { key: module.key, commands: module.commands, components: module.components ?? [] };
}

/** Every framework command and component, looked up by name and custom id. */
export class FrameworkRegistry {
  private readonly commandsByKey = new Map<string, CommandDef>();
  private readonly componentsById = new Map<string, ComponentDef<ParamSchema>>();
  private readonly legacyComponents: ComponentDef<ParamSchema>[] = [];

  constructor(readonly modules: readonly FrameworkModule[]) {
    for (const module of modules) {
      for (const command of module.commands) {
        const key = `${command.kind}:${command.name}`;
        if (this.commandsByKey.has(key)) throw new Error(`duplicate framework command ${key}`);
        this.commandsByKey.set(key, command);
      }
      for (const component of module.components) {
        if (this.componentsById.has(component.id)) throw new Error(`duplicate component ${component.id}`);
        this.componentsById.set(component.id, component);
        if (component.legacy) this.legacyComponents.push(component);
      }
    }
  }

  command(name: string, kind: CommandKind = 'slash'): CommandDef | undefined {
    return this.commandsByKey.get(`${kind}:${name}`);
  }

  get commands(): CommandDef[] {
    return [...this.commandsByKey.values()];
  }

  get components(): ComponentDef<ParamSchema>[] {
    return [...this.componentsById.values()];
  }

  /**
   * The component and decoded params for a framework custom id. `{ def: undefined }` for a
   * framework id this build does not know (an old message). A legacy id goes to the component of
   * that `kind` whose `legacy` parser claims it; `undefined` when none does (the legacy handlers
   * answer it).
   */
  component(customId: string, kind?: ComponentKind):
    | { def: ComponentDef<ParamSchema>; params: Params<ParamSchema> | undefined }
    | { def: undefined; params: undefined }
    | undefined {
    const split = splitCustomId(customId);
    if (!split) {
      if (!kind) return undefined;
      for (const def of this.legacyComponents) {
        if (def.kind !== kind) continue;
        const params = def.legacy?.(customId);
        if (params) return { def, params };
      }
      return undefined;
    }
    const def = this.componentsById.get(split.id);
    if (!def) return { def: undefined, params: undefined };
    return { def, params: def.decode(split.raw) };
  }
}
