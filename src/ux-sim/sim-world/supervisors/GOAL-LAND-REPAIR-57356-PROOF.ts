import { join, resolve } from 'node:path';
import { exportImportCheck } from '../../../../scripts/ci-public-export-import-gate.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 57356;
const HEAD = 'b'.repeat(40); // Synthetic head; the live receipt must be measured separately.
const OLD_HEAD = 'a'.repeat(40);
const REPAIRED_FILES = [
  'apps/desktop/src/first-run-setup.ts',
  'apps/desktop/src/first-run-win.ts',
  'apps/desktop/src/startup-diagnostics.ts',
] as const;

// This scene exercises PR #57356's public-export import fix and landing admission with synthetic receipts;
// it does not assert that a remote pregate has run.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57356-PROOF',
  title: 'PR #57356 startup-diagnostics public export import check and same-head landing admission',
  async run(ctx) {
    for (const file of [...REPAIRED_FILES, 'release/public-export.yaml']) {
      if (/^(?:<{7} |={7}$|>{7} )/m.test(ctx.readProduct(file))) {
        return simWorldFailure(`conflict markers in ${file}`, 'unresolved merge');
      }
    }

    const root = resolve(import.meta.dir, '../../../..');
    const cleanImports = await exportImportCheck(
      ['apps/desktop/src/first-run-win.ts', 'apps/desktop/src/startup-diagnostics.ts'],
      root,
    );
    if (!cleanImports.measured || cleanImports.hits.length !== 0) {
      return simWorldFailure('public export import check failed or was not measured', JSON.stringify(cleanImports));
    }
    const setupImports = await exportImportCheck(['apps/desktop/src/first-run-setup.ts'], root);
    const startupDiagHits = setupImports.hits.filter(hit => hit.target === 'apps/desktop/src/startup-diagnostics.ts');
    if (!setupImports.measured || startupDiagHits.length !== 0) {
      return simWorldFailure('first-run-setup.ts still has unexported startup-diagnostics import', JSON.stringify(startupDiagHits));
    }

    const pr: PrInfo = {
      number: PR,
      head: HEAD,
      base: 'main',
      draft: false,
      state: 'OPEN',
      title: 'fleet: DESKTOP-FIRST-RUN-ONBOARD-WIZARD',
      author: 'fixture',
      files: [...REPAIRED_FILES, 'release/public-export.yaml'],
    };
    const green: Receipt = {
      dir: ctx.universeRoot,
      rawDir: ctx.universeRoot,
      head: HEAD,
      host: 'fixture',
      focused: ['apps/desktop/src/first-run-win.test.ts', 'apps/desktop/src/startup-diagnostics.test.ts'],
      focusedExit: 0,
    };
    const attempts: string[] = [];

    async function tick(name: string, receipt: Receipt | null, olderHead: string | null = null) {
      const stateRoot = join(ctx.universeRoot, name);
      const deps: LandDeps = {
        stateRoot,
        now: () => new Date('2026-12-29T03:00:00Z'),
        mode: 'live',
        synthetic: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: (number, wanted) => (number === PR && wanted === HEAD ? receipt : null),
        olderReceiptHead: () => olderHead,
        focused: row => (row.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 }),
        security: () => [],
        land: async () => {
          attempts.push(name);
          return { rc: 0, text: 'merged' };
        },
        post: () => {},
        record: () => {},
      };
      const result = await tickLand(deps);
      if (result.error) throw new Error(result.error);
      return {
        decision: result.decisions.find(row => row.pr === PR),
        landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed'),
      };
    }

    const missing = await tick('missing', null);
    const stale = await tick('stale', null, OLD_HEAD);
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    if (
      missing.decision?.cls !== 'no-receipt'
      || stale.decision?.cls !== 'stale-head'
      || conflict.decision?.cls !== 'merge-conflict'
      || red.decision?.cls !== 'pregate-red'
      || attempts.length !== 0
    ) {
      return simWorldFailure('refusal admission', JSON.stringify({ missing, stale, conflict, red, attempts }));
    }

    const accepted = await tick('green', green);
    const again = await tick('green', green);
    if (
      accepted.decision?.action !== 'land'
      || accepted.landed?.head !== HEAD
      || again.decision !== undefined
      || attempts.join(',') !== 'green'
    ) {
      return simWorldFailure('same-head admission', JSON.stringify({ accepted, again, attempts }));
    }

    ctx.recorder.event('land.repair.57356.proof', {
      conflict: conflict.decision.cls,
      red: red.decision.cls,
      stale: stale.decision.cls,
      landedHead: accepted.landed.head,
      attempts,
    });
    return { ok: true };
  },
}];
