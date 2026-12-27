import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { forkGraphRun } from '../../../graph-runner/runner.js';
import { graphRunPath, persistGraphRun } from '../../../graph-runner/runner/state-store.js';
import { graphRunEventLedgerPath, readGraphRunEvents } from '../../../graph-runner/graph-run-event-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50590-PROOF',
  title: 'Fork persistence failure leaves a retryable run',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'fork-proof');
    const graphId = 'demo';
    const sourcePath = graphRunPath('demo', 'source', root);
    persistGraphRun({ graphId, runId: 'source', statePath: sourcePath, status: 'failed',
      startedAt: '2026-01-01T00:00:00.000Z', path: [], nodes: [], executed: 0, dryRun: false,
      input: { commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } });
    writeFileSync(`${sourcePath}.graph`, 'source graph');
    const forkPath = graphRunPath('demo', 'target', root);
    const ledger = graphRunEventLedgerPath(root, 'demo', 'target');
    const blocker = `${forkPath}.${process.pid}.tmp`;
    mkdirSync(blocker);
    const fork = () => forkGraphRun('demo', 'source', 'target', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', { root, isAncestor: () => true });
    let failed = false;
    try { fork(); } catch { failed = true; }
    const clean = !existsSync(ledger) && !existsSync(forkPath) && !existsSync(`${forkPath}.graph`);
    rmSync(blocker, { recursive: true });
    let retry = '';
    try { retry = fork().status; } catch (error) { retry = String(error); }
    const events = readGraphRunEvents(ledger);
    let duplicate = '';
    try { fork(); } catch (error) { duplicate = String(error); }
    const ok = failed && clean && retry === 'paused' && events.length === 1 && events[0]?.type === 'graph-fork'
      && events[0]?.sequence === 1 && readFileSync(`${forkPath}.graph`, 'utf8') === 'source graph'
      && duplicate.includes('fork run already exists') && JSON.parse(readFileSync(sourcePath, 'utf8')).status === 'failed';
    ctx.recorder.event('fork.persistence', { failed, clean, retry, events: events.length, duplicate });
    return ok ? { ok: true } : simWorldFailure(`C1 fork persistence: failed=${failed} clean=${clean} retry=${retry} events=${events.length}`);
  },
}];
