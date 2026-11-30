import { defineCommand, defineComponent, defineModule, perm } from '../../framework/index.js';
import { broadcast } from './api.js';
import { FORM_FIELDS, broadcastEmptyView, broadcastFormView, broadcastSentView } from './view.js';

/** Who may notify every member (as the route checks it). */
const BROADCAST = perm('notifications.broadcast');

/** The broadcast form; the permission is checked again when it is submitted. */
export const notifyForm = defineComponent({
  id: 'notify:broadcast',
  module: 'notifications',
  kind: 'modal',
  params: {},
  access: BROADCAST,
  ackMode: 'reply',
  run: async (ctx) => {
    const title = ctx.fields?.getTextInputValue(FORM_FIELDS.title).trim() ?? '';
    const body = ctx.fields?.getTextInputValue(FORM_FIELDS.body).trim() ?? '';
    if (!title || !body) return broadcastEmptyView(ctx.ui);
    const result = await broadcast(ctx.api, { title, body });
    return broadcastSentView(ctx.ui, title, result.recipient_count);
  },
});

export const notifyCommand = defineCommand({
  name: 'notify',
  module: 'notifications',
  description: 'notifications.command.description',
  subcommands: {
    broadcast: {
      description: 'notifications.broadcast.description',
      access: BROADCAST,
      ack: 'modal',
      run: async (ctx) => {
        await ctx.showModal(broadcastFormView(ctx.ui, notifyForm.encode({})));
      },
    },
  },
});

export const notificationsModule = defineModule({
  key: 'notifications',
  commands: [notifyCommand],
  components: [notifyForm],
});
