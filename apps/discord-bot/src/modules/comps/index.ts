import { AttachmentBuilder, type ApplicationCommandOptionChoiceData } from 'discord.js';
import {
  defineCommand,
  defineModule,
  describe,
  perm,
  type AutocompleteCtx,
  type CommandCtx,
} from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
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
import { ambiguousView, buildView, collageLabels, compView, notFoundView } from './view.js';

/** File name of the collage attached to a `/build view` post. */
export const COLLAGE_NAME = 'build.png';
/** Candidates read for a typed name; the full key is then compared here. */
const SEARCH_LIMIT = 100;
/** Discord shows at most 25 autocomplete choices. */
const CHOICES = 25;

type Lookup = { kind: 'one'; id: number } | { kind: 'none' } | { kind: 'many'; names: string[] };

/**
 * An autocomplete pick (`#id`) or a typed name: the full key `Name Category Creator` first, the
 * bare name as a fallback.
 */
async function findBuild(ctx: CommandCtx, query: string): Promise<Lookup> {
  const id = pickedId(query);
  if (id !== null) return { kind: 'one', id };
  const matches = findBuildMatches(await searchBuilds(ctx.api, searchWord(query), SEARCH_LIMIT), query);
  if (matches.length === 1) return { kind: 'one', id: matches[0].id };
  return matches.length === 0 ? { kind: 'none' } : { kind: 'many', names: matches.map(buildDisplayName) };
}

async function findComp(ctx: CommandCtx, query: string): Promise<Lookup> {
  const id = pickedId(query);
  if (id !== null) return { kind: 'one', id };
  const matches = findCompMatches(await searchComps(ctx.api, searchWord(query), SEARCH_LIMIT), query);
  if (matches.length === 1) return { kind: 'one', id: matches[0].id };
  return matches.length === 0 ? { kind: 'none' } : { kind: 'many', names: matches.map(compDisplayName) };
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

export const buildCommand = defineCommand({
  name: 'build',
  module: 'comps',
  description: 'comps.build.command.description',
  subcommands: {
    view: {
      description: 'comps.build.view.description',
      access: perm('comps.builds.view'),
      // Public on purpose: a build is posted to be shared with the channel.
      ack: 'public',
      options: (b) =>
        b.addStringOption((o) =>
          describe(o.setName('name').setRequired(true).setMaxLength(200).setAutocomplete(true), 'comps.build.view.options.name'),
        ),
      autocomplete: async (ctx) => {
        const text = typed(ctx);
        return choices(await searchBuilds(ctx.api, searchWord(text), CHOICES), text, buildDisplayName);
      },
      run: async (ctx) => {
        const found = await findBuild(ctx, ctx.options!.getString('name', true));
        if (found.kind !== 'one') {
          // A miss is for the member only; returning nothing removes the public "thinking…".
          await ctx.followUp(found.kind === 'none' ? notFoundView(ctx.ui, 'build') : ambiguousView(ctx.ui, 'build', found.names));
          return;
        }
        const build = await buildDetail(ctx.api, found.id);
        const image = await collage(build.items, collageLabels(ctx.tPublic));
        const card = buildView(ctx.uiPublic, { build, imageName: image ? COLLAGE_NAME : null });
        return image ? withFiles(card, [new AttachmentBuilder(image, { name: COLLAGE_NAME })]) : card;
      },
    },
  },
});

export const compCommand = defineCommand({
  name: 'comp',
  module: 'comps',
  description: 'comps.comp.command.description',
  subcommands: {
    view: {
      description: 'comps.comp.view.description',
      access: perm('comps.comps.view'),
      options: (b) =>
        b.addStringOption((o) =>
          describe(o.setName('name').setRequired(true).setMaxLength(200).setAutocomplete(true), 'comps.comp.view.options.name'),
        ),
      autocomplete: async (ctx) => {
        const text = typed(ctx);
        return choices(await searchComps(ctx.api, searchWord(text), CHOICES), text, compDisplayName);
      },
      run: async (ctx) => {
        const found = await findComp(ctx, ctx.options!.getString('name', true));
        if (found.kind === 'none') return notFoundView(ctx.ui, 'comp');
        if (found.kind === 'many') return ambiguousView(ctx.ui, 'comp', found.names);
        return compView(ctx.ui, await compDetail(ctx.api, found.id));
      },
    },
  },
});

export const compsModule = defineModule({
  key: 'comps',
  commands: [buildCommand, compCommand],
});
