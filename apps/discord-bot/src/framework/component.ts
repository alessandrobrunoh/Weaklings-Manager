import type { CopyKey } from '../copy/index.js';
import type { UiMessage } from '../ui/message.js';
import type { AccessRule } from './access.js';
import type { ConfirmSpec } from './command.js';
import type { ComponentCtx } from './context.js';
import {
  assertComponentId,
  decodeParams,
  encodeCustomId,
  type ParamSchema,
  type Params,
} from './custom-id.js';

/**
 * How the router acknowledges a component before `run`:
 * - `update`: `deferUpdate()`, and the returned message replaces the message the component sits
 *   on (works on ephemeral messages too). Denials and errors arrive as a separate private reply,
 *   so a public card is never overwritten by one member's error;
 * - `reply`: a new private reply (`public: true` for a channel message);
 * - `modal`: no acknowledgement, `run` must call `ctx.showModal(...)`.
 */
export type ComponentAck = 'update' | 'reply' | 'modal';

export type ComponentKind = 'button' | 'select' | 'modal';

export interface ComponentSpec<S extends ParamSchema> {
  /** `ns:action`, lowercase. The custom id is `v1:ns:action:{params…}`. */
  id: string;
  /** Catalogue module key that gates it. */
  module: string;
  /** What carries the id: a button, a select or a modal form. */
  kind: ComponentKind;
  /** Params encoded in the custom id, in this order. */
  params: S;
  /** Who may use it, checked against the clicker, not the author of the message. */
  access: AccessRule<Params<S>>;
  ackMode: ComponentAck;
  /** For `ackMode: 'reply'`: post in the channel instead of privately. */
  public?: boolean;
  confirm?: ConfirmSpec<[ComponentCtx, Params<S>]>;
  deniedTitle?: CopyKey;
  /**
   * Reads a pre-framework custom id that messages already posted still carry (`ticket:close:42`)
   * and returns its params, or `undefined` when the id is not this component's. Only ids of the
   * same `kind` are offered, so a legacy button and a legacy form may share an id.
   */
  legacy?: (customId: string) => Params<S> | undefined;
  /**
   * Usable by members who cannot see the module (they lack its view permission), as long as the
   * module is enabled and `access` holds: joining a giveaway from its public card needs no right
   * to list giveaways. Only for actions the backend also allows without the view permission.
   */
  withoutModuleView?: boolean;
  run(ctx: ComponentCtx, params: Params<S>): Promise<UiMessage | void>;
}

export interface ComponentDef<S extends ParamSchema = ParamSchema> extends Readonly<ComponentSpec<S>> {
  /** The custom id for these params (throws past 100 characters). */
  encode(params: Params<S>): string;
  /** The params of a custom id's raw parts, `undefined` when malformed. */
  decode(raw: readonly string[]): Params<S> | undefined;
}

/**
 * A button, select or modal handled by the framework.
 *
 * @example
 * export const revokePick = defineComponent({
 *   id: 'warn:revoke-pick',
 *   module: 'warns',
 *   kind: 'select',
 *   params: {},
 *   access: perm('warns.issue'),
 *   ackMode: 'update',
 *   confirm: { render: (ctx) => ({ title: …, body: …, confirmLabel: … }) },
 *   run: async (ctx) => revoke(ctx, Number(ctx.values[0])),
 * });
 * // In a message: ui.select({ customId: revokePick.encode({}), … })
 */
export function defineComponent<const S extends ParamSchema>(spec: ComponentSpec<S>): ComponentDef<S> {
  assertComponentId(spec.id);
  return {
    ...spec,
    encode: (params) => encodeCustomId(spec.id, spec.params, params),
    decode: (raw) => decodeParams(spec.params, raw),
  };
}
