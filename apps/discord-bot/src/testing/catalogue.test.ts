import assert from 'node:assert/strict';
import test from 'node:test';
import type { AccessRule } from '../framework/access.js';
import { buildCommandJson } from '../framework/command.js';
import { FrameworkRegistry } from '../framework/registry.js';
import { frameworkModules } from '../modules/index.js';
import { botCommandCatalogue, type CatalogueSubcommand } from './fake-caps.js';

/**
 * The bot and the backend describe the same commands. The backend catalogue
 * (`backend/crates/identity/src/capabilities/catalogue.rs`, snapshot in
 * `contracts/bot-commands.json`) decides what `/help` lists and which subcommands a tenant gets;
 * the bot's rules decide what it refuses. If the two drift, a member would see a command they
 * cannot use, or use one the backend thinks they cannot. Update both in the same change.
 */

const registry = new FrameworkRegistry(frameworkModules);
const catalogue = botCommandCatalogue();

function ruleShape(rule: AccessRule<unknown>): Pick<CatalogueSubcommand, 'rule' | 'required_permissions' | 'owner_permissions'> {
  switch (rule.kind) {
    case 'member':
      return { rule: 'member', required_permissions: [], owner_permissions: [] };
    case 'permission':
      return { rule: 'permission', required_permissions: [...rule.anyOf], owner_permissions: [] };
    case 'owner_or':
      return { rule: 'owner_or', required_permissions: [...rule.anyOf], owner_permissions: [...rule.ownerHint] };
  }
}

for (const def of registry.commands) {
  test(`catalogue agrees with ${def.kind} ${def.name}`, () => {
    const entry = catalogue.find((c) => c.name === def.name && c.kind === def.kind);
    assert.ok(entry, `${def.kind} "${def.name}" is missing from the backend catalogue`);
    assert.equal(def.module, entry.module, 'module');

    const plain = def.entries.get('');
    if (plain) {
      assert.deepEqual(entry.subcommands, [], 'the backend lists subcommands the bot does not have');
      assert.deepEqual(ruleShape(plain.access as AccessRule<unknown>), {
        rule: entry.rule,
        required_permissions: entry.required_permissions,
        owner_permissions: entry.owner_permissions,
      });
      return;
    }

    const botPaths = [...def.entries.keys()].sort();
    const backendPaths = entry.subcommands.map((s) => s.name).sort();
    // Slice by slice the bot may implement a subset; it may never invent one.
    for (const path of botPaths) assert.ok(backendPaths.includes(path), `/${def.name} ${path} is not in the catalogue`);
    for (const [path, spec] of def.entries) {
      const sub: CatalogueSubcommand = entry.subcommands.find((s: CatalogueSubcommand) => s.name === path)!;
      assert.deepEqual(
        ruleShape(spec.access as AccessRule<unknown>),
        { rule: sub.rule, required_permissions: sub.required_permissions, owner_permissions: sub.owner_permissions },
        `/${def.name} ${path}`,
      );
    }
  });
}

test('the warn command implements every subcommand the catalogue lists', () => {
  const entry = catalogue.find((c) => c.name === 'warn' && c.kind === 'slash')!;
  assert.deepEqual([...registry.command('warn')!.entries.keys()].sort(), entry.subcommands.map((s) => s.name).sort());
});

/**
 * Permissions a module grants (`grants` in the backend catalogue) that no slash command of the
 * module checks, because only buttons use them. Keep each one tied to that `grants` entry.
 */
const COMPONENT_ONLY_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  // Deciding and closing applications and tickets happens from the thread buttons.
  applications: ['applications.manage'],
};

test('component rules only use permissions their module already exposes', () => {
  for (const component of registry.components) {
    const modulePermissions = new Set<string>(COMPONENT_ONLY_PERMISSIONS[component.module] ?? []);
    let moduleKnown = false;
    for (const command of catalogue) {
      for (const entry of [command, ...command.subcommands]) {
        if (entry.module !== component.module) continue;
        moduleKnown = true;
        for (const p of [...entry.required_permissions, ...entry.owner_permissions]) modulePermissions.add(p);
      }
    }
    assert.ok(moduleKnown, `${component.id}: module "${component.module}" has no catalogue command`);
    const rule = component.access as AccessRule<unknown>;
    if (rule.kind === 'member') continue;
    for (const p of rule.anyOf) {
      assert.ok(modulePermissions.has(p), `${component.id}: ${p} is not a permission of a ${component.module} command`);
    }
  }
});

test('every framework command builds valid registration JSON', () => {
  for (const def of registry.commands) {
    const json = buildCommandJson(def);
    assert.ok(json, def.name);
    assert.equal(json.name, def.name);
  }
});
