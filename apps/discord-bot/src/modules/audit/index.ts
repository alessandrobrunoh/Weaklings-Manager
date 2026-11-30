import { defineCommand, defineModule, describe, perm } from '../../framework/index.js';
import { recentAudit } from './api.js';
import { auditRecentView } from './view.js';

export const auditCommand = defineCommand({
  name: 'audit',
  module: 'audit',
  description: 'audit.command.description',
  subcommands: {
    recent: {
      description: 'audit.recent.description',
      access: perm('audit.view'),
      options: (b) =>
        b.addStringOption((o) => describe(o.setName('action').setMaxLength(60), 'audit.recent.options.action')),
      run: async (ctx) => {
        const action = ctx.options!.getString('action')?.trim() || null;
        const entries = await recentAudit(ctx.api, action ?? undefined);
        return auditRecentView(ctx.ui, { entries, action });
      },
    },
  },
});

export const auditModule = defineModule({
  key: 'audit',
  commands: [auditCommand],
});
