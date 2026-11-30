import { MessageFlags } from "discord.js";

/** The slice of a component's source message that a refresh needs. */
export interface SourceMessage {
  flags: { has(flag: MessageFlags): boolean };
  edit(payload: never): Promise<unknown>;
}

/**
 * Refreshes the message a button or menu sits on, after the action it triggered has succeeded.
 *
 * The refresh is cosmetic and never reverses the outcome: a failure is logged and the caller
 * still reports the action as done. An ephemeral message is skipped, because `Message.edit`
 * goes through the channel endpoint, which cannot see ephemeral messages; the poller refreshes
 * the public card on its next tick. The payload is built only when the edit will be attempted,
 * and a payload that fails to build (for example a re-read of the event) counts as a failed refresh.
 *
 * @returns true when the message was edited.
 *
 * @example
 * ```ts
 * await refreshSourceMessage(interaction.message, () => ({ embeds: [buildEventEmbed(event)] }));
 * ```
 */
export async function refreshSourceMessage<P>(
  message: SourceMessage,
  payload: () => P | Promise<P>,
): Promise<boolean> {
  if (message.flags.has(MessageFlags.Ephemeral)) {
    return false;
  }
  try {
    await message.edit((await payload()) as never);
    return true;
  } catch (error) {
    console.warn("[Bot] Could not refresh the source message:", error);
    return false;
  }
}
