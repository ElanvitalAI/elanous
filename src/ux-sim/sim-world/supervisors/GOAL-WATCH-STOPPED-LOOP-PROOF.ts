// WATCH-STOPPED-LOOP — 12-22 the PR triage loop was stopped at 15:55 for a repair. The watch asks it to run once an hour; the registry
// refuses a stopped loop, and from 16:58 every watch failed as «WATCH delivery pending» though nothing had to be delivered.
// Real: catchTick and the trigger registry. Replaced: git, hosts and the message door.
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { listTriggers, openTriggerRegistry, registerTrigger, requestFire, retireTrigger } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const SCENES = ['stopped', 'live', 'already-asked', 'unknown-loop', 'mail-door-down'] as const;
export type Scene = typeof SCENES[number];
const NOW = Date.parse('2026-12-22T08:22:21.000Z'), HEAD = 'a'.repeat(40);

export function redOf(scene: Scene): string | null {
  const root = mkdtempSync(join(tmpdir(), 'watch-stopped-'));
  try {
    const at = new Date(NOW), decl = readTriggerDecl('graphs/triggers/pr-triage.yaml', process.cwd()), loop = decl.graphId;
    for (const path of ['elan/organs/op/landing-audit.jsonl', 'elan/organs/op/ceo-ticks.jsonl', 'elan/organs/pipeline-council/ticks.jsonl', 'elan/organs/capacity-council/ticks.jsonl',
      'stage-meter/last-tick.json', 'loop-agents/steward-mail/last-tick.json', 'loop-agents/heal/last-tick.json']) {
      writeJsonAtomic(join(root, path), { at: at.toISOString() }); utimesSync(join(root, path), at, at);
    }
    writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: at.toISOString(), head: HEAD, status: 'green' });
    const registry = <T>(fn: (db: ReturnType<typeof openTriggerRegistry>) => T): T => { const db = openTriggerRegistry(root); try { return fn(db); } finally { db.close(); } };
    registry(db => {
      if (scene !== 'unknown-loop') registerTrigger(db, decl, { now: new Date(NOW - 60_000) });
      if (scene === 'stopped' || scene === 'mail-door-down') retireTrigger(db, loop, at);
      if (scene === 'already-asked') requestFire(db, loop, at, 'condition');
    });
    const r = catchTick(root, NOW, { decisions: scene === 'mail-door-down' ? [{ id: 'D-1', category: 'money' }] : [], hosts: () => ['left', 'right'], // 40 PRs nobody has classified: over the limit, so the watch wants the triage loop
      snapshot: { at: NOW, count: 40, prs: Array.from({ length: 40 }, (_, i) => ({ number: i + 1, headRefOid: HEAD, updatedAt: at.toISOString() })) },
      git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? HEAD : '25' }),
      door: () => ({ rc: scene === 'mail-door-down' ? 1 : 0, out: '' }) });
    const fires = registry(db => db.query('SELECT COUNT(*) AS n FROM graph_trigger_fires WHERE graph_id = ?').get(loop) as { n: number }).n;
    const stage = registry(db => listTriggers(db).find(t => t.graphId === loop)?.stage ?? null);
    const said = r.result.missing.includes(`${loop} (stopped)`);
    const ok: Record<Scene, boolean> = {
      stopped: r.outcome === 'ok' && r.result.pending === 0 && said && stage === 'retired' && fires === 0 && r.result.active.includes('PR inventory below target:open-prs'),
      live: r.outcome === 'ok' && !said && fires === 1,
      'already-asked': r.outcome === 'ok' && !said && fires === 1,
      'unknown-loop': r.outcome === 'fail' && r.result.pending === 1 && !said,
      // the letter stays in the outbox and is counted; the watch itself did its work
      'mail-door-down': r.outcome === 'ok' && r.result.numbers.undelivered === 1 && r.result.pending === 1 && /not delivered|pending/u.test(r.reason ?? ''),
    };
    return ok[scene] ? null : JSON.stringify({ outcome: r.outcome, reason: r.reason, missing: r.result.missing, active: r.result.active, pending: r.result.pending, fires, stage });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = SCENES.map(scene => ({
  id: `GOAL-WATCH-STOPPED-LOOP-PROOF${scene === 'stopped' ? '' : `-${scene.toUpperCase()}`}`,
  title: `The watch and a loop it wants to run: ${scene}`,
  async run() { const red = redOf(scene); return red ? simWorldFailure(red) : { ok: true }; },
}));
