// Real landing node and rail ledger; only the clock and installation device are simulated.
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { runGitCommand } from '../../../git-fs/runner.js';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import { closeRequest, loadRailPolicy, openRequest, projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { world } from './rail-cuts-at-green.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-RETRY-WHILE-IT-INSTALLS',
  title: 'An urgent install is not retried while it is running',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'running');
    const w = world(root, 'green');
    const repo = join(root, 'repo.git');
    const git = (...args: string[]) => {
      const result = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
        { env: { ...process.env, GIT_AUTHOR_DATE: '2026-12-19T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-19T00:00:00Z' } });
      if (result.status) throw Error(result.stderr);
      return result.stdout.trim();
    };
    mkdirSync(join(repo, 'src/loops'), { recursive: true });
    writeFileSync(join(repo, 'src/loops/rail-sim.ts'), 'urgent fix');
    git('add', '.'); git('commit', '-qm', 'urgent rail fix'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const urgent = git('rev-parse', 'HEAD');
    recordGreen(root, urgent, new Date('2026-12-19T00:00:00Z'), undefined);
    mkdirSync(join(root, 'cos/council'), { recursive: true });
    writeFileSync(join(root, 'cos/council/minutes.jsonl'), JSON.stringify({ table: [{ id: 'rail', state: 'red', red: ['one', 'two', 'three'] }] }) + '\n');
    w.tick(61);
    const card = w.card().list({ status: 'open' })[0];
    if (!card) return simWorldFailure('expected one authorization card');
    w.card().decide(card.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read src/auth/access.ts');
    w.tick(62);
    const receipts = readFileSync(join(root, 'loops/rail-on-condition.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (!receipts.some(row => row.urgent && row.authorized && row.delivered))
      return simWorldFailure('fixture did not authorize an urgent commit');
    const before = w.sent();
    if (before !== 1) return simWorldFailure(`expected one authorized request, got ${before}`);
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
    writeFileSync(join(repo, 'src/loops/rail-sim.ts'), 'urgent fix and later change');
    git('add', '.'); git('commit', '-qm', 'descendant');
    const descendant = git('rev-parse', 'HEAD');
    const opened = openRequest(io, { kind: 'rail', door: 'rail run', actor: { actor: 'graph:rail', basis: 'sim' }, target: descendant });
    if (!opened.ok) return simWorldFailure(`install refused: ${opened.reason}`);
    w.tick(100);
    const after = w.sent();
    ctx.recorder.event('running-install', { before, after, target: urgent });
    if (after !== 1) return simWorldFailure(`active install wrote a retry: ${after} rail requests`);
    if (!closeRequest(io, { id: opened.id, kind: 'rail', door: 'rail run', actor: 'graph:rail' }, { rc: 1, target: urgent }))
      return simWorldFailure('failed install could not be recorded');
    w.tick(101); w.tick(102);
    if (w.sent() !== 2) return simWorldFailure(`failed install should write exactly one retry: ${w.sent()} requests`);
    // A retry already queued before the installation completed goes through the real trigger registry.
    const qroot = join(ctx.universeRoot, 'queued');
    const q = world(qroot, 'green');
    const qio = { stateRoot: qroot, policy: loadRailPolicy().policy!, host: 'controller' };
    const installed = openRequest(qio, { kind: 'rail', door: 'rail run', actor: { actor: 'graph:rail', basis: 'sim' }, target: q.end });
    if (!installed.ok || !closeRequest(qio, { id: installed.id, kind: 'rail', door: 'rail run', actor: 'graph:rail' }, { rc: 0, target: q.end }))
      return simWorldFailure('could not record installed rail');
    const db = openTriggerRegistry(qroot);
    try {
      const clock = new Date('2026-12-19T02:00:00Z');
      registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', resolve('.')), { now: clock });
      db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at, next_retry_at, event_input)
        VALUES ('rail', ?, 'live', 'retry-wait', 1, ?, ?, ?)`).run('2026-12-19T01:59:00.000Z', clock.toISOString(), clock.toISOString(),
          JSON.stringify({ why: `leverage retry ${q.first}`, recovery_key: `leverage retry ${q.first}` }));
      let starts = 0;
      const deps = { now: () => clock, vars: { stateRoot: qroot, seatState: join(qroot, 'seat') },
        probes: { ...defaultConditionProbes(), now: () => clock, facts: () => ({ 'rail.installedSha': q.end }) },
        runGraph: async (_decl: unknown, _input: unknown, runId: string) => { starts++; return { status: 'done' as const, runId }; },
        postCard: async () => 'card', scheduleAction: async () => {} };
      await tickTriggers(db, deps, { only: 'rail' });
      await tickTriggers(db, deps, { only: 'rail' });
      const row = db.query("SELECT status, error FROM graph_trigger_fires WHERE graph_id = 'rail' AND window = ?").get('2026-12-19T01:59:00.000Z') as { status: string; error: string };
      const rails = projectRail(readRailRows(qroot)).entries.filter(e => e.kind === 'rail');
      if (starts !== 0 || row.status !== 'stale-skipped' || !row.error?.startsWith('already installed:') || rails.length !== 1 || rails[0]?.outcome !== 'ok')
        return simWorldFailure(`installed retry was not closed: starts=${starts}, status=${row.status}, reason=${row.error}, rails=${rails.length}`);
    } finally { db.close(); }
    return { ok: true };
  },
}];
