import { mkdirSync, writeFileSync } from 'node:fs';
import { landRepairLaneLever, liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import { join } from 'node:path';
import { seedAgent } from './fleet-audit.js';
import { readFleetReading, judgeFleet, type FleetPolicy } from '../../../kit/fleet-audit/index.js';
import { assessOutcome, capOutcome, outcomePolicy, reportOutcomeFindings } from '../../../kit/fleet-audit/outcomes.js';
import type { SimWorldScenario } from '../types.js';

const policy: FleetPolicy = { windowMin: 60, staleTickMin: 45, staleCadenceX: 2, watchOnlyBreachMin: 120, falseGreenUnactedMin: 3, rungWaitMin: 60, healMaxPerTick: 3, redWatchOnlyMin: 2, redAfterMin: 180, partial: 0.5, summaryLinesMax: 6, weights: { outcome: 30, response: 20, proactive: 15, robust: 15, judgment: 10, sustain: 10 } };
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-486228', title: 'Auditor gives TC the recorded repeated failure',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'audit'); mkdirSync(root, { recursive: true });
    const now = new Date('2026-12-22T23:03:18.717Z');
    seedAgent(root, { id: 'train-manager', l0: 'TC', tickAgoMin: 1, kpiOk: true, journal: [
      { status: 'failed', what: 'land-stack-rebind: queue lock held', agoMin: 2 },
      { status: 'failed', what: 'land-stack-rebind: queue lock held', agoMin: 1 },
      { status: 'failed', what: 'land-stack-rebind: queue lock held', agoMin: 1 },
    ] }, +now);
    const reading = readFleetReading(root, { id: 'train-manager', l0: 'TC', trigger: null, cadenceMin: 15 }, now, 60);
    if (!reading) return { ok: false, reason: 'train manager reading unavailable', diff: 'reading was null' };
    const p = outcomePolicy();
    const outcome = assessOutcome(reading, { metrics: { land_per_hour: 72 }, breaches: [], unknown: [], selfRows: 0 }, p);
    const v = capOutcome({ ...judgeFleet([reading], policy, now)[0]!, auditOutcome: outcome });
    const mail: Array<{ to: string; body: string }> = [];
    const state = {};
    const io = { post: (_key: string, to: string, body: string) => { mail.push({ to, body }); return mail.length; } };
    reportOutcomeFindings([v], state, now, p, io);
    reportOutcomeFindings([v], state, now, p, io);
    const tc = mail.filter(m => m.to === 'TC');
    if (tc.length !== 1 || !tc[0]!.body.includes('most frequent failure=land-stack-rebind: queue lock held ×3') || !tc[0]!.body.includes('"land_per_hour":72') || !tc[0]!.body.includes('deadline=2026-12-23T00:03:18.717Z')) {
      return { ok: false, reason: 'finding omitted recorded failure or incident evidence', diff: JSON.stringify(mail) };
    }
    // A synthetic clock-skewed future landing used to suppress the real repair wake.
    // The wake file is the repair trigger's actual input; no landing is fabricated here.
    const land = join(root, 'land-graph'); mkdirSync(land, { recursive: true });
    const head = 'a'.repeat(40);
    const rows = [
      { at: '2026-12-22T23:01:18.717Z', pr: 101, head, event: 'refused', cls: 'merge-conflict' },
      { at: '2026-12-22T23:04:18.717Z', pr: 101, head, event: 'landed' },
    ];
    writeFileSync(join(land, 'ledger.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    const lever = landRepairLaneLever(liveLandRepairPorts(root));
    const result = lever({} as Parameters<typeof lever>[0], now);
    const wake = readRepairWake(root);
    if (!result.ok || wake?.prs.length !== 1 || wake.prs[0]?.pr !== 101 || wake.prs[0]?.head !== head) {
      return { ok: false, reason: 'clock-skewed record suppressed repair wake', diff: JSON.stringify({ result, wake }) };
    }
    ctx.recorder.event('repair-wake-measurement', { wakeHeads: wake.prs.length, baselineLandPerHour: 72, postRepairLandPerHour: null });
    return { ok: true };
  },
}];
