// WATCH-MAIL-FAILURE-IS-NOT-A-DEAD-WATCH (#52043):
// Replay of 12-23 11:33: when the watch looked and healed but could not deliver its letter,
// the tick still finishes ('ok') and counts undelivered + mute_min in ticks.jsonl.
// It fails only once nobody has heard anything from it for mute_min (60 min in director-catch.yaml).
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000;
const HEAD = 'a'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WATCH-MAIL-FAILURE-IS-NOT-A-DEAD-WATCH',
  title: 'A watch that looked and healed finishes its tick even when mail delivery fails, counting undelivered until mute_min',
  async run({ universeRoot, recorder }) {
    const start = Date.UTC(2026, 11, 23, 2, 33); // 12-23 11:33 KST
    const iso = (m: number) => new Date(start + m * MIN).toISOString();
    const root = join(universeRoot, 'watch');
    mkdirSync(join(root, 'land-graph/train'), { recursive: true });
    writeFileSync(join(root, 'land-graph/train/hq-lane.queue'), '');
    const db = openTriggerRegistry(root);
    try { registerTrigger(db, readTriggerDecl('graphs/triggers/pr-triage.yaml', process.cwd()), { now: new Date(start - MIN) }); }
    finally { db.close(); }

    const touchFreshOrgans = (m: number) => {
      const at = new Date(start + m * MIN);
      for (const path of [
        'elan/organs/op/landing-audit.jsonl',
        'elan/organs/op/ceo-ticks.jsonl',
        'elan/organs/pipeline-council/ticks.jsonl',
        'elan/organs/capacity-council/ticks.jsonl',
        'stage-meter/last-tick.json',
        'loop-agents/steward-mail/last-tick.json',
        'loop-agents/heal/last-tick.json',
      ]) {
        writeJsonAtomic(join(root, path), { at: at.toISOString() });
        utimesSync(join(root, path), at, at);
      }
      writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: at.toISOString(), head: HEAD, status: 'green' });
    };

    // Synthetic 12-23 incident: a healable batch requeue in train.jsonl plus an urgent cost decision,
    // while both notify and mail fallback fail.
    appendJsonl(join(root, 'land-graph/train.jsonl'), {
      at: iso(0),
      event: 'train.serve-done',
      cars: [11, 12, 13, 14],
      requeued: [11, 12, 13, 14],
    });

    let mailDown = true;
    const woken: string[] = [];
    const tick = (m: number) => {
      touchFreshOrgans(m);
      return catchTick(root, start + m * MIN, {
        snapshot: { at: start + m * MIN, count: 4 },
        decisions: [{ id: 'D-COST-1', category: 'money' }],
        hosts: () => ['host-a', 'host-b'],
        git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? HEAD : '25' }),
        surgery: {
          wake: (graph: string) => { woken.push(graph); return true as const; },
          value: () => 'not asked',
          repair: (cell: { id: string }) => cell.id,
        },
        door: () => ({ rc: mailDown ? 1 : 0, out: mailDown ? 'refused' : '' }),
      });
    };

    // t = 0m: watch observes, heals (wakes train-manager-agent), and mail fails -> tick is STILL 'ok'
    const t0 = tick(0);
    recorder.event('tick-0m', { outcome: t0.outcome, numbers: t0.result.numbers, undelivered: t0.result.undelivered, woken });
    if (t0.outcome !== 'ok' || t0.result.numbers.undelivered !== 1 || t0.result.numbers.mute_min !== 0 || !t0.result.undelivered) {
      return simWorldFailure(`Expected ok with undelivered=1, mute_min=0 at t=0m, got ${JSON.stringify(t0)}`);
    }
    if (!woken.includes('train-manager-agent')) {
      return simWorldFailure(`Expected watch to heal (wake train-manager-agent) even when mail failed, woken=${JSON.stringify(woken)}`);
    }

    // t = 30m (< mute_min 60): digest is also due now, mail still down -> still 'ok', mute_min=30, undelivered=2
    const t30 = tick(30);
    recorder.event('tick-30m', { outcome: t30.outcome, numbers: t30.result.numbers, undelivered: t30.result.undelivered });
    if (t30.outcome !== 'ok' || t30.result.numbers.undelivered !== 2 || t30.result.numbers.mute_min !== 30) {
      return simWorldFailure(`Expected ok with undelivered=2, mute_min=30 at t=30m, got ${JSON.stringify(t30)}`);
    }

    // t = 60m (>= mute_min 60): silent for an hour -> now 'fail'
    const t60 = tick(60);
    recorder.event('tick-60m', { outcome: t60.outcome, reason: t60.reason, numbers: t60.result.numbers });
    if (t60.outcome !== 'fail' || t60.result.numbers.mute_min !== 60 || !/60 min/.test(t60.reason ?? '')) {
      return simWorldFailure(`Expected fail at mute_min=60, got ${JSON.stringify(t60)}`);
    }

    // t = 63m: mail recovers -> 'ok', undelivered=0, mute_min=0
    mailDown = false;
    const t63 = tick(63);
    recorder.event('tick-63m-recovered', { outcome: t63.outcome, numbers: t63.result.numbers });
    if (t63.outcome !== 'ok' || t63.result.numbers.undelivered !== 0 || t63.result.numbers.mute_min !== 0 || t63.result.undelivered !== undefined) {
      return simWorldFailure(`Expected ok with undelivered=0, mute_min=0 after recovery, got ${JSON.stringify(t63)}`);
    }

    // Verify ticks.jsonl recorded undelivered & mute_min separately across the run
    const ticks = readFileSync(join(root, 'loop-agents/fed-auditor/catch/ticks.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    const summary = ticks.map(t => ({ u: t.numbers.undelivered, m: t.numbers.mute_min }));
    recorder.event('ticks-jsonl', { summary });
    if (JSON.stringify(summary) !== JSON.stringify([{ u: 1, m: 0 }, { u: 2, m: 30 }, { u: 2, m: 60 }, { u: 0, m: 0 }])) {
      return simWorldFailure(`ticks.jsonl mismatch: ${JSON.stringify(summary)}`);
    }

    const heal = readJson<{ episodes: Record<string, { line: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
    if (!Object.values(heal?.episodes ?? {}).some(e => e.line === 'Batch requeue')) {
      return simWorldFailure('Expected Batch requeue episode to be recorded in heal.json');
    }

    return { ok: true };
  },
}];
