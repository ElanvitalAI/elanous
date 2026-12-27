import assert from 'node:assert/strict';
import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { registerOpsValueCommands } from '../../../cli/ops-value-cli.js';
import { parseHandPoolScalePolicy } from '../../../kit/hand-pool-scale/index.js';
import { policiesDir, resetOpsValuesMemo, withOpsValues } from '../../../kit/ops-values/live.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { sceneClient } from './GOAL-MONEY-LEDGER-NEXUS-CRUD-PROOF.js';
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { opsLedgerPath, OpsValueStore } from '../../../kit/ops-values/store.js';
import { setOpsValue, unsetOpsValue } from '../../../kit/ops-values/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const KEY = 'burst-actuators.yaml#hand_pool.max_hands';
export async function exerciseLegacy(root: string): Promise<void> {
  const path = opsLedgerPath(root);
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.run(`CREATE TABLE ops_values (key TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL, written_by TEXT NOT NULL, why TEXT NOT NULL, until TEXT, set_at TEXT NOT NULL)`);
  db.run(`CREATE TABLE ops_value_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('set', 'unset', 'rejected')), value TEXT, prev TEXT, written_by TEXT NOT NULL, why TEXT NOT NULL, until TEXT, error TEXT, at TEXT NOT NULL)`);
  db.query('INSERT INTO ops_value_events (key,type,value,written_by,why,at) VALUES (?, ?, ?, ?, ?, ?)').run(KEY, 'set', '25', 'OP', 'legacy', '2026-01-01T00:00:00.000Z');
  db.close();
  const deps = { stateRoot: root, now: new Date('2026-12-18T12:00:00Z') };
  assert.equal((await setOpsValue({ key: KEY, value: 40, by: 'OP', why: 'upgrade' }, deps)).ok, true);
  assert.equal((await unsetOpsValue(KEY, 'OP', 'restore', deps)).ok, true);
  const store = OpsValueStore.open(root)!;
  assert.deepEqual(store.history(KEY).map(r => [r.type, r.value, r.why]), [['unset', null, 'restore'], ['set', 40, 'upgrade'], ['set', 25, 'legacy']]);
  store.close();
  const check = new Database(path, { readonly: true });
  try { assert.equal((check.query('PRAGMA table_info(ops_value_events)').all() as {name:string}[]).some(c => c.name === 'signed'), true, 'legacy signed column'); }
  finally { check.close(); }
}
// Drive the shipped CLI and Nexus API with an in-process synthetic transport; the ledger stays in the universe.
async function exerciseCliTransitions(root: string, throwAfterExpiry = false): Promise<void> {
  const previous = process.env.ELANOUS_STATE_DIR;
  const config = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  const exit = process.exitCode;
  const log = console.log;
  process.env.ELANOUS_STATE_DIR = root;
  setElanousConfigDir(root);
  try {
    const path = opsLedgerPath(root);
    mkdirSync(dirname(path), { recursive: true });
    const db = new Database(path, { create: true });
    try {
      db.run(`CREATE TABLE ops_values (key TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL, written_by TEXT NOT NULL, why TEXT NOT NULL, until TEXT, set_at TEXT NOT NULL)`);
      db.run(`CREATE TABLE ops_value_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('set', 'unset', 'rejected')), value TEXT, prev TEXT, written_by TEXT NOT NULL, why TEXT NOT NULL, until TEXT, error TEXT, at TEXT NOT NULL)`);
      db.query('INSERT INTO ops_value_events (key,type,value,written_by,why,at) VALUES (?, ?, ?, ?, ?, ?)').run(KEY, 'set', '25', 'OP', 'legacy', '2026-01-01T00:00:00.000Z');
    } finally { db.close(); }
    const client = sceneClient();
    const cli = async (args: string[], expected = 0): Promise<any> => {
      const lines: string[] = [];
      console.log = (...parts: unknown[]) => { lines.push(parts.join(' ')); };
      process.exitCode = 0;
      try {
        const program = new Command();
        registerOpsValueCommands(program, () => client);
        await program.parseAsync(['ops-value', ...args, '--json'], { from: 'user' });
        assert.equal(process.exitCode, expected, args.join(' '));
        assert.equal(lines.length, 1, args.join(' '));
        return JSON.parse(lines[0]!);
      } finally { console.log = log; }
    };
    const write = (op: string, key: string, value: string[], why: string, expected = 0) =>
      cli([op, key, ...value, '--by', 'OP', '--why', why], expected);
    const doc = parse(readFileSync(join(policiesDir(), 'burst-actuators.yaml'), 'utf8'));
    const check = (at: number, min: number, max: number) => {
      const policy = parseHandPoolScalePolicy(withOpsValues('burst-actuators.yaml', doc, { stateRoot: root, now: at, readonly: true }));
      assert.deepEqual([policy.minHands, policy.maxHands], [min, max]);
      if (throwAfterExpiry && at === expiryCheckAt) throw new Error('synthetic expiry check failure');
    };
    const now = Date.now();
    const expiryCheckAt = now + 1800001;
    const min = 'burst-actuators.yaml#hand_pool.min_hands';
    const defaultPolicy = parseHandPoolScalePolicy(doc);
    assert.equal((await write('set', KEY, ['40'], 'upgrade')).ok, true);
    const migrated = new Database(path, { readonly: true });
    try { assert.equal((migrated.query('PRAGMA table_info(ops_value_events)').all() as { name: string }[]).some(c => c.name === 'signed'), true, 'CLI legacy signed migration'); }
    finally { migrated.close(); }
    check(now, defaultPolicy.minHands, 40);
    assert.equal((await write('unset', KEY, [], 'restore')).ok, true);
    check(now, defaultPolicy.minHands, defaultPolicy.maxHands);
    const history = await cli(['history', KEY]);
    assert.deepEqual(history.map((r: { type: string; value: unknown; why: string }) => [r.type, r.value, r.why]), [['unset', null, 'restore'], ['set', 40, 'upgrade'], ['set', 25, 'legacy']]);
    assert.equal((await write('set', KEY, ['60', '--until', new Date(now + 3600000).toISOString()], 'temporary max')).ok, true);
    check(now, defaultPolicy.minHands, 60);
    assert.equal((await write('set', min, ['45'], 'too long', 3)).ok, false);
    check(now + 3600001, defaultPolicy.minHands, defaultPolicy.maxHands);
    assert.equal((await write('set', min, ['45', '--until', new Date(now + 1800000).toISOString()], 'temporary min')).ok, true);
    check(now, 45, 60);
    assert.equal((await write('unset', KEY, [], 'invalid transition', 3)).ok, false);
    check(now + 1800001, defaultPolicy.minHands, 60);
    check(now + 3600001, defaultPolicy.minHands, defaultPolicy.maxHands);
  } finally {
    console.log = log;
    process.exitCode = exit ?? 0;
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    if (config === undefined) resetElanousConfigDir(); else setElanousConfigDir(config, source);
    resetOpsValuesMemo();
  }
}

const reentryMode = Symbol('expiry-failure-reentry');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-OPS-VALUES-LEDGER-DOORS',
  title: 'Legacy ledger migration and expiry transitions',
  async run(ctx) {
    try {
      const mode = (ctx as typeof ctx & { [reentryMode]?: 'throw' | 'recover' })[reentryMode];
      await exerciseCliTransitions(join(ctx.universeRoot, 'cli-normal'));
      if (!mode) {
        // Bun normalizes an unset exit code to 0 when restored; both mean successful exit.
        const prior = { state: process.env.ELANOUS_STATE_DIR, config: getElanousConfigDirOverride(), source: getElanousConfigDirOverrideSource(), exit: process.exitCode ?? 0, log: console.log, cwd: process.cwd() };
        const failed = await simWorldScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'scene-throws'), [reentryMode]: 'throw' } as typeof ctx);
        assert.equal(failed.ok, false, 'expiry failure must make the scene fail');
        if (failed.ok) throw new Error('expiry failure was accepted');
        assert.match(failed.diff, /synthetic expiry check failure/);
        assert.equal(process.env.ELANOUS_STATE_DIR, prior.state, 'scene restores state dir after expiry failure');
        assert.equal(getElanousConfigDirOverride(), prior.config, 'scene restores config dir after expiry failure');
        assert.equal(getElanousConfigDirOverrideSource(), prior.source, 'scene restores config source after expiry failure');
        assert.equal(process.exitCode ?? 0, prior.exit, 'scene restores exit code after expiry failure');
        assert.equal(console.log, prior.log, 'scene restores console after expiry failure');
        assert.equal(process.cwd(), prior.cwd, 'scene restores working directory after expiry failure');
        const recovered = await simWorldScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'scene-recovered'), [reentryMode]: 'recover' } as typeof ctx);
        assert.deepEqual(recovered, { ok: true }, 'whole scene succeeds after expiry failure');
        assert.deepEqual({ state: process.env.ELANOUS_STATE_DIR, config: getElanousConfigDirOverride(), source: getElanousConfigDirOverrideSource(), exit: process.exitCode ?? 0, log: console.log, cwd: process.cwd() }, prior, 'scene restores process state after recovery');
      }
      if (mode === 'throw') await exerciseCliTransitions(join(ctx.universeRoot, 'injected-expiry'), true);
      await assert.rejects(exerciseCliTransitions(join(ctx.universeRoot, 'cli-throws'), true), /synthetic expiry check failure/);
      await exerciseCliTransitions(join(ctx.universeRoot, 'cli-recovered'));
      await exerciseLegacy(join(ctx.universeRoot, 'legacy'));
      const deps = { stateRoot: join(ctx.universeRoot, 'transitions'), now: new Date('2026-12-18T12:00:00Z') };
      const min = 'burst-actuators.yaml#hand_pool.min_hands';
      assert.equal((await setOpsValue({ key: KEY, value: 60, by: 'OP', why: 'temporary', untilMs: deps.now.getTime() + 3600000 }, deps)).ok, true);
      const refusal = await setOpsValue({ key: min, value: 45, by: 'OP', why: 'too long' }, deps);
      assert.equal(refusal.ok, false);
      assert.match(refusal.error!, /after the expiry/);
      assert.equal((await setOpsValue({ key: min, value: 45, by: 'OP', why: 'temporary', untilMs: deps.now.getTime() + 1800000 }, deps)).ok, true);
      assert.equal((await unsetOpsValue(KEY, 'OP', 'invalid transition', deps)).ok, false);
      ctx.recorder.event('ops-values.legacy-and-transitions', { checked: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(`legacy and transitions: ${String(error)}`); }
  },
}];
