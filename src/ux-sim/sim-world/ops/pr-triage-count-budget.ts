// PR-TRIAGE-COUNT-BUDGET — the triage count asked git about every open PR on every run and was cut at 900 s (12-22 · 16 of 32 runs).
// Fake device = the open-PR list, the head times and the two expensive readers (review admission · carried receipt), which count how often
// they are asked, and a clock that «spends» after a given number of answers. Real code = triageCountOnce → triageInputs → TriageAnswers /
// keptReview / rulesVersion ⊕ the real pr-aging.yaml. Expectations are literals.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pickLandPregateReceipt, triageCountOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { keptReview, parseTriageAnswersPolicy, rulesVersion, TriageAnswers, TriagePaused } from '../../../kit/pr-aging/triage-answers.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import type { PrInfo, Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-22T06:00:00Z');
const H = 3_600_000; // not-policy: unit conversion
const HOST = 'host-a';
const sha = (n: number, salt: string): string => `${salt}${String(n).padStart(5, '0')}`.padEnd(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-TRIAGE-COUNT-BUDGET',
  title: 'the PR triage count asks only about PRs that changed, stops when its time is used up and goes on from there next time',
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
      const answers = new TriageAnswers(kept, { rules: o.rules ?? 'rules-1', now: at, maxAgeHours: pol.maxAgeHours, ...(o.free ? {} : { spent: () => asked.length >= (o.stopAfter ?? Infinity) }) });
      const gate = (p: PrInfo) => (unread.has(p.number) || (unreadable && p.number === 5) ? null : fails.has(p.number));
      const review = keptReview<PrInfo>({ rests: p => [p.head, p.title], must: () => null, fail: p => { const a = `review ${p.number}`; if (!asked.includes(a)) asked.push(a); return gate(p); } }, answers);
      const prs = [...heads].map(([number, head]): PrInfo => ({ number, head, base: 'main', draft: false, state: 'OPEN', title: `PR ${number}`, author: 'HAND-1', files: [`src/f${number}.ts`], createdAt: new Date(NOW - H).toISOString() }));
      const receipt = (pr: number, head: string): Receipt | null => { asked.push(`receipt ${pr}`);
        return { dir: 'carried', head, host: HOST, focused: [], rawDir: '', reusedFrom: sha(3, 'b'), red: { failed: [{ name: carriedStep, exit: 1 }] } }; };
      try {
        const r = await triageCountOnce({ stateRoot, now: () => new Date(at), listPrs: async () => prs, headTimes: () => new Map(prs.map(p => [p.head, NOW - 5 * H] as const)), receipt }, triagePol,
          { seatRoot, cellOf: () => null, ...review, answers });
        return { open: r.kpi.open_prs, untouched: r.inventory?.red_fail_untouched_4h ?? null };
      } catch (e) { if (e instanceof TriagePaused) return { done: e.done, total: e.total }; throw e; }
    };
    const file = () => JSON.parse(readFileSync(counted, 'utf8')) as { at: string; kpi: { open_prs: number }; counting?: { done: number; total: number } };
    const is = (got: unknown, want: unknown): boolean => JSON.stringify(got) === JSON.stringify(want);

    // the very first count is cut off: no numbers yet, and how far it got is on disk
    let r: unknown = await count({ stopAfter: 4 });
    if (!is(r, { done: 3, total: 12 }) || 'kpi' in file() || !is([file().counting?.done, file().counting?.total], [3, 12])) return simWorldFailure(`first pause ${JSON.stringify([r, existsSync(counted) && file()])}`);
    rmSync(counted); rmSync(kept);
    // first count: every PR once · an unreadable gate leaves the number unmeasured, never 0
    r = await count();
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

    // the rules changed → every kept answer is dropped · 4 answers fit in one run → it stops, keeps them and goes on
    const at0 = file().at;
    const steps: unknown[] = [];
    for (let i = 0; i < 6 && !(steps.at(-1) as { open?: number } | undefined)?.open; i++) {
      steps.push(await count({ rules: 'rules-2', at: NOW + (i + 1) * 60_000, stopAfter: 4 }));
      const f = file();
      if (i === 0 && (f.at !== at0 || f.kpi.open_prs !== 12 || !is([f.counting?.done, f.counting?.total], [3, 12]))) return simWorldFailure(`a paused count replaced the last whole one ${JSON.stringify(f)}`);
    }
    if (!is(steps, [{ done: 3, total: 12 }, { done: 7, total: 12 }, { done: 11, total: 12 }, { open: 12, untouched: 2 }])) return simWorldFailure(`paused runs ${JSON.stringify(steps)}`);
    if (file().counting) return simWorldFailure('a whole count still says it is counting');
    ctx.recorder.event('triage-count:resumed', { steps });
    // PRs 1 to 4 stay unreadable and use up the time of every run: the count still reaches PR 12, says «unmeasured», and asks them again next time
    for (const n of [1, 2, 3, 4]) unread.add(n);
    const past: unknown[] = [];
    for (let i = 0; i < 6 && !(past.at(-1) as { open?: number } | undefined)?.open; i++) past.push(await count({ rules: 'rules-4', stopAfter: 4 }));
    if (!is(past, [{ done: 3, total: 12 }, { done: 7, total: 12 }, { done: 11, total: 12 }, { open: 12, untouched: null }])) return simWorldFailure(`unreadable PRs in front: ${JSON.stringify(past)}`);
    // the run that acts has no time limit: it never takes over «unreadable» from a count that was cut off
    await count({ rules: 'rules-4', stopAfter: 2 });
    unread.clear();
    await count({ rules: 'rules-4', free: true });
    if (!['review 1', 'review 2'].every(x => asked.includes(x))) return simWorldFailure(`the acting run took over an unreadable gate: asked ${asked.join()}`);
    for (const n of [1, 2, 3, 4]) unread.add(n);
    await count({ rules: 'rules-5' });
    unread.clear();
    r = await count({ rules: 'rules-5' });
    if (!is(asked, ['review 1', 'review 2', 'review 3', 'review 4']) || !is(r, { open: 12, untouched: 2 })) return simWorldFailure(`readable again: ${asked.join()} · ${JSON.stringify(r)}`);
    // the receipt is rewritten in place (the folder's own time does not move) → it is judged again
    const receiptFile = join(redDir, 'receipt.json'), folderTime = statSync(redDir).mtimeMs;
    writeFileSync(receiptFile, readFileSync(receiptFile, 'utf8').replace('changed-tsc', 'isolation')); carriedStep = 'isolation';
    await count({ rules: 'rules-5' });
    if (statSync(redDir).mtimeMs !== folderTime || !is(asked, ['receipt 3'])) return simWorldFailure(`rewritten receipt asked ${asked.join()}`);
    ctx.recorder.event('triage-count:past-unreadable', { past });
    // even with no time at all a run gives one new answer
    r = await count({ rules: 'rules-3', stopAfter: 0 });
    if (!is(r, { done: 1, total: 12 })) return simWorldFailure(`no-time run ${JSON.stringify(r)}`);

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
