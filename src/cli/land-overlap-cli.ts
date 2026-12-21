// `eln land overlap` — FEATURE-OVERLAP-MAP (대표 11-29 22:1x): the in-progress feature overlap map, computed now from the ledgers
// (kit/feature-overlap · no store). Table: pair · stages · weight · basis · next action (owner). Read-only — the train manager acts.
import type { Command } from 'commander';

export function registerLandOverlapCommand(land: Command): void {
  land.command('overlap').description('Feature overlap map — in-progress features (claimed → wip → PR → ready → landing queue) that touch the same files · symbols · real merge-tree conflicts, weighted by stage and liveness (read-only)')
    .option('--pr <n>', 'show workers, PRs and shared files for this open PR')
    .option('--cell <id>', 'only the overlaps a claim of this cell joins (FEATURE-OVERLAP-AT-CLAIM)')
    .option('--no-fetch', 'never fetch a missing queued PR head (objects only · no ref is written either way)')
    .option('--json')
    .action(async (o: { pr?: string; cell?: string; fetch?: boolean; json?: boolean }) => {
      try {
        const live = await import('../kit/feature-overlap/live.js');
        const kit = await import('../kit/feature-overlap/index.js');
        const { map, unmeasured } = live.liveOverlapMap({ fetch: o.fetch !== false });
        if (o.pr) {
          const pr = Number(o.pr);
          const mine = map.nodes.find(n => n.pr === pr);
          if (!mine) throw new Error(`#${o.pr} missing from open inventory. ${unmeasured.join(' ')}`);
          const touches = map.edges.filter(e => e.files.length && (e.a === mine.id || e.b === mine.id)).map(e => {
            const peer = map.nodes.find(n => n.id === (e.a === mine.id ? e.b : e.a))!;
            return { id: peer.id, who: peer.writer || peer.author || peer.seat, files: e.files, level: e.level };
          });
          console.log(o.json ? JSON.stringify({ pr, peers: kit.overlapPeersOf(map, pr), touches, unmeasured }) :
            [`#${pr} overlaps`, ...touches.map(t => `${t.level} ${t.id} ${t.who ?? ''} · ${t.files.join(', ')}`),
              ...(!touches.length ? ['No shared files found'] : []), ...unmeasured].join('\n'));
          return;
        }
        if (o.cell) { const edges = kit.claimOverlaps(map, o.cell); console.log(o.json ? JSON.stringify({ cell: o.cell, edges }) : edges.map(e => `${e.level} ${e.weight.toFixed(3)} ${e.a} × ${e.b} · ${e.basis} → ${e.next}`).join('\n') || `${o.cell}: no overlap`); return; }
        console.log(o.json ? JSON.stringify({ ...map, unmeasured }) : [...kit.overlapTable(map), ...(unmeasured.length ? [`unmeasured: ${unmeasured.join(' · ')}`] : [])].join('\n'));
      } catch (e) { console.error(`land overlap: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
}
