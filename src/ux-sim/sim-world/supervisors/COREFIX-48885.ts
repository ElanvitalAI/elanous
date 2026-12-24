import { join } from 'node:path';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { decisions } from '../../../loops/rail-landing.js';
import { ratchetIncident } from '../../../land-graph/train/main-red-state.js';
import { pullRailForLanding, requestLandingRail } from '../../../cli/rail-ledger-cli.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { pickTrain, type ServeDeps } from '../../../land-graph/train/queue.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { saveIncident } from '../../../land-graph/train/main-red-state.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48885',
  title: 'Ratchet repair retries rail delivery after emission failure',
  async run(ctx) {
    const root = join(ctx.universeRoot, `rail-retry-${ctx.seed}`);
    const sha = 'a'.repeat(40);
    const receipt = { title: 'Ratchet repair', baseRefName: 'main', mergedAt: '2026-12-21T00:00:00Z', mergeCommit: { oid: sha } };
    saveIncident(root, { status: 'red', head: 'b'.repeat(40), failingChecks: ['ratchet'], fixPr: 48885 });
    let attempts = 0;
    const delivered: string[] = [];
    const emit = (args: readonly string[]) => {
      attempts++;
      if (attempts === 1) throw new Error('delivery unavailable');
      delivered.push(args.find(arg => arg.startsWith('urgent_sha=')) ?? 'missing');
      return true;
    };
    let failed = false;
    try { await pullRailForLanding(48885, receipt, '.', { stateRoot: root, emit }); } catch { failed = true; }
    const openAfterFailure = ratchetIncident(root)?.fixPr === 48885;
    const retried = await pullRailForLanding(48885, receipt, '.', { stateRoot: root, emit });
    const rows = readFileSync(decisions(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const pendingCount = rows.filter(row => row.urgentMerge === sha && row.pr === 48885).length;
    const normal: string[] = [];
    const ordinary = await pullRailForLanding(48886, { ...receipt, title: '[CEO-urgent] normal', mergeCommit: { oid: 'c'.repeat(40) } }, '.', {
      stateRoot: root, emit: args => { normal.push(args.find(arg => arg.startsWith('urgent_sha=')) ?? 'missing'); return true; },
    });
    const trainRoot = join(ctx.universeRoot, `train-retry-${ctx.seed}`);
    saveIncident(trainRoot, { status: 'red', head: 'b'.repeat(40), failingChecks: ['ratchet'], fixPr: 48885 });
    const trainDelivered: string[] = [];
    let trainAttempts = 0;
    const gate = mainRatchetGate(trainRoot, () => 'b'.repeat(40), async () => [], () => {}, '.', async (pr, mergeSha) => {
      await requestLandingRail(pr, mergeSha, '.', `main ratchet repair #${pr}`, { stateRoot: trainRoot, emit: args => {
        if (++trainAttempts === 1) throw new Error('delivery unavailable');
        trainDelivered.push(args.find(arg => arg.startsWith('urgent_sha=')) ?? 'missing');
        return true;
      } });
    });
    let trainFailed = false;
    try { await gate.landed(48885, sha); } catch { trainFailed = true; }
    // A fresh gate after an independent main measurement must still find the request.
    saveIncident(trainRoot, { status: 'green', head: sha, failingChecks: [] });
    const restartedGate = mainRatchetGate(trainRoot, () => sha, async () => [], () => {}, '.', async (pr, mergeSha) => {
      await requestLandingRail(pr, mergeSha, '.', `main ratchet repair #${pr}`, { stateRoot: trainRoot, emit: args => {
        trainAttempts++;
        trainDelivered.push(args.find(arg => arg.startsWith('urgent_sha=')) ?? 'missing');
        return true;
      } });
    });
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const pickEvents: string[] = [];
    const pickDeps = { mainRatchet: restartedGate, queue: { read: () => [] }, ledger: (event: { event: string }) => pickEvents.push(event.event) } as unknown as ServeDeps;
    await pickTrain(pickDeps, policy, new Set(), new Set());
    await pickTrain(pickDeps, policy, new Set(), new Set());
    const writeRoot = join(ctx.universeRoot, `write-retry-${ctx.seed}`);
    saveIncident(writeRoot, { status: 'red', head: 'b'.repeat(40), failingChecks: ['ratchet'], fixPr: 48885 });
    writeFileSync(join(writeRoot, 'loops'), 'temporarily unavailable');
    const writeDelivered: string[] = [];
    const writeEmit = (args: readonly string[]) => { writeDelivered.push(args.find(arg => arg.startsWith('urgent_sha=')) ?? 'missing'); return true; };
    let writeFailed = false;
    try { await pullRailForLanding(48885, receipt, '.', { stateRoot: writeRoot, emit: writeEmit }); } catch { writeFailed = true; }
    renameSync(join(writeRoot, 'loops'), join(writeRoot, 'loops-unavailable'));
    const writeGate = mainRatchetGate(writeRoot, () => sha, async () => [], () => {}, '.', async (pr, mergeSha) => {
      await requestLandingRail(pr, mergeSha, '.', `main ratchet repair #${pr}`, { stateRoot: writeRoot, emit: writeEmit });
    });
    await writeGate.pin();
    const failures: string[] = [];
    const expected = `urgent_sha=${sha}`;
    if (!writeFailed || writeDelivered.length !== 1 || writeDelivered[0] !== expected) {
      const detail = `expected retry after ledger failure ${expected}; observed failed=${writeFailed}, deliveries=${JSON.stringify(writeDelivered)}`;
      failures.push(`C1: ${detail}`, `E1: ${detail}`, `U1: ${detail}`);
    }
    if (pickEvents.filter(event => event === 'train.leverage-refused').length !== 2) failures.push(`U1: expected two real empty train picks, observed ${JSON.stringify(pickEvents)}`);
    if (!trainFailed || trainDelivered.length !== 1 || trainDelivered[0] !== expected) {
      const detail = `expected train retry delivery ${expected}; observed failed=${trainFailed}, deliveries=${JSON.stringify(trainDelivered)}`;
      failures.push(`C1: ${detail}`, `E1: ${detail}`, `U1: ${detail}`);
    }
    if (!failed || !retried || delivered.length !== 1 || delivered[0] !== expected) {
      const detail = `expected failure then one delivery ${expected}; observed failed=${failed}, retried=${retried}, delivered=${JSON.stringify(delivered)}`;
      failures.push(`C1: ${detail}`, `E1: ${detail}`, `U1: ${detail}`);
    }
    if (!openAfterFailure || pendingCount !== 1) failures.push(`C1: expected incident open after failure and one request row; observed open=${openAfterFailure}, rows=${pendingCount}`);
    if (!ordinary || normal.length !== 1 || normal[0] !== `urgent_sha=${'c'.repeat(40)}`) failures.push(`E1: expected one ordinary urgent delivery, observed ${JSON.stringify({ ordinary, normal })}`);
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
