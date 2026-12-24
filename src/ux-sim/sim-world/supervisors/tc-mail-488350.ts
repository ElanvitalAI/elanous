// The real WATCH recipe requests a real repair-lane run. Only GitHub and the clock are simulated.
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { appendRepairRow, loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { openTriggerRegistry, registerTrigger, requestFire } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-488350', title: 'Open PR growth recovers after the landing repair',
  async run(ctx) {
    const root = ctx.universeRoot, start = Date.UTC(2026, 11, 23), minute = 60_000, head = 'a'.repeat(40);
    const policy = loadRepairPolicy();
    if (!policy) return simWorldFailure('repair policy unreadable');
    const db = openTriggerRegistry(root);
    try {
      registerTrigger(db, readTriggerDecl('graphs/triggers/landing-repair.yaml', process.cwd()), { now: new Date(start) });
      const prs: PrInfo[] = Array.from({ length: 1075 }, (_, i) => ({ number: i + 1, head, base: 'main', headRef: `sim/pr-${i + 1}`,
        state: i < 1023 ? 'OPEN' : 'CLOSED', draft: false, title: i >= 1023 && i < 1043 ? `SIM-CELL-${i + 1}` : `Other PR ${i + 1}`,
        author: 'fixture', files: [] }));
      const count = () => prs.filter(p => p.state === 'OPEN').length;
      const woken: string[] = [], repairs: string[] = [], closed: number[] = [];
      const io = {
        snapshot: { at: start, count: count() }, decisions: [], hosts: () => ['host-a', 'host-b'],
        git: (args: readonly string[]) => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '25' }),
        door: () => ({ rc: 0, out: '' }),
        surgery: {
          wake: (graph: string, reason: string, at: Date) => {
            if (graph !== 'landing-repair') return 'not registered';
            const fire = requestFire(db, graph, new Date(at), reason);
            if (!fire) return 'not requested';
            woken.push(graph); return true as const;
          },
          value: () => 'not asked', repair: (cell: { id: string }) => { repairs.push(cell.id); return cell.id; },
        },
      };
      const tick = (offset: number, measured: number | null = count()) => {
        const at = start + offset * minute;
        writeJsonAtomic(join(root, 'loop-agents/heal/last-tick.json'), { at: new Date(at).toISOString() });
        io.snapshot = { at, count: measured ?? count() };
        return catchTick(root, at, measured === null ? { ...io, snapshot: null } : io);
      };
      const episode = () => readJson<{ episodes: Record<string, { status: string; evidence: string; owner: string; recipe: { actions: string[] } }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'))?.episodes['Open PR growth:open-prs'];
      tick(0);
      for (const p of prs.slice(1023)) p.state = 'OPEN';
      const candidates = prs.slice(1023, 1043);
      for (const p of candidates) appendRepairRow(root, { at: new Date(start + 60 * minute).toISOString(), pr: p.number, head: p.head,
        synthetic: true, result: 'needs-rebuild', why: 'repair budget exhausted' });
      tick(60);
      const found = episode();
      const growth = found?.evidence === '1023 to 1075' && found.status === 'open' && found.owner === 'TC';
      const strategy = found?.recipe.actions[0] === 'wake:landing-repair' && woken.length === 1 && repairs.length > 0;
      tick(60);
      const once = woken.length === 1;
      const landed = candidates.map((p, i) => ({ pr: 2000 + i, cells: [p.title] }));
      const run = () => repairRun({ stateRoot: root, now: new Date(start + 61 * minute), prs: prs.filter(p => p.state === 'OPEN'), policy,
        synthetic: true, incident: null, behind: () => null, repair: () => { throw new Error('unexpected repair'); }, post: () => {},
        rebuild: { base: 'main', landed: () => landed, knownCells: () => candidates.map(p => p.title),
          close: (p: PrInfo) => { const row = prs.find(x => x.number === p.number); if (!row || row.state !== 'OPEN') return false; row.state = 'CLOSED'; closed.push(row.number); return true; },
          launch: async () => { throw new Error('unexpected rebuild'); } } });
      const lane = woken.length === 1 ? await run() : null;
      const after = count();
      const replay = lane ? await run() : null;
      const repair = lane?.rebuildActions.filter(a => a.action === 'closed').length === 20 && after === 1055 && closed.length === 20 && replay?.rebuildActions.length === 0;
      tick(65, null);
      const unknown = episode()?.status === 'open';
      tick(120);
      const recovered = episode()?.status === 'closed' && count() === 1055;
      ctx.recorder.event('growth-recovery', { growth, strategy, once, repair, unknown, recovered, closed: closed.length, after, status: episode()?.status });
      if (!growth || !strategy || !once || !repair || !unknown || !recovered)
        return simWorldFailure(`growth=${growth} strategy=${strategy} once=${once} repair=${repair} unknown=${unknown} recovered=${recovered} closed=${closed.length} after=${after}`);
      return { ok: true };
    } finally { db.close(); }
  },
}];
