import { MessageFlags, type RepliableInteraction } from 'discord.js';
import { createActorApi } from '../api/actor-api.js';
import type { ApiClient } from '../api/client.js';
import { discordRoleIdsFromMember } from '../api/discord-role-ids.js';
import { publicLocale, resolveLocale, translator } from '../copy/index.js';
import { getSettingsService } from '../services/settings.js';
import { fetchTenantStatus, registrationLink } from '../services/tenant-gate.js';
import { createKit } from '../ui/kit.js';
import { correlationId, errorNotice } from './errors.js';
import type { FrameworkDeps, TenantScope } from './router.js';

type MemberShape = Parameters<typeof discordRoleIdsFromMember>[0];

/** Reads a server's `discord_locale` setting; `null`/`undefined` means "not set". */
export type LocaleSettingReader = (guildId: string) => Promise<string | null | undefined>;

const settingsLocale: LocaleSettingReader = async (guildId) =>
  (await getSettingsService(guildId).get()).discord_locale;

/**
 * The production tenant gate: the interaction must come from a member of a registered server.
 * Answers with the "server only" / "not linked yet" notice otherwise.
 *
 * `api` is the bot's system client; it is used here only to read the registration and is never
 * handed to a handler. Handlers get {@link TenantScope.actorApi}, which always carries the member.
 *
 * `readLocale` returns the server's `discord_locale` setting (`it`, `en` or `auto`). By default it
 * reads the cached server settings. It is best-effort: when it fails, the public language
 * falls back to the guild's preferred locale.
 */
export function tenantGate(
  api: ApiClient,
  frontendUrl: string,
  readLocale: LocaleSettingReader = settingsLocale,
): FrameworkDeps['tenant'] {
  return async (interaction, { silent }) => {
    const locale = resolveLocale(interaction.locale);
    const ui = createKit({ brand: interaction.guild?.name ?? '', t: translator(locale), frontendUrl });
    const answer = async (message: ReturnType<typeof ui.notice>): Promise<void> => {
      if (silent || interaction.isAutocomplete()) return;
      const repliable = interaction as RepliableInteraction;
      const payload = { ...message, flags: message.flags | MessageFlags.Ephemeral };
      if (repliable.deferred || repliable.replied) await repliable.followUp(payload);
      else await repliable.reply(payload);
    };

    const guildId = interaction.guildId;
    if (!guildId || !interaction.inGuild()) {
      await answer(ui.notice('warning', { title: ui.t('common.serverOnly.title'), body: ui.t('common.serverOnly.body') }));
      return null;
    }

    let status;
    try {
      status = await fetchTenantStatus(api, guildId);
    } catch (error) {
      const id = correlationId();
      console.error(`[Framework] ${id} tenant status for guild ${guildId} failed:`, error);
      await answer(errorNotice(error, ui, id));
      return null;
    }

    if (!status.registered) {
      const url = registrationLink(status, frontendUrl, guildId);
      await answer(
        ui.notice('warning', {
          title: ui.t('common.unregistered.title'),
          body: ui.t('common.unregistered.body'),
          actions: [ui.row(ui.linkButton(ui.t('common.unregistered.button'), url))],
        }),
      );
      return null;
    }

    let localeSetting: string | null | undefined;
    try {
      localeSetting = await readLocale(guildId);
    } catch (error) {
      console.warn(`[Framework] discord_locale for guild ${guildId} unavailable, using the server language:`, error);
    }

    const guildApi = api.withGuild(guildId);
    const user = interaction.user;
    const member = interaction.member as MemberShape;
    return {
      guildId,
      brand: status.name?.trim() || interaction.guild?.name || guildId,
      publicLocale: publicLocale(interaction.guild ?? { preferredLocale: interaction.guildLocale }, localeSetting),
      actorApi: () =>
        createActorApi(guildApi, {
          discordId: user.id,
          roleIds: discordRoleIdsFromMember(member),
          username: user.username,
        }),
    } satisfies TenantScope;
  };
}
