// CONDUCTOR-LENDS-A-CHUNK — the ports of lend-chunk.ts at HQ. The first work is the measuring of cells: independent pieces, no product file is changed.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { dirname } from 'node:path';
import { carryChunk } from '../grid/carry-live.js';
import { envelopeId } from '../grid/envelope.js';
import { hostPathAbsolute } from '../../worker/host-layout.js';
import type { ConductorDeps } from './graph-nodes.js';
import type { LendPorts } from './lend-chunk.js';
import type { ChunkRow } from './lend-policy.js';

const lines = (path: string): string[] => readFileSync(path, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
/** One line for each cell the grid has or had; an ended one names its commit. */
export const takenText = (rows: readonly ChunkRow[]): string => rows.flatMap(r => Object.keys(r.goals).flatMap(g => !r.end ? [g] : g in (r.ended ?? {}) ? [`${g}\t끝남\t${r.ended![g] ?? '커밋 없음'}`] : [])).map(l => `${l}\n`).join('');

export function liveLend(fresh: () => ConductorDeps, ports?: { evidenceOf?: (cell: string) => string | undefined }): LendPorts {
  const d = fresh(), lend = d.policy.grid.lend, root = dirname(dirname(d.dir));
  /* eslint-disable-next-line @typescript-eslint/no-require-imports */
  const { seatStateRoot } = require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js');
  const at = (path: string): string => path.replace('{seatState}', process.env.ELANOUS_SEAT_STATE ?? seatStateRoot()), repo = at(d.policy.ship.cwd);
  const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: d.policy.ship.timeoutSec * 1000 });
  return {
    load: () => loadavg()[0]!,
    wait: ms => new Promise(ok => { setTimeout(ok, ms); }),   // the wait: one round a minute, so a captain and its seats are not asked more often
    carry: (ask, say, wait) => carryChunk(root, ask, say, wait),
    keepFor: (goal, head) => git('push', '-q', hostPathAbsolute(d.checkpoint!.hq.store), `+${head}:${d.checkpoint!.hq.fetchRefPrefix}grid/${goal}`).status === 0,
    tell: rows => { const path = at(lend.taken); writeFileSync(`${path}.tmp`, takenText(rows)); renameSync(`${path}.tmp`, path); },
    work: async (taken, o) => {
      const cells = at(lend.cells), busy = at(lend.busy); if (!existsSync(cells)) return `nobody gave the grid cells yet (${cells})`;
      if (!existsSync(busy)) return `which cells are measured elsewhere is not known (${busy})`;   // not known is not none
      const { makeGreenChunk } = await import('../grid/green-chunk.js'), { boardEvidence } = await import('../../release-loop/board-evidence.js'), { opsNumber } = await import('../ops-values/reader.js'), { undoStoreRoot } = await import('../undo-records/store.js');
      const elsewhere = new Set(lines(busy)), names = lines(cells).filter(c => !taken.has(c) && !elsewhere.has(c)), atOnce = o.pieces * opsNumber('grid-green-measure.yaml#piece_cells'); if (!names.length) return 'every cell on the list is measured or has a body';
      // Every server has the commit of the installed build, so no piece waits for main there.
      const build = /\/versions\/[^/]*-([0-9a-f]{12})\//u.exec(import.meta.dir)?.[1], base = git('rev-parse', build ? `${build}^{commit}` : 'refs/remotes/origin/main'); if (base.status !== 0) return `the start commit could not be read: ${base.stderr.trim().slice(0, 160)}`;
      const locked = lines(at(lend.locked)).map(l => JSON.parse(l) as Parameters<typeof makeGreenChunk>[0]['locked'][number]);
      const evidenceOf = ports?.evidenceOf ?? await boardEvidence(undefined), no: string[] = [];
      // Cells that cannot be measured, or are already, stay on the list. They must not stand in front of the others for ever.
      for (let i = 0; i < names.length; i += atOnce) {
        const made = makeGreenChunk({ repo, stateRoot: undoStoreRoot(), base: base.stdout.trim(), batch: o.batch, captain: o.captain, places: o.places, names: names.slice(i, i + atOnce), busy: [...elsewhere, ...taken], locked, evidenceOf });
        const envelopes = made.chunk.envelopes.slice(0, o.pieces); no.push(...made.omitted.map(x => `${x.cell} ${x.reason}`));
        if (envelopes.length) return { chunk: { ...made.chunk, envelopes }, goals: Object.fromEntries(envelopes.map(e => [envelopeId(e), e.measurement!.locked.map(c => c.cell)])) };
      }
      return `none of ${names.length} cells can be measured: ${no.slice(0, 3).join(', ')}`;
    },
  };
}
