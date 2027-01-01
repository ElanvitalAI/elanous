import { join, resolve } from 'node:path';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { loadAutoCellPolicy } from '../../../land-graph/auto-cell.js';
import { WAITING_ROWS } from '../../../land-graph/auto-cell-rows.js';
import { sweepMainCellLinks, type MergedPr, type SweepDeps } from '../../../land-graph/main-cell-link.js';
import { judgeCellInput, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveSweepDeps } from '../../../land-steward/cell-link-live.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const proof = (ref: string) => ({ kind: 'sim', ref, status: 'new' } as const);
const answer = (claim: string, edge: string, event: string, scene: string): GoalContract => ({
  contract: 'goal-contract@1', sim: { device: scene.split('/')[0] as 'land' | 'fleet' | 'els', status: 'exists' }, core: [{ id: 'C1', claim, security4: 'none', proof: proof(scene) }],
  edges: [{ id: 'E1', case: edge, expect: 'pinned', proof: proof(scene) }],
  universe: [{ id: 'U1', universe: 'test', event, proof: proof(scene) }],
});
// Canned external model responses, never contracts injected into the sweep.
const modelResponses: Record<number, GoalContract> = {
  51430: answer('Public pregate refuses an import omitted from the public copy', 'Public pregate refuses an omitted imported file', 'Public pregate checks the exported file graph', 'land/PREGATE-PUBLIC-IMPORTS-AUTO-PROOF'),
  51439: answer('Landing tick reads each fixed commit once', 'Landing tick preserves the budget when a commit repeats', 'Landing tick handles several fixed commits', 'land/LAND-DECIDE-READS-ONCE-AUTO-PROOF'),
  51440: answer('Spare key expiry does not stop the selected brain', 'Spare key expires before the brain call', 'Spare key failure leaves the selected brain usable', 'fleet/RELAY-SPARE-KEY-EXPIRED-AUTO-PROOF'),
  51376: answer('Git label avoids repeated shared repository reads', 'Git label does not refresh on unrelated writes', 'Git label stays current after repository changes', 'els/SIDE-GIT-LABEL-STORM-AUTO-PROOF'),
  // A model that mistakenly copies the pregate answer for documentation must be refused.
  49875: answer('Public pregate refuses an import omitted from the public copy', 'Public pregate refuses an omitted imported file', 'Public pregate checks the exported file graph', 'land/PREGATE-PUBLIC-IMPORTS-AUTO-PROOF'),
};
const inputs: Array<[number, string, string]> = [
  [51430, 'The light pregate stops a PR that makes the public copy import a file it leaves out', 'scripts/ci-public-export-import-gate.ts'],
  [51439, 'The landing tick reads each fixed commit once', 'src/land-graph/review-hold.ts'],
  [51440, 'The ended key of a spare brain no longer stops the brain in use', 'src/llm.ts'],
  [51376, '창 git 표시가 공유 저장소의 모든 쓰기에 다시 돌던 것 제한 (SIDE-GIT-LABEL-STORM)', 'src/els/git-label.ts'],
  [49875, 'docs(conductor): Windows 사무실 연합 · 서브에이전트 함대 우산 문서 (UMBRELLA-WINDOWS-SUBAGENT-FLEET)', 'docs/conductor/WINDOWS-OFFICE-UNION.md'],
];
const prs: MergedPr[] = inputs.map(([number, title, file], i) => ({ number, title, body: '', head: String(number).padEnd(40, 'a'), headRef: `op/auto-${number}`, author: 'OP', base: 'main', draft: false, state: 'MERGED', files: [file], mergedAt: `2026-12-23T10:0${i}:00Z` }));

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'AUTO-CELL-WRITES-ITS-ROWS', title: 'Merged cells have own rows or wait', async run(ctx) {
  const root = join(ctx.universeRoot, 'auto-rows'); mkdirSync(root, { recursive: true });
  setElanousConfigDir(join(root, 'config'));
  const live = liveSweepDeps(root);
  const board = () => listChecklist('0.4.27').items;
  let asks: number[] = []; let saveError = '';
  let mode: 'good' | 'empty' | 'draft' = 'good';
  // The subprocess isolates the model double; live.writeRows builds the real prompt and parses its response.
  const modelWriter = (pr: MergedPr, id: string, response: unknown): unknown => {
    const child = spawnSync(process.execPath, [resolve(import.meta.dir, 'auto-cell-model-worker.ts'), JSON.stringify({ pr, id }), JSON.stringify(response)], { encoding: 'utf8', timeout: 30_000 });
    if (child.status !== 0) throw Error(`live writer failed: ${child.stderr || child.error || child.status}`);
    return JSON.parse(child.stdout).result;
  };
  const deps: SweepDeps = {
    stateRoot: root, now: () => new Date('2026-12-23T10:10:00Z'), lookbackMin: 60,
    listMerged: since => prs.filter(p => p.mergedAt >= since), checklist: () => ({ version: '0.4.27', items: board() }),
    register: live.register, attach: live.attach, saveRows: (v, c, contract) => { try { live.saveRows!(v, c, contract); } catch (e) { saveError = String(e); throw e; } }, post: () => {},
    autoCellPolicy: loadAutoCellPolicy, generatorCaps: () => ({ perDay: 12, mergeSameShape: false }),
    async writeRows(pr, id) { asks.push(pr.number); if (mode === 'empty') return null; if (mode === 'draft') return answer('Public pregate works', 'The change is taken out again: public pregate', 'The shipped path is used after the change: public pregate', 'land/PREGATE-PUBLIC-IMPORTS-AUTO-PROOF'); return modelWriter(pr, id, modelResponses[pr.number] ?? null); },
  };
  const check = (ok: boolean, why: string) => { if (!ok) throw Error(why); };
  const runWorker = (dir: string, workerMode: string) => spawn(process.execPath, [resolve(import.meta.dir, 'auto-cell-retry-worker.ts'), dir, workerMode], { stdio: 'ignore' });
  const waitFile = async (path: string) => {
    const deadline = Date.now() + 15_000;
    while (!existsSync(path) && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
    check(existsSync(path), `worker did not reach ${path}`);
  };
  const waitExit = (child: ReturnType<typeof spawn>) => new Promise<number | null>((resolveExit, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolveExit(child.exitCode);
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(Error('worker hung')); }, 20_000);
    child.once('exit', code => { clearTimeout(timer); resolveExit(code); }); child.once('error', reject);
  });
  try {
    mode = 'empty'; await sweepMainCellLinks({ ...deps, listMerged: () => [prs[0]!] });
    let items = board();
    check(items.length === 1 && items[0]!.body?.includes(WAITING_ROWS) === true && !items[0]!.contract && judgeCellInput(items[0]!).noRows === true, 'C1: empty writer must register a waiting cell');
    mode = 'draft'; await sweepMainCellLinks({ ...deps, listMerged: () => [prs[0]!] });
    items = board();
    check(items.length === 1 && asks.length === 2 && !items[0]!.contract && items[0]!.body?.includes(WAITING_ROWS) === true, 'E1: refused template must retry without a duplicate');
    const stale = board()[0]!;
    setItem('0.4.27', stale.id, { evidence: '#51430\nchanged concurrently' }, 'SIM');
    let refused = false;
    try { live.saveRows!('0.4.27', stale, modelResponses[51430]!); } catch { refused = true; }
    check(refused && !board()[0]!.contract && board()[0]!.body?.includes(WAITING_ROWS) === true, 'guarded write must refuse stale snapshot without losing the waiting marker');
    mode = 'good'; await sweepMainCellLinks(deps);
    items = board();
    check(items.length === 5 && items.filter(i => i.contract?.core.length === 1 && i.contract.edges.length === 1 && i.contract.universe?.length === 1).length === 4, `U1: expected five cells and four completed contracts; observed ${JSON.stringify(items.map(i => ({ source: i.source, contract: !!i.contract, body: i.body })))}; save error: ${saveError}`);
    check(items.length === 5 && items.filter(i => i.contract?.core.length === 1 && i.contract.edges.length === 1 && i.contract.universe?.length === 1).length === 4, `U1: four code merges need their own three rows: ${saveError}`);
    check(items.find(i => i.source === 'PR #49875')?.body?.includes(WAITING_ROWS) === true && judgeCellInput(items.find(i => i.source === 'PR #49875')!).noRows === true, 'U1: documentation merge must not be signable without rows');
    check(items.find(i => i.source === 'PR #51430')?.contract?.core[0]?.proof.ref === 'land/PREGATE-PUBLIC-IMPORTS-AUTO-PROOF' && items.find(i => i.source === 'PR #51439')?.contract?.core[0]?.proof.ref === 'land/LAND-DECIDE-READS-ONCE-AUTO-PROOF' && items.find(i => i.source === 'PR #51440')?.contract?.core[0]?.proof.ref === 'fleet/RELAY-SPARE-KEY-EXPIRED-AUTO-PROOF' && items.find(i => i.source === 'PR #51376')?.contract?.core[0]?.proof.ref === 'els/SIDE-GIT-LABEL-STORM-AUTO-PROOF', 'U1: each merge keeps its own scene');
    check(prs.every(pr => asks.includes(pr.number)), `U1: expected the shipped writer to be asked for all five merges; observed ${asks.join(', ')}`);
    for (const pr of prs.slice(0, 4)) {
      const item = items.find(i => i.source === `PR #${pr.number}`);
      const contract = item?.contract;
      const expected = modelResponses[pr.number]!;
      check(JSON.stringify(contract?.core) === JSON.stringify(expected.core) && JSON.stringify(contract?.edges) === JSON.stringify(expected.edges) && JSON.stringify(contract?.universe) === JSON.stringify(expected.universe), `U1: expected PR #${pr.number} own three rows; observed ${JSON.stringify(contract)}`);
    }
    // A documentation model answer is not silently forced to null by the fixture. If accepted,
    // the resulting cell must have completion rows; otherwise it must remain waiting.
    const docRoot = join(ctx.universeRoot, 'doc-answer'); mkdirSync(docRoot, { recursive: true });
    setElanousConfigDir(join(docRoot, 'config'));
    const docLive = liveSweepDeps(docRoot);
    const docAnswer = answer('Windows office union documentation describes the subagent fleet', 'Windows office documentation distinguishes fleet roles', 'Windows office union documentation describes the fleet', 'land/WINDOWS-OFFICE-UNION');
    await sweepMainCellLinks({ ...deps, stateRoot: docRoot, listMerged: () => [prs[4]!], register: docLive.register, attach: docLive.attach, saveRows: docLive.saveRows, writeRows: async (pr, id) => modelWriter(pr, id, docAnswer) });
    const doc = board().find(i => i.source === 'PR #49875');
    check(!!doc && (judgeCellInput(doc).noRows === true ? doc.body?.includes(WAITING_ROWS) === true : !!doc.contract && doc.contract.core.length === 1 && doc.contract.edges.length === 1 && doc.contract.universe?.length === 1), `U1: documentation cell must wait or have all three rows; observed ${JSON.stringify(doc)}`);
    setElanousConfigDir(join(root, 'config'));
    const retryRoot = join(ctx.universeRoot, 'retry-processes'); mkdirSync(retryRoot, { recursive: true });
    const holder = runWorker(retryRoot, 'hold');
    try {
      await waitFile(join(retryRoot, 'asked-hold'));
      const contender = runWorker(retryRoot, 'contender');
      check(await waitExit(contender) === 0, 'concurrent sweep process failed');
      check(JSON.parse(readFileSync(join(retryRoot, 'result-contender'), 'utf8')).error === 'cell-link sweep lock unavailable', 'concurrent process must not run twice');
    } finally { holder.kill('SIGKILL'); await waitExit(holder); }
    const retry = runWorker(retryRoot, 'retry');
    check(await waitExit(retry) === 0, 'retry after interrupted writer failed');
    check(existsSync(join(retryRoot, 'asked-retry')), 'retry after cut must ask again');
    setElanousConfigDir(join(retryRoot, 'config'));
    const afterCut = board();
    check(afterCut.length === 1 && afterCut[0]!.body?.includes(WAITING_ROWS) === true && !afterCut[0]!.contract, 'cut must preserve exactly one waiting record');
    const timeoutRoot = join(ctx.universeRoot, 'retry-timeout'); mkdirSync(timeoutRoot, { recursive: true });
    const timeout = runWorker(timeoutRoot, 'timeout');
    check(await waitExit(timeout) === 0 && existsSync(join(timeoutRoot, 'asked-timeout')), 'timeout must finish after asking');
    setElanousConfigDir(join(timeoutRoot, 'config'));
    const afterTimeout = board();
    check(afterTimeout.length === 1 && afterTimeout[0]!.body?.includes(WAITING_ROWS) === true && !afterTimeout[0]!.contract, 'timed out writer must leave one waiting record');
    const timeoutRetry = runWorker(timeoutRoot, 'after-timeout');
    check(await waitExit(timeoutRetry) === 0 && existsSync(join(timeoutRoot, 'asked-after-timeout')), 'next sweep must retry after timeout');
    ctx.recorder.event('auto-cell.rows', { cells: items.length, asks }); return { ok: true };
  } catch (e) { return { ok: false, diff: String(e) }; } finally { resetElanousConfigDir(); }
} }];
