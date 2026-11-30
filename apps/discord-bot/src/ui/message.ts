import { MessageFlags } from 'discord.js';
import { LIMITS, type TopLevel } from './components.js';

/** Who a message may ping. Nothing pings unless it is listed here. */
export interface Mentions {
  /** User ids that may be pinged. */
  users?: readonly string[];
  /** Role ids that may be pinged. */
  roles?: readonly string[];
}

/**
 * A Components V2 message body, ready for `reply`, `editReply`, `update`, `followUp`, `send` or
 * `edit`. It has no `content` and no `embeds` (V2 forbids them) and always states its allowed
 * mentions. The framework adds the ephemeral flag where it replies; build public messages and
 * private replies the same way.
 */
export interface UiMessage {
  flags: MessageFlags.IsComponentsV2;
  components: TopLevel[];
  allowedMentions: { parse: []; users: string[]; roles: string[] };
}

function walk(node: unknown, visit: (component: Record<string, unknown>) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  if (node && typeof node === 'object' && 'type' in node) {
    const component = node as Record<string, unknown>;
    visit(component);
    walk(component.components, visit);
    if (component.accessory) walk(component.accessory, visit);
  }
}

/** Number of components and characters of text, as Discord counts them for the limits. */
export function measure(components: readonly TopLevel[]): { components: number; text: number } {
  let count = 0;
  let textLength = 0;
  walk(components, (component) => {
    count += 1;
    if (typeof component.content === 'string') textLength += component.content.length;
  });
  return { components: count, text: textLength };
}

/**
 * Wraps top-level components into a {@link UiMessage}.
 *
 * @throws RangeError past Discord's 40 components or 4000 characters, so a builder that would
 * be refused fails in its golden test instead of in a server.
 */
export function message(components: TopLevel[], mentions: Mentions = {}): UiMessage {
  const size = measure(components);
  if (size.components > LIMITS.components) {
    throw new RangeError(`message has ${size.components} components, the limit is ${LIMITS.components}`);
  }
  if (size.text > LIMITS.textLength) {
    throw new RangeError(`message has ${size.text} characters of text, the limit is ${LIMITS.textLength}`);
  }
  return {
    flags: MessageFlags.IsComponentsV2,
    components,
    allowedMentions: {
      parse: [],
      users: [...new Set(mentions.users ?? [])],
      roles: [...new Set(mentions.roles ?? [])],
    },
  };
}
