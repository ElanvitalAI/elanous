// COUNCIL-MEETS-ON-WHAT-IT-HAS: 12-23, HQ load 60. Four flow meetings in a row died in their first step («Overlap tick budget exhausted»),
// each starting its git reads from nothing, and the pipeline meeting died measuring the stage table again while a table lay ready.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareOverlapWalk } from '../../../kit/feature-overlap/live.js';
import { hotSplitCandidates, openRegistrations, windowHeat, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy } from '../../../kit/feature-overlap/index.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runFlowNode } from '../../../kit/flow-council/node.js';
import { runCouncilNode } from '../../../kit/pipeline-council/node.js';
import { readActs } from '../../../kit/pipeline-council/acts.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COUNCIL-MEETS-ON-WHAT-IT-HAS', title: 'A slow HQ shortens what a council reads, not whether it meets',
  async run({ universeRoot: root, recorder }) {
    const now = Date.parse('2026-12-23T01:46:00Z'), iso = (min: number) => new Date(now - min * 60_000).toISOString();
    // the flow meeting: the time is up after the second git read
    const walk = (onBudget?: 'skip') => {
      let calls = 0;
      const w = prepareOverlapWalk({ stateRoot: root, repo: root, slug: null, nowMs: now, fetch: false, ...(onBudget ? { onBudget } : {}),
        git: () => { calls++; return { status: 0, out: '' }; },
        gitSnapshot: { mainSha: 'f'.repeat(40), prHeads: { 1: '1'.repeat(40), 2: '2'.repeat(40), 3: '3'.repeat(40) } },
        openPrs: [1, 2, 3].map(number => ({ number, headRefOid: String(number).repeat(40), title: `p${number}`, body: '', isDraft: false, state: 'OPEN', files: [{ path: `src/${number}.ts` }], updatedAt: iso(5) })) as never,
      }, () => (calls >= 2 ? 0 : 1000));
      try { const r = w.finish(w.cars.map(c => c.measure())); return { prs: r.map.nodes.filter(n => n.pr).map(n => n.pr), unread: r.unread }; }
      catch (e) { return String((e as Error).message); }
    };
    // the pipeline meeting: the table is older than a fresh one
    const meet = async (dir: string, minutesOld: number) => {
      const home = join(root, dir); let measured = 0;
      mkdirSync(join(home, 'stage-capacity'), { recursive: true });
      writeFileSync(join(home, 'stage-capacity/latest.json'), JSON.stringify({ at: iso(minutesOld), stages: [{ id: 'judge', owner: 'JUDGE-BUTLER', lever: 'judge-evidence-rerequest', value: 0, target: 25, queue: 40, red: true, why: 'judge 0' }], verdict: 'red' }));
      const io = { now: () => now, landTarget: () => 50, readSources: async () => ({}), capacity: () => [], post: () => {},
          output: { git: () => { measured++; return ''; }, pulls: () => { measured++; return []; } },
        acts: () => ({ said: () => [], taken: () => false, order: () => {}, value: async () => null, cell: () => ({ id: 'REPAIR', taken: false }) }) } as never, input = { vars: { stateRoot: home } };
      const g = await runCouncilNode({ nodeInput: { operation: 'gather' }, input, outputs: {} }, io) as unknown as { pipeline: { at: string; stages: unknown[] }; board: string; cannot_tell: string };
      await runCouncilNode({ nodeInput: { operation: 'prescribe' }, input, outputs: { gather: g as never } }, io);
      const carried = readActs(join(home, 'cos/council')).length; // what a later meeting will judge
      return { carried, again: g.pipeline.at === iso(0) || measured > 0, at: g.pipeline.at, says: /table \d+ min old/u.exec(g.board)?.[0] ?? '', cannotTell: g.cannot_tell };
    };
    // Two flow meetings through the real door, half an hour apart, where the diffs of `slow` PRs start and time out. The second one reads the first one's decision.
    const flow = async (dir: string, slow: number) => {
      const home = join(root, dir), sha = (n: number) => String(n).repeat(40);
      for (const d of ['land-graph/train', 'home/.elanous']) mkdirSync(join(home, d), { recursive: true });
      writeFileSync(join(home, 'land-graph/train/hq-lane.queue'), '1|ready\n2|ready\n');
      const env = { dir: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE, home: process.env.HOME };
      const before = getElanousConfigDirOverride(), origin = getElanousConfigDirOverrideSource();
      process.env.ELANOUS_STATE_DIR = home; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; process.env.HOME = join(home, 'home'); setElanousConfigDir(home);
      try {
        const git = (_: string, args: readonly string[], __: number, opts?: { input?: string }) => {
          if (args[0] === 'cat-file') return { status: 0, out: (opts?.input ?? '').trim().split('\n').map(s => `${s} commit`).join('\n') };
          if (args[0] === 'merge-tree') return { status: 1, out: 'tree\0hot.ts\0' };
          if (args[0] === 'diff' && args.some(a => [1, 2, 3].slice(0, slow).some(n => a.includes(sha(n))))) return { status: null, out: '' };
          return { status: 0, out: args[0] === 'diff' ? 'hot.ts\n' : '' };
        };
        const meetAt = async (at: number) => {
          const input = { vars: { stateRoot: home } };
          const outside: Parameters<typeof runFlowNode>[5] = { repo: home, slug: null, git, left: () => 1000, gitSnapshot: { mainSha: 'f'.repeat(40), prHeads: { 1: sha(1), 2: sha(2), 3: sha(3) } },
            openPrs: [1, 2, 3].map(number => ({ number, headRefOid: sha(number), title: `p${number}`, body: '', isDraft: false, state: 'OPEN', files: [{ path: 'hot.ts' }], updatedAt: new Date(at).toISOString() })) as never };
          const g = await runFlowNode({ nodeInput: { operation: 'gather' }, input, outputs: {} }, at, undefined, undefined, undefined, outside) as never as { prior: { status: string; misses: number }[] };
          const act = await runFlowNode({ nodeInput: { operation: 'act' }, input, outputs: { gather: g as never, chair: { choice: 'land-order', rationale: 'one file' } } }, at) as { outcome: string };
          return { act: act.outcome, prior: g.prior.map(d => [d.status, d.misses]) };
        };
        const first = await meetAt(now), second = await meetAt(now + 60 * 60_000);
        const row = JSON.parse(readFileSync(join(home, 'flow-council/decisions.jsonl'), 'utf8').split('\n')[0]!) as { cannotTell?: string };
        return { first: first.act, says: row.cannotTell ?? '', next: second.prior };
      } finally {
        if (before) setElanousConfigDir(before, origin); else resetElanousConfigDir();
        for (const [k, v] of [['ELANOUS_STATE_DIR', env.dir], ['ELANOUS_STATE_DIR_SOURCE', env.source], ['HOME', env.home]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    };
    // Read the shared list through the shipped deadline entry, not an injected openPrs array.
    const listRoot = join(root, 'shared-list'), sha = (n: number) => String(n).repeat(40);
    const listFile = snapshotPath(listRoot, { slug: 'example/repo', cwd: listRoot });
    mkdirSync(join(listRoot, 'gh-governor'), { recursive: true });
    const prs = [1, 2, 3].map(number => ({ number, headRefOid: sha(number), title: `p${number}`, body: '', state: 'OPEN', changedFiles: 2,
      files: [{ path: 'src/all.ts' }, { path: `src/${number}.ts` }], updatedAt: iso(5) }));
    writeFileSync(listFile, JSON.stringify({ v: 1, fetchedAt: now - 5 * 60_000, prs }));
    let listDiffs = 0;
    const listWalk = prepareOverlapWalk({ stateRoot: listRoot, repo: listRoot, slug: 'example/repo', governorPolicy: null, nowMs: now, fetch: false, onBudget: 'skip',
      gitSnapshot: { mainSha: 'f'.repeat(40), prHeads: { 1: sha(1), 2: sha(2), 3: sha(3) } },
      git: (_cwd, args, _timeout, opts) => args[0] === 'cat-file'
        ? { status: 0, out: (opts?.input ?? '').trim().split('\n').map(s => `${s} commit`).join('\n') }
        : args[0] === 'diff' ? (listDiffs++, { status: null, out: '' }) : { status: 0, out: '' },
    }, () => 1000);
    const listResult = listWalk.finish(listWalk.cars.map(car => car.measure()));
    if (listDiffs !== 0) return { ok: false, diff: `C1 expected 0 git diffs for complete listed files, observed ${listDiffs}` };
    const listedNodes = listResult.map.nodes.filter(n => n.pr).map(n => [n.pr, n.files]).sort((a, b) => Number(a[0]) - Number(b[0]));
    const expectedListedNodes = [1, 2, 3].map(n => [n, [`src/${n}.ts`, 'src/all.ts']]);
    if (JSON.stringify(listedNodes) !== JSON.stringify(expectedListedNodes)) return { ok: false, diff: `C1 listed PR files wrong: expected ${JSON.stringify(expectedListedNodes)}, observed ${JSON.stringify(listedNodes)}` };
    const idToPr = new Map(listResult.map.nodes.map(n => [n.id, n.pr]));
    const pairs = listResult.map.edges.map(e => [idToPr.get(e.a), idToPr.get(e.b), e.files]).sort((a, b) => Number(a[0]) - Number(b[0]) || Number(a[1]) - Number(b[1]));
    const expectedPairs = [[1, 2, ['src/all.ts']], [1, 3, ['src/all.ts']], [2, 3, ['src/all.ts']]];
    if (JSON.stringify(pairs) !== JSON.stringify(expectedPairs)) return { ok: false, diff: `C1 overlap pairs wrong: expected ${JSON.stringify(expectedPairs)}, observed ${JSON.stringify(pairs)}` };
    const expectedUnread = { heads: 0, of: 3 };
    if (JSON.stringify(listResult.unread) !== JSON.stringify(expectedUnread)) return { ok: false, diff: `C1 unread PR count wrong: expected ${JSON.stringify(expectedUnread)}, observed ${JSON.stringify(listResult.unread)}` };
    const asOf = listResult.unmeasured.filter(s => s.startsWith('open PR list as of'));
    const expectedAsOf = [`open PR list as of ${iso(5)}`];
    if (JSON.stringify(asOf) !== JSON.stringify(expectedAsOf)) return { ok: false, diff: `E1 old list time wrong: expected ${JSON.stringify(expectedAsOf)}, observed ${JSON.stringify(asOf)}` };
    // The historical-scale ledger is synthetic, not the unavailable HQ installation. Lift the
    // production tick cap only so that the entire candidate set can be compared.
    const splitPolicy = { ...loadOverlapPolicy().hotFileSplit, maxCellsPerTick: 2000 };
    const ledger: HotSplitRow[] = [];
    for (let i = 0; i < 1040; i++) for (let j = 0; j < 135; j++) {
      ledger.push({ kind: 'heat', file: `src/file-${String(i).padStart(4, '0')}.ts`, at: new Date(now - (j % 3) * 86_400_000 - 1000).toISOString(), weight: 1, pairs: ['a × b', 'b × c'] });
    }
    // Independent old-style full-ledger walk, including the production window and exclusion rules.
    const open = new Set(openRegistrations(ledger).map(r => r.file));
    const files = [...new Set(ledger.filter(r => r.kind === 'heat').map(r => r.file))];
    const reference = files.filter(file => !open.has(file)).map(file => {
      const lastSplit = ledger.reduce((m, r) => r.kind === 'split' && r.file === file ? Math.max(m, Date.parse(r.at)) : m, -Infinity);
      return { file, heat: windowHeat(ledger, file, Math.max(now - splitPolicy.windowDays * 86_400_000, lastSplit), now) };
    }).filter(c => c.heat.weight >= splitPolicy.minWeightSum && c.heat.days >= splitPolicy.minDays && c.heat.pairs.length >= splitPolicy.minPairs)
      .sort((a, b) => b.heat.weight - a.heat.weight || (a.file < b.file ? -1 : 1)).slice(0, splitPolicy.maxCellsPerTick);
    if (reference.length !== 1040) return { ok: false, diff: `E1 full walk expected 1040 candidates, observed ${reference.length}` };
    // Counting file-field accesses catches a per-file rescan independent of host speed. It
    // observes the actual rows read by the shipped function, not a substitute implementation.
    let reads = 0;
    const observedRows = ledger.map(row => new Proxy(row, { get(target, key, receiver) { if (key === 'file') reads++; return Reflect.get(target, key, receiver); } }));
    for (let round = 0; round < 3; round++) {
      reads = 0;
      const start = performance.now();
      const candidates = hotSplitCandidates(observedRows, splitPolicy, now);
      const ms = performance.now() - start;
      recorder.event('hot-split.gather', { round: round + 1, ms, reads, candidates: candidates.length, rows: ledger.length });
      if (candidates.length !== 1040) return { ok: false, diff: `E1 round ${round + 1} expected 1040 candidates, observed ${candidates.length}` };
      // A literal anchor is independent of windowHeat, which the full-walk reference also calls.
      const first = candidates[0];
      if (!first || first.file !== 'src/file-0000.ts' || first.heat.weight !== 3 || first.heat.days !== 3 || JSON.stringify(first.heat.pairs) !== JSON.stringify(['a × b', 'b × c']) || first.heat.byDay['2026-12-23'] !== 1 || first.heat.byDay['2026-12-22'] !== 1 || first.heat.byDay['2026-12-21'] !== 1 || Object.keys(first.heat.byDay).length !== 3) return { ok: false, diff: `E1 round ${round + 1} first candidate disagrees with literal three-day ledger: ${JSON.stringify(first)}` };
      if (JSON.stringify(candidates) !== JSON.stringify(reference)) return { ok: false, diff: `E1 round ${round + 1} expected candidates equal to full per-file walk, observed different candidate details or order` };
      if (reads > ledger.length * 10) return { ok: false, diff: `C1 round ${round + 1} expected at most ${ledger.length * 10} file reads, observed ${reads}` };
      if (ms >= 90_000) return { ok: false, diff: `C1 round ${round + 1} expected gather under 90000 ms, observed ${ms.toFixed(1)} ms` };
    }
    const seen = { throws: walk(), skip: walk('skip'), fresh: await meet('fresh', 5), old: await meet('old', 40), veryOld: await meet('very-old', 300), most: await flow('most', 2), few: await flow('few', 1) };
    const expectedCutUnread = { heads: 2, of: 3 };
    const observedCutUnread = typeof seen.skip === 'string' ? undefined : seen.skip.unread;
    if (JSON.stringify(observedCutUnread) !== JSON.stringify(expectedCutUnread)) return { ok: false, diff: `U1 unread PR count wrong: expected ${JSON.stringify(expectedCutUnread)}, observed ${JSON.stringify(observedCutUnread)}` };
    recorder.event('council.meets', seen);
    const want = { throws: 'Overlap tick budget exhausted', skip: { prs: [1, 2, 3], unread: { heads: 2, of: 3 } },
      fresh: { carried: 1, again: false, at: iso(5), says: '', cannotTell: '' }, old: { carried: 1, again: false, at: iso(40), says: 'table 40 min old', cannotTell: '' }, veryOld: { carried: 0, again: false, at: iso(300), says: 'table 300 min old', cannotTell: 'The stage table is 300 min old' }, most: { first: 'ok', says: '2 of 3 PRs were not read', next: [] }, few: { first: 'ok', says: '', next: [['unfulfilled', 1]] } };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `Council meeting result wrong: expected ${JSON.stringify(want)}, observed ${JSON.stringify(seen)}` };
  },
}];
