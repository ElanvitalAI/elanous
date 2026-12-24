import { mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { readTickRecord } from '../../../kit/tick-clock/progress.js';
import { openTriggerRegistry, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-DESK-MAILBOX-KILL-RETRY',
  title: 'Gate desk survives a post-mailbox kill and the next v3 trigger exits cleanly',
  async run(ctx) {
    const root = join(ctx.universeRoot, ctx.engine);
    const repo = resolve(import.meta.dir, '../../../..');
    const seatState = join(root, 'seat');
    const desk = join(root, 'gate-desk');
    mkdirSync(desk, { recursive: true });
    const paths = [join(desk, 'last-scale.json'), join(root, 'loop-agents/gate-desk/last-tick.json')];
    const reports = () => paths.map(path => {
      try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
    });
    const tick = () => Bun.spawn([process.execPath, '-e', `
      import { runCoordinatorTickCli } from ${JSON.stringify(join(repo, 'src/loop-agent/tick-cli.ts'))};
      await runCoordinatorTickCli({ id: 'gate-desk', json: true }, {
        stateRoot: process.env.ELANOUS_STATE_DIR, replacedTab: () => null, inboxPass: async () => null,
        flushSpeakers: async () => {}, mail: () => {}, staleSec: () => undefined,
      });`], {
      env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'test', ELANOUS_SEAT_STATE: seatState }, stdout: 'ignore', stderr: 'pipe',
    });
    // Hold the first capacity read after the real mailbox ack. Inject the watchdog signal immediately at that boundary.
    const ledger = join(desk, 'capacity.jsonl');
    const cap = parse(readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8'))['gate-desk-agent-tick'].main_thread.sub_timeout_ms;
    if (cap !== 120000 || Bun.spawnSync(['mkfifo', ledger]).exitCode !== 0) return simWorldFailure('timeout fixture', String(cap));
    const mail = openMsgStore(defaultMsgStorePath(root));
    const message = mail.post({ from: 'TC', to: 'GATE-DESK', kind: 'info', body: 'Queue update' });
    const child = tick();
    try {
      const until = Date.now() + 30000;
      const stalled = () => {
        const progress = readTickRecord<{ pid: number; phase: string }>(join(desk, 'tick-progress.json'));
        return progress?.pid === child.pid && progress.phase === 'jobs' && mail.messageStatus('GATE-DESK', message.id) === 'acked';
      };
      while (!stalled() && Date.now() < until && child.exitCode === null) await Bun.sleep(25);
      if (!stalled() || child.exitCode !== null) return simWorldFailure('mailbox did not reach the stalled ledger', String(child.exitCode));
    } finally {
      child.kill('SIGKILL');
      await child.exited;
      mail.close();
      unlinkSync(ledger);
    }
    const interrupted = reports();
    ctx.recorder.event('desk.interrupted', { cap, signal: child.signalCode, errors: interrupted.map(r => r?.error) });
    if (child.signalCode !== 'SIGKILL' || interrupted.some(r => !Date.parse(r?.at) || r?.error !== 'Gate desk tick incomplete')) {
      return simWorldFailure('missing interrupted desk reports', JSON.stringify(interrupted));
    }

    const db = openTriggerRegistry(root);
    const now = new Date(Math.floor(Date.now() / 60000) * 60000);
    try {
      const file = 'graphs/triggers/gate-desk-agent.yaml';
      const graphId = parse(readFileSync(join(repo, file), 'utf8')).graph_id;
      registerTrigger(db, { graphId, file, owner: 'OP',
        cron: '* * * * *', timeZone: 'UTC', goal: { kind: 'file-mtime', path: '{stateRoot}/loop-agents/gate-desk/last-tick.json' },
        goalDeadlineMin: 5, maxAttempts: 2, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30 }, { now: new Date(now.getTime() - 60000) });
      let rc = -1;
      await tickTriggers(db, { now: () => now, vars: { stateRoot: root, seatState }, postCard: async () => 'card', scheduleAction: async () => {},
        runGraph: async (_, __, runId) => {
          const retry = tick();
          const error = await new Response(retry.stderr).text();
          rc = await retry.exited;
          return rc === 0 ? { status: 'done', runId } : { status: 'failed', runId, error };
        } });
      const fires = db.query<{ status: string; error: string | null }, []>("SELECT status, error FROM graph_trigger_fires WHERE graph_id = 'gate-desk-agent'").all();
      const [scale, report] = reports();
      const result = { rc, fires, level: report?.level, actedErrors: fires.filter(f => f.error?.includes('r.acted')).length };
      ctx.recorder.event('desk.retry', result);
      if (rc !== 0 || fires.length !== 1 || fires[0]?.status !== 'done' || result.actedErrors !== 0
        || report?.level !== 'live' || report.error || scale?.error || !scale?.lanes?.some((l: { lane: string }) => l.lane === 'pregate') || !report.lanes?.some((l: { lane: string }) => l.lane === 'pregate')) {
        return simWorldFailure('gate-desk retry failed', JSON.stringify({ ...result, scaleError: scale?.error, reportError: report?.error, scaleLanes: scale?.lanes?.map((l: { lane: string }) => l.lane), reportLanes: report?.lanes?.map((l: { lane: string }) => l.lane) }));
      }
      return { ok: true };
    } finally { db.close(); }
  },
}];
