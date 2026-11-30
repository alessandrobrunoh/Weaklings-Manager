/**
 * The command framework. Modules import everything they need from here; see `README.md` in this
 * folder for the guide.
 */

// Authoring
export { defineCommand, defineUserMenu, defineMessageMenu, describe, choice } from './command.js';
export type { CommandAck, CommandDef, CommandEntrySpec, ConfirmCopy, ConfirmSpec, AutocompleteCtx } from './command.js';
export { defineComponent } from './component.js';
export type { ComponentAck, ComponentDef, ComponentKind, ComponentSpec } from './component.js';
export { defineModule } from './registry.js';
export type { FrameworkModule } from './registry.js';
export type { BaseCtx, ChannelInfo, CommandCtx, CommandOptions, ComponentCtx, MemberLike } from './context.js';

// Backend errors (to tell a 409 from a real failure); the client itself stays out of reach.
export { ApiError } from '../api/client.js';
export type { ActorApi, QueryParams } from '../api/actor-api.js';

// Access
export { member, perm, ownerOr, evaluate, offered, AccessDeniedError } from './access.js';
export type { AccessDecision, AccessRule, OwnerAnswer, OwnerQuery, OwnerResolver, Permission } from './access.js';

// Custom ids
export { int, snowflake, bool, oneOf, str, CUSTOM_ID_MAX, CUSTOM_ID_VERSION } from './custom-id.js';
export type { ParamCodec, ParamSchema, Params } from './custom-id.js';

// Capabilities
export { CapabilityCache, TenantCapabilityCache, NoActorCapabilitiesError, memberCapabilities, rolesHash } from './capabilities.js';
export type {
  CapabilitiesDoc,
  CommandCapability,
  CommandKind,
  MemberCapabilities,
  ModuleCapability,
  SubcommandCapability,
} from './capabilities.js';

// Runtime (wired in `src/index.ts`)
export { FrameworkRegistry } from './registry.js';
export { FrameworkRouter, subcommandPath } from './router.js';
export type { FrameworkDeps, TenantScope } from './router.js';
export { tenantGate } from './tenant.js';
export { PendingConfirmations, CONFIRM_TTL_MS } from './confirm.js';
export { correlationId, deniedNotice, errorNotice, moduleDeniedNotice, moduleOffNotice, moduleName } from './errors.js';
