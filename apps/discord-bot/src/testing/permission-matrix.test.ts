import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from 'discord.js';
import type { AccessRule } from '../framework/access.js';
import { FrameworkRegistry } from '../framework/registry.js';
import { frameworkModules } from '../modules/index.js';
import { FakeActorApi } from './fake-api.js';
import {
  fakeButton,
  fakeCommand,
  fakeMessageMenu,
  fakeModal,
  fakeSelect,
  fakeUserMenu,
  type FakeRecord,
} from './fake-interaction.js';
import { testRouter } from './harness.js';

/**
 * Generated from the modules: every command, subcommand, menu entry and component whose rule is
 * not "any member" is run by a member who holds no permission. Each must answer with the denied
 * notice, privately, and send nothing that writes. A `perm` rule must not call the backend at all;
 * an `ownerOr` rule may only read (its author check).
 *
 * A new module is covered as soon as it is listed in `modules/index.ts`.
 */

type Fake = Interaction & FakeRecord;

interface Case {
  label: string;
  rule: AccessRule<unknown>;
  build: () => Fake;
}

const registry = new FrameworkRegistry(frameworkModules);
const TARGET = { id: '222222222222222222', username: 'target' };

function cases(): Case[] {
  const out: Case[] = [];
  for (const def of registry.commands) {
    for (const [path, entry] of def.entries) {
      const [first, second] = path.split(' ');
      const build = (): Fake => {
        if (def.kind === 'user') return fakeUserMenu({ name: def.name, target: TARGET }) as Fake;
        if (def.kind === 'message') return fakeMessageMenu({ name: def.name }) as Fake;
        return fakeCommand({
          name: def.name,
          group: second ? first : undefined,
          sub: path ? (second ?? first) : undefined,
          options: { user: TARGET, id: 1, reason: 'x' },
          members: [TARGET.id],
        }) as Fake;
      };
      out.push({ label: `${def.kind} ${def.name}${path ? ` ${path}` : ''}`, rule: entry.access as AccessRule<unknown>, build });
    }
  }
  for (const def of registry.components) {
    const raw = Object.values(def.params).map((codec) => codec.sample);
    const customId = ['v1', def.id, ...raw].join(':');
    const build = (): Fake => {
      if (def.kind === 'button') return fakeButton(customId) as Fake;
      if (def.kind === 'select') return fakeSelect(customId, ['1']) as Fake;
      return fakeModal(customId, {}) as Fake;
    };
    out.push({ label: `component ${def.id}`, rule: def.access as AccessRule<unknown>, build });
  }
  return out.filter((c) => c.rule.kind !== 'member');
}

const all = cases();

test('the matrix covers every guarded entry', () => {
  assert.ok(all.length >= 9, `only ${all.length} guarded entries found`);
});

for (const entry of all) {
  test(`denied without permission: ${entry.label}`, async () => {
    // Any read answers "nothing": an author check then finds no author.
    const api = new FakeActorApi().on('GET', /.*/, {});
    const { router } = testRouter({ api, caps: { permissions: [] } });
    const interaction = entry.build();

    assert.equal(await router.dispatch(interaction), true);
    assert.deepEqual(api.writes(), [], 'nothing was written');
    if (entry.rule.kind === 'permission') assert.deepEqual(api.calls, [], 'a permission rule needs no backend call');

    assert.equal(interaction.responses.length, 1, 'one answer');
    const [response] = interaction.responses;
    assert.equal(response.kind, 'reply');
    const payload = response.payload as { flags: number };
    assert.ok(payload.flags & (1 << 6), 'the refusal is private');
    const text = JSON.stringify(payload);
    assert.match(text, /🔒/);
    const rule = entry.rule;
    if (rule.kind === 'member') throw new Error('unreachable: member rules are filtered out');
    const named = rule.kind === 'owner_or' ? rule.anyOf.slice(0, 1) : rule.anyOf;
    for (const permission of named) assert.ok(text.includes(permission), `names ${permission}`);
  });
}
