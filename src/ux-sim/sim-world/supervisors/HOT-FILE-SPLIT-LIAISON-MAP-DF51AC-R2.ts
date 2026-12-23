import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { basename, dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { LIAISON_MAP_PATH, loadLiaisonMap, parseLiaisonMap } from '../../../kit/liaison/index.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HOT-FILE-SPLIT-LIAISON-MAP-DF51AC-R2';
const { fixture } = parse(readFileSync(new URL(`../../worlds/packs/supervisors/${id}.yaml`, import.meta.url), 'utf8'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'KPI and situation board edits stay local to their policy modules',
  async run(ctx) {
    const manifest = parse(readFileSync(LIAISON_MAP_PATH, 'utf8'));
    const path = join(ctx.universeRoot, basename(LIAISON_MAP_PATH));
    copyFileSync(LIAISON_MAP_PATH, path);
    const files = [...manifest.stage_imports, manifest.board_import, ...manifest.event_imports];
    for (const file of files) copyFileSync(join(dirname(LIAISON_MAP_PATH), file), join(ctx.universeRoot, file));
    const map = loadLiaisonMap(path);
    const stage = map?.kpiTree.stages.find(s => s.stage === fixture.stage);
    const board = map?.board?.find(b => b.key === fixture.boardKey);
    if (stage?.owner !== fixture.owner || stage?.measure !== fixture.measure || board?.owner !== fixture.boardOwner) {
      return { ok: false, reason: 'owner-or-measure-drift', diff: JSON.stringify({ stage, board }) };
    }

    // Structure receipt (the cell's done-when: lines · reference graph · cycles 0) and behaviour unchanged.
    const self = basename(LIAISON_MAP_PATH);
    const lines = Object.fromEntries([self, ...files].map(f => [f, readFileSync(join(ctx.universeRoot, f), 'utf8').split('\n').length - 1]));
    const IMPORTS = ['stage_imports', 'board_import', 'event_imports'];
    const refsOf = (doc: unknown): string[] => {
      if (!doc || Array.isArray(doc) || typeof doc !== 'object') return [];
      const out: string[] = [];
      for (const k of IMPORTS) {
        const v = (doc as Record<string, unknown>)[k];
        if (typeof v === 'string') out.push(v);
        else if (Array.isArray(v)) out.push(...v.filter((x): x is string => typeof x === 'string'));
      }
      return out;
    };
    const adj: Record<string, string[]> = { [self]: [...files] };
    for (const f of files) adj[f] = refsOf(parse(readFileSync(join(ctx.universeRoot, f), 'utf8')));
    let cycles = 0;
    const state = new Map<string, 1 | 2>();
    const dfs = (u: string) => {
      state.set(u, 1);
      for (const v of adj[u] ?? []) {
        if (state.get(v) === 1) cycles++;
        else if (!state.has(v)) dfs(v);
      }
      state.set(u, 2);
    };
    for (const node of Object.keys(adj)) if (!state.has(node)) dfs(node);
    const graph = {
      manifest: self,
      edges: adj[self]!.length,
      leafEdges: files.reduce((sum, f) => sum + adj[f]!.length, 0),
      cycles,
    };
    const linesOk = Object.keys(lines).length === 7 && lines[self]! > 0 && lines[self]! <= 1250
      && files.every(f => lines[f]! > 0 && lines[f]! <= 100);
    // the same policy written inline (no imports) loads to the same map
    const inline = { ...manifest } as Record<string, unknown>;
    const rowsOf = (f: string) => parse(readFileSync(join(ctx.universeRoot, f), 'utf8')) as unknown[];
    inline.kpi_tree = { ...manifest.kpi_tree, stages: [...manifest.kpi_tree.stages, ...manifest.stage_imports.flatMap(rowsOf)] };
    inline.situation_board = rowsOf(manifest.board_import);
    inline.events = Object.assign({}, ...manifest.event_imports.map((f: string) => parse(readFileSync(join(ctx.universeRoot, f), 'utf8'))));
    for (const k of IMPORTS) delete inline[k];
    const inlinePath = join(ctx.universeRoot, 'liaison-inline.yaml');
    writeFileSync(inlinePath, stringify(inline));
    const same = isDeepStrictEqual(loadLiaisonMap(inlinePath), map);
    // a leaf pointing back at the manifest (the only way to close a cycle) is refused, for every import kind
    const back = (patch: (m: Record<string, unknown>) => void) => {
      const m = parse(readFileSync(path, 'utf8')) as Record<string, unknown>; patch(m);
      const p = join(ctx.universeRoot, 'liaison-cycle.yaml'); writeFileSync(p, stringify(m)); return loadLiaisonMap(p) === null;
    };
    const refused = [
      back(m => { m.stage_imports = [...(m.stage_imports as string[]), self]; }),
      back(m => { m.board_import = self; }),
      back(m => { m.event_imports = [...(m.event_imports as string[]), self]; }),
    ];
    // failure path: a split leaf that cannot be read → the map fails closed with an error naming that leaf (never a partial map)
    const readFail = files.map((file) => {
      const dir = join(ctx.universeRoot, `read-fail-${file}`);
      mkdirSync(dir);
      for (const f of [self, ...files]) copyFileSync(join(ctx.universeRoot, f), join(dir, f));
      rmSync(join(dir, file));
      const r = parseLiaisonMap(readFileSync(join(dir, self), 'utf8'), join(dir, self));
      return { file, map: r.map === null, named: r.errors.some(e => e.includes(file)) };
    });
    // failure path: empty input → the inline and the split map answer the same (empty manifest) · an empty leaf fails closed
    const emptyInline = parseLiaisonMap('', inlinePath);
    const emptySplit = parseLiaisonMap('', path);
    const emptySame = isDeepStrictEqual(emptyInline, emptySplit);
    const emptyLeafDir = join(ctx.universeRoot, 'empty-leaf');
    mkdirSync(emptyLeafDir);
    for (const f of [self, ...files]) copyFileSync(join(ctx.universeRoot, f), join(emptyLeafDir, f));
    writeFileSync(join(emptyLeafDir, manifest.board_import), '');
    const emptyLeaf = parseLiaisonMap(readFileSync(join(emptyLeafDir, self), 'utf8'), join(emptyLeafDir, self));
    const emptyLeafClosed = emptyLeaf.map === null && emptyLeaf.errors.some(e => e.includes(manifest.board_import));
    ctx.recorder.event('liaison-structure-receipt', { lines, graph, sameAsInline: same, cycleRefused: refused, readFail,
      empty: { same: emptySame, inline: emptyInline.errors, split: emptySplit.errors, leafClosed: emptyLeafClosed } });
    if (!same || !linesOk || graph.edges !== 6 || graph.leafEdges !== 0 || graph.cycles !== 0 || refused.some(r => !r)
      || readFail.some(r => !r.map || !r.named) || !emptySame || !emptyLeafClosed) {
      return { ok: false, reason: 'structure-receipt', diff: JSON.stringify({ lines, linesOk, graph, same, refused, readFail, emptySame, emptyLeafClosed }) };
    }

    const leaf = join(ctx.universeRoot, manifest.board_import);
    const rows = parse(readFileSync(leaf, 'utf8')) as Array<{ key: string; label: string }>;
    const label = `sim-${ctx.seed}`;
    rows.find(row => row.key === fixture.boardKey)!.label = label;
    writeFileSync(leaf, stringify(rows));
    if (loadLiaisonMap(path)?.board?.find(row => row.key === fixture.boardKey)?.label !== label) {
      return { ok: false, reason: 'board-edit-ignored', diff: label };
    }

    manifest.stage_imports.push(manifest.stage_imports[0]);
    writeFileSync(path, stringify(manifest));
    if (loadLiaisonMap(path) !== null) return { ok: false, reason: 'duplicate-stage-accepted', diff: JSON.stringify(files) };
    ctx.recorder.event('liaison-policy-modules', { files, stage: stage?.stage, board: board?.key });
    return { ok: true };
  },
}];
