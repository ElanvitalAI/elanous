import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { landRepairLaneLever, liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { loadAuditPolicy } from '../../../kit/landing-audit/index.js';
import { readAudits, runAudit } from '../../../kit/landing-audit/live.js';
import { noteRepairWake, readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-WAVE-673',
  title: 'landRepairPlan tracks train heads/landed, consecutiveDoorFailures catches mid-audit streak + reset, and restart leaves no unused intent',
  async run({ universeRoot: root }) {
    const nowMs = Date.parse('2026-12-22T11:00:00Z');
    const iso = (minAgo: number) => new Date(nowMs - minAgo * 60_000).toISOString();
    const hOld = '1'.repeat(40);
    const hNew = '2'.repeat(40);
    const hLand = '3'.repeat(40);
    const hLive = '4'.repeat(40);

    for (const [agent, file] of [['run-doctor', 'last-tick.json'], ['gate-desk', 'last-tick.json'], ['train-manager', 'train-supervision.json']] as const) {
      const dir = join(root, 'loop-agents', agent);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, file), '{}');
      utimesSync(join(dir, file), new Date(nowMs), new Date(nowMs));
    }

    // 1) Train-only PRs: old head -> new head (601), parked -> train.landed (602), live parked (603)
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), [
      JSON.stringify({ at: iso(30), event: 'train.parked', pr: 601, head: hOld, why: 'needs-merge' }),
      JSON.stringify({ at: iso(20), event: 'train.unpark', pr: 601, head: hNew }),
      JSON.stringify({ at: iso(25), event: 'train.parked', pr: 602, head: hLand, why: 'needs-merge' }),
      JSON.stringify({ at: iso(15), event: 'train.landed', pr: 602, head: hLand }),
      JSON.stringify({ at: iso(10), event: 'train.parked', pr: 603, head: hLive, why: 'needs-merge' }),
    ].join('\n') + '\n');
    noteRepairWake(root, { pr: 601, head: hOld, at: iso(28) });
    noteRepairWake(root, { pr: 602, head: hLand, at: iso(24) });

    const leverRes = landRepairLaneLever(liveLandRepairPorts(root))(
      { id: 'rx-673', kpi: 'land_queue_jam', target: 'TRAIN-MANAGER', why: 'jam' } as never,
      new Date(nowMs),
    );
    if (!leverRes.ok) return simWorldFailure(JSON.stringify(leverRes), `landRepairLaneLever failed: ${leverRes.why}`);
    const wakes = readRepairWake(root)?.prs ?? [];
    if (wakes.some(w => w.pr === 601 || w.pr === 602) || !wakes.some(w => w.pr === 603 && w.head === hLive)) {
      return { ok: false, reason: 'stale train wake added or not pruned', diff: JSON.stringify(wakes) };
    }

    // 2) Single audit with fail, fail, fail, success on pregate-head -> escalates 3번 연속, then next audit resets streak
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), [
      JSON.stringify({ at: iso(25), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 701, head: 'a'.repeat(40), why: 'stale' }),
      JSON.stringify({ at: iso(22), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 702, head: 'b'.repeat(40), why: 'stale' }),
      JSON.stringify({ at: iso(19), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 703, head: 'c'.repeat(40), why: 'stale' }),
      JSON.stringify({ at: iso(16), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 704, head: 'd'.repeat(40), why: 'stale' }),
    ].join('\n') + '\n');
    const policy = { ...loadAuditPolicy(), acts_per_class_max: 4, door_fail_escalate_after: 3 };
    let call = 0;
    const a1 = runAudit({
      stateRoot: root, nowMs, policy, branchOf: () => 'OP/test',
      run: () => (++call <= 3 ? { rc: 1, out: `fail-${call}` } : { rc: 0, out: 'ok' }),
    });
    if ('reason' in a1) return simWorldFailure(a1.reason, `a1 failed: ${a1.reason}`);
    if (!a1.notices?.some(n => n.why.includes('pregate-head') && n.why.includes('3번 연속'))) {
      return { ok: false, reason: 'fail-fail-fail-success in one audit did not escalate', diff: JSON.stringify(a1.notices) };
    }
    if (existsSync(join(root, 'elan', 'organs', 'op', 'landing-audit-intent.json'))) {
      return simWorldFailure('landing-audit-intent.json exists', 'unused landing-audit-intent.json still exists');
    }

    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'),
      JSON.stringify({ at: iso(5), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 705, head: 'e'.repeat(40), why: 'stale' }) + '\n',
    );
    const a2 = runAudit({
      stateRoot: root, nowMs: nowMs + 60_000, policy, branchOf: () => 'OP/test',
      run: () => ({ rc: 1, out: 'fail-after-reset' }),
    });
    if ('reason' in a2) return simWorldFailure(a2.reason, `a2 failed: ${a2.reason}`);
    if (a2.notices?.some(n => n.why.includes('pregate-head'))) {
      return { ok: false, reason: 'streak was not reset by trailing success', diff: JSON.stringify(a2.notices) };
    }

    // 3) Mid-audit crash and restart in the same folder neither loses work nor duplicates repair-wake
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), [
      JSON.stringify({ at: iso(2), event: 'decision', action: 'refuse', cls: 'ratchet-preflight', pr: 801, head: 'f'.repeat(40), why: 'ratchet' }),
      JSON.stringify({ at: iso(1), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 802, head: '0'.repeat(40), why: 'stale' }),
    ].join('\n') + '\n');
    let crashed = false;
    try {
      runAudit({
        stateRoot: root, nowMs: nowMs + 120_000, policy, branchOf: () => 'OP/test',
        run: () => { throw new Error('simulated mid-run crash'); },
      });
    } catch { crashed = true; }
    if (!crashed) return simWorldFailure('crashed=false', 'expected simulated crash');

    const a3 = runAudit({
      stateRoot: root, nowMs: nowMs + 180_000, policy, branchOf: () => 'OP/test',
      run: () => ({ rc: 0, out: 'recovered' }),
    });
    if ('reason' in a3) return simWorldFailure(a3.reason, `a3 failed: ${a3.reason}`);
    const wakeAfter = readRepairWake(root)?.prs.filter(w => w.pr === 801) ?? [];
    if (wakeAfter.length !== 1) return { ok: false, reason: 'restart duplicated repair-wake for #801', diff: JSON.stringify(wakeAfter) };
    if (!a3.acts.some(a => a.act === 'pregate-head' && a.pr === 802 && a.result === 'done')) {
      return { ok: false, reason: 'restart did not complete #802 act', diff: JSON.stringify(a3.acts) };
    }
    if (readAudits(root).length !== 3) {
      return { ok: false, reason: 'expected 3 committed audit rows', diff: String(readAudits(root).length) };
    }

    return { ok: true };
  },
}];
