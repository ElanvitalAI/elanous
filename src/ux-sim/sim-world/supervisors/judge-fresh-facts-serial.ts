import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import type { CellIn, ReceiptFacts } from '../../../judge-butler/done-when.js';
import { BUTLER_SEAT, fileMemory } from '../../../judge-butler/memory.js';
import { makeInputFp, prFactsJobParams, writeEnvelope, type PrFactsInput } from '../../../kit/pr-facts/envelope.js';
import { createFreshFacts, createPrFactsPort } from '../../../kit/pr-facts/port.js';
import { computePrFacts, PR_FACTS_BEGIN, PR_FACTS_END } from '../../../kit/pr-facts/worker.js';
import type { GitRun } from '../../../git-fs/smart-run.js';
import { fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds, runPrFactsJob } from '../../../kit/gate-desk/live.js';
import { ownChangeLines, prDelta } from '../../../kit/smart-merge/delta.js';
import { evidencePrRefs } from '../../../release-loop/green-triage.js';
import type { SimWorldScenario } from '../types.js';

const expected = [
  'CELL-01', 'CELL-02', 'CELL-03', 'CELL-04', 'CELL-05', 'CELL-06', 'CELL-07', 'CELL-08', 'CELL-09', 'CELL-10',
  'CELL-11', 'CELL-12', 'CELL-13', 'CELL-14', 'CELL-15', 'CELL-16', 'CELL-17', 'CELL-18', 'CELL-19', 'CELL-20',
  'CELL-21', 'CELL-22', 'CELL-23', 'CELL-24', 'CELL-25', 'CELL-26', 'CELL-27', 'CELL-28', 'CELL-29', 'CELL-30',
];
const rejects = [{ inputFp: 'bad' }, { policyHash: 'other' }, { build: 'other' }, { reasons: [] }];
const now = new Date('2026-12-07T12:00:00Z');
const gitDelayMs = 1_300;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-FRESH-FACTS-SERIAL',
  title: 'Remote PR facts preserve signing order and receipt revalidation',
  async run(ctx) {
    const input = { build: 'b'.repeat(40), main: 'c'.repeat(40), policyHash: 'd'.repeat(64) };
    const head = 'a'.repeat(40);
    const ids = new Map(expected.map((id, i) => [41001 + i, id]));
    const kinds = loadJobKinds();
    const git: GitRun = ([cmd, ...args]) => {
      const stdout = cmd === 'rev-parse' ? args.at(-1)!.replace('^{commit}', '') : cmd === 'merge-base' ? input.main
        : cmd === 'patch-id' ? `${head} ${head}` : cmd === 'diff' ? 'diff --git a/example.ts b/example.ts\n@@ -1 +1 @@\n-a\n+b\n' : '';
      return { status: 0, stdout, stderr: '' };
    };
    const run = async (mode: 'baseline' | 'local' | 'hit' | 'reject' | 'race' | 'prefetch-cap') => {
      const home = join(ctx.universeRoot, mode);
      mkdirSync(home, { recursive: true });
      const receiptFile = join(home, 'receipt.json');
      const receipt: ReceiptFacts = { head, dir: 'PREGATE-GREEN/fixture', focusedFiles: 1, focused: { exit: 0 } };
      writeFileSync(receiptFile, JSON.stringify(receipt));
      const store = fileDeskStore(join(home, 'desk'));
      const cells = new Map<string, CellIn>([...ids].map(([pr, id]) => [id, {
        id, status: 'yellow', title: 'Merged change with passing receipt', doneCriterion: 'Merged change with passing receipt', evidence: `PR #${pr}`,
      }]));
      const observations = new Set<string>();
      if (mode === 'hit' || mode === 'race' || mode === 'reject') {
        for (const pr of ids.keys()) {
          const i: PrFactsInput = { ...input, pr, head, old: null };
          const job = submit(store, kinds, { kind: 'pr-facts', by: 'OP', params: prFactsJobParams(i) }, now.getTime()).job;
          const measured = runPrFactsJob({ ...job, host: 'sim-worker', attempt: 1 }, (build, argv) => {
            const params = JSON.parse(argv[2]!);
            const payload = { inputFp: makeInputFp(i), result: computePrFacts(git, { ...i, head: params.head, build }), reasons: ['Measured the PR diff'] };
            return { kind: 'ran', rc: 0, stdout: Buffer.from(`${PR_FACTS_BEGIN}\n${JSON.stringify(payload)}\n${PR_FACTS_END}\n`),
              stderr: Buffer.alloc(0), commit: build, host: 'sim-worker', ms: 1 };
          });
          if (!('envelope' in measured)) throw new Error('Worker envelope missing');
          const path = writeEnvelope(home, measured.envelope);
          store.write({ ...job, status: 'done', host: 'sim-worker', result: { rc: 0 } });
          const corrupt = mode === 'reject' && rejects[pr - 41001];
          if (corrupt) writeFileSync(path, JSON.stringify({ ...measured.envelope, ...corrupt }));
        }
      }
      const envelope = () => createPrFactsPort({
        home, inputs: () => input, desk: () => ({ store, kinds }), by: 'OP',
        prefetchMax: mode === 'prefetch-cap' ? 3 : ids.size, log: outcome => { observations.add(outcome); },
      });
      let gitCalls = 0;
      let clock = 0;
      const collect: CollectorDeps = {
        merged: new Map([...ids.keys()].map(pr => [pr, input.main])),
        landedHead: () => head, cells: [...cells.values()], metaFetchPerTick: ids.size,
        prMeta: pr => ({ head, files: ['example.ts'], body: `Cell: ${ids.get(pr)}` }),
        ownChange: (_pr, sha) => {
          const d = prDelta((args, opts) => { gitCalls++; clock += gitDelayMs; return git(args, opts); }, sha, input.main);
          return 'error' in d ? null : ownChangeLines(d.diff);
        },
        receipt: () => JSON.parse(readFileSync(receiptFile, 'utf8')), security: () => [],
      };
      const refs = (cell: CellIn) => evidencePrRefs(cell.evidence ?? '');
      const memory = fileMemory(join(home, 'memory'));
      const tick = async () => {
        const d = mode === 'baseline' ? collect : { ...collect, envelope: envelope() };
        const prFacts = collectPrFacts(ids.keys(), d);
        gitCalls = 0;
        clock = 0;
        const ports: ButlerPorts = {
          memory, merged: new Set(ids.keys()), readCell: id => cells.get(id) ?? null, freshFacts: mode === 'baseline' ? cell => collectPrFacts(refs(cell), d) : createFreshFacts(d, refs),
          clockMs: () => clock,
          sign(id, evidence) { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: BUTLER_SEAT }); },
          decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
          judgeCriterion: async request => {
            if (mode === 'race') writeFileSync(receiptFile, JSON.stringify({ ...receipt, focused: { exit: 1 } }));
            return { trusted: true, policyVersion: 'sim', requirements: request.requirements.map(r => ({
              id: r.id, classification: 'must', fulfilled: true, evidenceIds: [request.evidence[0]!.id], reason: 'Passing receipt',
            })) };
          },
          expireHolds: () => [], post: () => 1, answerHand: () => null, escalateHand: () => null,
        };
        return runTick({ now, version: '0.4.8', cells: [...cells.values()], prFacts, holds: [], blocks: [], hands: [] }, ports);
      };
      if (mode === 'prefetch-cap') {
        collectPrFacts(ids.keys(), { ...collect, envelope: envelope() });
        return { jobs: store.list().length, observations: [], calls: 0, time: 0, signed: [], refused: [] };
      }
      const first = await tick();
      const calls = gitCalls;
      const time = clock;
      const jobsBefore = store.list().map(j => j.key).sort();
      if (mode === 'local') {
        // Offer the same PRs in another tick; the first job is still queued.
        await tick();
        if (JSON.stringify(store.list().map(j => j.key).sort()) !== JSON.stringify(jobsBefore)) throw new Error('Duplicate PR-facts job');
        const offers = readFileSync(join(store.root, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
        if (offers.filter(e => e.ev === 'submitted').length !== expected.length) throw new Error('Duplicate desk submission');
      }
      return { jobs: jobsBefore.length, observations: [...observations], calls, time, signed: first.signed, refused: first.signRefused };
    };
    const baseline = await run('baseline');
    const local = await run('local');
    const hit = await run('hit');
    const rejected = await run('reject');
    const race = await run('race');
    const capped = await run('prefetch-cap');
    const measured = { baseline, local, hit, rejected, race: race.refused[0], capped: capped.jobs, beforePerSign: baseline.calls / expected.length, localPerSign: local.calls / expected.length, hitPerSign: hit.calls / expected.length };
    ctx.recorder.event('judge-butler.pr-facts', measured);
    console.log('JUDGE-FRESH-FACTS-SERIAL', JSON.stringify({ beforePerSign: measured.beforePerSign, localPerSign: measured.localPerSign, hitPerSign: measured.hitPerSign,
      beforeGitMs: baseline.time, localGitMs: local.time, hitGitMs: hit.time, signed: hit.signed, rejected: rejected.observations, offers: local.jobs, race: measured.race, prefetch: capped.jobs }));
    const sameOrder = [baseline, local, hit, rejected].every(result => JSON.stringify(result.signed) === JSON.stringify(expected));
    return sameOrder && measured.beforePerSign === 18 && measured.localPerSign === 12 && hit.calls === 0 && local.jobs === 30 && capped.jobs === 3 &&
      rejects.length === rejected.observations.filter(x => x.startsWith('reject:')).length &&
      race.signed.length === 0 && race.refused.some(r => r.why === '판단 중 칸 또는 PR 근거 변경')
      ? { ok: true } : { ok: false, diff: JSON.stringify(measured) };
  },
}];
