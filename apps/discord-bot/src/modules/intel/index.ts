import { resolveInternalUserId } from '../../api/resolve-user.js';
import { defineCommand, defineModule, describe, perm } from '../../framework/index.js';
import { guildReport, playerReport } from './api.js';
import { guildReportView, notMemberView, playerReportView } from './view.js';

/** Who may read the guild report and a member's record (as the routes check it). */
const REPORT = perm('intel.report.view');

export const intelCommand = defineCommand({
  name: 'intel',
  module: 'intel',
  description: 'intel.command.description',
  subcommands: {
    report: {
      description: 'intel.report.description',
      access: REPORT,
      run: async (ctx) => guildReportView(ctx.ui, await guildReport(ctx.api)),
    },
    player: {
      description: 'intel.player.description',
      access: REPORT,
      options: (b) => b.addUserOption((o) => describe(o.setName('user').setRequired(true), 'intel.player.options.user')),
      run: async (ctx) => {
        const options = ctx.options!;
        const target = options.getUser('user', true);
        const isMember = options.getMember('user') !== null && !target.bot;
        const userId = await resolveInternalUserId(ctx.api, target, isMember);
        if (userId === null) return notMemberView(ctx.ui, target.id);
        return playerReportView(ctx.ui, await playerReport(ctx.api, userId));
      },
    },
  },
});

export const intelModule = defineModule({
  key: 'intel',
  commands: [intelCommand],
});
