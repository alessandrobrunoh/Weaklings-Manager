# Command framework

## Overview

The framework runs every migrated command, context-menu entry, button, select and form. A module
declares what it offers and who may use it; the router checks the tenant, the module and the
member's access before any side effect, acknowledges the interaction, and hands the handler a
context whose only backend client acts as the member. Commands still on the legacy handlers
(`src/commands/`, `src/handlers/`) keep working: the router answers what it owns and returns
`false` for the rest.

This guide is for the slices that migrate a module. `/warn` (`src/modules/warn/`) is the worked
example; `/help` (`src/modules/help/`) shows a command that reads only the capabilities.

## Interface

Modules import everything from `framework/index.ts`, the message kit from `ui/index.ts` and copy
keys from `copy/`.

| Piece | Signature | Notes |
|---|---|---|
| Slash command with subcommands | `defineCommand({ name, module, description, subcommands, groups? })` | `subcommands` keys are paths: `issue`, or `participant add` inside a group described in `groups`. |
| Plain slash command | `defineCommand({ name, module, description, access, run, options?, ack?, confirm? })` | `/help`, `/flash`. |
| Context-menu entries | `defineUserMenu({ name, nameKey, module, access, run, ack?, confirm? })`, `defineMessageMenu(...)` | `name` is the English name registered with Discord, `nameKey` its copy key. |
| Entry spec | `{ description?, access, ack?, confirm?, deniedTitle?, options?(builder), autocomplete?(ctx), run(ctx) }` | `run` returns the `UiMessage` that answers the member, or nothing. |
| Component | `defineComponent({ id, module, kind, params, access, ackMode, public?, confirm?, deniedTitle?, legacy?, run(ctx, params) })` | `id` is `ns:action`; the custom id is `v1:ns:action:{params…}`, at most 100 characters. `def.encode(params)` builds it. `legacy(customId)` claims a pre-framework id (`ticket:close:42`) that posted messages still carry and returns its params. `withoutModuleView: true` skips the module's view permission (not its switch) for an action the backend allows without it, such as joining a giveaway from its card. |
| Params | `int()`, `snowflake()`, `bool()`, `oneOf([...])`, `str()` | Typed: `run` receives `{ user: number, discord: string }`. |
| Module | `defineModule({ key, commands, components? })` | Listed once in `src/modules/index.ts`. |
| Access rules | `member()`, `perm(first, ...rest)`, `ownerOr(anyOf, resolveOwner, { ownerHint })` | `perm` passes with any one permission. |
| Option helpers | `describe(builder, key)`, `choice(value, key)` | English text plus the Italian localization. |
| Errors | `ApiError`, `AccessDeniedError` | Tell a 409 from a real failure; anything thrown becomes a notice. |

### Acknowledgement

| Command `ack` | What the router does |
|---|---|
| `ephemeral` (default) | private "thinking…", the returned message replaces it |
| `public` | the same, visible to the channel; a failure deletes it and answers privately |
| `modal` | nothing; `run` calls `ctx.showModal(...)` or returns a private message |
| `manual` | nothing; `run` replies itself |

| Component `ackMode` | What the router does |
|---|---|
| `update` | `deferUpdate()`; the returned message replaces the message the component is on. Errors come as a private follow-up, so a public card is never overwritten by one member's error. |
| `reply` | a new private reply (`public: true` for the channel) |
| `modal` | nothing; `run` calls `ctx.showModal(...)` |

### Context

`ctx` (`BaseCtx`, extended by `CommandCtx` and `ComponentCtx`):

- `api: ActorApi`: `get(path, params?)`, `post`, `put`, `patch`, `delete`, `getConditional`. Every request carries `X-Guild-Id`, `X-Discord-Id` and the member's role ids.
- `caps: MemberCapabilities`: `has`, `hasAny`, `module(key)`, `command(name, kind)`, `userId`.
- `t` and `ui`: copy and message kit in the member's language (ephemeral replies). `tPublic` and `uiPublic`: in the server's language (channel posts, threads, DMs).
- `locale`, `publicLocale`, `guildId`, `brand`, `user`, `member`, `roleName`, `correlationId`.
- `guild`: the Discord server, for modules that create threads, post in configured channels or edit their own cards.
- `settings.read()`: the server's Discord configuration (channel and role ids, templates) as the bot reads it, cached for a minute; `settings.forget()` after the member changed it. It never decides access. Autocomplete gets it too (for answers that show times in the server's zone).
- `channel`: where the interaction was used (`id`, `isThread`, `parentId`, `ownerId`), e.g. to find the event an event thread belongs to.
- `can(rule)`, `require(rule)`: decide part of a message (show the revoke select only to officers), or refuse mid-handler with the same denied notice.
- `followUp(message, { ephemeral })`, `dm(discordUserId, message) → boolean`, `showModal(modal)`.
- Commands also get `options` (null for menus), `targetUser`, `targetMember`, `targetMessage`. Components get `values`, `fields`, `message`.

### Message kit (`ctx.ui`)

`card`, `notice(kind, …)` (`success`, `info`, `warning`, `denied`, `error`), `confirm`,
`paginator`, `header`, `deepLink`, `openOnSite`, `list`, `section`, `select`/`selectRow` (throws
past 25 options; cut with `capOptions`), `modal`, `textField`, `selectField`, and the formatters
`ts`, `silver`, `num`, `bar`, `plain` (user text: escaped, one line, cut), `truncate`,
`mention`. Every payload is Components V2 with explicit `allowedMentions`: nothing pings unless
the card lists it in `mentions`.

## Invariants

- **Order of checks**, for every interaction, before any side effect: tenant registered → the module (or the subcommand's module) is switched on → the member can see that module → the access rule → the destructive confirmation. Only then is the interaction acknowledged and `run` called. A refusal is a private notice and sends no backend request (an `ownerOr` resolver may read).
- **The member, always.** Module code gets `ctx.api`, an `ActorApi`; the system `ApiClient` (which the backend treats as the superadmin `bot_system`) is not reachable from it. `createActorApi` refuses to build a client without a guild or a Discord id. `testing/boundaries.test.ts` fails if a module imports `api/client.js`, `services/actor.js` or `services/tenant-gate.js`.
- **The backend catalogue is the authority.** `backend/crates/identity/src/capabilities/catalogue.rs` lists every command, subcommand and its rule; `contracts/bot-commands.json` is its snapshot. A bot rule must equal the catalogue rule (`testing/catalogue.test.ts`). Change both in the same commit and regenerate the snapshot with `UPDATE_CONTRACTS=1 cargo test -p backend-identity bot_command_snapshot_is_current`.
- **Capabilities** come from `GET /api/me/capabilities`, cached per (guild, member, hash of role ids) for 60 seconds, then revalidated with the ETag. A role change drops the member's entries (`guildMemberUpdate`). A document without a user is refused, never cached.
- **Registration** per guild: legacy commands as before, framework commands filtered by the tenant document (`GET /api/tenants/{id}/capabilities`): a command or subcommand of a switched-off module is not registered. If the document cannot be read, every framework command is registered; each still checks its module when used.
- **Posted messages keep working.** A legacy custom id (`ticket:close:42`) on a card or thread posted before the migration reaches the framework component whose `legacy` parser claims it, for the same interaction kind, and passes the same checks as a `v1:` id. Ids no component claims go to the legacy handlers.
- **Destructive actions** set `confirm`. The member sees an action-specific prompt (`confirm: { render }`) or the generic one (`'destructive'`); the action runs only after their own click within 60 seconds, and access is checked again at that moment.
- **Errors**: anything a handler throws becomes a notice. `permission_denied` from the backend becomes the denied notice built from `details`; 404 info; 409 and 400/422 warnings; timeouts and everything else an error with a correlation id. Backend text goes to the log, never to the member.
- **Language**: ephemeral replies use `interaction.locale`; public messages and DMs use the server's `discord_locale` setting when it is `it` or `en`, and the server's language (`guild.preferredLocale`) when it is `auto` or cannot be read. Only Italian and English; anything else is English.
- **No guild name in code or copy.** The header line is `-# ⚔ {brand} · {area}` with the tenant's registered name.

## Side Effects

- The router replies to, defers, updates and follows up Discord interactions; handlers make backend requests as the member and may DM members.
- `PendingConfirmations` keeps prompts in memory: a restart forgets them and the member sees "the confirmation expired".
- `CapabilityCache` and `TenantCapabilityCache` keep documents in memory per process.

## Migrating a module: the `/warn` example

### 1. Check the catalogue entry

`catalogue.rs` already lists the command with one rule per subcommand:

```rust
slash("warn", &[
    sub("issue", perm(&[Permission::WarnsIssue])),
    sub("list", perm(&[Permission::WarnsView])),
    sub("revoke", perm(&[Permission::WarnsIssue])),
    sub("ack", perm(&[Permission::WarnsIssue, Permission::ProgressionSettingsManage])),
]),
user_menu("Warn", perm(&[Permission::WarnsIssue])),
```

If the rule the backend route enforces differs from the plan, the route wins: fix the catalogue,
not the bot.

### 2. Write the copy

`copy/en/warn.ts` is the source (`as const`); `copy/it/warn.ts` is typed `Copy['warn']`, so a
missing key fails the build. Add one line to each `index.ts`. Placeholders are `{name}`; counts
use `{ one, other }` and `t.plural(key, count)`. `copy/copy.test.ts` checks that both languages
have the same keys and placeholders and that no string names a guild.

### 3. Keep the backend calls in `api.ts`

```ts
export function revokeWarn(api: ActorApi, id: number): Promise<WarnView> {
  return api.post<WarnView>(`api/warns/${id}/revoke`, {});
}
```

Literal `api/...` paths are checked against `contracts/openapi.json` by `api/api-contract.test.ts`.

### 4. Build messages in `view.ts`

Pure functions from data to `UiMessage`, so they snapshot:

```ts
export function revokedView(ui: Kit, id: number): UiMessage {
  return ui.notice('success', { title: ui.t('warn.revoked.doneTitle', { id }), body: ui.t('warn.revoked.doneBody') });
}
```

### 5. Declare commands and components in `index.ts`

```ts
const ISSUE = perm('warns.issue');

export const warnRevokePick = defineComponent({
  id: 'warn:revoke-pick',
  module: 'warns',
  kind: 'select',
  params: {},
  access: ISSUE,                    // checked against whoever clicks
  ackMode: 'reply',
  confirm: { render: (ctx) => revokeConfirmCopy(ctx.t, Number(ctx.values[0])) },
  run: async (ctx) => {
    const id = Number(ctx.values[0]);
    await revokeWarn(ctx.api, id);
    return revokedView(ctx.ui, id);
  },
});

export const warnCommand = defineCommand({
  name: 'warn',
  module: 'warns',
  description: 'warn.command.description',
  subcommands: {
    revoke: {
      description: 'warn.revoke.description',
      access: ISSUE,
      options: (b) => b.addIntegerOption((o) => describe(o.setName('id').setRequired(true), 'warn.revoke.options.id')),
      confirm: { render: (ctx) => revokeConfirmCopy(ctx.t, ctx.options!.getInteger('id', true)) },
      run: async (ctx) => { /* … */ },
    },
    list: {
      description: 'warn.list.description',
      access: perm('warns.view'),
      run: async (ctx) => {
        const canRevoke = await ctx.can(ISSUE);   // the select only for officers
        // …
      },
    },
  },
});

export const warnModule = defineModule({
  key: 'warns',
  commands: [warnCommand, warnMenu],
  components: [warnPage, warnRevokePick, warnAck, warnForm],
});
```

Then add `warnModule` to `featureModules` in `src/modules/index.ts`.

### 6. Delete the legacy files

Remove the old command files and their entries in `commands/index.ts` in the same slice (for
warn: `warn.ts`, `warns.ts`, `unwarn.ts` and `services/warn-copy.ts`). A framework command and a
legacy command with the same name fail registration on purpose.

### 7. Test

- `testing/permission-matrix.test.ts` is generated: every guarded entry and component of the new module is run by a member without permissions and must answer with the private denied notice and send no write. Nothing to add.
- `testing/catalogue.test.ts` compares the module's rules with `bot-commands.json`. Nothing to add.
- Behaviour tests next to the module (`modules/warn/warn.test.ts`) use `testRouter({ api, caps })` from `testing/harness.ts`, a `FakeActorApi` with routes (`.on('POST', 'api/warns/{id}/revoke', {...})`, `.writes()`), and the fake interactions in `testing/fake-interaction.ts` (`fakeCommand`, `fakeUserMenu`, `fakeButton`, `fakeSelect`, `fakeModal`).
- Golden snapshots of every view in both languages go in `modules/messages.test.ts` with `assertGolden(import.meta.url, name, message)`. `UPDATE_GOLDEN=1 npm test` writes them under `__golden__/`; review the JSON diff.

## Verification

From the repository root, run `npm test --prefix apps/discord-bot` and
`npm run type-check --prefix apps/discord-bot`.
