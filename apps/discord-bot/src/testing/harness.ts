import type { ActorApi } from '../api/actor-api.js';
import type { GuildSettingsView } from '../api/types.js';
import type { Locale } from '../copy/index.js';
import type { MemberCapabilities } from '../framework/capabilities.js';
import { PendingConfirmations } from '../framework/confirm.js';
import { FrameworkRegistry, type FrameworkModule } from '../framework/registry.js';
import { FrameworkRouter, type TenantScope } from '../framework/router.js';
import { frameworkModules } from '../modules/index.js';
import { FakeActorApi } from './fake-api.js';
import { fakeCapabilities, type FakeCapsOptions } from './fake-caps.js';

export const TEST_FRONTEND = 'https://guild.example';
export const TEST_BRAND = 'Iron Wolves';

export interface TestRouterOptions {
  /** The member's capabilities, or options to build them from the catalogue. */
  caps?: MemberCapabilities | FakeCapsOptions;
  api?: FakeActorApi;
  /** `unregistered` or `dm` stops at the tenant gate. */
  tenant?: 'registered' | 'unregistered' | 'dm';
  publicLocale?: Locale;
  modules?: readonly FrameworkModule[];
  now?: () => number;
  /** What `ctx.settings.read()` returns; without it the read rejects. */
  settings?: Partial<GuildSettingsView> & Record<string, unknown>;
}

export interface TestRouter {
  router: FrameworkRouter;
  api: FakeActorApi;
  confirmations: PendingConfirmations;
  /** Every actor client the router asked for (one per prepared interaction). */
  actorRequests: number;
  /** How many times a handler dropped the cached server settings. */
  settingsForgotten: number;
  logs: string[];
}

function isCaps(value: unknown): value is MemberCapabilities {
  return Boolean(value && typeof value === 'object' && 'has' in value && 'doc' in value);
}

/**
 * A router over the real modules with a fake tenant, fake member client and fake capabilities.
 * The tenant gate replies like the production one would only in shape: tests of the real gate
 * live in `framework/tenant.test.ts`.
 */
export function testRouter(options: TestRouterOptions = {}): TestRouter {
  const api = options.api ?? new FakeActorApi();
  const caps = isCaps(options.caps) ? options.caps : fakeCapabilities(options.caps);
  const confirmations = new PendingConfirmations(undefined, options.now);
  const logs: string[] = [];
  const result: TestRouter = {
    api,
    confirmations,
    actorRequests: 0,
    settingsForgotten: 0,
    logs,
    router: undefined as unknown as FrameworkRouter,
  };
  const log = {
    error: (...args: unknown[]) => logs.push(`error ${args.map(String).join(' ')}`),
    warn: (...args: unknown[]) => logs.push(`warn ${args.map(String).join(' ')}`),
    info: (...args: unknown[]) => logs.push(`info ${args.map(String).join(' ')}`),
  };
  result.router = new FrameworkRouter(new FrameworkRegistry(options.modules ?? frameworkModules), {
    tenant: async (interaction, { silent }) => {
      if (options.tenant === 'unregistered' || options.tenant === 'dm') {
        if (!silent && !interaction.isAutocomplete()) await interaction.reply({ content: options.tenant });
        return null;
      }
      return {
        guildId: api.guildId,
        brand: TEST_BRAND,
        publicLocale: options.publicLocale ?? 'en',
        actorApi: (): ActorApi => {
          result.actorRequests += 1;
          return api;
        },
      } satisfies TenantScope;
    },
    capabilities: async () => caps,
    frontendUrl: TEST_FRONTEND,
    settings: options.settings
      ? {
          read: async () => structuredClone(options.settings) as GuildSettingsView,
          forget: () => {
            result.settingsForgotten += 1;
          },
        }
      : undefined,
    confirmations,
    log,
  });
  return result;
}
