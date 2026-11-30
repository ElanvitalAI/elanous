// kit/stage-ledger/work-claim-cli — `eln work claim <cell>` live: the board = --version, else the first walked board (working
// board → next scheduled · kit/work-pull board walk) that carries the cell · the live deps of `eln work next` · one line out.
import { workClaim } from './work-claim.js';

export async function runWorkClaimCli(cellId: string, opts: { seat?: string; version?: string; scope?: string; json?: boolean }): Promise<number> {
  const { resolveSeatId } = await import('../../tui/seat-mail-boot.js');
  const seat = (opts.seat ?? process.env.ELANOUS_TRACK ?? resolveSeatId(process.cwd()) ?? '').trim().toUpperCase();
  if (!seat) { console.error('work claim: no seat (run from seats/<SEAT>, set ELANOUS_TRACK, or pass --seat)'); return 2; }
  const { liveWorkNextBoards } = await import('../work-pull/board-walk-live.js');
  const boards = liveWorkNextBoards(seat, opts.version ? { version: opts.version } : {});
  const version = boards.versions.find((v) => boards.depsFor(v).cells().some((c) => c.id === cellId.trim())) ?? boards.versions[0]!;
  const result = workClaim(seat, cellId, boards.depsFor(version), opts.scope ? { scope: opts.scope } : {});
  if (result.code === 0) { try { (await import('../dev-review/live.js')).onWorkClaimed(result, version); } catch { /* review never blocks a claim */ } }
  if (opts.json) console.log(JSON.stringify({ ...result, version }));
  else console.log(`${result.line}${result.code === 0 ? ` (board ${version})` : ''}`);
  return result.code;
}
