// Done-when 2: Infra-error on both legacy and graph runners (infra-error@legacy·s1, infra-error@graph·s1) classifies as unmeasured infra, retries on another host, and creates zero sign-refused or door-block cases.
// Done-when 3: Once the retry produces 5-seed passing receipts for both legacy and graph runners, assessSimEvidence returns met and wakeButler signs the cell green with the sim receipt line.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { wakeButler } from '../../../judge-butler/agent.js';
import type { ButlerPorts, ButlerView, DeskPort } from '../../../judge-butler/body.js';
import { collectPrFacts, type CollectorDeps, type PrMeta } from '../../../judge-butler/collector.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { loadButlerSmart, type ButlerSmartInput } from '../../../judge-butler/smart.js';
import { collect, dispatchOnce, fileDeskStore, finish, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { classifyBoardRequirements, decomposeDoneCriterion } from '../../../kit/requirement-judge/index.js';
import { assessSimEvidence, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { evidencePrRefs } from '../../../release-loop/green-triage.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const metLlm = async (prompt: string): Promise<string> => {
  const line = (tag: string) => prompt.split('\n').find((l) => l.startsWith(tag))!.slice(tag.length);
  if (prompt.startsWith('Split the criterion')) {
    return JSON.stringify({ segments: [{ text: JSON.parse(line('Criterion: ')) as string, classification: 'must' }] });
  }
  if (prompt.startsWith('Independently audit')) return JSON.stringify({ approved: true, reason: 'one must' });
  const input = JSON.parse(line('Input: ')) as { requirements: Array<{ id: string }>; evidence: Array<{ id: string }> };
  return JSON.stringify({
    requirements: input.requirements.map((r) => ({
      id: r.id,
      classification: 'must',
      fulfilled: true,
      evidenceIds: [input.evidence[0]!.id],
      reason: 'met',
      gap: 'none',
      clause: '',
    })),
  });
};

const rec = (scenario: string, verdict: string, engine: SimWorldEngine, seed: number) => ({
  world: 'supervisors',
  scenario,
  engine,
  seed,
  expected: 'green',
  actual: verdict === 'pass' ? 'pass' : verdict,
  verdict,
  diffFirstLine: null,
  observedReason: null,
  dir: `${scenario}/${engine}-s${seed}`,
  wallMs: 2,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SIM-RECEIPT-INFRA-ERROR-BLOCKS-SIGN',
    title: 'Sim receipt infra-error on legacy and graph runners does not refuse sign-off and signs green once passing receipts arrive',
    async run(ctx) {
      // Infra errors from either engine are unmeasured evidence and trigger a retry.
      ctx.recorder.step('butler-infra-retry-no-refusal');
      const pr = 42819 + (ctx.seed % 50);
      const head = (ctx.seed + 10).toString(16).padStart(8, '0').repeat(5).slice(0, 40);
      const head12 = head.slice(0, 12);
      const cellId = `SIM-RECEIPT-CELL-S${ctx.seed}`;
      const sceneName = 'JB-CRIT-EMPTY';
      const criterion = `${sceneName} 장면이 5 seeds · 두 엔진에서 초록`;
      const makeSummary = (seed: number, rows: ReturnType<typeof rec>[]): SimSummaryIn => ({
        runId: `${pr}-${head12}-s${seed}-${sceneName}`,
        summary: { schema: 'sim-world.summary/1', seed, engine: 'both', scenarios: rows },
      }) as unknown as SimSummaryIn;
      const infraRun = makeSummary(1, [
        rec(sceneName, 'infra-error', 'legacy', 1),
        rec(sceneName, 'infra-error', 'graph', 1),
      ]);
      const prs = [{ pr, head, scenes: [] }];
      const sourceAt = (at: string, path: string, number: number): string | null =>
        at === head && number === pr && path === 'src/ux-sim/sim-world/supervisors/judge-criterion.ts'
          ? readFileSync(join(REPO_ROOT, path), 'utf8') : null;

      const assessedInfra = assessSimEvidence({ cellId, criterion, e4Line: null, prs }, { summaries: [infraRun], sourceAt });
      if (assessedInfra.need !== 'missing') {
        ctx.recorder.event('assess.infra', { need: assessedInfra.need });
        return fail('infra-not-missing', `expected need=missing, got ${assessedInfra.need}`);
      }
      ctx.recorder.event('assess.infra', { need: assessedInfra.need, why: assessedInfra.why });
      if (JSON.stringify(assessedInfra.infra) !== JSON.stringify({ scenes: [sceneName], records: 2 })) {
        return fail('infra-shape', `expected infra={scenes:['${sceneName}'],records:2}, got ${JSON.stringify(assessedInfra.infra)}`);
      }
      if (assessedInfra.why !== `시뮬 인프라 오류(측정 없음) — 장면 ${sceneName} 인프라 오류 2 (infra-error@legacy·s1 infra-error@graph·s1) — 측정 없음 · 회귀 아님`) {
        return fail('infra-why', `unexpected infra why: ${assessedInfra.why}`);
      }

      let nowMs = Date.UTC(2026, 11, 6, 1, 0, 0);
      const kinds = parseJobKinds(readFileSync(join(REPO_ROOT, 'graphs/policies/job-kinds.yaml'), 'utf8'));
      const retryRoot = join(ctx.universeRoot, `retry-${ctx.engine}`);
      mkdirSync(retryRoot, { recursive: true });
      const store = fileDeskStore(join(retryRoot, 'gate-desk'), () => nowMs);
      const mem = fileMemory(join(retryRoot, 'mem'));
      const cellRetry: CellIn & { status: string; evidence: string } = {
        id: cellId,
        title: cellId,
        doneCriterion: criterion,
        status: 'yellow',
        owner: 'TC',
        evidence: `#${pr} merged`,
        updatedAt: '2026-12-06T00:00:00.000Z',
        updatedBy: 'TC',
      };
      const prBody = `칸: ${cellId} (0.4.6 P0 · owner TC)`;
      const depsRetry: CollectorDeps = {
        merged: new Map([[pr, 'f'.repeat(40)]]),
        landedHead: () => head,
        cacheDir: join(retryRoot, 'cache'),
        prMeta: (p): PrMeta | null => (p === pr ? { head, files: ['src/ux-sim/sim-world/ops/x.ts'], title: `fix: ${cellId}`, body: prBody, headRef: `fix/${cellId.toLowerCase()}` } : null),
        receipt: (_p, h) => ({ head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}`, focusedFiles: 1, focused: { pass: 5, fail: 0 } }),
        security: () => [],
        cells: [cellRetry],
        pipelineCells: () => [],
      };
      const factsRetry = collectPrFacts(evidencePrRefs(cellRetry.evidence), depsRetry);
      const posted: Array<{ key: string; to: string; body: string }> = [];
      const desk: DeskPort = {
        submit: (kind, params) => {
          const r = submit(store, kinds, { kind, by: 'JUDGE-BUTLER', params }, nowMs);
          return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued, attempt: r.job.attempt };
        },
        collect: () => collect(store, 'JUDGE-BUTLER'),
      };
      let smart: ButlerSmartInput | null = null;
      if (ctx.engine === 'graph') {
        const loaded = loadButlerSmart();
        if (!loaded.cfg) return fail('butler-smart', `agent.yaml refused: ${loaded.errors.join(' · ')}`);
        smart = { cfg: loaded.cfg, l0: 'JUD' };
      }

      const initialJob = submit(store, kinds, {
        kind: 'sim-scene',
        by: 'JUDGE-BUTLER',
        params: { world: 'supervisors', scene: sceneName, pr: String(pr), head, cell: cellId },
      }, nowMs);
      // Both runners were admitted by capability discovery. The first loses isolation at runtime.
      const firstHost = { host: 'sim-host-a', free: 1, tags: ['capability:userns'] };
      const retryHost = { host: 'sim-host-b', free: 1, tags: ['capability:userns'] };
      dispatchOnce(store, kinds, { nowMs, runnerHost: 'sim-runner', alive: () => true, kill: () => {}, launch: () => 1, room: () => [firstHost] });
      const failedJob = finish(store, initialJob.job.key, 1, {
        rc: 1,
        outTail: 'network-zero simulation requires a usable Linux unshare -rn or bwrap --unshare-net',
      }, nowMs);
      if (failedJob?.status !== 'done' || failedJob.result?.rc !== 1) {
        return fail('infra-job-not-measured', 'Expected the first host to finish the job with exit code 1.');
      }

      const retryPorts: ButlerPorts = {
        memory: mem,
        merged: new Set([pr]),
        sign: () => { throw new Error('must not sign while only infra-error receipts exist'); },
        readCell: (id) => (id === cellId ? { ...cellRetry } : null),
        freshFacts: () => new Map<number, PrFacts>(factsRetry),
        simSummaries: () => [infraRun],
        simSourceAt: sourceAt,
        decomposeCriterion: (id, c) => decomposeDoneCriterion(id, c, { callLLM: metLlm }),
        judgeCriterion: (input) => classifyBoardRequirements(input, { callLLM: metLlm }),
        expireHolds: () => [],
        post: (key, to, body) => { posted.push({ key, to, body }); return posted.length; },
        answerHand: () => null,
        escalateHand: () => null,
        desk,
      };
      const retryView: ButlerView = {
        now: new Date(nowMs),
        version: '0.4.6',
        build: 'e'.repeat(40),
        cells: [{ ...cellRetry }],
        prFacts: new Map<number, PrFacts>(factsRetry),
        holds: [],
        blocks: [],
        hands: [],
      };
      const wakeInfra = await wakeButler({ view: retryView, ports: retryPorts, smart });
      ctx.recorder.event('butler.infra', {
        engine: ctx.engine,
        signed: wakeInfra.tick.signed,
        refused: wakeInfra.tick.signRefused,
        notSigned: wakeInfra.tick.notSigned,
      });
      if (wakeInfra.tick.signRefused.length !== 0 || (wakeInfra.tick.doorBlocked?.length ?? 0) !== 0) {
        return fail('infra-caused-refusal', `expected 0 refusals and 0 door blocks, got refused=${JSON.stringify(wakeInfra.tick.signRefused)} door=${JSON.stringify(wakeInfra.tick.doorBlocked)}`);
      }
      if (JSON.stringify(wakeInfra.tick.notSigned.map((x) => x.why.split(' · ').pop())) !== JSON.stringify(['인프라 재시도 1/2'])) {
        return fail('infra-not-retried', `expected retry 1/2, got ${JSON.stringify(wakeInfra.tick.notSigned)}`);
      }
      const requeuedJob = store.read(initialJob.job.key)!;
      if (requeuedJob.status !== 'queued' || requeuedJob.params.infra_retry !== '1' || requeuedJob.params.avoid_hosts !== 'sim-host-a') {
        return fail('infra-job-state', `unexpected job state: ${JSON.stringify(requeuedJob)}`);
      }
      const dispatched = dispatchOnce(store, kinds, {
        nowMs,
        runnerHost: 'sim-runner',
        alive: () => true,
        kill: () => {},
        launch: () => 2,
        room: () => [{ ...firstHost, free: 2 }, retryHost],
      });
      if (JSON.stringify(dispatched.launched.map((l) => l.host)) !== JSON.stringify(['sim-host-b'])) {
        return fail('infra-avoid-host', `expected dispatch to sim-host-b, got ${JSON.stringify(dispatched.launched)}`);
      }
      const retryCases = readFileSync(join(mem.root, 'cases.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => (JSON.parse(line) as { kind: string }).kind);
      if (retryCases.some((k) => k === 'sign-refused' || k === 'door-block') || posted.length !== 0) {
        return fail('infra-bad-side-effect', `unexpected refusal cases or mail: cases=${JSON.stringify(retryCases)} posted=${JSON.stringify(posted)}`);
      }

      // A capable host produces passing 5-seed receipts on both legacy and graph -> judge-butler signs green.
      ctx.recorder.step('butler-signs-after-passing-retry');
      const passingRuns = [1, 2, 3, 4, 5].map((seed) =>
        makeSummary(seed, [rec(sceneName, 'pass', 'legacy', seed), rec(sceneName, 'pass', 'graph', seed)]));
      const assessedMet = assessSimEvidence({ cellId, criterion, e4Line: null, prs }, { summaries: [infraRun, ...passingRuns], sourceAt });
      if (assessedMet.need !== 'met' || assessedMet.note !== `sim ${sceneName} 시드 5·graph+legacy·regression 0`) {
        return fail('retry-not-met', `expected met with 5-seed both-engine note, got ${JSON.stringify(assessedMet)}`);
      }

      const signRoot = join(ctx.universeRoot, `sign-${ctx.engine}`);
      mkdirSync(signRoot, { recursive: true });
      const signMem = fileMemory(join(signRoot, 'mem'));
      const cellSign: CellIn & { status: string; evidence: string; updatedBy?: string; updatedAt?: string } = { ...cellRetry };
      const signPorts: ButlerPorts = {
        memory: signMem,
        merged: new Set([pr]),
        sign: (id, evidence, expected) => {
          if (id !== cellSign.id || cellSign.status !== expected.status || cellSign.evidence !== expected.evidence) {
            throw new Error('snapshot moved');
          }
          Object.assign(cellSign, { status: 'green', evidence, updatedBy: 'JUDGE-BUTLER', updatedAt: new Date(nowMs).toISOString() });
        },
        readCell: (id) => (id === cellSign.id ? { ...cellSign } : null),
        freshFacts: () => new Map<number, PrFacts>(factsRetry),
        simSummaries: () => [infraRun, ...passingRuns],
        simSourceAt: sourceAt,
        decomposeCriterion: (id, c) => decomposeDoneCriterion(id, c, { callLLM: metLlm }),
        judgeCriterion: (input) => classifyBoardRequirements(input, { callLLM: metLlm }),
        expireHolds: () => [],
        post: () => null,
        answerHand: () => null,
        escalateHand: () => null,
      };
      const signView: ButlerView = {
        now: new Date(nowMs),
        version: '0.4.6',
        build: 'e'.repeat(40),
        cells: [{ ...cellSign }],
        prFacts: new Map<number, PrFacts>(factsRetry),
        holds: [],
        blocks: [],
        hands: [],
      };
      const wakeGreen = await wakeButler({ view: signView, ports: signPorts, smart });
      ctx.recorder.event('butler.signed', {
        engine: ctx.engine,
        signed: wakeGreen.tick.signed,
        status: cellSign.status,
      });
      if (JSON.stringify(wakeGreen.tick.signed) !== JSON.stringify([cellId]) || wakeGreen.tick.signRefused.length !== 0) {
        return fail('not-signed-after-retry', `expected signed=[${cellId}], got signed=${JSON.stringify(wakeGreen.tick.signed)} refused=${JSON.stringify(wakeGreen.tick.signRefused)}`);
      }
      if (cellSign.status !== 'green' || cellSign.updatedBy !== 'JUDGE-BUTLER' || !cellSign.evidence.includes(`sim ${sceneName} 시드 5·graph+legacy·regression 0`)) {
        return fail('green-receipt-line', `unexpected signed cell state: ${JSON.stringify(cellSign)}`);
      }
      return { ok: true };
    },
  },
];
