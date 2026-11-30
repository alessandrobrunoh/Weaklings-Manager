import { REST, Routes, type RESTPostAPIApplicationCommandsJSONBody } from 'discord.js';
import type { ApiClient } from '../api/client.js';
import { config } from '../config.js';
import { commands, messageCommands } from '../commands/index.js';
import { buildCommandJson, type CommandDef } from '../framework/command.js';
import type { CapabilitiesDoc, TenantCapabilityCache } from '../framework/capabilities.js';

export interface RegistryDeps {
  /** The bot's system client: reads the tenant-wide capabilities only. */
  api: ApiClient;
  tenantCapabilities: TenantCapabilityCache;
  /** Framework commands (`modules/index.ts`). */
  framework: readonly CommandDef[];
}

/**
 * Registration JSON of the framework commands for one tenant: only commands and subcommands of
 * modules the tenant has switched on. Without a document (backend down, server not registered
 * yet) every framework command is registered; each one still checks the module when it runs.
 */
export function frameworkCommandJson(
  framework: readonly CommandDef[],
  doc: CapabilitiesDoc | null,
): RESTPostAPIApplicationCommandsJSONBody[] {
  const out: RESTPostAPIApplicationCommandsJSONBody[] = [];
  for (const def of framework) {
    const entry = doc?.commands.find((c) => c.name === def.name && c.kind === def.kind);
    const include = (path: string): boolean => {
      if (!doc) return true;
      if (!entry) return false;
      if (path === '') return entry.enabled;
      return entry.subcommands.find((s) => s.name === path)?.enabled ?? false;
    };
    const json = buildCommandJson(def, include);
    if (json) out.push(json);
  }
  return out;
}

/** Legacy and framework commands for one guild, in one list (Discord replaces the whole set). */
export async function commandPayload(guildId: string, deps: RegistryDeps): Promise<RESTPostAPIApplicationCommandsJSONBody[]> {
  let doc: CapabilitiesDoc | null = null;
  try {
    doc = await deps.tenantCapabilities.get(deps.api, guildId);
  } catch (error) {
    console.warn(`[Registry] Could not read the capabilities of ${guildId}; registering every framework command:`, error);
  }
  const legacy = [...commands.values(), ...messageCommands.values()].map(
    (cmd) => cmd.data.toJSON() as RESTPostAPIApplicationCommandsJSONBody,
  );
  const framework = frameworkCommandJson(deps.framework, doc);
  const names = new Set(legacy.map((c) => `${c.type ?? 1}:${c.name}`));
  for (const command of framework) {
    const key = `${command.type ?? 1}:${command.name}`;
    if (names.has(key)) throw new Error(`command ${command.name} is both legacy and framework`);
  }
  return [...legacy, ...framework];
}

/**
 * Registers all application commands with Discord for one guild.
 * Guild-scoped commands update instantly.
 */
export async function registerCommands(guildId: string, deps: RegistryDeps): Promise<void> {
  const rest = new REST().setToken(config.DISCORD_BOT_TOKEN);
  const body = await commandPayload(guildId, deps);

  console.log(`[Registry] Registering ${body.length} application commands in ${guildId}…`);

  await rest.put(Routes.applicationGuildCommands(config.DISCORD_CLIENT_ID, guildId), { body });

  console.log(`[Registry] ✅ Application commands registered for ${guildId}.`);
}
