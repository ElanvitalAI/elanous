import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerOpsValueCommands } from '../../../cli/ops-value-cli.js';
import { sceneClient } from './GOAL-MONEY-LEDGER-NEXUS-CRUD-PROOF.js';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseOpsRegistry } from '../../../kit/ops-values/index.js';
import { loadOpsRegistry, noticeNarrowingExpiries, opsRegistryPath, resetOpsValuesMemo, showRows, withOpsValues } from '../../../kit/ops-values/live.js';
import { workLimits } from '../../../worker/work-limits.js';
import { runOpsValuesGate } from '../../../../scripts/ratchets/ops-values-yaml-only.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-VALUES-PIECES', title: 'Separate operating value registrations share the real door',
  async run(ctx) {
    resetOpsValuesMemo();
    const root = join(ctx.universeRoot, 'repo'), policies = join(root, 'graphs/policies');
    const registry = join(policies, 'ops-values.yaml'), pieces = join(policies, 'ops-values');
    mkdirSync(pieces, { recursive: true }); copyFileSync(opsRegistryPath(), registry);
    const baseline = parseOpsRegistry(parse(readFileSync(registry, 'utf8')));
    assert.deepEqual(loadOpsRegistry(registry).reg, baseline);
    const key = 'example.yaml#limit', piece = join(pieces, 'example.yaml');
    writeFileSync(join(policies, 'example.yaml'), 'limit: 1\n');
    writeFileSync(join(policies, 'work-limits.yaml'), 'body_wall_min: 60\n');
    writeFileSync(piece, `keys:\n  "${key}": { type: int, min: 0, max: 10 }\n`);
    const loaded = loadOpsRegistry(registry);
    assert.ok(loaded.reg?.keys.some(row => row.pattern === key), 'piece is loaded');
    assert.equal(loadOpsRegistry(registry).reg, loaded.reg, 'memoized when unchanged');
    const extra = join(pieces, 'extra.yaml');
    writeFileSync(extra, 'keys:\n  "extra.yaml#cap": { type: int, min: 0, max: 5 }\n');
    const addedReg = loadOpsRegistry(registry);
    assert.notEqual(addedReg.reg, loaded.reg);
    assert.ok(addedReg.reg?.keys.some(row => row.pattern === 'extra.yaml#cap'));
    writeFileSync(extra, 'keys:\n  "extra.yaml#cap": { type: int, min: 0, max: 42 }\n');
    const editedReg = loadOpsRegistry(registry);
    assert.notEqual(editedReg.reg, addedReg.reg);
    assert.equal(editedReg.reg?.keys.find(row => row.pattern === 'extra.yaml#cap')?.max, 42);
    rmSync(extra);
    const deletedReg = loadOpsRegistry(registry);
    assert.notEqual(deletedReg.reg, editedReg.reg);
    assert.ok(!deletedReg.reg?.keys.some(row => row.pattern === 'extra.yaml#cap'));
    const deps = { root, stateRoot: join(ctx.universeRoot, 'state') };
    const previousRoot = process.env.ELANOUS_RUNTIME_ROOT, previousState = process.env.ELANOUS_STATE_DIR, previousExit = process.exitCode;
    process.env.ELANOUS_RUNTIME_ROOT = root; process.env.ELANOUS_STATE_DIR = deps.stateRoot;
    try {
      const cli = new Command(); registerOpsValueCommands(cli, () => sceneClient()); process.exitCode = 0;
      await cli.parseAsync(['ops-value', 'set', key, '3', '--by', 'OP', '--why', 'simulation', '--json'], { from: 'user' });
      assert.equal(process.exitCode, 0);
      await cli.parseAsync(['ops-value', 'set', 'work-limits.yaml#body_wall_min', '120', '--by', 'OP', '--why', 'simulation', '--json'], { from: 'user' });
      assert.equal(process.exitCode, 0);
      const show = new Command(); registerOpsValueCommands(show, () => sceneClient());
      const output: string[] = []; const originalLog = console.log;
      try {
        console.log = (...args: unknown[]) => { output.push(args.map(String).join(' ')); };
        await show.parseAsync(['ops-value', 'show', '--json'], { from: 'user' });
      } finally { console.log = originalLog; }
      assert.equal(process.exitCode, 0);
      const shown = JSON.parse(output.at(-1) ?? '{}') as { rows?: { key: string; effective: unknown }[] };
      assert.equal(shown.rows?.find(row => row.key === key)?.effective, 3);
      assert.equal(showRows(deps).rows.find(row => row.key === key)?.effective, 3);
      assert.equal((withOpsValues('example.yaml', { limit: 1 }, { stateRoot: deps.stateRoot, registryPath: registry }) as { limit: number }).limit, 3);

      // Broken pieces, half-written pieces, and disappeared pieces stop withOpsValues, workLimits, and noticeNarrowingExpiries.
      writeFileSync(piece, `keys:\n  "${baseline.keys[0]!.pattern}": { type: int }\n`);
      const duplicate = loadOpsRegistry(registry).error ?? '';
      assert.ok(duplicate.includes(baseline.keys[0]!.pattern) && duplicate.includes('ops-values.yaml') && duplicate.includes('example.yaml'));
      assert.throws(() => withOpsValues('example.yaml', { limit: 1 }, { stateRoot: deps.stateRoot, registryPath: registry }), /ops-values registry/);
      assert.throws(() => workLimits({}, deps.stateRoot), /ops-values registry/);
      assert.throws(() => noticeNarrowingExpiries(deps.stateRoot, new Date(), () => true), /ops-values registry/);
      for (const bad of ['', 'keys: [broken', `keys:\n  "${key}": { type:`]) {
        writeFileSync(piece, bad);
        assert.ok(loadOpsRegistry(registry).error);
        assert.throws(() => withOpsValues('example.yaml', { limit: 1 }, { stateRoot: deps.stateRoot, registryPath: registry }), /ops-values registry/);
      }
      const ghost = join(pieces, 'ghost.yaml');
      writeFileSync(piece, 'keys: {}\n');
      symlinkSync(join(root, 'disappeared.yaml'), ghost);
      assert.throws(() => withOpsValues('example.yaml', { limit: 1 }, { stateRoot: deps.stateRoot, registryPath: registry }), /ops-values registry/);
      rmSync(ghost);

      // Broken symlink pieces directory fails both registry load and CLI show.
      rmSync(pieces, { recursive: true, force: true });
      symlinkSync(join(root, 'missing-pieces-dir'), pieces);
      assert.ok(loadOpsRegistry(registry).error?.includes('ops-values'));
      assert.throws(() => withOpsValues('example.yaml', { limit: 1 }, { stateRoot: deps.stateRoot, registryPath: registry }), /ops-values registry/);
      const brokenShow = new Command(); registerOpsValueCommands(brokenShow, () => sceneClient());
      const brokenOut: string[] = []; const origLog2 = console.log;
      process.exitCode = 0;
      try {
        console.log = (...args: unknown[]) => { brokenOut.push(args.map(String).join(' ')); };
        await brokenShow.parseAsync(['ops-value', 'show', '--json'], { from: 'user' });
      } finally { console.log = origLog2; }
      assert.equal(process.exitCode, 1);
      const brokenJson = JSON.parse(brokenOut.at(-1) ?? '{}') as { error?: string };
      assert.ok(brokenJson.error?.includes('ops-values'));
      rmSync(pieces); mkdirSync(pieces, { recursive: true });
      writeFileSync(piece, `keys:\n  "${key}": { type: int, min: 0, max: 10 }\n`);
    } finally {
      if (previousRoot === undefined) delete process.env.ELANOUS_RUNTIME_ROOT; else process.env.ELANOUS_RUNTIME_ROOT = previousRoot;
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
      process.exitCode = previousExit ?? 0;
    }

    // Old version (ops-values.yaml only) vs new version (with pieces) sharing the same ledger:
    // legacy keys read the same ledger value on both; piece-only keys read ledger on new and YAML default on old.
    const older = join(ctx.universeRoot, 'older'); mkdirSync(join(older, 'graphs/policies'), { recursive: true });
    const oldRegistry = join(older, 'graphs/policies/ops-values.yaml'); copyFileSync(opsRegistryPath(), oldRegistry);
    const oldKeyNew = (withOpsValues('work-limits.yaml', { body_wall_min: 60 }, { stateRoot: deps.stateRoot, registryPath: registry }) as { body_wall_min: number }).body_wall_min;
    const oldKeyOld = (withOpsValues('work-limits.yaml', { body_wall_min: 60 }, { stateRoot: deps.stateRoot, registryPath: oldRegistry }) as { body_wall_min: number }).body_wall_min;
    const newKeyNew = (withOpsValues('example.yaml', { limit: 1 }, { stateRoot: deps.stateRoot, registryPath: registry }) as { limit: number }).limit;
    const newKeyOld = (withOpsValues('example.yaml', { limit: 1 }, { stateRoot: deps.stateRoot, registryPath: oldRegistry }) as { limit: number }).limit;
    assert.equal(oldKeyNew, 120);
    assert.equal(oldKeyOld, 120);
    assert.equal(newKeyNew, 3);
    assert.equal(newKeyOld, 1);
    ctx.recorder.event('ops-values.mixed-versions', { oldKeyNew, oldKeyOld, newKeyNew, newKeyOld });

    // Ratchet: new key and promoted deferred key in ops-values.yaml are rejected once pieces/ exists.
    writeFileSync(piece, 'keys: {}\n');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Simulation', '-c', 'user.email=simulation', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root });
    git('init', '-q'); git('add', 'graphs'); git('commit', '-qm', 'base');
    const baseText = readFileSync(registry, 'utf8');
    writeFileSync(registry, baseText.replace('keys:\n', `keys:\n  "${key}": { type: int }\n`));
    const messages: string[] = [];
    assert.equal(runOpsValuesGate({ cwd: root, base: 'HEAD', log: line => messages.push(line) }), 1);
    assert.ok(messages.some(line => line.includes('ops-values/example.yaml')));
    writeFileSync(registry, baseText.replace('deferred:\n', 'deferred:\n  "example.yaml#later": deferred\n'));
    git('commit', '-qam', 'deferred base');
    writeFileSync(registry, baseText.replace('keys:\n', `keys:\n  "example.yaml#later": { type: int }\n`));
    const promotedMsgs: string[] = [];
    assert.equal(runOpsValuesGate({ cwd: root, base: 'HEAD', log: line => promotedMsgs.push(line) }), 1);
    assert.ok(promotedMsgs.some(line => line.includes('ops-values/example.yaml')));

    const oldGit = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Simulation', '-c', 'user.email=simulation', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: older });
    oldGit('init', '-q'); oldGit('add', 'graphs'); oldGit('commit', '-qm', 'before pieces');
    writeFileSync(oldRegistry, readFileSync(oldRegistry, 'utf8').replace('keys:\n', `keys:\n  "${key}": { type: int }\n`));
    assert.equal(runOpsValuesGate({ cwd: older, base: 'HEAD', log: () => {} }), 0);
    ctx.recorder.event('ops-values.pieces', { key, effective: showRows(deps).rows.find(row => row.key === key)?.effective });
    resetOpsValuesMemo();
    return { ok: true };
  },
}];
