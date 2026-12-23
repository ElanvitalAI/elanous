import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanImplementPolicy, type CellView, type Lease, type PrView } from '../../../kit/elan-implement/index.js';
import { implementFilePort, implementHome, runElanImplementTick, type BodyDoorPort, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { appendRx, loadElanLedgerPolicy, readRx, rxPath, rxRow, sweepRxFile } from '../../../kit/elan-ledger/index.js';
import { rxFilePort } from '../../../kit/elan-ledger/rx.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RX-LEASE-END-TELLS-TRUTH', title: 'Prescription outcomes follow the final lease',
  async run(ctx) {
    const root = ctx.universeRoot;
    let now = Date.parse('2026-12-22T02:00:00Z');
    const id = 'tc:FEAT-901@9.9.9@2026-12-22T02:00:00.000Z';
    const lp = loadElanLedgerPolicy();
    const file = rxPath(root, 'organ', { organ: 'tc' }, lp);
    appendRx(file, [rxRow({ id, elan: 'TC', kpi: 'oldest_cell_wait_min', symptom: 'implement cell', actor: 'DSP', door: 'implement', due: '2026-12-23T02:00:00.000Z', verify: 'oldest_cell_wait_min <= 60', succession: ['TC'] }, new Date(now), lp)]);
    const cell: CellView = { id: 'FEAT-901', status: 'yellow', updatedAt: '2026-12-22T01:59:00.000Z' };
    const prs = new Map<number, PrView>();
    let starts = 0; let ended = false;
    const door: BodyDoorPort = { async start() { starts++; return { run: `run-${starts}` }; }, async observe(_l: Lease) { return { state: ended ? 'ended' : 'working' }; }, async stop() {} };
    const policy = { ...loadElanImplementPolicy(), stallTicks: 1, maxLeasesPerTask: 2 };
    const world: ElanImplementWorld = { now: () => new Date(now), board: () => ({ version: '9.9.9', cells: [cell] }), openPrs: () => prs, commitsSince: () => 0, weights: () => Object.fromEntries(policy.brainDoors.map(b => [b, 10])), doors: { 'main-thread': door, 'harness-child': door, subagent: door } };
    const current = () => readRx(file).find(r => r.id === id);
    const checks: Array<[string, boolean]> = [];
    const rxAppend = rxFilePort.append; const ledgerAppend = implementFilePort.appendLedger;
    let failRx = false; let failLedger = true;
    try {
      rxFilePort.append = (path, text) => { if (failRx && path === file && JSON.parse(text).status === 'failed') throw new Error('injected Rx write failure'); rxAppend(path, text); };
      implementFilePort.appendLedger = (path, text) => { if (failLedger) { failLedger = false; throw new Error('injected action ledger failure'); } ledgerAppend(path, text); };
      const first = await runElanImplementTick(root, 'DSP', world, policy);
      checks.push(['lease stays open', current()?.status === 'open']);
      checks.push(['action ledger failure visible', first.status === 'failed' && first.lines.some(x => x.includes('ledger.jsonl write failed'))]);
      ended = true; now += 60_000;
      await runElanImplementTick(root, 'DSP', world, policy);
      checks.push(['reassigned once', starts === 2 && current()?.status === 'open']);
      failRx = true; now += 60_000;
      const failed = await runElanImplementTick(root, 'DSP', world, policy);
      checks.push(['Rx failure visible and queued', failed.status === 'failed' && failed.lines.some(x => x.includes('write failed')) && failed.state.pendingRx?.length === 1 && current()?.status === 'open']);
      failRx = false; now += 60_000;
      const retry = await runElanImplementTick(root, 'DSP', world, policy);
      checks.push(['retry records failure', retry.lines.some(x => x.includes('write recovered')) && current()?.status === 'failed']);
      const history = readFileSync(file, 'utf8').trim().split('\n').map(x => JSON.parse(x) as { status: string });
      checks.push(['no premature done', history.map(x => x.status).join(',') === 'open,failed']);
      sweepRxFile(file, new Date(now), () => 100, lp);
      checks.push(['parent succession', current()?.status === 'handoff' && current()?.actor === 'TC']);
      const ledger = readFileSync(join(implementHome(root, 'DSP'), 'ledger.jsonl'), 'utf8');
      checks.push(['action ledger retried', ledger.includes('"do":"lease"') && ledger.includes('rx-close-recovered')]);
    } finally { rxFilePort.append = rxAppend; implementFilePort.appendLedger = ledgerAppend; }
    // A newly opened PR is bound while the lease runs and remains in the terminal receipt.
    const root2 = join(root, 'success');
    const id2 = 'tc:FEAT-902@9.9.9@2026-12-22T02:00:00.000Z';
    const file2 = rxPath(root2, 'organ', { organ: 'tc' }, lp);
    appendRx(file2, [rxRow({ id: id2, elan: 'TC', kpi: 'oldest_cell_wait_min', symptom: 'implement cell', actor: 'DSP', door: 'implement', due: '2026-12-23T02:00:00.000Z', verify: 'oldest_cell_wait_min <= 60', succession: ['TC'] }, new Date(now), lp)]);
    const prs2 = new Map<number, PrView>();
    let successEnded = false;
    const successDoor: BodyDoorPort = { async start() { return { run: 'success-run' }; }, async observe() { return { state: successEnded ? 'ended' : 'working' }; }, async stop() {} };
    const world2: ElanImplementWorld = { ...world, board: () => ({ version: '9.9.9', cells: [{ ...cell, id: 'FEAT-902' }] }), openPrs: () => prs2, doors: { 'main-thread': successDoor, 'harness-child': successDoor, subagent: successDoor } };
    await runElanImplementTick(root2, 'DSP', world2, policy);
    prs2.set(48901, { number: 48901, head: 'a'.repeat(40), branch: 'feat/FEAT-902', title: 'FEAT-902' });
    now += 60_000; successEnded = true;
    await runElanImplementTick(root2, 'DSP', world2, policy);
    const success = readRx(file2).find(r => r.id === id2);
    const successLedger = readFileSync(join(implementHome(root2, 'DSP'), 'ledger.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { do: string; pr?: number });
    checks.push(['new PR recorded on harvest', success?.status === 'done' && success.why?.includes('#48901') === true && successLedger.some(r => r.do === 'harvest' && r.pr === 48901)]);
    const failedChecks = checks.filter(([, ok]) => !ok).map(([name]) => name);
    return failedChecks.length ? simWorldFailure(failedChecks.join('; ')) : { ok: true };
  },
}];
