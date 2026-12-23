// BRD reconciles the ordered ledger with checklist completion independently of the stock KPI.
// The move event is also a restart receipt if tier or roster persistence fails after a pull.
import { releaseLedgerRoot, sameInstanceRoot } from '../../instance/resolve.js';
import { listChecklist, setItems, setMust, type ChecklistItem } from '../../release-loop/checklist.js';
import { boardPullDecision, loadBoardPullPolicy } from '../../release-loop/board-pull.js';
import { BACKLOG_VERSIONS, seatMoveMany, versionOrder } from '../../release-loop/placement.js';
import { listSchedules } from '../../release-loop/release-schedule.js';
import { loadPullPolicy, priorityRankOf, pullClass, readRoster, writeRoster } from './index.js';

const reason = 'BRD roster refill';
type Boards = { current: string; next: string | null; later?: readonly string[] };

export function rosterRefill(root: string, { current, next, later }: Boards) {
  const ledger = readRoster(root);
  const lists = ledger ? [ledger, ...ledger.rows ?? []] : [];
  // Right after the cut the new board has no list yet: it starts from the newest earlier one, whose open cells moved here with it.
  const row = lists.find(r => r.version === current)
    ?? lists.filter(r => r.cells.length && versionOrder(r.version, current) < 0).sort((a, b) => versionOrder(b.version, a.version))[0];
  if (!row || (!row.cells.length && row.by !== 'BRD') || !sameInstanceRoot(root, releaseLedgerRoot())) return;
  const policy = loadPullPolicy();
  const sizes = policy.roster;
  if (!sizes || !sizes.main) return;
  const cap = sizes.main + sizes.reserve;
  const board = listChecklist(current);
  const present = new Map(board.items.map(c => [c.id, c]));
  const active = (c: ChecklistItem | undefined): c is ChecklistItem => !!c && c.status !== 'done' && c.status !== 'green';
  const ids = new Set(row.cells);
  for (const e of board.history) {
    if (e.field === 'move' && e.by === 'BRD' && e.reason?.startsWith(reason) && e.at >= (row.at ?? '')) ids.add(e.id);
  }
  const kept = [...ids].map(id => present.get(id)).filter(active);
  const batches = new Map<string, ChecklistItem[]>();
  const cells = [...kept];
  if (cells.length < cap && next) {
    const rows = listSchedules().sort((a, b) => versionOrder(a.version, b.version));
    const snapshots = new Map(rows.map(r => [r.version, r.version === current ? board.items : listChecklist(r.version).items]));
    const door = loadBoardPullPolicy();
    for (const from of [next, ...later ?? []]) {
      if (cells.length >= cap) break;
      const candidates = [...snapshots.get(from) ?? []].sort((a, b) =>
        priorityRankOf(a.priority, policy) - priorityRankOf(b.priority, policy) || a.id.localeCompare(b.id));
      for (const c of candidates) {
        if (cells.length >= cap) break;
        if (present.has(c.id) || c.writer || c.claimedBy || pullClass(c, policy) === 'never') continue;
        const allowed = boardPullDecision({ id: c.id, from, to: current, seat: 'BRD', rows, snapshots,
          backlog: BACKLOG_VERSIONS, released: board.released, now: Date.now(), order: versionOrder, policy: door });
        if (!allowed?.ok) continue;
        present.set(c.id, c);
        cells.push(c);
        const batch = batches.get(from) ?? [];
        batch.push(c);
        batches.set(from, batch);
      }
    }
  }

  // Preserve explicit MUST designations and fill their vacancies in OP rank order.
  const must = new Set(cells.filter(c => c.must).map(c => c.id));
  const main = cells.filter(c => must.has(c.id));
  if (main.length > sizes.must) {
    const why = 'BRD roster exceeds MUST policy · OP review required';
    return { review: true, why, apply: () => ({ ok: false, line: why }) };
  }
  // A person's list longer than the roster size has nothing to fill. Written back at that size, it would lose the order of every cell
  // after it (12-23: a list of 1,226 would keep 150 ranks).
  if (row.by !== 'BRD' && kept.length > cap) return;
  for (const c of cells) {
    if (main.length >= sizes.main) break;
    if (!must.has(c.id)) main.push(c);
    if (must.size < sizes.must) must.add(c.id);
  }
  const mainIds = new Set(main.map(c => c.id));
  const ordered = cells.filter(c => mainIds.has(c.id)).concat(cells.filter(c => !mainIds.has(c.id))).slice(0, cap);
  const rank = ordered.map(c => c.id);
  const promote = main.filter(c => c.reserve).map(c => c.id);
  const reserve = ordered.slice(sizes.main).filter(c => !c.reserve).map(c => c.id);
  const required = main.filter(c => must.has(c.id) && !c.must);
  if ((row.by === 'BRD' || rank.length <= sizes.main) && !promote.length && !reserve.length && !required.length && JSON.stringify(rank) === JSON.stringify(row.cells)) return;
  const why = `${reason} · ${current} active ${kept.length}/${cap} · pull ${cells.length - kept.length}`;
  return {
    review: false, why,
    apply(now: Date) {
      for (const [from, batch] of batches) {
        seatMoveMany(batch.map(c => c.id), from, current, 'BRD', why, { merged24h: 0 });
        // MUST is a board-local history event. Carry its terms to the destination.
        for (const c of batch) if (c.must) {
          setMust(current, c.id, { version: current, reason: c.must.reason, effect: c.must.effect }, 'BRD');
        }
      }
      if (promote.length) setItems(current, promote, { reserve: null }, 'BRD');
      if (reserve.length) setItems(current, reserve, { reserve: true }, 'BRD');
      for (const c of required) setMust(current, c.id, { version: current, reason: why, effect: 'Required for release' }, 'BRD');
      writeRoster(root, { version: current, cells: rank, by: 'BRD', nowMs: now.getTime() });
      return { ok: true, line: `${why} · MUST ${must.size} · main ${main.length} · reserve ${rank.length - main.length} · short ${cap - rank.length}` };
    },
  };
}
