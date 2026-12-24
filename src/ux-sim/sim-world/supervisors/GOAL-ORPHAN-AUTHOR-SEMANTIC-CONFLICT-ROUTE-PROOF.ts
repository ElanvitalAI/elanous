import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repairCellDeps } from '../../../cli/land-graph-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { appendRepairRow, loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import { loadConflictRoutePolicy } from '../../../land-graph/conflict-route.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { listChecklist, setItem } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ORPHAN-AUTHOR-SEMANTIC-CONFLICT-ROUTE-PROOF',
  title: 'An existing author repair becomes a rebuild once the author is inactive',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'land');
    const prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      const version = '9.9.9';
      setBoard({ to: version, by: 'sim', cause: 'isolated repair board' });
      mkdirSync(join(root, 'nexus'), { recursive: true });
      writeFileSync(join(root, 'nexus', 'cell-writer-leases.jsonl'), '');
      const path = join(root, 'federation.yaml');
      writeFileSync(path, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
      const pr: PrInfo = { number: 48145, head: 'a'.repeat(40), headRef: 'feature', base: 'main', draft: false,
        state: 'OPEN', title: 'Synthetic conflict', author: 'WR', files: ['src/a.ts'], updatedAt: '2026-12-04T00:00:00Z' };
      let now = new Date('2026-12-04T23:59:59Z');
      appendRepairRow(root, { at: '2026-12-04T23:00:00Z', pr: pr.number, head: pr.head, result: 'rework',
        engineHash: loadRepairPolicy()!.engineHash!, why: 'own-file hunks left: src/a.ts' });
      const deps: LandDeps = {
        ...repairCellDeps(), now: () => now, stateRoot: root, mode: 'live', slots: 1, org: { path },
        conflictRoute: loadConflictRoutePolicy(), listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
        land: async () => { throw new Error('unexpected merge'); }, post: () => {}, record: () => {},
      };
      const first = await tickLand(deps);
      const initial = listChecklist(version).items[0];
      if (initial?.id !== 'LAND-REPAIR-48145' || !initial.body?.includes('the author is the only repairer'))
        return simWorldFailure('missing author repair', JSON.stringify(first.repairCells));
      // Race a human edit against the first promotion. The next tick must re-read and preserve it.
      const note = 'Keep this routing note.  \n  Preserve indentation.';
      const port = deps.repairCell!;
      const promote = port.promote!;
      port.promote = (v, expected, body) => {
        setItem(v, expected.id, { body: expected.body!.replace(/^prescription: /m, note + '\nprescription: ')
          .replace(/^refusal: .*/m, '$& · Keep inline note.') + '\nKeep this note.' }, 'sim');
        promote(v, expected, body);
      };
      now = new Date('2026-12-05T00:00:00Z');
      const raced = await tickLand(deps);
      if (raced.repairCells?.outcomes[0]?.action !== 'promotion-failed')
        return simWorldFailure('stale snapshot was not rejected', JSON.stringify(raced.repairCells));
      port.promote = promote;
      const second = await tickLand(deps);
      const board = listChecklist(version);
      const cell = board.items[0]!;
      if (board.items.length !== 1 || cell.id !== initial.id || !cell.body?.includes('Rebuild on main and preserve both changes: src/a.ts') ||
          cell.body.includes('the author') || !cell.body.endsWith('Keep this note.') || JSON.stringify(cell.contract) !== JSON.stringify(initial.contract))
        return simWorldFailure('stale or overwritten repair', JSON.stringify({ pass: second.repairCells, body: cell.body }));
      if (!/^refusal: .* · Keep inline note\.$/m.test(cell.body))
        return simWorldFailure('lost inline refusal note', cell.body);
      if (!cell.body.includes('next: Rebuild on main') || cell.body.includes('next: check out'))
        return simWorldFailure('conflicting rebuild instructions', cell.body);
      if (second.repairCells?.outcomes[0]?.action !== 'promoted' || !cell.body.includes('\n' + note + '\nprescription: '))
        return simWorldFailure('lost routing note on promotion', cell.body);
      setItem(version, cell.id, { body: cell.body.replace('next: Rebuild on main', 'next: outdated') }, 'sim');
      const refresh = await tickLand(deps);
      const refreshed = listChecklist(version);
      if (refresh.repairCells?.outcomes[0]?.action !== 'promoted' || refreshed.items[0]?.body !== cell.body)
        return simWorldFailure('routing refresh changed notes or left stale instructions', JSON.stringify(refreshed.items));
      await tickLand(deps);
      if (listChecklist(version).history.length !== refreshed.history.length) return simWorldFailure('duplicate write', cell.id);
      const observed = (body: string | undefined) => !body ? 'no cell' :
        body.includes('Rebuild on main and preserve both changes: src/a.ts') ? 'rebuild' :
        body.includes('the author is the only repairer') ? 'author repair' : `other body ${JSON.stringify(body)}`;
      // C1/U1: 24 independent semantic reworks enter together, before the inactivity boundary.
      const prs: PrInfo[] = Array.from({ length: 24 }, (_, i) => ({ ...pr, number: 51000 + i,
        head: (i + 1).toString(16).padStart(40, '0'), headRef: `orphan-${i}` }));
      for (const p of prs) appendRepairRow(root, { at: '2026-12-04T23:00:00Z', pr: p.number, head: p.head,
        result: 'rework', engineHash: loadRepairPolicy()!.engineHash!, why: 'own-file hunks left: src/a.ts' });
      deps.listPrs = async () => prs;
      deps.prNow = async n => prs.find(p => p.number === n) ?? null;
      now = new Date('2026-12-04T23:59:59Z');
      for (let i = 0; i < 24; i++) await tickLand(deps);
      const before = listChecklist(version).items;
      for (const p of prs) {
        const item = before.find(x => x.id === `LAND-REPAIR-${p.number}`);
        if (!item?.body?.includes('the author is the only repairer'))
          return simWorldFailure(`E1 PR #${p.number} before N hours: expected author repair, observed ${observed(item?.body)}`, '');
      }
      // A valid author lease protects the first PR even when its last push is old.
      const leasePath = join(root, 'nexus', 'cell-writer-leases.jsonl');
      writeFileSync(leasePath, JSON.stringify({ version, cell: `LAND-REPAIR-${prs[0]!.number}`, seat: 'WR',
        worktree: '/sim/writer', head: prs[0]!.head, startedAt: '2026-12-05T00:00:00Z',
        endedAt: null, lastReceiptAt: null, lastReceipt: null }) + '\n');
      now = new Date('2026-12-05T00:00:00Z');
      // All these PRs share the author, so the active seat protects every one of them.
      await tickLand(deps);
      const leased = listChecklist(version).items.find(x => x.id === `LAND-REPAIR-${prs[0]!.number}`);
      if (!leased?.body?.includes('the author is the only repairer'))
        return simWorldFailure(`E1 active lease: expected author repair, observed ${observed(leased?.body)}`, '');
      for (const p of prs) {
        const item = listChecklist(version).items.find(x => x.id === `LAND-REPAIR-${p.number}`);
        if (!item?.body?.includes('the author is the only repairer'))
          return simWorldFailure(`C1 PR #${p.number} with active author lease: expected author repair, observed ${observed(item?.body)}`, '');
      }
      writeFileSync(leasePath, '');
      for (let i = 0; i < 24; i++) await tickLand(deps);
      const after = listChecklist(version).items;
      for (const p of prs) {
        const item = after.find(x => x.id === `LAND-REPAIR-${p.number}`);
        if (!item?.body?.includes('Rebuild on main and preserve both changes: src/a.ts'))
          return simWorldFailure(`C1 PR #${p.number} after N hours without push or lease: expected rebuild, observed ${observed(item?.body)}`, '');
      }
      // U1 independently drives another 24 PRs through the shipped tick and board port.
      const universePrs = prs.map((p, i) => ({ ...p, number: 52000 + i, headRef: `universe-${i}` }));
      for (const p of universePrs) appendRepairRow(root, { at: '2026-12-04T23:00:00Z', pr: p.number, head: p.head,
        result: 'rework', engineHash: loadRepairPolicy()!.engineHash!, why: 'own-file hunks left: src/a.ts' });
      deps.listPrs = async () => universePrs;
      deps.prNow = async n => universePrs.find(p => p.number === n) ?? null;
      now = new Date('2026-12-04T23:59:59Z');
      for (let i = 0; i < 24; i++) await tickLand(deps);
      now = new Date('2026-12-05T00:00:00Z');
      for (let i = 0; i < 24; i++) await tickLand(deps);
      const universeBoard = listChecklist(version).items;
      for (const p of universePrs) {
        const item = universeBoard.find(x => x.id === `LAND-REPAIR-${p.number}`);
        if (!item?.body?.includes('Rebuild on main and preserve both changes: src/a.ts') || item.body.includes('the author is the only repairer'))
          return simWorldFailure(`U1 live tick PR #${p.number}: expected rebuild instead of author repair, observed ${observed(item?.body)}`, '');
      }
      ctx.recorder.event('repair-transition', { id: cell.id, outcomes: second.repairCells?.outcomes });
      return { ok: true };
    } finally {
      if (prev) setElanousConfigDir(prev, source);
      else resetElanousConfigDir();
    }
  },
}];
