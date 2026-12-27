import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { butlerHome } from '../../../judge-butler/memory.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { receiptFoldersMark, signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { TickBudgetExpired } from '../../../kit/tick-clock/index.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import type { SimWorldScenario } from '../types.js';

/** Source: 12-25 04:18 KST. A judge round spent 344 seconds collecting. 114 of the 134 seconds of its pull request pass went into one
 *  question, asked again in every round for 771 landed pull requests with a red receipt or none: has a better one arrived? Each question
 *  started git several times, and four of them waited ten seconds for servers that no longer exist. No answer had changed.
 *  The world is the judge's saved facts on disk, its receipt folders, the pass of a round, and the runner that writes the round's record. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-ROUND-ASKS-CHANGED-RECEIPTS', title: 'A judge round asks for a receipt again only when the receipt folders of that pull request changed',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'changed-receipts'), home = join(root, 'home'), lane = join(root, 'receipts');
    for (const dir of [home, lane, join(root, 'review-results'), join(home, 'review-results')]) mkdirSync(dir, { recursive: true });
    const all = Array.from({ length: 30 }, (_, i) => 52000 + ctx.seed * 100 + i), head = (pr: number) => String(pr).padStart(40, 'a');
    const folders = new Map<number, string[]>(), asked: number[] = [];
    let clock = 1_798_000_000;
    const put = (pr: number, fail: number, name = `${pr}-red`) => {
      const dir = join(lane, name); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ fail }));
      clock += 60; utimesSync(join(dir, 'receipt.json'), clock, clock);
      folders.set(pr, [...new Set([...(folders.get(pr) ?? []), dir])]);
    };
    for (const pr of all.slice(5)) put(pr, 2); // the first five have no receipt at all
    const receiptOf = (pr: number) => {
      const dir = folders.get(pr)?.at(-1); if (!dir) return null;
      const { fail } = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')) as { fail: number };
      return { head: head(pr), dir: `PREGATE-${fail ? 'RED' : 'GREEN'}/${pr}`, focusedFiles: 1, focused: { pass: 3, fail }, grade: 'L2', focusedExit: fail ? 1 : 0, focusedList: ['src/a.ts'] };
    };
    const store = fileDeskStore(join(root, 'desk'));
    const round = (refresh = 1000): { asked: number[]; wanted: number[]; saw: Map<number, PrFacts> } => {
      const cache = signingCache(home, () => undefined, () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'rules', scenes: () => new Map(), inactiveRefreshTicks: refresh, ruling: () => '' });
      const sources = { signingCache: cache, merged: new Map(all.map(pr => [pr, head(pr)])), landedHead: head, prMeta: () => null, security: () => [],
        contractReview: () => ({ reviewCoreClear: true, securityClear: true }), receiptMark: (pr: number) => receiptFoldersMark(folders.get(pr) ?? []),
        receipt: (pr: number) => { asked.push(pr); return receiptOf(pr); } } as unknown as CollectorDeps;
      const pending = new Set<number>(); asked.length = 0;
      const saw = fleetFacts({ cache, sources, store, kinds: { kinds: new Map() } as never, build: null, policyHash: null, main: null, version: 'sim', pending: pr => pending.add(pr) })(all, true, 'cache-only');
      const during = [...new Set(asked)].sort();
      // The reader outside the round reads what the round wanted.
      for (const pr of pending) cache.begin(pr)({ pr, merged: true, landedHead: head(pr), ledgerHead: head(pr), receipt: receiptOf(pr), files: ['src/a.ts'], securityFindings: [], reviewCoreClear: true, securityClear: true, binding: null } as unknown as PrFacts, true);
      cache.flush(true);
      return { asked: during, wanted: [...pending].sort(), saw };
    };
    const fails: string[] = [], check = (what: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) fails.push(`${what}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const first = round(), second = round(), quiet = round(), quietAgain = round();
    check('pull requests read in the first round', all.length, first.wanted.length);
    check('pull requests asked for a receipt once after they were read', all.length, second.asked.length);
    check('receipt questions in a round after which no folder changed', 0, quiet.asked.length);
    check('receipt questions in the round after that one', 0, quietAgain.asked.length);

    const [none, better, worse, raw] = [all[0]!, all[6]!, all[7]!, all[8]!];
    put(none, 0, `${none}-green`); put(better, 0, `${better}-green`); put(worse, 5); writeFileSync(join(folders.get(raw)![0]!, 'focused.raw'), 'came home');
    utimesSync(folders.get(raw)![0]!, clock + 60, clock + 60);
    const arrived = round(), settled = round(), after = round();
    ctx.recorder.event('judge.receipts.asked', { first: first.asked.length, second: second.asked.length, quiet: quiet.asked.length, arrived: arrived.asked, after: after.asked.length });
    check('pull requests asked after a new folder, a better one, a rewritten receipt and a raw that came home', [none, better, worse, raw], arrived.asked);
    check('pull requests whose new answer goes to the reader', [none, better, worse], arrived.wanted);
    check('failures the next round sees for the three', [0, 0, 5], [none, better, worse].map(pr => (settled.saw.get(pr)?.receipt?.focused as { fail: number } | undefined)?.fail));
    check('receipt questions once those answers are saved', 0, after.asked.length);
    const refreshed = round(1);
    check('pull requests asked in full when their refresh is due, though no folder changed', all.length, refreshed.asked.length);

    // The runner writes how long each part of collecting took, also when the round ended there.
    let now = Date.parse('2026-12-24T19:18:26Z'); const start = now;
    const io = { nowMs: () => now, processStartMs: () => start, early: () => ({ tick_wall_budget_sec: 600 }), lock: () => ({ held: false, release() {} }), beat: () => {},
      liveContext: (_at: Date, opts: { mark?: (name: string) => void; observe?: (name: string, row: unknown) => void }) => {
        for (const [name, sec] of [['collect.prep', 14], ['collect.prs', 330], ['collect.view', 6]] as const) { opts.mark?.(name); now += sec * 1000; }
        throw new TickBudgetExpired();
      } } as unknown as JudgeButlerTickIo;
    await judgeButlerTickWith(io)({ stateRoot: root } as never);
    const record = JSON.parse(readFileSync(join(butlerHome(root), 'last-tick.json'), 'utf8')) as { collectEvidence?: { seconds?: Record<string, number> } };
    check('seconds of each part of collecting in the record of the round', { prep: 14, prs: 330, view: 6 }, record.collectEvidence?.seconds);
    return fails.length ? { ok: false, diff: fails.join('. ') } : { ok: true };
  },
}];
