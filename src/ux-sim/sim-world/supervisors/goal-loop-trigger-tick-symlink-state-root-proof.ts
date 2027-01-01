import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { lstatSync } from 'node:fs';
import { appendLoopLog, ensureLoopLogsDir, LoopLogTargetError } from '../../../loops/loop-log.js';
import { join } from 'node:path';
import { Command } from 'commander';
import { getElanousConfigDirOverride } from '../../../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';
import { listFires, openTriggerRegistry, registerTrigger, requestFire, setTriggerStage, type TriggerDecl } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const now = new Date('2026-12-25T12:00:30.000Z');
const decl = (graphId: string): TriggerDecl => ({ graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM-OWNER', cron: '* * * * *', timeZone: 'UTC', goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 5, maxAttempts: 3, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 30 });

// Regression proof only: main's #57592 already resolves an owned symlinked state root.
// Changes: tests only — the product repair landed on main in #57592; this scene strengthens its regression proof.
// A fresh process is needed: Bun caches the OS home at startup. It gets no state-root stamp or config override.
async function runDefaultTick(): Promise<void> {
  if (process.argv[2] === 'explicit') return runExplicitTick(process.argv[3]!);
  const alias = join(process.env.HOME!, '.elanous');
  assert.equal(process.env.ELANOUS_STATE_DIR, undefined);
  assert.equal(getElanousConfigDirOverride(), undefined);
  assert.equal(effectiveInstanceRoot(), alias);
  // Tick's roots() normalizes its input before appendLoopLog; exercise the log
  // validator itself with the alias so its lstat/realpath branch is observable.
  let resolvedLogs: string;
  try { resolvedLogs = ensureLoopLogsDir(alias); }
  catch (e) { assert.fail(`expected owned in-home alias accepted; observed ${String(e)}`); }
  assert.equal(resolvedLogs, join(realpathSync(alias), 'loop-logs'), 'owned alias must resolve to the real log directory');
  appendLoopLog('symlink-proof', 'first\n', alias);
  appendLoopLog('symlink-proof', 'second\n', alias);
  assert.equal(readFileSync(join(resolvedLogs, 'elanous-loop-symlink-proof.log'), 'utf8'), 'first\nsecond\n', 'repeated appends through the alias must preserve both records');
  const outside = join(process.env.HOME!, 'outside-alias');
  assert.throws(() => ensureLoopLogsDir(outside), (e: unknown) => e instanceof LoopLogTargetError && /outside the current user's home/.test(e.message), 'outside-home alias must be refused');
  const dangling = join(process.env.HOME!, 'dangling-alias');
  symlinkSync(join(process.env.HOME!, 'missing-state'), dangling);
  assert.throws(() => ensureLoopLogsDir(dangling), (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT', 'a missing link target must not be accepted');
  const uid = lstatSync(alias).uid;
  const originalGeteuid = process.geteuid;
  try {
    // Model a different caller identity, without requiring privileged chown in the simulator.
    process.geteuid = () => uid + 1;
    assert.throws(() => ensureLoopLogsDir(alias), (e: unknown) => e instanceof LoopLogTargetError && e.message.includes(`${alias} is owned by uid ${uid}`), 'foreign-owned alias must be refused before resolving its target');
  } finally { process.geteuid = originalGeteuid; }
  const runs: string[] = [];
  const cli = new Command().exitOverride();
  registerTriggerCommands(cli.command('loop'), { now: () => now, launcher: null, hqGate: null, isolate: null, outcomes: {}, runGraph: async (d, _input, runId) => { runs.push(d.graphId); return { status: 'done', runId }; }, postCard: async () => 'card' });
  await cli.parseAsync(['loop', 'trigger', 'tick', '--only', 'selected'], { from: 'user' });
  assert.notEqual(process.exitCode, 1);
  assert.deepEqual(runs, ['selected']);
}

async function runExplicitTick(root: string): Promise<void> {
  const runs: string[] = [];
  const cli = new Command().exitOverride();
  registerTriggerCommands(cli.command('loop'), { now: () => now, launcher: null, hqGate: null, isolate: null, outcomes: {}, runGraph: async (d, _input, runId) => { runs.push(d.graphId); return { status: 'done', runId }; }, postCard: async () => 'card' });
  await cli.parseAsync(['loop', 'trigger', 'tick', '--only', 'explicit', '--state-root', root], { from: 'user' });
  assert.notEqual(process.exitCode, 1);
  assert.deepEqual(runs, ['explicit']);
}

if (import.meta.main) await runDefaultTick();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LOOP-TRIGGER-TICK-SYMLINK-STATE-ROOT-PROOF',
  title: 'An owned state root alias fires the selected due trigger',
  async run(ctx) {
    try {
      const home = join(ctx.universeRoot, 'home'), root = join(home, '.elanous-hqstate'), alias = join(home, '.elanous');
      mkdirSync(root, { recursive: true, mode: 0o700 });
      symlinkSync(root, alias);
      const outsideRoot = join(ctx.universeRoot, 'outside-home');
      mkdirSync(outsideRoot, { recursive: true, mode: 0o700 });
      symlinkSync(outsideRoot, join(home, 'outside-alias'));
      assert.equal(realpathSync(alias), realpathSync(root));
      const db = openTriggerRegistry(alias);
      try {
        for (const id of ['selected', 'other']) { registerTrigger(db, decl(id), { now }); setTriggerStage(db, id, 'live', now); assert.ok(requestFire(db, id, now)); }
      } finally { db.close(); }
      const before = openTriggerRegistry(alias);
      try {
        const selected = listFires(before, 'selected');
        assert.equal(selected.length, 1, 'expected one selected window before the tick');
        assert.equal(selected[0]?.status, 'retry-wait', 'expected selected window awaiting retry');
        assert.ok(selected[0]?.nextRetryAt && Date.parse(selected[0].nextRetryAt) <= now.getTime(), `expected selected retry due by ${now.toISOString()}, observed ${selected[0]?.nextRetryAt}`);
      } finally { before.close(); }
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
      delete env.ELANOUS_STATE_DIR;
      delete env.ELANOUS_CONFIG_DIR;
      delete env.ELANOUS_TEST_USER_HOME;
      delete env.ELANOUS_TEST_USER_HOME_PID;
      const child = Bun.spawn([process.execPath, import.meta.path], { env, stdout: 'pipe', stderr: 'pipe' });
      const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      assert.equal(code, 0, `default tick failed: ${stderr}\n${stdout}`);
      const lines = readFileSync(join(root, 'loop-logs', 'elanous-loop-graph-trigger-tick.log'), 'utf8').trim().split('\n');
      const report = JSON.parse(lines[lines.length - 1]!);
      assert.equal(report.at, '2026-12-25T12:00:30.000Z');
      assert.ok(Array.isArray(report.events) && report.events.length >= 1, 'selected due trigger must emit an event');
      assert.deepEqual(report.events.filter((event: { event: string }) => event.event === 'fired').map((event: { graphId: string }) => event.graphId), ['selected'], 'only the selected trigger must be recorded as fired');
      const after = openTriggerRegistry(alias);
      try { assert.equal(listFires(after, 'other')[0]?.status, 'retry-wait'); } finally { after.close(); }
      const explicitRoot = join(home, 'explicit-state');
      mkdirSync(explicitRoot, { recursive: true, mode: 0o700 });
      const explicitDb = openTriggerRegistry(explicitRoot);
      try {
        registerTrigger(explicitDb, decl('explicit'), { now });
        setTriggerStage(explicitDb, 'explicit', 'live', now);
        assert.ok(requestFire(explicitDb, 'explicit', now));
        assert.equal(listFires(explicitDb, 'explicit')[0]?.status, 'retry-wait', 'explicit input must be a due retry-wait row');
        const explicitBefore = listFires(explicitDb, 'explicit');
        assert.equal(explicitBefore.length, 1, 'expected one explicit retry window');
        assert.ok(explicitBefore[0]?.nextRetryAt && Date.parse(explicitBefore[0].nextRetryAt) <= now.getTime(), `expected explicit retry due by ${now.toISOString()}, observed ${explicitBefore[0]?.nextRetryAt}`);
      } finally { explicitDb.close(); }
      const explicitChild = Bun.spawn([process.execPath, import.meta.path, 'explicit', explicitRoot], { env, stdout: 'pipe', stderr: 'pipe' });
      const [explicitCode, explicitOut, explicitErr] = await Promise.all([explicitChild.exited, new Response(explicitChild.stdout).text(), new Response(explicitChild.stderr).text()]);
      assert.equal(explicitCode, 0, `explicit tick failed: ${explicitErr}\n${explicitOut}`);
      const explicitLines = readFileSync(join(explicitRoot, 'loop-logs', 'elanous-loop-graph-trigger-tick.log'), 'utf8').trim().split('\n');
      const explicitReport = JSON.parse(explicitLines[explicitLines.length - 1]!);
      assert.ok(Array.isArray(explicitReport.events) && explicitReport.events.length >= 1, 'explicit due retry-wait must emit an event');
      assert.deepEqual(explicitReport.events.filter((event: { event: string }) => event.event === 'fired').map((event: { graphId: string }) => event.graphId), ['explicit']);
      ctx.recorder.event('tick', { events: report.events.length, selected: 'selected', unselected: 'retry-wait' });
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
  },
}];
