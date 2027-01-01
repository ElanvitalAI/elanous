// PR-TRIAGE-COUNT-BUDGET — the triage count asked git about every open PR on every run and was cut at 900 s (12-22 · 16 of 32 runs).
// Fake device = the open-PR list, the head times and the two expensive readers (review admission · carried receipt), which count how often
// they are asked, and a clock that «spends» after a given number of answers. Real code = triageCountOnce → triageInputs → TriageAnswers /
// keptReview / rulesVersion ⊕ the real pr-aging.yaml. Expectations are literals.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pickLandPregateReceipt, triageCountOnce, triageInputs, triageRunOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { askingBudget, keptReview, parseTriageAnswersPolicy, rulesVersion, TriageAnswers } from '../../../kit/pr-aging/triage-answers.js';
import { triageRows } from '../../../kit/pr-aging/index.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import type { PrInfo, Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-22T06:00:00Z');
const H = 3_600_000; // not-policy: unit conversion
const HOST = 'host-a';
const sha = (n: number, salt: string): string => `${salt}${String(n).padStart(5, '0')}`.padEnd(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-TRIAGE-COUNT-BUDGET',
  title: 'the PR triage count asks only about PRs that changed, and with its time used up takes the older answers and asks the oldest next time',
  async run(ctx) {
    const triagePol = livePrTriagePolicy();
    if (!triagePol) return simWorldFailure('pr-aging.yaml triage unreadable');
    const pol = parseTriageAnswersPolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    if (pol.budgetMs > 90_000) return simWorldFailure(`budget ${pol.budgetMs} ms is over the 1.5 min asked for`);
    const stateRoot = join(ctx.universeRoot, 'state'), seatRoot = join(ctx.universeRoot, 'seat');
    const kept = join(stateRoot, 'land-graph', 'pr-triage-answers.json'), counted = join(stateRoot, 'land-graph', 'pr-triage.json');
    // 12 open PRs · PR 3 has an older head's RED receipt (the carried-receipt reader is asked) · PR 5's gate cannot be read
    const heads = new Map(Array.from({ length: 12 }, (_, i) => [i + 1, sha(i + 1, 'a')] as const));
    const fails = new Set([7]);
    const redDir = join(pregateLaneDir('PREGATE-RED', seatRoot), `3-${sha(3, 'b').slice(0, 12)}-${HOST}`);
    mkdirSync(redDir, { recursive: true });
    writeFileSync(join(redDir, 'receipt.json'), JSON.stringify({ pr: 3, head: sha(3, 'b'), host: HOST, status: 'RED', steps: [{ name: 'changed-tsc', exit: 1 }] }));
    let asked: string[] = [];
    let unreadable = true;
    const unread = new Set<number>();
    let carriedStep = 'changed-tsc';
    const count = async (o: { rules?: string; at?: number; stopAfter?: number; free?: boolean } = {}) => {
      asked = [];
      const at = o.at ?? NOW;
      const answers = new TriageAnswers(kept, { rules: o.rules ?? 'rules-1', now: at, maxAgeHours: pol.maxAgeHours, ...(o.free ? { acts: true } : { spent: () => asked.length >= (o.stopAfter ?? Infinity) }) });
      const gate = (p: PrInfo) => (unread.has(p.number) || (unreadable && p.number === 5) ? null : fails.has(p.number));
      const review = keptReview<PrInfo>({ rests: p => [p.head, p.title], must: () => null, fail: p => { const a = `review ${p.number}`; if (!asked.includes(a)) asked.push(a); return gate(p); } }, answers);
      const prs = [...heads].map(([number, head]): PrInfo => ({ number, head, base: 'main', draft: false, state: 'OPEN', title: `PR ${number}`, author: 'HAND-1', files: [`src/f${number}.ts`], createdAt: new Date(NOW - H).toISOString() }));
      const receipt = (pr: number, head: string): Receipt | null => { asked.push(`receipt ${pr}`);
        return { dir: 'carried', head, host: HOST, focused: [], rawDir: '', reusedFrom: sha(3, 'b'), red: { failed: [{ name: carriedStep, exit: 1 }] } }; };
      const r = await triageCountOnce({ stateRoot, now: () => new Date(at), listPrs: async () => prs, headTimes: () => new Map(prs.map(p => [p.head, NOW - 5 * H] as const)), receipt }, triagePol,
        { seatRoot, cellOf: () => null, ...review, answers });
      const left = file().unanswered;
      return { open: r.kpi.open_prs, untouched: r.inventory?.red_fail_untouched_4h ?? null, ...(left ? { left, outcome: r.outcome } : {}) };
    };
    const file = () => JSON.parse(readFileSync(counted, 'utf8')) as { unanswered?: number; short_in_a_row?: number };
    const is = (got: unknown, want: unknown): boolean => JSON.stringify(got) === JSON.stringify(want);

    // the very first counts are cut off: they say how many they did not reach, that there is work, and how often in a row
    let r: unknown = await count({ stopAfter: 4 });
    if (!is(r, { open: 12, untouched: null, left: 9, outcome: 'due' }) || file().short_in_a_row !== 1) return simWorldFailure(`first cut count ${JSON.stringify([r, file()])}`);
    r = await count({ stopAfter: 4 });
    if (!is(r, { open: 12, untouched: null, left: 5, outcome: 'due' }) || file().short_in_a_row !== 2) return simWorldFailure(`second cut count ${JSON.stringify([r, file()])}`);
    rmSync(counted); rmSync(kept);
    // first count: every PR once · an unreadable gate leaves the number unmeasured, never 0
    r = await count();
    if (file().short_in_a_row !== undefined) return simWorldFailure('a whole count still says it was cut short');
    if (asked.length !== 13 || !is(r, { open: 12, untouched: null })) return simWorldFailure(`first count ${asked.length} asks · ${JSON.stringify(r)}`);
    // nothing changed: only the unreadable one is asked again; readable now → measured
    unreadable = false;
    r = await count();
    if (!is(asked, ['review 5']) || !is(r, { open: 12, untouched: 1 })) return simWorldFailure(`second count asked ${asked.join()} · ${JSON.stringify(r)}`);
    r = await count();
    if (asked.length || !is(r, { open: 12, untouched: 1 })) return simWorldFailure(`unchanged count asked ${asked.join()} · ${JSON.stringify(r)}`);
    // one new head → that PR alone, and its new answer
    heads.set(8, sha(8, 'c')); fails.add(8);
    r = await count();
    if (!is(asked, ['review 8']) || !is(r, { open: 12, untouched: 2 })) return simWorldFailure(`new head asked ${asked.join()} · ${JSON.stringify(r)}`);
    ctx.recorder.event('triage-count:changed-only', { asked });

    // the rules changed and 4 answers fit in one run: every run still sees all 12, and asks the oldest answers first until none is old
    const steps: unknown[] = [], turns: string[] = [];
    for (let i = 0; i < 4; i++) { steps.push(await count({ rules: 'rules-2', at: NOW + (i + 1) * 60_000, stopAfter: 4 })); turns.push(asked.map(a => a.split(' ')[1]).join()); }
    if (steps.some(x => !is(x, { open: 12, untouched: 2 }))) return simWorldFailure(`runs after a rule change ${JSON.stringify(steps)}`);
    if (!is(turns, ['1,2,3,3', '4,5,6,7', '8,9,10,11', '12'])) return simWorldFailure(`turns ${JSON.stringify(turns)}`);
    ctx.recorder.event('triage-count:oldest-first', { turns });
    // PRs 1 to 4 stay unreadable and use up the time of a run: the number is unmeasured, and the next runs still get to the others
    for (const n of [1, 2, 3, 4]) unread.add(n);
    const past: string[] = [];
    for (let i = 0; i < 4; i++) { r = await count({ rules: 'rules-4', at: NOW + (i + 10) * 60_000, stopAfter: 4 }); past.push(asked.map(a => a.split(' ')[1]).join()); if ((r as { untouched: number | null }).untouched !== null) return simWorldFailure(`unreadable read as measured ${JSON.stringify(r)}`); }
    if (!['5', '8', '12'].every(n => past.join().split(',').includes(n))) return simWorldFailure(`unreadable PRs in front: ${JSON.stringify(past)}`);
    // the run that acts has no time limit: it never takes over «unreadable» from a count that was cut off
    await count({ rules: 'rules-6', at: NOW + 20 * 60_000, stopAfter: 2 });
    unread.clear();
    await count({ rules: 'rules-6', at: NOW + 20 * 60_000, free: true });
    if (!['review 1', 'review 2'].every(x => asked.includes(x))) return simWorldFailure(`the acting run took over an unreadable gate: asked ${asked.join()}`);
    for (const n of [1, 2, 3, 4]) unread.add(n);
    await count({ rules: 'rules-5', at: NOW + 30 * 60_000 });
    unread.clear();
    r = await count({ rules: 'rules-5', at: NOW + 30 * 60_000 });
    if (!is(asked, ['review 1', 'review 2', 'review 3', 'review 4']) || !is(r, { open: 12, untouched: 2 })) return simWorldFailure(`readable again: ${asked.join()} · ${JSON.stringify(r)}`);
    // the receipt is rewritten in place (the folder's own time does not move) → it is judged again
    const receiptFile = join(redDir, 'receipt.json'), folderTime = statSync(redDir).mtimeMs;
    writeFileSync(receiptFile, readFileSync(receiptFile, 'utf8').replace('changed-tsc', 'isolation')); carriedStep = 'isolation';
    await count({ rules: 'rules-5', at: NOW + 30 * 60_000 });
    if (statSync(redDir).mtimeMs !== folderTime || !is(asked, ['receipt 3'])) return simWorldFailure(`rewritten receipt asked ${asked.join()}`);
    ctx.recorder.event('triage-count:past-unreadable', { past });
    // even with no time at all a run gives one new answer
    r = await count({ rules: 'rules-3', at: NOW + 40 * 60_000, stopAfter: 0 });
    if (asked.length !== 1 || !is(r, { open: 12, untouched: 2 })) return simWorldFailure(`no-time run asked ${asked.join()} · ${JSON.stringify(r)}`);

    // too old, or dated in the future → asked again · a closed PR's answer goes · a broken file is an empty one
    await count({ rules: 'rules-2' });
    if (asked.length !== 13) return simWorldFailure(`answers dated in the future were used (${asked.length} asks)`);
    await count({ rules: 'rules-2', at: NOW + pol.maxAgeHours * H });
    if (asked.length !== 13) return simWorldFailure(`expired answers were used (${asked.length} asks)`);
    heads.delete(12);
    await count({ rules: 'rules-2', at: NOW + pol.maxAgeHours * H });
    if (Object.keys(JSON.parse(readFileSync(kept, 'utf8')) as object).some(k => k.startsWith('12:'))) return simWorldFailure('a closed PR kept its answer');
    writeFileSync(kept, '{"1:rev');
    await count({ rules: 'rules-2', at: NOW + pol.maxAgeHours * H });
    if (asked.length !== 12) return simWorldFailure(`a broken file gave ${asked.length} asks`);

    // the rules version: the real list exists · any edit changes it, a test file does not, a missing path is refused
    rulesVersion(resolve(dirname(prAgingPolicyPath()), '..', '..'), pol.rules);
    for (const need of ['src/kit/receipt-carry', 'src/kit/receipt-identity', 'src/land-graph/review-hold.ts', 'graphs/policies/land-review-hold.yaml', 'src/cli/land-graph-cli.ts#pickLandPregateReceipt'])
      if (!pol.rules.includes(need)) return simWorldFailure(`${need} is not among the rules`);
    const tree = join(ctx.universeRoot, 'tree'); mkdirSync(join(tree, 'carry'), { recursive: true });
    const put = (f: string, t: string) => writeFileSync(join(tree, 'carry', f), t);
    put('index.ts', 'a');
    const v1 = rulesVersion(tree, ['carry']); put('index.test.ts', 'x'); const v2 = rulesVersion(tree, ['carry']); put('reads.ts', 'b'); const v3 = rulesVersion(tree, ['carry']); put('index.ts', 'c');
    if (v1 !== v2 || v2 === v3 || v3 === rulesVersion(tree, ['carry'])) return simWorldFailure('the rules version does not follow the rules');
    // `file#name`: what the named function reaches counts, the rest of the file does not
    const cli = (helper: string, other: string) => { put('cli.ts', `const LIMIT = ${helper};\nfunction helper() { return LIMIT; }\nexport function pick() { return helper(); }\nfunction other() { return ${other}; }\n`); return rulesVersion(tree, ['carry/cli.ts#pick']); };
    const c1 = cli('1', '1');
    if (c1 !== cli('1', '2') || c1 === cli('2', '1')) return simWorldFailure('a rule inside a file does not follow what it reaches');
    try { rulesVersion(tree, ['carry/cli.ts#gone']); return simWorldFailure('a missing rule name went unseen'); } catch { /* refused */ }
    try { rulesVersion(tree, ['gone']); return simWorldFailure('a missing rule path went unseen'); } catch { /* refused */ }
    return { ok: true };
  },
}, {
  id: 'PR-TRIAGE-COUNT-FINISHES',
  title: 'a finished draft among many PRs nobody has read yet is readied by the first run that has time for only a few',
  async run(ctx) {
    const pol = livePrTriagePolicy();
    if (!pol) return simWorldFailure('pr-aging.yaml triage unreadable');
    const stateRoot = join(ctx.universeRoot, 'state'), seatRoot = join(ctx.universeRoot, 'seat');
    // 40 PRs: #39 is a draft with a GREEN gate · #40 a draft no gate has looked at for 30 h · #38 a green draft with an open review must
    const head = (n: number) => sha(n, 'd'), old = new Map([[head(40), NOW - 30 * H]]);
    for (const n of [38, 39]) {
      const dir = join(pregateLaneDir('PREGATE-GREEN', seatRoot), `${n}-${head(n).slice(0, 12)}-${HOST}`); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: n, head: head(n), host: HOST })); writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: head(n), pr: n, host: HOST }));
    }
    const prs = Array.from({ length: 40 }, (_, i): PrInfo => ({ number: i + 1, head: head(i + 1), base: 'main', draft: i > 36 && i < 40, state: 'OPEN', title: `PR ${i + 1}`, author: 'HAND-1', files: [`src/f${i}.ts`], createdAt: new Date(NOW - 40 * H).toISOString() }));
    let asks = 0;
    const answers = new TriageAnswers(join(stateRoot, 'land-graph', 'pr-triage-answers.json'), { rules: 'r', now: NOW, maxAgeHours: 6, acts: true, spent: () => asks >= 5 });
    const review = keptReview<PrInfo>({ rests: p => [p.head], must: p => { asks++; return p.number === 38 ? 'core finding' : null; }, fail: () => false }, answers);
    const { inputs, unanswered, complete } = await triageInputs({ stateRoot, listPrs: async () => prs, headTimes: () => new Map(prs.map(p => [p.head, old.get(p.head) ?? NOW - 3 * H] as const)) }, { seatRoot, cellOf: () => null, ...review, answers });
    const got = Object.fromEntries(triageRows(inputs, pol, NOW).filter(row => row.pr > 37).map(row => [row.pr, row.cls]));
    ctx.recorder.event('triage-run:part', { got, unanswered, asks });
    if (JSON.stringify(got) !== JSON.stringify({ 38: 'keep', 39: 'ready', 40: 'pregate' })) return simWorldFailure(`drafts ${JSON.stringify(got)}`);
    if (unanswered !== 35 || complete) return simWorldFailure(`${unanswered} left unread, complete ${complete}`);
    // the same through the run itself, down to the doors: #39 is readied, #38 is not, and the count of this run and its cut are one cut run
    asks = 0; const readied: number[] = [], file = join(stateRoot, 'land-graph', 'pr-triage.json');
    writeFileSync(file, JSON.stringify({ at: '', phase: 'count', unanswered: 35, short_in_a_row: 1 }));
    const kept = new TriageAnswers(join(stateRoot, 'land-graph', 'run-answers.json'), { rules: 'r', now: NOW, maxAgeHours: 6, acts: true, spent: () => asks >= 5 });
    await triageRunOnce({ stateRoot, listPrs: async () => prs, headTimes: () => new Map(prs.map(p => [p.head, old.get(p.head) ?? NOW - 3 * H] as const)) }, pol, new Date(NOW),
      { enabled: true, force: false, started: Date.now() }, () => ({ close: () => ({ ok: false }), ready(n) { readied.push(n); return { ok: true }; }, alive: () => false, incidents: () => null, notifySuperseded: () => ({ ok: true }) }),
      { board: [], queue: join(stateRoot, 'queue'), decide: () => ({ choice: 'keep', rationale: 'fixture', confidence: 1 }), facts: new Map() },
      { seatRoot, cellOf: () => null, answers: kept, ...keptReview<PrInfo>({ rests: p => [p.head], must: p => { asks++; return p.number === 38 ? 'core finding' : null; }, fail: () => false }, kept) });
    const wrote = JSON.parse(readFileSync(file, 'utf8')) as { phase: string; unanswered?: number; short_in_a_row?: number };
    ctx.recorder.event('triage-run:doors', { readied, wrote: { phase: wrote.phase, unanswered: wrote.unanswered, short: wrote.short_in_a_row } });
    if (readied.join() !== '39' || wrote.phase !== 'run' || wrote.unanswered !== 35 || wrote.short_in_a_row !== 1) return simWorldFailure(`doors ${readied.join()} · ${JSON.stringify(wrote).slice(0, 200)}`);
    return { ok: true };
  },
}, {
  id: 'READY-PRS-GET-THEIR-TURN',
  title: '600 PRs, time for 40 answers a run and an install before every run: every ready PR is answered within eight runs and no unchanged draft is asked again first',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state'), seatRoot = join(ctx.universeRoot, 'seat'), file = join(stateRoot, 'land-graph', 'pr-triage-answers.json');
    // #1 to #300 are drafts, #301 to #600 are ready. A higher ready number was answered longer ago.
    const heads = new Map(Array.from({ length: 600 }, (_, i) => [i + 1, sha(i + 1, 'e')] as const));
    const isDraft = (n: number) => n <= 300;
    let asked: number[] = [];
    const run = async (o: { rules: string; at: number; fits?: number }) => {
      asked = [];
      const answers = new TriageAnswers(file, { rules: o.rules, now: o.at, maxAgeHours: 6, acts: true, spent: () => asked.length >= (o.fits ?? Infinity) });
      const review = keptReview<PrInfo>({ rests: p => [p.head], must: p => { asked.push(p.number); return `head ${p.head}`; }, fail: () => false }, answers);
      const prs = [...heads].map(([number, head]): PrInfo => ({ number, head, base: 'main', draft: isDraft(number), state: 'OPEN', title: `PR ${number}`, author: 'HAND-1', files: [`src/f${number}.ts`], createdAt: new Date(NOW - 40 * H).toISOString() }));
      const r = await triageInputs({ stateRoot, listPrs: async () => prs, headTimes: () => new Map(prs.map(p => [p.head, NOW - 3 * H] as const)) }, { seatRoot, cellOf: () => null, ...review, answers });
      const wrong = r.inputs.filter(p => p.reviewMust !== `head ${heads.get(p.pr)!}`).map(p => p.pr);
      return { left: r.unanswered, wrong, readyLeft: prs.filter(p => !p.draft && !r.inputs.some(i => i.pr === p.number)).length };
    };
    // every PR was answered once, the ready ones from #600 down to #301 a minute apart; then every ready head moved
    await run({ rules: 'install-0', at: NOW - 6 * H });
    const rows = JSON.parse(readFileSync(file, 'utf8')) as Record<string, { at: number }>;
    for (let n = 301; n <= 600; n++) rows[`${n}:review`]!.at = NOW - 5 * H - n * 1000;
    writeFileSync(file, JSON.stringify(rows));
    for (let n = 301; n <= 600; n++) heads.set(n, sha(n, 'f'));
    // two drafts are new as well: they and the ready ones take turns
    heads.set(7, sha(7, 'f')); heads.set(9, sha(9, 'f'));
    const seen: Array<{ left: number; readyLeft: number; drafts: number }> = [];
    for (let i = 1; i <= 8; i++) {
      const r = await run({ rules: `install-${i}`, at: NOW + i * 60_000, fits: 40 });
      if (r.wrong.length) return simWorldFailure(`run ${i} used an answer of another head for ${r.wrong.slice(0, 5).join()}`);
      if (i === 1 && JSON.stringify(asked.slice(0, 6)) !== JSON.stringify([7, 600, 9, 599, 598, 597])) return simWorldFailure(`first turns ${asked.slice(0, 6).join()}`);
      seen.push({ left: r.left, readyLeft: r.readyLeft, drafts: asked.filter(isDraft).length });
    }
    ctx.recorder.event('triage:turns', { seen });
    const want = [262, 222, 182, 142, 102, 62, 22, 0];
    if (JSON.stringify(seen.map(s => s.readyLeft)) !== JSON.stringify(want)) return simWorldFailure(`ready PRs without an answer after each run ${JSON.stringify(seen)}`);
    if (JSON.stringify(seen.map(s => s.left)) !== JSON.stringify(want)) return simWorldFailure(`PRs left out after each run ${JSON.stringify(seen)}`);
    // the time left over in the last run went to answers given under older rules
    if (JSON.stringify(seen.map(s => s.drafts)) !== JSON.stringify([2, 0, 0, 0, 0, 0, 0, 18])) return simWorldFailure(`drafts asked in each run ${JSON.stringify(seen)}`);
    // reading what is kept costs no asking time: the clock starts with the first question
    let clock = 0; const slow = askingBudget(100, () => clock);
    clock = 5000; const first = slow(); clock = 5100; const within = slow(); clock = 5101;
    if (first || within || !slow()) return simWorldFailure(`asking time ${JSON.stringify([first, within])}`);
    // without a limit everything given under older rules is asked again
    await run({ rules: 'install-9', at: NOW + 20 * 60_000 });
    if (asked.length !== 600) return simWorldFailure(`a run with time asked ${asked.length} of 600`);
    return { ok: true };
  },
}, {
  id: 'PR-TRIAGE-RAW-EDIT',
  title: 'a focused raw rewritten in place, with every receipt untouched, is judged again by the real receipt pick',
  async run(ctx) {
    const pol = livePrTriagePolicy();
    if (!pol) return simWorldFailure('pr-aging.yaml triage unreadable');
    const repo = join(ctx.universeRoot, 'repo'), stateRoot = join(ctx.universeRoot, 'state'), seatRoot = join(ctx.universeRoot, 'seat');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    const commit = (file: string, text: string) => { writeFileSync(join(repo, file), text); git('add', file); git('commit', '-qm', text); return git('rev-parse', 'HEAD'); };
    git('init', '-q', '-b', 'main'); commit('base.ts', 'base'); git('checkout', '-qb', 'feature');
    const old = commit('feature.ts', 'the change');
    git('checkout', '-q', 'main'); git('update-ref', 'refs/remotes/origin/main', commit('main.ts', 'main moved')); git('checkout', '-q', 'feature'); git('merge', '-q', '--no-edit', 'main');
    const head = git('rev-parse', 'HEAD');
    const red = join(pregateLaneDir('PREGATE-RED', seatRoot), `3-${old.slice(0, 12)}-host-a`), file = join(red, 'receipt.json'), raw = join(red, 'focused.raw');
    mkdirSync(red, { recursive: true });
    writeFileSync(file, JSON.stringify({ pr: 3, head: old, host: 'host-a', status: 'RED', steps: [{ name: 'changed-tsc', exit: 1 }], focused: ['a.test.ts'], rawSha256: { 'focused.raw': createHash('sha256').update('raw-ok').digest('hex') } }));
    writeFileSync(raw, 'raw-ok');
    const others = () => [statSync(red).mtimeMs, statSync(file).ctimeMs].join();
    const before = others();
    let picks = 0;
    const count = async () => {
      picks = 0;
      const p: PrInfo = { number: 3, head, base: 'main', draft: false, state: 'OPEN', title: 'PR 3', author: 'HAND-1', files: ['feature.ts'], createdAt: new Date(NOW - H).toISOString() };
      const answers = new TriageAnswers(join(stateRoot, 'land-graph', 'pr-triage-answers.json'), { rules: 'r', now: NOW, maxAgeHours: 6 });
      await triageCountOnce({ stateRoot, now: () => new Date(NOW), listPrs: async () => [p], headTimes: () => new Map([[head, NOW - H]]), receipt: (n, h) => { picks++; return pickLandPregateReceipt(n, h, repo, stateRoot, [], [red]); } }, pol,
        { seatRoot, cellOf: () => null, reviewMust: () => null, reviewFail: () => false, answers });
      return (JSON.parse(readFileSync(join(stateRoot, 'land-graph', 'pr-triage-answers.json'), 'utf8')) as Record<string, { said: { v: { reusedFrom?: string } | null } }>)['3:carried-red']?.said.v;
    };
    const first = await count();
    if (first?.reusedFrom !== old || picks !== 1) return simWorldFailure(`the older RED did not carry ${JSON.stringify(first)} (${picks})`);
    await count();
    if (picks) return simWorldFailure('nothing changed and it was judged again');
    writeFileSync(raw, 'raw-no'); // same length, same file: only what it says changed · the verdict of an older RED stands on its steps
    const second = await count();
    ctx.recorder.event('triage-count:raw-edit', { picks });
    if (others() !== before) return simWorldFailure('the scene touched more than the raw');
    if (picks !== 1 || second?.reusedFrom !== old) return simWorldFailure(`a rewritten raw was not judged again (${picks}) ${JSON.stringify(second)}`);
    return { ok: true };
  },
}];
