// FU-EDGE-EARLIER-FINDING-GONE-FROM-MAIN — An open core finding in the real review ledger of an earlier landing reaches the judge round by its own words and holds the cell until answered gone
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { collectPrFacts } from '../../../judge-butler/collector.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { contractHash, type GoneFindings, type RowReading } from '../../../kit/cell-proof/index.js';
import { recordCellProofs } from '../../../kit/cell-proof/door.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { contractReviewAtLanded } from '../../../kit/requirement-judge/contract-review.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { recordReviewResult, REVIEW_STAGE } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE = 'SETTLED-FORMULA-ONE', REF = `supervisors/${SCENE}`;
const PRODUCT = 'src/kit/approval.ts', HELPER = 'src/ux-sim/sim-world/supervisors/settled-helper.ts';
const SHARED = 'src/ux-sim/sim-world/world-registry.ts', SOURCE = 'src/ux-sim/sim-world/supervisors/settled-formula-one.ts';
const PACK = 'src/ux-sim/worlds/packs/supervisors/settled-formula-one.yaml';
const EARLIER = 102, LAST = 101;
const FINDING_TEXT = 'The approval forgets its evidence';
const NOW = '2026-12-25T06:00:00.000Z';

const proof = { kind: 'sim', ref: REF, status: 'exists' } as const;
const contract: GoalContract = {
  contract: 'goal-contract@1',
  sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'The approval keeps the evidence', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'A missing item stops the approval', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'An approval arrives at the shipped entry', proof }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-EDGE-EARLIER-FINDING-GONE-FROM-MAIN',
    title: 'An open core finding in the real review ledger of an earlier landing reaches the judge round by its own words and holds the cell until answered gone',
    async run(ctx) {
      const t0 = Date.now();
      const root = mkdtempSync(join(ctx.universeRoot, 'fu-earlier-finding-'));
      const repo = join(root, 'repo');
      mkdirSync(repo, { recursive: true });

      const git = (...args: string[]): string => {
        const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]);
        if (r.status !== 0) throw new Error(r.stderr);
        return r.stdout.trim();
      };
      const put = (path: string, text: string): void => {
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), text);
      };
      const commit = (subject: string): string => {
        git('add', '.');
        git('commit', '-qm', subject);
        return git('rev-parse', 'HEAD');
      };

      git('init', '-q');
      put(PACK, `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${SCENE}\n    module: ${SOURCE}\n`);
      put(HELPER, 'export const helper = 1;\n');
      put(SHARED, 'export const worlds = 1;\n');
      put(PRODUCT, 'export const approval = false;\n');
      const earlierLanding = commit('An earlier landing (#102)');
      put('src/kit/next.ts', 'export const next = 1;\n');
      const parent = commit('before');
      put(PRODUCT, 'export const approval = true;\n');
      put(SOURCE, "import './settled-helper.js';\nimport '../world-registry.js';\nimport { approval } from '../../../kit/approval.js';\nif (!approval) throw new Error('C1');\n");
      const lastLanding = commit('The approval keeps its evidence (#101)');
      put('README.txt', 'later\n');
      const main = commit('later main');
      git('update-ref', 'refs/remotes/origin/main', main);

      const model = resourceFacts().review.primary;
      const hash = contractHash(contract);
      const rows = (): RowReading[] => ['C1', 'E1', 'U1'].map(row => ({ row, seen: true, line: 'if (!approval) throw', hole: 'none', text: '' }));
      const failures: string[] = [];
      const want = (label: string, ok: boolean, observed: unknown): void => {
        if (!ok) failures.push(`${label}: expected true, observed ${JSON.stringify(observed)}`);
      };

      const setupCell = (caseName: string) => {
        const state = join(root, caseName);
        const id = `CELL-${caseName.toUpperCase()}`;
        const board = new Set<string>([id]);
        let cell: CellIn = { id, title: id, status: 'yellow', contract, evidence: `#${LAST} #${EARLIER}` };
        let signed = 0;
        const posts: string[] = [];
        const door = (lines: unknown[]) => recordCellProofs(lines, {
          repo,
          root: state,
          now: () => new Date(NOW),
          cell: which => (which === id ? { id, contract } : undefined),
          register: input => { board.add(input.id); },
          onBoard: which => board.has(which),
        });
        door([
          {
            v: 1, kind: 'proof', cell: id, version: '9.9.9', contractHash: hash, pr: LAST,
            commit: lastLanding, parent, main, scenes: [REF], reverted: [PRODUCT], kept: [],
            with: [{ scene: REF, green: true, crash: false, line: '', seconds: 1 }],
            without: [{ scene: REF, green: false, crash: false, line: 'C1', seconds: 1 }],
            onmain: [{ scene: REF, green: true, crash: false, line: '', seconds: 1 }],
            outcome: 'proved', cause: '', seconds: 1,
          },
          {
            kind: 'reading', cell: id, contractHash: hash, proofCommit: lastLanding,
            readers: [0, 1].map(i => ({ brain: 'reader', conversation: `talk-${i}`, rows: rows(), goal: { covers: 'whole' as const, text: '' } })),
          },
        ]);

        const collect = () => collectPrFacts([LAST, EARLIER], {
          merged: new Map([[LAST, lastLanding], [EARLIER, earlierLanding]]),
          landedHead: pr => (pr === LAST ? lastLanding : earlierLanding),
          prMeta: pr => ({ head: pr === LAST ? lastLanding : earlierLanding, files: [PRODUCT], body: `칸: ${id}` }),
          receipt: () => null,
          security: () => [],
          contractReview: (pr, head, supplies) => contractReviewAtLanded(state, pr, head, { supplies, sceneRegistered: () => true }),
          cells: [{ id, status: 'yellow' }],
        });

        const tick = (facts: ReturnType<typeof collect>) => {
          const ports = {
            memory: fileMemory(state),
            cellReviewContext: { stateRoot: state, repo, main, undoRoot: () => state },
            merged: new Set(facts.keys()),
            freshFacts: () => facts,
            readCell: (which: string) => (which === id ? cell : null),
            sign: (_which: string, evidence: string, _expected: unknown, _by: unknown, write: (save: () => void) => void) => write(() => {
              signed++;
              cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' } as CellIn;
            }),
            setBack: (_which: string, line: string) => { cell = { ...cell, status: 'yellow', evidence: `${cell.evidence}\n${line}` }; },
            expireHolds: () => [],
            post: (_key: string, _to: string, body: string) => { posts.push(body); return posts.length; },
            answerHand: () => null,
            escalateHand: () => null,
            simSummaries: () => [],
            prSimSummaries: () => [],
            simSourceAt: () => null,
            doorHoldMs: 0,
            judgeCriterion: async () => { throw new Error('no reader is needed'); },
          } as unknown as ButlerPorts;
          const view = { now: new Date(NOW), version: '9.9.9', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] } as unknown as ButlerView;
          return withPolicies({ refusal_cache_max_age_min: 60 }, () => runTick(view, ports));
        };

        return { state, id, door, collect, tick, status: () => cell.status, signed: () => signed };
      };

      const goneLine: GoneFindings = {
        v: 1, kind: 'gone', pr: EARLIER, head: earlierLanding, main,
        findings: [{
          text: FINDING_TEXT,
          readers: ['a', 'b'].map(conversation => ({
            brain: 'reader', conversation, now: 'gone', file: PRODUCT, line: 'export const approval = true;', why: 'the evidence is kept',
          })),
        }],
      };

      // C1 + U1: open core finding in the real review ledger of an earlier landing reaches the judge round by its own words and holds until answered gone.
      const c1 = setupCell('open-core');
      const io1 = liveReviewIo(c1.state)!;
      want('open-core last review recorded', recordReviewResult(io1, {
        pr: LAST, head: lastLanding, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model,
        reviewed: true, verdict: 'pass', securityFindings: [], findings: [],
      }, new Date(NOW)).ok, true);
      want('open-core earlier review recorded', recordReviewResult(io1, {
        pr: EARLIER, head: earlierLanding, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model,
        reviewed: true, verdict: 'warn', securityFindings: [], findings: [{ class: 'core', text: FINDING_TEXT }],
      }, new Date(NOW)).ok, true);

      const facts1 = c1.collect();
      const earlierFacts1 = facts1.get(EARLIER);
      want('collector preserves open core finding wording', earlierFacts1?.reviewCoreClear === false && earlierFacts1?.reviewOpenCore?.length === 1 && earlierFacts1.reviewOpenCore[0] === FINDING_TEXT, earlierFacts1?.reviewOpenCore);

      const r1 = await c1.tick(facts1);
      const r1Why = [...r1.signRefused, ...r1.notSigned].map(x => x.why);
      want('cell stays held before finding is answered gone', c1.status() === 'yellow' && c1.signed() === 0 && r1Why.some(w => /#102 1 finding\(s\) open/u.test(w)), { status: c1.status(), signed: c1.signed(), why: r1Why });

      const storedGone = c1.door([goneLine]);
      want('gone answer stored', storedGone.some(s => s.stored && s.outcome === 'gone'), storedGone);

      const r2 = await c1.tick(facts1);
      const r2Why = [...r2.signRefused, ...r2.notSigned].map(x => x.why);
      want('cell signs green after finding is answered gone', c1.status() === 'green' && c1.signed() === 1, { status: c1.status(), signed: c1.signed(), why: r2Why });

      // E1a: a review with a security finding names no finding and keeps the cell held.
      const e1Sec = setupCell('security-finding');
      const ioSec = liveReviewIo(e1Sec.state)!;
      recordReviewResult(ioSec, {
        pr: LAST, head: lastLanding, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model,
        reviewed: true, verdict: 'pass', securityFindings: [], findings: [],
      }, new Date(NOW));
      recordReviewResult(ioSec, {
        pr: EARLIER, head: earlierLanding, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model,
        reviewed: true, verdict: 'fail', securityFindings: ['A secret is printed'], findings: [{ class: 'core', text: FINDING_TEXT }],
      }, new Date(NOW));
      const factsSec = e1Sec.collect();
      want('security finding names no reviewOpenCore', factsSec.get(EARLIER)?.reviewOpenCore === undefined, factsSec.get(EARLIER)?.reviewOpenCore);
      e1Sec.door([goneLine]);
      await e1Sec.tick(factsSec);
      want('security finding keeps cell held', e1Sec.status() === 'yellow' && e1Sec.signed() === 0, { status: e1Sec.status(), signed: e1Sec.signed() });

      // E1b: an unreadable review ledger names no finding and keeps the cell held.
      const e1Bad = setupCell('unreadable-ledger');
      const ledgerPath = stageLedgerPath(e1Bad.state, REVIEW_STAGE);
      mkdirSync(dirname(ledgerPath), { recursive: true });
      writeFileSync(ledgerPath, '{broken json\n');
      const factsBad = e1Bad.collect();
      want('unreadable review names no reviewOpenCore', factsBad.get(EARLIER)?.reviewOpenCore === undefined, factsBad.get(EARLIER)?.reviewOpenCore);
      e1Bad.door([goneLine]);
      await e1Bad.tick(factsBad);
      want('unreadable review keeps cell held', e1Bad.status() === 'yellow' && e1Bad.signed() === 0, { status: e1Bad.status(), signed: e1Bad.signed() });

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: failures.length === 0 ? 3 : 0, hints: 0, calls: 3, timeMs: Date.now() - t0 });
      ctx.recorder.event('fu-edge-earlier-finding-gone-from-main', { failures });

      if (failures.length > 0) return simWorldFailure(failures[0]!, failures.join(' | '));
      return { ok: true };
    },
  },
];
