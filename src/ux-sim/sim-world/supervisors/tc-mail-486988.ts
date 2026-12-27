import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
// Replays the auditor's request and measures the same watch before and after its new repair route.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { intakeOrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-486988', title: 'Open PR growth repair restores the signal',
  async run(ctx) {
    const root = ctx.universeRoot, start = Date.parse('2026-12-23T08:00:00Z'), minute = 60_000;
    const body = 'Change repair strategy for watch:Open PR growth:open-prs; RECOVERY did not restore the signal. 1000 to 1042';
    let unread = true; let replies = 0; const filed: Array<{ cell: string; body: string }> = [];
    const port: OrganMailPort = {
      unread: () => unread ? [{ id: 486988, from: 'FED-AUDITOR', kind: 'request', intent: 'request', body }] : [],
      ack: () => { unread = false; }, reply: () => { replies++; },
      fileGoal: (cell, _title, _owner, _mail, text) => { filed.push({ cell, body: text }); return cell; },
    };
    const tc = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!tc) return simWorldFailure('TC organ missing');
    intakeOrganMail(tc, 'tc-super-agent', root, new Date(start), port);
    intakeOrganMail(tc, 'tc-super-agent', root, new Date(start), port);
    const mailRows = readRx(prescriptionsPath(root, tc.id)).filter(r => r.id === 'tc:mail#486988');
    const mailOk = filed.length === 0 && unread && replies === 0 && mailRows.length === 1 && mailRows[0]?.status === 'open' && !!mailRows[0]?.why?.includes('cause not known');
    const woken: string[] = []; const head = 'a'.repeat(40);
    const tick = (offset: number, count: number | null, watchRoot = root) => {
      const now = start + offset * minute;
      writeJsonAtomic(join(watchRoot, 'loop-agents/heal/last-tick.json'), { at: new Date(now).toISOString() });
      return catchTick(watchRoot, now, {
        decisions: [], hosts: () => ['left', 'right'], snapshot: count === null ? null : { at: now, count },
        git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '25' }),
        door: () => ({ rc: 0, out: '' }),
        surgery: { wake: graph => { woken.push(graph); return true; }, value: () => 'not asked', repair: cell => cell.id },
      });
    };
    const episode = () => readJson<{ episodes: Record<string, { status: string; owner: string; evidence: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'))?.episodes['Open PR growth:open-prs'];
    const repo: PrInfo[] = [];
    const arrive = (number: number) => { for (let i = repo.length + 1; i <= number; i++) repo.push({
      number: i, head: i.toString(16).padStart(40, '0'), headRef: `branch-${i}`,
      base: 'main', draft: false, state: 'OPEN', title: `PR ${i}`, author: 'sim', files: ['src/example.ts'],
    }); };
    const snapshot = () => repo.filter(p => p.state === 'OPEN').length;
    const controlRoot = join(root, 'no-repair-control');
    arrive(1000); tick(0, snapshot()); tick(0, snapshot(), controlRoot);
    arrive(1042); const growth = tick(60, snapshot()); tick(60, snapshot(), controlRoot);
    const opened = episode();
    const detected = growth.result.active.includes('Open PR growth:open-prs') && opened?.evidence === '1000 to 1042';
    const routed = opened?.owner === 'TC' && woken.includes('landing-repair');
    tick(66, null); const unknownHeld = episode()?.status === 'open';
    const policy = loadRepairPolicy();
    if (!policy) return simWorldFailure('repair policy unreadable');
    // The fake remote repository is the source of the snapshot, not a prewritten answer.
    // Repair updates heads; only a successful real train run removes open PRs.
    if (!woken.includes('landing-repair')) return simWorldFailure('WATCH did not wake landing-repair');
    const repair = await repairRun({ stateRoot: root, now: new Date(start + 67 * minute), prs: repo,
      policy, incident: null, synthetic: true, behind: () => 999, post: () => {},
      repair: target => {
        const pr = repo.find(p => p.number === target.pr)!;
        const newHead = (target.pr + 10000).toString(16).padStart(40, '0');
        pr.head = newHead;
        return { pr: target.pr, head: target.head, result: 'repaired', why: 'remote merge succeeded', newHead };
      },
    });
    // With no repair and 40 further arrivals, growth remains above the shipped threshold.
    arrive(1082);
    const control = tick(120, snapshot(), controlRoot);
    const controlActive = control.result.active.includes('Open PR growth:open-prs');
    const cars: Car[] = repair.outcomes.filter(o => o.result === 'repaired' && o.newHead).map(o => ({
      pr: o.pr, head: o.newHead!, files: ['src/example.ts'], changedLines: 1, priorRefusals: 0, receipt: `green-${o.pr}`,
    }));
    const trainPolicy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const trainPorts: TrainPorts = {
      main: async () => head,
      build: async (_base, batch) => ({ commit: 'b'.repeat(40), merged: [...batch], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'remote checks passed' }),
      verifyReceipt: async car => ({ reviewRequired: false, head: car.head }),
      land: async car => { const pr = repo.find(p => p.number === car.pr); if (!pr || pr.state !== 'OPEN' || pr.head !== car.head) return { landed: false, detail: 'stale or missing' }; pr.state = 'MERGED'; return { landed: true, detail: 'merged' }; },
      ledger: () => {}, now: () => start + 68 * minute,
    };
    const train = await runLandTrain(cars, trainPorts, trainPolicy, { root: join(root, 'train-sim') });
    const count = snapshot();
    const repairedAndLanded = repair.outcomes.length === 12 && train.landed.length === 12 && count === 1070;
    const after = tick(120, count);
    const recovered = !after.result.active.includes('Open PR growth:open-prs') && episode()?.status === 'closed';
    const result = { mailOk, detected, routed, unknownHeld, controlActive, repairedAndLanded, recovered };
    ctx.recorder.event('mail-watch-recovery', result);
    if (!Object.values(result).every(Boolean)) return simWorldFailure(JSON.stringify(result));
    return { ok: true };
  },
}];
