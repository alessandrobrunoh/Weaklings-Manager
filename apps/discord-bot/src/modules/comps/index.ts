import { AttachmentBuilder, type ApplicationCommandOptionChoiceData } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import {
  defineCommand,
  defineComponent,
  defineModule,
  describe,
  int,
  perm,
  type AutocompleteCtx,
  type BaseCtx,
} from '../../framework/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import { buildDetail, compDetail, searchBuilds, searchComps } from './api.js';
import { createBuildImage, type BuildItem, type CollageLabels } from './build-image.js';
import {
  buildDisplayName,
  compDisplayName,
  findBuildMatches,
  findCompMatches,
  normalize,
  pickedId,
  searchWord,
} from './lookup.js';
import { buildView, collageLabels, compView, pickView, roleLabel, type PickOption } from './view.js';

/** File name of the collage attached to a build post. */
export const COLLAGE_NAME = 'build.png';
/** Candidates read for a typed name; the full key is then compared here. */
const SEARCH_LIMIT = 100;
/** Discord shows at most 25 autocomplete choices. */
const CHOICES = 25;

const BUILDS = perm('comps.builds.view');
const COMPS = perm('comps.comps.view');

/**
 * What a typed name found: one item; several (`many`, offered in a select); or none, with the
 * candidates the backend search returned for its first word as suggestions.
 */
type Lookup = { kind: 'one'; id: number } | { kind: 'many' | 'none'; options: PickOption[]; total: number };

/**
 * An autocomplete pick (`#id`) or a typed name: the full key `Name Category Creator` first, the
 * bare name as a fallback.
 */
async function findBuild(ctx: BaseCtx, query: string): Promise<Lookup> {
  const id = pickedId(query);
  if (id !== null) return { kind: 'one', id };
  const candidates = await searchBuilds(ctx.api, searchWord(query), SEARCH_LIMIT);
  const matches = findBuildMatches(candidates, query);
  if (matches.length === 1) return { kind: 'one', id: matches[0].id };
  const listed = matches.length > 0 ? matches : candidates;
  return {
    kind: matches.length > 0 ? 'many' : 'none',
    options: listed.map((b) => ({ id: b.id, label: buildDisplayName(b), description: roleLabel(b.role) })),
    total: listed.length,
  };
}

async function findComp(ctx: BaseCtx, query: string): Promise<Lookup> {
  const id = pickedId(query);
  if (id !== null) return { kind: 'one', id };
  const candidates = await searchComps(ctx.api, searchWord(query), SEARCH_LIMIT);
  const matches = findCompMatches(candidates, query);
  if (matches.length === 1) return { kind: 'one', id: matches[0].id };
  const listed = matches.length > 0 ? matches : candidates;
  return {
    kind: matches.length > 0 ? 'many' : 'none',
    options: listed.map((c) => ({ id: c.id, label: compDisplayName(c) })),
    total: listed.length,
  };
}

/** Choices whose full key contains what was typed; the value is `#id`, so a pick is exact. */
function choices<T extends { id: number }>(items: readonly T[], typed: string, key: (item: T) => string): ApplicationCommandOptionChoiceData[] {
  const needle = normalize(typed);
  return items
    .filter((item) => normalize(key(item)).includes(needle))
    .slice(0, CHOICES)
    .map((item) => {
      const label = key(item);
      return { name: label.length > 100 ? `${label.slice(0, 99)}…` : label, value: `#${item.id}` };
    });
}

function typed(ctx: AutocompleteCtx): string {
  return String(ctx.focused.value ?? '');
}

/**
 * The collage, or `null` when it cannot be drawn (no items, image library failure): the post
 * then lists the items as text.
 */
async function collage(items: readonly BuildItem[], labels: CollageLabels): Promise<Buffer | null> {
  if (items.length === 0) return null;
  try {
    return await createBuildImage(items, labels);
  } catch (error) {
    console.warn('[Comps] could not draw the build collage:', error);
    return null;
  }
}

/** A message with files for `editReply`; the router hands the payload to Discord as it is. */
function withFiles(message: UiMessage, files: AttachmentBuilder[]): UiMessage {
  return Object.assign(message, { files });
}

/**
 * A build with its collage, in the language of `ui`/`t`. Beside the collage "Text version";
 * when the collage could not be drawn, the items as text with "Image" to try again.
 */
async function buildCard(ctx: BaseCtx, ui: Kit, t: Translator, id: number): Promise<UiMessage> {
  const build = await buildDetail(ctx.api, id);
  const image = await collage(build.items, collageLabels(t));
  if (!image) {
    const switchId = build.items.length > 0 ? buildImage.encode({ build: id }) : null;
    return buildView(ui, { build, imageName: null, switchId });
  }
  const card = buildView(ui, { build, imageName: COLLAGE_NAME, switchId: buildText.encode({ build: id }) });
  return withFiles(card, [new AttachmentBuilder(image, { name: COLLAGE_NAME })]);
}

async function compCard(ctx: BaseCtx, id: number): Promise<UiMessage> {
  return compView(ctx.ui, await compDetail(ctx.api, id), { openBuildId: compBuildOpen.encode({}) });
}

// ── Components ──────────────────────────────────────────────────────────────

/**
 * The pick after an ambiguous or unknown `/build` name: the build is posted in the channel, as
 * `/build` would have.
 */
export const buildPick = defineComponent({
  id: 'comps:build-pick',
  module: 'comps',
  kind: 'select',
  params: {},
  access: BUILDS,
  ackMode: 'reply',
  public: true,
  run: async (ctx) => buildCard(ctx, ctx.uiPublic, ctx.tPublic, Number(ctx.values[0])),
});

/** "Text version" beside a build's collage: the items as text, privately. */
export const buildText = defineComponent({
  id: 'comps:build-text',
  module: 'comps',
  kind: 'button',
  params: { build: int() },
  access: BUILDS,
  ackMode: 'reply',
  run: async (ctx, { build: id }) => {
    const build = await buildDetail(ctx.api, id);
    const switchId = build.items.length > 0 ? buildImage.encode({ build: id }) : null;
    return buildView(ctx.ui, { build, imageName: null, switchId });
  },
});

/** "Image" under a text version: the collage, privately. */
export const buildImage = defineComponent({
  id: 'comps:build-image',
  module: 'comps',
  kind: 'button',
  params: { build: int() },
  access: BUILDS,
  ackMode: 'reply',
  run: async (ctx, { build }) => buildCard(ctx, ctx.ui, ctx.t, build),
});

/** "Open a build" under a comp: the build with its collage, privately. */
export const compBuildOpen = defineComponent({
  id: 'comps:comp-build',
  module: 'comps',
  kind: 'select',
  params: {},
  access: BUILDS,
  ackMode: 'reply',
  run: async (ctx) => buildCard(ctx, ctx.ui, ctx.t, Number(ctx.values[0])),
});

/** The pick after an ambiguous or unknown `/comp` name: the comp, in place. */
export const compPick = defineComponent({
  id: 'comps:comp-pick',
  module: 'comps',
  kind: 'select',
  params: {},
  access: COMPS,
  ackMode: 'update',
  run: async (ctx) => compCard(ctx, Number(ctx.values[0])),
});

// ── Commands ────────────────────────────────────────────────────────────────

export const buildCommand = defineCommand({
  name: 'build',
  module: 'comps',
  description: 'comps.build.command.description',
  access: BUILDS,
  // Public on purpose: a build is posted to be shared with the channel.
  ack: 'public',
  options: (b) =>
    b.addStringOption((o) =>
      describe(o.setName('name').setRequired(true).setMaxLength(200).setAutocomplete(true), 'comps.build.command.options.name'),
    ),
  autocomplete: async (ctx) => {
    const text = typed(ctx);
    return choices(await searchBuilds(ctx.api, searchWord(text), CHOICES), text, buildDisplayName);
  },
  run: async (ctx) => {
    const found = await findBuild(ctx, ctx.options!.getString('name', true));
    if (found.kind !== 'one') {
      // A miss is for the member only; returning nothing removes the public "thinking…".
      await ctx.followUp(pickView(ctx.ui, { kind: 'build', reason: found.kind, options: found.options, total: found.total, pickId: buildPick.encode({}) }));
      return;
    }
    return buildCard(ctx, ctx.uiPublic, ctx.tPublic, found.id);
  },
});

export const compCommand = defineCommand({
  name: 'comp',
  module: 'comps',
  description: 'comps.comp.command.description',
  access: COMPS,
  options: (b) =>
    b.addStringOption((o) =>
      describe(o.setName('name').setRequired(true).setMaxLength(200).setAutocomplete(true), 'comps.comp.command.options.name'),
    ),
  autocomplete: async (ctx) => {
    const text = typed(ctx);
    return choices(await searchComps(ctx.api, searchWord(text), CHOICES), text, compDisplayName);
  },
  run: async (ctx) => {
    const found = await findComp(ctx, ctx.options!.getString('name', true));
    if (found.kind !== 'one') {
      return pickView(ctx.ui, { kind: 'comp', reason: found.kind, options: found.options, total: found.total, pickId: compPick.encode({}) });
    }
    return compCard(ctx, found.id);
  },
});

export const compsModule = defineModule({
  key: 'comps',
  commands: [buildCommand, compCommand],
  components: [buildPick, buildText, buildImage, compBuildOpen, compPick],
});
