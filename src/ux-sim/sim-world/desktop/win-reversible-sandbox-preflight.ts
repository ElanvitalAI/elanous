// Synthetic driver installation enters the desktop office job; only transport ports are fake.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { runWindowsOfficeStep, type DisposableTarget, type OfficePreflightPorts } from '../../../../apps/desktop/src/windows-office-job.js';
import { writeHost, hostRowOf } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath, readResourceLedgerShared } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-WIN-REVERSIBLE-SANDBOX-PREFLIGHT-PROOF', 'green'],
  ['WIN-PREFLIGHT-RED', 'red'],
  ['WIN-PREFLIGHT-NO-TARGET', 'empty'],
  ['WIN-PREFLIGHT-REVERT-FAIL', 'revert'],
  ['WIN-PREFLIGHT-CLONE', 'clone'],
  ['WIN-PREFLIGHT-TRANSPORT-LOSS', 'lost'],
  ['WIN-PREFLIGHT-STALE-RECEIPT', 'stale'],
  ['WIN-PREFLIGHT-SECURE-DESKTOP', 'secure'],
] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, mode]) => ({
  id, title: `Office driver preflight: ${mode}`,
  async run(ctx) {
    const ledgerPath = resourceLedgerPath(mkdtempSync(join(ctx.universeRoot, 'office-preflight-')));
    const host = `fixture-carrier-${ctx.seed}`;
    const p = runnerPolicy().prl;
    const tags = ['experiment:allowed', ...(mode === 'clone'
      ? [p.vm_tag + ':fixture-guest', p.snapshot_tag + ':fixture-clean']
      : ['os:windows', 'capability:windows-sandbox'])];
    if (mode !== 'empty') {
      const row = writeHost({ op: 'add', host, kind: 'host', health: 'ready', by: 'GUARDIAN',
        reason: 'synthetic preflight carrier', addTags: tags }, { ledgerPath });
      if (row.result !== 'applied') return simWorldFailure(row.why, 'fixture registration failed');
    }
    const trace: string[] = [];
    let dirty = false;
    let realRuns = 0;
    let selected: DisposableTarget | undefined;
    const diff = [{ resourceHandle: 'fixture:driver-store', change: 'create' as const }];
    const ports: OfficePreflightPorts = {
      ledgerPath,
      disposable: {
        inputFolder: () => 'C:\\Fixture & input',
        async run(target, step, wsb) {
          selected = target;
          trace.push('preflight');
          dirty = true;
          if (target.kind === 'sandbox' && (!wsb?.includes('<ReadOnly>true</ReadOnly>')
            || !wsb.includes('Fixture &amp; input') || !wsb.includes('<LogonCommand>'))) throw Error('unsafe wsb');
          if (mode === 'lost') throw Error('synthetic connection loss');
          return { verdict: mode === 'red' ? 'RED' : 'GREEN', stepId: step.id,
            inputHandle: mode === 'stale' ? 'fixture:stale' : step.inputHandle, diff };
        },
        async revert() { trace.push('revert'); if (mode === 'revert') return false; dirty = false; return true; },
      },
      async executeReal() { trace.push(dirty ? 'real-before-revert' : 'real'); realRuns++; return true; },
    };
    const card = await runWindowsOfficeStep({ id: 'fixture-step', kind: 'driver', inputHandle: 'fixture:bundle',
      secureDesktop: mode === 'secure' }, ports);
    const success = mode === 'green' || mode === 'clone';
    const noRun = mode === 'empty' || mode === 'secure';
    const expectedTrace = noRun ? [] : ['preflight', 'revert', ...(success ? ['real'] : [])];
    const expectedStatus = success ? 'done' : mode === 'red' ? 'blocked' : 'needs-human';
    const expectedRows = noRun ? [] : [{ stage: 'preflight', ok: !['red', 'lost', 'stale'].includes(mode) },
      { stage: 'revert', ok: mode !== 'revert' }];
    const actors = foldWorld(readResourceLedgerShared(ledgerPath).filter(e => e.event === 'world-actor' && e.actor.mode === 'owner'), new Date()).actors;
    const carrier = hostRowOf(actors, host);
    ctx.recorder.event('office.preflight.result', { mode, status: card.status, realRuns, rows: card.rows });
    if (card.status !== expectedStatus || realRuns !== Number(success) || card.realRuns !== realRuns
      || JSON.stringify(trace) !== JSON.stringify(expectedTrace) || JSON.stringify(card.rows) !== JSON.stringify(expectedRows)
      || (mode === 'red' && JSON.stringify(card.diff) !== JSON.stringify(diff))
      || (mode === 'revert' && (carrier?.health !== 'down' || carrier.tags.includes('experiment:allowed') || card.reason !== 'carrier-quarantined'))
      || (mode !== 'revert' && dirty) || (mode === 'clone' && (selected?.kind !== 'snapshot-clone' || !selected.snapshot))) {
      return simWorldFailure(JSON.stringify({ card, trace, realRuns, dirty, carrier }), 'preflight containment invariant failed');
    }
    if (mode === 'revert') {
      const retry = await runWindowsOfficeStep({ id: 'fixture-retry', kind: 'driver', inputHandle: 'fixture:bundle' }, ports);
      if (retry.reason !== 'no-disposable-target' || trace.length !== 2) return simWorldFailure(JSON.stringify(retry), 'quarantined carrier reused');
    }
    return { ok: true };
  },
}));
