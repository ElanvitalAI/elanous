import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { judgeCell } from '../../../judge-butler/done-when.js';
import { bindsCell } from '../../../land-graph/cell-link.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { collectLocalFacts, mergedPrsAtOnce, type LocalFactsDeps } from '../../../kit/pr-facts/local-batch.js';
import { orderedFactsRead } from '../../../kit/pr-facts/read-order.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { preserveSnapshotMeta } from '../../../kit/pr-facts/snapshot-meta.js';
import { butlerHome } from '../../../judge-butler/memory.js';
import { refusalDecision, refusalKey } from '../../../kit/judge-refusal-cache/index.js';
import { assessSimEvidence } from '../../../kit/requirement-judge/sim-evidence.js';
import type { runGhCliWithResult } from '../../../git-fs/gh-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function exercise(root: string): string[] {
  const failures: string[] = [];
  const check = (name: string, ok: boolean) => { if (!ok) failures.push(name); };
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 300_000 }).trim(); // source: #55043
  git('init', '-qb', 'main'); git('config', 'user.name', 'Scene'); git('config', 'user.email', 'scene@invalid');
  writeFileSync(join(repo, 'marker'), 'base'); git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'file'), 'landed'); git('add', '.'); git('commit', '-qm', 'landed'); const head = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', base);
  const count = 25; // source: #55043
  for (let pr = 1; pr <= count; pr++) git('update-ref', `refs/pull/${pr}/head`, head);
  const home = butlerHome(root), file = join(home, 'pr-meta.json'); mkdirSync(home, { recursive: true });
  const cells = Array.from({ length: count }, (_, i) => ({ id: `CELL-${i + 1}`, status: 'yellow', evidence: `pr:${i + 1}` }));
  const old = Object.fromEntries(cells.map((_, i) => [i + 1, { head, base, state: 'MERGED', files: ['file'], title: 'ordinary change', headRef: 'feature', body: '칸: OTHER-CELL', textReadAt: i + 1 }]));
  writeFileSync(file, JSON.stringify(old));
  let clock = 2_000_000_000_000; // source: #55043
  let answer: 'named' | 'unchanged' | 'failed' | 'cut' | 'other-head' = 'named';
  const calls: number[][] = [];
  let cache = makeCache();
  function makeCache() { return signingCache(root, () => 'land', () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'scene', inactiveRefreshTicks: 100 }); } // source: #55043
  const merged = new Map(cells.map((_, i) => [i + 1, head]));
  const sources = (): CollectorDeps => ({ cells, merged, landedHead: () => head, mergedHead: () => head, cacheDir: home, signingCache: cache,
    prMeta: () => null, receipt: (_pr, h) => ({ head: h, dir: 'receipt', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 }), security: () => [],
    budget: { budgetMs: 1_000_000, hardBudgetMs: 10_000_000, carryMaxMs: 10_000_000, clock: () => clock } }); // source: #55043
  const read = (prs: readonly number[]) => mergedPrsAtOnce(repo, prs, ((args: string[]) => {
    const query = args.at(-1) ?? '';
    const requested = [...query.matchAll(/p(\d+):pullRequest\(number:\d+\)/gu)].map(m => Number(m[1]));
    calls.push(requested);
    const repository = Object.fromEntries(requested.map(pr => [`p${pr}`, { number: pr, headRefOid: answer === 'other-head' ? base : head,
      baseRefOid: base, baseRefName: 'main', state: 'MERGED', title: 'ordinary change', headRefName: 'feature',
      ...(answer === 'cut' ? {} : { body: answer === 'named' ? `포함 칸: OTHER-CELL · CELL-${pr}` : '칸: OTHER-CELL' }), changedFiles: answer === 'other-head' ? 0 : 1, additions: 1, deletions: 0, labels: { nodes: [] } }]));
    return { refused: answer === 'failed', stdout: Buffer.from(JSON.stringify({ data: { repository } })) };
  }) as unknown as typeof runGhCliWithResult);
  const deps = (): LocalFactsDeps => ({ store: fileDeskStore(join(root, 'gate-desk')), open: () => ({ cache, sources: sources() }), metaFile: file,
    repo, budgetMs: 120_000, restMax: 60, perCall: 60, now: () => clock, merged: read, mirror: prs => judgeMirror(repo, prs, repo) }); // source: #55043
  const round = (pending: readonly number[] = []) => {
    const d = deps(); let jobs: readonly number[] = [];
    orderedFactsRead({ cells, pending: new Set(pending), due: new Set(), stateRoot: root, sources: sources(), batch: () => d,
      handOff: selected => { jobs = selected; if (selected.length) collectLocalFacts(d, selected); } })(new Set());
    return jobs;
  };
  const saved = () => JSON.parse(readFileSync(file, 'utf8')) as Record<string, { head: string; body: string; textReadAt: number }>;
  const view = () => collectPrFacts([1], sources()).get(1)!;
  const first = view();
  const scene = (fact: ReturnType<typeof view>) => {
    const prs = [{ pr: 99, head: base }, ...(fact.binding && bindsCell(fact.binding, cells[0]!.id).ok ? [{ pr: 1, head }] : [])];
    return assessSimEvidence({ cellId: cells[0]!.id, criterion: '', e4Line: null, prs, requiredScenes: ['judge/EXAMPLE'] },
      { summaries: [], index: new Map([['EXAMPLE', 'judge']]), sceneModule: () => 'file', sourceAt: h => { try { return git('show', `${h}:file`); } catch { return null; } } });
  };
  const key = (facts: ReturnType<typeof view>) => refusalKey({ cell: cells[0]!, prs: [1], facts: new Map([[1, facts]]), scenes: () => [] });
  const before = key(first);
  check('initial binding refuses', !!first.binding && !bindsCell(first.binding, cells[0]!.id).ok && judgeCell(cells[0]!, new Map([[1, first]])).kind === 'missing');
  const initialScene = scene(first);
  check('scene initially missing', initialScene.need === 'missing' && initialScene.why.includes('missing at all cited PR heads'));
  const selected = round();
  check('oldest twenty selected in one call', selected.length === 20 && selected[0] === 1 && selected[19] === 20 && calls.length === 1 && calls[0]!.length === 20); // source: #55043
  const second = view();
  check('corrected name binds', !!second.binding && bindsCell(second.binding, cells[0]!.id).ok && second.body?.includes('CELL-1') === true);
  const correctedScene = scene(second);
  check('scene no longer missing at cited heads', correctedScene.need !== 'missing' || !correctedScene.why.includes('missing at all cited PR heads'));
  check('refusal input changes', refusalDecision({ cell: cells[0]!.id, key: before.key, parts: before.parts, why: 'missing', at: new Date(clock).toISOString() }, key(second).key, clock, 3_600_000) === 'changed'); // source: #55043
  check('remaining five selected', round().length === 5 && calls.length === 2 && calls[1]!.length === 5); // source: #55043
  check('nothing due makes no call', round().length === 0 && calls.length === 2);
  cache = makeCache();
  check('restart makes no call', round().length === 0 && calls.length === 2);
  const bound = saved(); bound['1'] = { ...bound['1']!, textReadAt: clock - 3_600_001 }; // source: #55043
  writeFileSync(file, JSON.stringify(bound));
  check('bound cell is never selected', round().length === 0 && calls.length === 2);
  const prior = saved()['1']!;
  preserveSnapshotMeta(root, [{ number: 1, headRefOid: head, headRefName: 'feature', title: 'old', body: 'old', labels: [], files: [{ path: 'file' }], changedFiles: 1 }]);
  check('open copy cannot roll back', JSON.stringify(saved()['1']) === JSON.stringify(prior));
  const openRow = { number: 100, headRefOid: head, headRefName: 'feature', title: 'open', body: 'first', labels: [], files: [{ path: 'file' }], changedFiles: 1 }; // source: #55043
  preserveSnapshotMeta(root, [openRow]); preserveSnapshotMeta(root, [{ ...openRow, body: 'corrected' }]);
  check('a corrected open text is taken', saved()['100']?.body === 'corrected');
  for (const mode of ['unchanged', 'failed', 'cut', 'other-head'] as const) {
    const row = saved(); row['1'] = { ...row['1']!, body: '칸: OTHER-CELL', textReadAt: clock - 3_600_001 }; // source: #55043
    writeFileSync(file, JSON.stringify(row)); answer = mode;
    if (mode === 'cut') check('cut response is not metadata', read([1]).rows.size === 0);
    if (mode === 'other-head') git('update-ref', 'refs/pull/1/head', base);
    const beforeRow = saved()['1']!; const was = calls.length; round(); const afterRow = saved()['1']!;
    if (mode === 'other-head') git('update-ref', 'refs/pull/1/head', head);
    check(`${mode} asks once`, calls.length === was + 1);
    if (mode === 'unchanged') {
      check('unchanged stamps read', afterRow.body === beforeRow.body && afterRow.textReadAt === clock);
      const still = view();
      check('unmentioned cell stays unbound', !!still.binding && !bindsCell(still.binding, cells[0]!.id).ok && judgeCell(cells[0]!, new Map([[1, still]])).kind === 'missing');
      const n = calls.length; clock += 1_000; round(); check('inside hour no second read', calls.length === n); // source: #55043
      cache = makeCache(); round(); check('unbound recent read survives restart', calls.length === n);
    } else check(`${mode} preserves row`, JSON.stringify(afterRow) === JSON.stringify(beforeRow));
  }
  const alongside = saved(); alongside['1'] = { ...alongside['1']!, body: '칸: OTHER-CELL', textReadAt: clock - 3_600_001 }; // source: #55043
  writeFileSync(file, JSON.stringify(alongside));
  cells.push({ id: 'CELL-26', status: 'yellow', evidence: 'pr:26' }); merged.set(26, head); // source: #55043
  git('update-ref', 'refs/pull/26/head', head); answer = 'named';
  const n = calls.length; round([26]);
  check('missing and due share one query', calls.length === n + 1 && JSON.stringify(calls[n]) === JSON.stringify([1, 26])); // source: #55043
  const other = saved();
  for (const pr of [27, 28]) other[String(pr)] = { ...other['1']!, body: '칸: OTHER-CELL', textReadAt: 1 }; // source: #55043
  writeFileSync(file, JSON.stringify(other));
  cells.push({ id: 'CELL-27', status: 'green', evidence: 'pr:27' }, { id: 'CELL-28', status: 'yellow', evidence: 'pr:28' }); // source: #55043
  merged.set(27, head); // source: #55043
  const after = calls.length, unexpected = round();
  check('green cells and unlanded PRs are not selected', unexpected.length === 0 && calls.length === after);
  return failures;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'LANDED-TEXT-READ-AGAIN', title: 'The judge reads corrected landed PR text', async run(ctx) {
    const failures = exercise(join(ctx.universeRoot, 'landed-text'));
    ctx.recorder.event('landed-text-read-again', { failures });
    return failures.length ? simWorldFailure(failures.join('; ')) : { ok: true };
  } },
];

