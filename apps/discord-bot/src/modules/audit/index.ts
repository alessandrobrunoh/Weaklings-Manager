import { defineCommand, defineComponent, defineModule, int, oneOf, perm, str, type BaseCtx } from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import { AREAS, SEARCH_MAX, auditPage, type AuditArea, type AuditQuery } from './api.js';
import { SEARCH_FIELD, auditListView, auditSearchForm } from './view.js';

/** Who may read the log (as `GET api/audit` checks it). */
const VIEW = perm('audit.view');

/** One page of the panel for `query`. */
async function auditPanel(ctx: Pick<BaseCtx, 'api' | 'ui'>, query: AuditQuery): Promise<UiMessage> {
  const result = await auditPage(ctx.api, query);
  return auditListView(ctx.ui, {
    entries: result.entries,
    area: query.area,
    search: query.search,
    page: result.page,
    pages: result.pages,
    ids: {
      area: auditArea.encode({}),
      page: (page) => auditPager.encode({ area: query.area, page, search: query.search }),
      search: auditSearch.encode({ area: query.area }),
    },
  });
}

/** Turns the pages of an area and search. */
export const auditPager = defineComponent({
  id: 'audit:page',
  module: 'audit',
  kind: 'button',
  params: { area: oneOf(AREAS), page: int(), search: str() },
  access: VIEW,
  ackMode: 'update',
  run: (ctx, params) => auditPanel(ctx, { area: params.area, search: params.search.slice(0, SEARCH_MAX), page: params.page }),
});

/** The area select: the first page of that area; choosing one clears the text search. */
export const auditArea = defineComponent({
  id: 'audit:area',
  module: 'audit',
  kind: 'select',
  params: {},
  access: VIEW,
  ackMode: 'update',
  run: (ctx) => {
    const picked = ctx.values[0] as AuditArea | undefined;
    const area = picked && (AREAS as readonly string[]).includes(picked) ? picked : 'all';
    return auditPanel(ctx, { area, search: '', page: 1 });
  },
});

/** The Search button: opens the text search for the area on screen. */
export const auditSearch = defineComponent({
  id: 'audit:search',
  module: 'audit',
  kind: 'button',
  params: { area: oneOf(AREAS) },
  access: VIEW,
  ackMode: 'modal',
  run: async (ctx, params) => {
    await ctx.showModal(auditSearchForm(ctx.ui, auditFind.encode({ area: params.area })));
  },
});

/** The search form: the first page of the area matching the text, as a new private panel. */
export const auditFind = defineComponent({
  id: 'audit:find',
  module: 'audit',
  kind: 'modal',
  params: { area: oneOf(AREAS) },
  access: VIEW,
  ackMode: 'reply',
  run: (ctx, params) => {
    // `:` and `%` would be escaped in the page buttons' custom ids; action keys have neither.
    const raw = ctx.fields?.getTextInputValue(SEARCH_FIELD) ?? '';
    const search = raw.replace(/[:%]/g, ' ').trim().slice(0, SEARCH_MAX);
    return auditPanel(ctx, { area: params.area, search, page: 1 });
  },
});

export const auditCommand = defineCommand({
  name: 'audit',
  module: 'audit',
  description: 'audit.command.description',
  access: VIEW,
  run: (ctx) => auditPanel(ctx, { area: 'all', search: '', page: 1 }),
});

export const auditModule = defineModule({
  key: 'audit',
  commands: [auditCommand],
  components: [auditPager, auditArea, auditSearch, auditFind],
});
