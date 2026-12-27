// GOAL-LAND-REPAIR-49996-PROOF — PR #49996 merges origin/main keeping both rtcu-replay and office behaviours,
// passes conflict-free structural checks on main's definitions, and lands only on a same-head green receipt.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as officeScenarios } from '../desktop/office-view-desktop-surface.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 49996;
const OLD_HEAD = '899e2425ed76'.padEnd(40, '0');
const REPAIRED_HEAD = '49996repaired'.padEnd(40, 'b');

const MERGED_CHECKS: ReadonlyArray<{ path: string; markers: readonly string[] }> = [
  { path: 'src/domains/view-contract.ts', markers: ["'rtcu-replay'", "'office'"] },
  { path: 'src/domains/chat-card.ts', markers: ["'view.rtcu-replay.title'", "'view.office.title'", "'view.office.loadError'"] },
  { path: 'apps/pwa/src/components/views/GraphRunView.tsx', markers: ['resolveReplay', 'onCloseReplay', 'officeSource', "activeTab.open.view === 'office'", "activeTab.open.view === 'rtcu-replay'"] },
  { path: 'apps/pwa/src/components/home/DesktopHome.tsx', markers: ['OfficeDesktopEntry'] },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-49996-PROOF',
    title: 'PR #49996 merges origin/main keeping both rtcu-replay and office behaviours and lands on a green same-head receipt',
    async run(ctx) {
      // C1 + E1: Both rtcu-replay (main) and office (#49996) coexist without unresolved conflict markers.
      for (const entry of MERGED_CHECKS) {
        const text = readFileSync(join(REPO, entry.path), 'utf8');
        if (text.includes('<<<<<<<') || text.includes('=======') || text.includes('>>>>>>>')) {
          return simWorldFailure(entry.path, 'unresolved merge conflict marker');
        }
        for (const marker of entry.markers) {
          if (!text.includes(marker)) {
            return simWorldFailure(`${entry.path} missing ${marker}`, 'merged behaviour missing');
          }
        }
      }

      const officeProof = officeScenarios.find(s => s.id === 'GOAL-OFFICE-VIEW-DESKTOP-SURFACE-PROOF');
      if (!officeProof) {
        return simWorldFailure('GOAL-OFFICE-VIEW-DESKTOP-SURFACE-PROOF', 'missing office desktop surface scenario');
      }
      const subUniverse = join(ctx.universeRoot, 'office-surface');
      mkdirSync(subUniverse, { recursive: true });
      const officeResult = await officeProof.run({ ...ctx, universeRoot: subUniverse });
      if (!officeResult.ok) return officeResult;

      // U1 + E1: Landing tick lands only on a same-head green receipt and refuses conflict, stale, or red heads.
      const pr: PrInfo = {
        number: PR,
        head: REPAIRED_HEAD,
        base: 'main',
        draft: false,
        state: 'OPEN',
        title: '[OP] Add Office desktop ledger surface (OFFICE-VIEW-DESKTOP-SURFACE)',
        author: 'COS',
        files: MERGED_CHECKS.map(c => c.path),
      };
      const green: Receipt = {
        dir: ctx.universeRoot,
        rawDir: ctx.universeRoot,
        head: REPAIRED_HEAD,
        host: 'fixture',
        focused: ['src/ux-sim/sim-world/desktop/office-view-desktop-surface.test.ts'],
        focusedExit: 0,
      };
      const cases: ReadonlyArray<{ name: string; receipt: Receipt | null; old: string | null; pass: number; fail: number; action: string; cls?: string }> = [
        { name: 'green', receipt: green, old: null, pass: 4, fail: 0, action: 'land' },
        { name: 'missing', receipt: null, old: null, pass: 4, fail: 0, action: 'wait', cls: 'no-receipt' },
        { name: 'stale', receipt: null, old: OLD_HEAD, pass: 4, fail: 0, action: 'refuse', cls: 'stale-head' },
        { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, old: null, pass: 4, fail: 0, action: 'refuse', cls: 'merge-conflict' },
        { name: 'red', receipt: green, old: null, pass: 0, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
      ];
      for (const row of cases) {
        const deps: LandDeps = {
          stateRoot: join(ctx.universeRoot, 'tick', row.name),
          now: () => new Date('2026-12-27T11:00:00Z'),
          mode: 'live',
          dry: true,
          slots: 1,
          listPrs: async () => [pr],
          prNow: async () => pr,
          receipt: (number, wanted) => number === PR && row.receipt?.head === wanted ? row.receipt : null,
          olderReceiptHead: () => row.old,
          focused: () => ({ pass: row.pass, fail: row.fail }),
          security: () => [],
          land: async () => { throw new Error('dry tick attempted to land'); },
          post: () => {},
          record: () => {},
        };
        const result = await tickLand(deps);
        const decision = result.decisions[0];
        if (result.error || result.decisions.length !== 1 || decision?.head !== REPAIRED_HEAD || decision.action !== row.action || decision.cls !== row.cls) {
          return simWorldFailure(JSON.stringify({ case: row.name, decision, error: result.error }), 'unexpected landing decision');
        }
        ctx.recorder.event('land.repair.49996', { case: row.name, action: decision.action, cls: decision.cls });
      }
      return { ok: true };
    },
  },
];
