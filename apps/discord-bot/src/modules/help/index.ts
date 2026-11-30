import { defineCommand, defineComponent, defineModule, member, type CommandDef } from '../../framework/index.js';
import { helpDetailView, helpListing, helpOverview } from './view.js';

/**
 * `/help` and its "details" select. It lists the framework commands the member can use, so it
 * needs every module's commands: `modules/index.ts` passes them in.
 */
export function createHelpModule(commands: () => readonly CommandDef[]) {
  const detail = defineComponent({
    id: 'help:detail',
    module: 'dashboard',
    kind: 'select',
    params: {},
    access: member(),
    ackMode: 'reply',
    run: async (ctx) => {
      const listing = helpListing(commands(), ctx.caps, ctx.ui);
      return helpDetailView(ctx.ui, ctx.values[0] ?? '', listing.items);
    },
  });

  const help = defineCommand({
    name: 'help',
    module: 'dashboard',
    description: 'help.command.description',
    access: member(),
    run: async (ctx) =>
      helpOverview(ctx.ui, {
        listing: helpListing(commands(), ctx.caps, ctx.ui),
        caps: ctx.caps,
        roleName: ctx.roleName,
        detailId: detail.encode({}),
      }),
  });

  return defineModule({ key: 'help', commands: [help], components: [detail] });
}
