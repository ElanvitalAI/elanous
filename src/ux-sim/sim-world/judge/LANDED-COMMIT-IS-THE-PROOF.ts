// 12-29: 111 of 477 light checks of a day ended at a conflict with main and ran no test. For a landed pull request the thing to measure exists: the commit it landed
// with. Real: git over small repositories, the script the desk sends, the receipt files and their reader, the judge's round, the rule for a run on main, the memory
// on disk. Synthetic: the trip to the server (the script runs here), the desk's queue in the judge's part, the runs of the cell's scene.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { landedRiders, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import { sceneRunOnMain } from '../../../kit/requirement-judge/scene-on-main.js';
import { gitSceneSourceAt, sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { judgeReceipt } from '../../../land-graph/judge-receipt.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';

const ID = 'LANDED-COMMIT-IS-THE-PROOF', SCENE = 'SETTLED-FORMULA-ONE', PRODUCT = 'src/kit/requirement-judge/contract-evidence.ts', WHY = 'landing commit, because the head conflicts with main';
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const contract = (thing: string): GoalContract => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: `The colour of ${thing} is bound to its head`, security4: 'none', proof }],
  edges: [{ id: 'E1', case: `Another head paints ${thing}`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `Load the ledger about ${thing}`, proof }] });
interface Written { status: string; failure?: string; steps: { name: string; exit: number }[]; landingMeasured?: { commit: string; why: string } }

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A landed pull request whose head conflicts with main is measured at the commit it landed with, and nothing weaker counts', async run(ctx) {
  const failures: string[] = [], want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
  const repoOf = (name: string) => {
    const repo = mkdtempSync(join(ctx.universeRoot, name));
    const g = (...args: string[]): string => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
    const commit = (title: string): string => { g('add', '-A'); g('commit', '-qm', title); return g('rev-parse', 'HEAD'); };
    g('init', '-qb', 'main'); g('config', 'user.name', 'Scene'); g('config', 'user.email', 'scene@example.invalid');
    return { repo, g, put, commit };
  };

  // 1. The check on the server.
  const { repo, g, put, commit } = repoOf('landing-desk-'), root = mkdtempSync(join(ctx.universeRoot, 'landing-state-'));
  const test = (n: number) => `import { test, expect } from 'bun:test';\nimport { part } from './part.js';\ntest('part', () => { expect(part).toBe(${n}); });\n`;
  put('package.json', JSON.stringify({ scripts: { 'test:deterministic': 'bun test' } })); put('src/part.ts', 'export const part = 1;\n'); put('src/part.test.ts', test(1)); commit('base');
  const branch = (name: string, change: () => void): string => { g('checkout', '-qb', name, 'main'); change(); const head = commit(name); g('checkout', '-q', 'main'); return head; };
  const land = (head: string): string => { g('merge', '-q', '--squash', head); return commit(`land ${head.slice(0, 7)}`); };
  const good = branch('good', () => { put('src/part.ts', 'export const part = 2;\n'); put('src/part.test.ts', test(2)); });
  put('notes.txt', 'later\n'); commit('something else');
  const goodLanding = land(good);
  const bad = branch('bad', () => { put('src/part.ts', 'export const part = 3;\n'); put('src/part.test.ts', test(4)); });
  const badLanding = land(bad);
  put('src/part.ts', 'export const part = 9;\n'); put('src/part.test.ts', test(9)); commit('part written anew');
  const clean = branch('clean', () => { put('src/side.ts', 'export const side = 1;\n'); put('src/side.test.ts', "import { test, expect } from 'bun:test';\nimport { side } from './side.js';\ntest('side', () => { expect(side).toBe(1); });\n"); });
  const cleanLanding = land(clean);
  g('checkout', '-qb', 'beside', goodLanding); put('x.txt', 'x\n'); const beside = commit('never on main'); g('checkout', '-q', 'main');
  g('update-ref', 'refs/remotes/origin/main', g('rev-parse', 'main'));
  const check = (pr: string, head: string, o: { landing?: string; open?: boolean; says?: (out: string) => string } = {}) => {
    g('checkout', '-q', '--detach', head);
    const out = runPregateLightJob({ schema: 1, key: pr, kind: 'pregate-light', by: 'judge', params: { pr, head, ...(o.open ? {} : { merged: 'true' }), ...(o.landing ? { landing: o.landing } : {}) },
      status: 'running', attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'one' }, { stateRoot: root, seatState: root, timeoutMs: 60_000, ratchet: null, ensureCommit: () => ({ ok: true }),
      runRemote: (_head, script) => { const r = spawnSync(process.execPath, ['-e', script], { cwd: repo, encoding: 'utf8' }); return { kind: 'done', rc: r.status ?? 1, stdout: o.says ? o.says(r.stdout) : r.stdout, stderr: r.stderr }; } });
    const path = 'receiptPath' in out ? out.receiptPath : undefined, r = path ? JSON.parse(readFileSync(path, 'utf8')) as Written : undefined;
    const red = r?.status === 'RED', read = path ? readPregateReceipt(dirname(path), { expectedPr: Number(pr), red }) : null;
    return { ok: r ? !red : null, failure: r?.failure ?? null, landing: r?.landingMeasured ?? null, focused: r?.steps.find(s => s.name === 'focused')?.exit ?? null, at: g('rev-parse', 'HEAD') === head,
      facts: read ? judgeReceipt(Number(pr), read, 'unreadable') : null };
  };
  const { facts: landedFacts, ...measured } = check('1', good, { landing: goodLanding });
  want('the landing commit is measured and named', { ok: true, failure: null, landing: { commit: goodLanding, why: WHY }, focused: 0, at: true }, measured);
  want('the judge reads which commit was measured', [goodLanding, undefined], [landedFacts?.landingCommit, landedFacts?.mergeMainError]);
  const said = (r: ReturnType<typeof check>) => [r.ok, r.failure, r.landing?.commit ?? null];
  want('its own test red at the landing stays red', [false, 'focused', badLanding], said(check('2', bad, { landing: badLanding })));
  want('a head that merges is measured as before', [true, null, null], said(check('3', clean, { landing: cleanLanding })));
  want('no landing named: the conflict stands', [false, 'merge-main', null], said(check('4', good)));
  want('a commit that is not on main: the conflict stands', [false, 'merge-main', null], said(check('5', good, { landing: beside })));
  want('an open pull request never uses it', [false, 'merge-main', null], said(check('6', good, { landing: goodLanding, open: true })));
  want('an answer about another commit writes no receipt', [null, null, null], said(check('7', good, { landing: goodLanding, says: out => out.replaceAll(goodLanding, badLanding) })));
  const queued = (pr: string, head: string, status: 'running' | 'queued') => ({ schema: 1, key: pr, kind: 'pregate-light', by: 'judge', params: { pr, head, merged: 'true', landing: goodLanding }, status, attempt: 1, submittedAt: '', queuedAt: '1', updatedAt: '', host: 'one' }) as unknown as Parameters<typeof landedRiders>[0];
  const [leader, rider] = [queued('1', good, 'running'), queued('2', bad, 'queued')];
  want('one that rides along keeps its own landing', [goodLanding], landedRiders(leader, [leader, rider], { tripsAtOnce: 1, max: 4 }).map(r => r.landing));

  // 2. The judge.
  const j = repoOf('landing-judge-'), hq = `${j.repo}.git`, module = sceneModule('supervisors', SCENE)!;
  const git = (args: readonly string[], opts?: { input?: string }) => { const r = spawnSync('git', ['-C', hq, ...args], { encoding: 'utf8', input: opts?.input, timeout: 20_000 }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };
  j.put(module, readFileSync(join(process.cwd(), module), 'utf8')); j.commit('base');
  j.g('checkout', '-qb', 'one'); j.put('one.txt', '1\n'); const head = j.commit('one'); j.g('checkout', '-q', 'main');
  j.g('merge', '-q', '--no-ff', '-m', 'land one (#301)', head); const landing = j.g('rev-parse', 'HEAD');
  j.put('notes.txt', 'b\n'); const today = j.commit('something else'); j.g('clone', '-q', '--bare', j.repo, hq);
  type Case = { thing?: string; ranAt?: string; verdict?: string; known?: string; conflict?: boolean; rounds?: number };
  const start = Math.floor(Date.now() / 60_000) * 60_000;
  const judge = async (c: Case) => {
    const state = mkdtempSync(join(ctx.universeRoot, 'landing-round-')), signed: string[] = [], scenes: string[] = [], receipts: Array<[string | undefined, string | undefined]> = [], thing = c.thing ?? 'the lamp';
    let cell: CellIn = { id: 'L1', title: thing, status: 'yellow', contract: contract(thing), evidence: '#301\nE4 test 층 — runId L1 · 칸 L1 · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0' };
    const passed = { head, dir: state, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [PRODUCT], grade: 'L2' };
    const facts = new Map<number, PrFacts>([[301, { pr: 301, merged: true, landedHead: head, files: [PRODUCT, module], filesLanding: c.known ?? landing, securityFindings: [], reviewCoreClear: true, securityClear: true,
      binding: { declared: ['L1'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: c.conflict ? { ...passed, focused: null, focusedExit: null, mergeMainError: true } : { ...passed, landingCommit: landing } } as PrFacts]]);
    const runs = (at: string, verdict: string) => [1, 2, 3, 4, 5].map(seed => ({ runId: `301-${at.slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, verdict, actual: verdict })) } }));
    const summaries = [...runs(head, 'pass'), ...(c.ranAt ? runs(c.ranAt, c.verdict ?? 'pass') : [])] as unknown as ReturnType<NonNullable<ButlerPorts['simSummaries']>>;
    let why = '', evidence = '';
    for (let round = 0; round < (c.rounds ?? 1); round++) {
      const ports = { memory: fileMemory(join(state, 'state')), merged: new Set([301]), readCell: () => cell, freshFacts: () => facts,
        sign: (id: string, text: string, _expected: unknown, _by: unknown, write: (go: () => void) => void) => { write(() => { cell = { ...cell, status: 'green', evidence: text, updatedBy: 'JUDGE-BUTLER' }; signed.push(id); evidence = text; }); },
        desk: { submit: (kind: string, params: Record<string, string>) => { if (kind === 'sim-scene') scenes.push(params.on_main ?? 'head'); if (kind === 'pregate-light' && !params.on_main) receipts.push([params.landing, params.regate]); return { key: `${kind}-${params.cell}`, reused: false, status: 'queued' }; }, collect: () => [] },
        expireHolds: () => [], post: () => 1, answerHand: () => null, escalateHand: () => null, cellReviewContext: { stateRoot: state, repo: hq, main: today, undoRoot: () => join(state, 'undo') }, simSourceAt: gitSceneSourceAt(hq), simSummaries: () => summaries,
        sceneRunOnMain: (run: Parameters<typeof sceneRunOnMain>[1]) => sceneRunOnMain(git, run), judgeCriterion: quotingReader } as unknown as ButlerPorts;
      const r = await runTick({ now: new Date(start + round * 3 * 3_600_000), version: '9.9.9', main: today, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
      const kept = join(fileMemory(join(state, 'state')).root, 'cases.jsonl');
      why = [...[...r.signRefused, ...r.notSigned].map(x => x.why), existsSync(kept) ? readFileSync(kept, 'utf8') : ''].join(' | ');
    }
    return { signed, scenes, receipts, why, evidence };
  };
  const refused = async (label: string, c: Case, says: RegExp) => { const got = await judge(c); want(`${label}: not signed`, [], got.signed); if (!says.test(got.why)) failures.push(`${label}: the reason is «${got.why.slice(0, 40)}»`); return got; };
  const counts = await judge({ ranAt: today });
  want('landing commit green and its own scene green on today\'s main: signed', ['L1'], counts.signed);
  if (!counts.signed.length) failures.push(`the judge said «${counts.why.slice(0, 900)}»`);
  want('the cell shows which commit was measured and why', true, counts.evidence.includes(landing.slice(0, 12)) && counts.evidence.includes(WHY));
  const waits = await refused('its scene was only run at the landed head', {}, /the receipt is of the landing commit; a run on main is needed/u);
  want('the scene is asked for on today\'s main', [today], waits.scenes);
  await refused('a later change broke it: its scene is red on main', { ranAt: today, verdict: 'regression' }, /its run on main does not pass/u);
  await refused('the landing is another commit than the known one', { ranAt: today, known: today }, /measured landing commit is not the known one/u);
  // A guarded cell is measured at its landing like every other (EVERY-CELL-IS-MEASURED-AT-ITS-LANDING) and the measurement signs none of them.
  // The last six are words of the shared list that this rule did not know: member, token, erasing, coupon, and two of a class and a vault.
  for (const thing of ['the payment', 'the password', 'the permission of the lamp', 'the deletion of the lamp', 'the customer lamp',
    '회원 등록부', 'the token of the lamp', '등록부 지우기', 'the coupon', '수업 코드', 'the vault']) {
    await refused(`${thing}, a guarded cell`, { ranAt: today, thing }, /not for money, secrets, permissions, deletion or customers/u);
    const measured = await judge({ thing, conflict: true });
    want(`${thing}: measured at the landing commit, not signed`, [[[landing, `landing-${landing.slice(0, 12)}`]], []], [measured.receipts.filter(r => r[0]), measured.signed]);
  }
  want('a check that ended at the conflict is asked for once more, with the landing commit', [[landing, `landing-${landing.slice(0, 12)}`]], (await judge({ conflict: true, rounds: 3 })).receipts);
  ctx.recorder.event('judge.landing-commit', { signed: counts.signed, asked: waits.scenes.length });
  return failures.length ? simWorldFailure(failures.join(' ')) : { ok: true };
} }];
