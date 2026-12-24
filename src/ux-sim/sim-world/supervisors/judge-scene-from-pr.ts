// SIM-WORLD supervisors — JUDGE-SCENE-FROM-PR-DIFF ⊕ JUDGE-SCENE-RERUN-ON-BUILD (11-30 01:4x · greens 1/h). The butler refused
// cells whose done criterion reads as a sim («시험 우주 … 주입») but names no scene id («장면 id 를 적은 sim world 영수 없음 · 증거
// 명령 없음») although the cell's own PR registered the scene (GH-PROXY-LAYER-FU · HAND-NAME-GENERAL · MEMORY-CONTRACT-FU …), and
// its self-run «kept» every seed that had failed on an older build («s1..s5 kept» on f3ec2023 = #40891 · STAGE-SLOTS · C5).
// Each wake scene drives the REAL judge-butler wake (wakeButler → runTick → the collector → the kit's assessSimEvidence); the
// rerun scene drives the REAL runNamedScene over a real git repo and a real run root. Only the scene runner, the LLM, gh and the
// PR-own change text are faked. Five seeds, both engines. Expectations are independent literals (rule 11).
//   JB-SCENE-FROM-PR-DIFF    sim criterion without a scene id · the PR-own diff registers one scene under src/ux-sim/worlds/ (and a
//                            doc names another in prose) → the butler runs that scene itself (one run) and signs on it
//   JB-SCENE-NONE-ONE-MAIL   the same criterion · the PR-own diff registers no scene → refused with «PR diff 에 등록 장면 없음» and
//                            exactly ONE request to the cell owner over two ticks (no mail flood)
//   JB-SIM-TEST-IN-RECEIPT   no scene anywhere · the PR adds its own sim test file and its same-head receipt's focused stage ran
//                            and passed it → signed on that run · the receipt that did not run it → refused
//   JB-SCENE-RERUN-ON-BUILD  a seed summary that failed with no build mark is set aside and run again · a passed seed and a seed
//                            that failed on THIS build are kept (no rerun)
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runNamedScene } from '../../../kit/requirement-judge/sim-run.js';
import { loadSimEvidencePolicy, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { fail, head, row, same, wake, yellow } from './judge-binding.js';
import { declared, full, runs, side, withCriterion } from './judge-sim-receipt.js';
import { repo } from './sim-receipt-carry.js';

const CRIT = '판정식: 시험 우주에서 gh 시임에 변형 3 주입 → 명명된 거부 1 · 중복 설정 0 이 원출력에 남으면 PASS';

async function scene(ctx: SimWorldScenarioContext, tag: string, body: (seed: number, engine: SimWorldEngine) => Promise<SimWorldScenarioOutcome | null>): Promise<SimWorldScenarioOutcome> {
  for (const seed of [0, 1, 2, 3, 4].map(i => ctx.seed + i)) { const out = await body(seed, ctx.engine); if (out) return out; }
  ctx.recorder.event('scene-from-pr:scene', { scenario: ctx.scenarioId, engine: ctx.engine, seeds: 5, tag });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JB-SCENE-FROM-PR-DIFF',
    title: 'judge-butler: a sim criterion that names no scene takes the scene the PR-own diff registers (pack row under src/ux-sim/worlds/ — not a doc mention) · runs it itself once and signs on its 5-seed × 2-engine receipt',
    async run(ctx) {
      return scene(ctx, 'from-diff', async (seed, engine) => {
        const { stem, pr } = row(seed); const cell = `${stem}-PRSCENE`;
        const own = 'diff --git a/src/ux-sim/worlds/sim-world-supervisors.yaml b/src/ux-sim/worlds/sim-world-supervisors.yaml\n'
          + '+  - { id: JB-CRIT-EMPTY, module: src/ux-sim/sim-world/supervisors/judge-criterion.ts }\n'
          + 'diff --git a/docs/notes.md b/docs/notes.md\n+옆 칸은 JB-CRIT-LLM-DOWN 장면으로 닫았다';
        const summaries: SimSummaryIn[] = []; const ran: string[] = [];
        const runSimScene = (world: string, sc: string, n: number, sha: string) => {
          ran.push(`${world}/${sc}#${n}@${sha.slice(0, 12)}`);
          summaries.push(...runs(n, sha, full(sc)).map(x => ({ ...x, runId: `${x.runId}-${sc}` })));
          return { rc: 0, out: 's1 rc 0 · s2 rc 0 · s3 rc 0 · s4 rc 0 · s5 rc 0' };
        };
        const out = await wake(ctx, `from-diff-${engine}-s${seed}`, engine, [withCriterion(yellow(cell, `#${pr}`), CRIT)], [declared(pr, cell)], [], undefined,
          side(summaries), { ownChange: () => own, ports: { runSimScene, simSummaries: () => summaries } });
        if (!same(ran, [`supervisors/JB-CRIT-EMPTY#${pr}@${head(pr).slice(0, 12)}`])) return fail('runs', `seed ${seed} ${engine}: ran ${JSON.stringify(ran)}`);
        if (!same(out.signed, [cell])) return fail('signed', `seed ${seed} ${engine}: signed ${JSON.stringify(out.signed)} refused ${JSON.stringify(out.refused)}`);
        if (!out.evidence[cell]!.includes('sim (PR diff 의 장면) JB-CRIT-EMPTY 시드 5·graph+legacy·regression 0')) return fail('sign-line', `seed ${seed} ${engine}: ${out.evidence[cell]}`);
        if (out.evidence[cell]!.includes('JB-CRIT-LLM-DOWN')) return fail('doc-mention-bound', `seed ${seed} ${engine}: ${out.evidence[cell]}`);
        ctx.recorder.event('scene-from-pr:signed', { seed, engine, runs: ran.length });
        return null;
      });
    },
  },
  {
    id: 'JB-SCENE-NONE-ONE-MAIL',
    title: 'judge-butler: a sim criterion whose PR-own diff registers no scene is refused «PR diff 에 등록 장면 없음» — exactly one request to the cell owner over two ticks',
    async run(ctx) {
      return scene(ctx, 'none-one-mail', async (seed, engine) => {
        const { stem, pr } = row(seed); const cell = `${stem}-NOSCENE`;
        const own = 'diff --git a/src/els/keys.ts b/src/els/keys.ts\n+export const KEY = 1;';
        const mails: Array<{ key: string; to: string }> = [];
        const post = (key: string, to: string) => { mails.push({ key, to }); return mails.length; };
        const tick = () => wake(ctx, `none-one-mail-${engine}-s${seed}`, engine, [withCriterion(yellow(cell, `#${pr}`), CRIT)], [declared(pr, cell)], [], undefined,
          side([]), { ownChange: () => own, ports: { post } });
        const t1 = await tick(); const t2 = await tick();
        const want = '완료조건이 시뮬/합성 사건 꼴(«시험 우주») — 같은 칸 E4 실행 영수 또는 장면 id 를 적은 sim world 영수 없음 · PR diff 에 등록 장면 없음 · 같은 head 영수 focused 에 PR 의 시뮬 시험 파일 없음';
        if (t1.signed.length || t2.signed.length) return fail('signed', `seed ${seed} ${engine}: ${JSON.stringify([t1.signed, t2.signed])}`);
        if (t1.refused[cell] !== want || t2.refused[cell] !== want) return fail('refusal', `seed ${seed} ${engine}: ${JSON.stringify([t1.refused[cell], t2.refused[cell]])}`);
        const req = mails.filter(m => m.key.startsWith('sim-request:'));
        if (!same(req, [{ key: `sim-request:${cell}`, to: 'TC' }])) return fail('one-mail', `seed ${seed} ${engine}: ${JSON.stringify(req)}`);
        ctx.recorder.event('scene-from-pr:one-mail', { seed, engine, mails: req.length });
        return null;
      });
    },
  },
  {
    id: 'JB-SIM-TEST-IN-RECEIPT',
    title: 'judge-butler: a sim criterion with no scene whose PR adds its own sim test file — run and passed in the same-head receipt\'s focused stage → signed on that run · the same PR whose receipt did not run the file is refused',
    async run(ctx) {
      return scene(ctx, 'sim-test', async (seed, engine) => {
        const { stem, pr } = row(seed); const [ran, notRan] = [`${stem}-SIMTEST`, `${stem}-SIMTEST-NR`];
        const file = `src/ux-sim/owner-reclaim-${seed}-sim.test.ts`;
        const out = await wake(ctx, `sim-test-${engine}-s${seed}`, engine,
          [withCriterion(yellow(ran, `#${pr}`), CRIT), withCriterion(yellow(notRan, `#${pr + 1}`), CRIT)], [declared(pr, ran), declared(pr + 1, notRan)], [], undefined, side([]),
          { files: () => ['src/kit/seat-area/contract.ts', file], focusedList: n => (n === pr ? ['src/kit/seat-area/contract.test.ts', file] : ['src/kit/seat-area/contract.test.ts']) });
        if (!same(out.signed, [ran])) return fail('signed', `seed ${seed} ${engine}: signed ${JSON.stringify(out.signed)} refused ${JSON.stringify(out.refused)}`);
        if (!out.evidence[ran]!.includes(`sim 시험 파일(같은 head 영수 focused 통과) #${pr} ${file}`)) return fail('sign-line', `seed ${seed} ${engine}: ${out.evidence[ran]}`);
        const want = '완료조건이 시뮬/합성 사건 꼴(«시험 우주») — 같은 칸 E4 실행 영수 또는 장면 id 를 적은 sim world 영수 없음 · PR diff 에 등록 장면 없음 · 같은 head 영수 focused 에 PR 의 시뮬 시험 파일 없음';
        if (out.refused[notRan] !== want) return fail('not-ran-refused', `seed ${seed} ${engine}: ${out.refused[notRan] ?? 'no refusal'}`);
        ctx.recorder.event('scene-from-pr:sim-test', { seed, engine, signed: out.signed });
        return null;
      });
    },
  },
  {
    id: 'JB-SCENE-RERUN-ON-BUILD',
    title: 'judge-butler self-run: a seed summary that failed with no build mark is set aside (sim-world-superseded/) and run again on this build · a passed seed and a seed that failed on this build are kept',
    async run(ctx) {
      return scene(ctx, 'rerun-build', async (seed, engine) => {
        const { pr } = row(seed); const tag = `rerun-build-${engine}-s${seed}`;
        const r = repo(join(ctx.universeRoot, tag, 'repo'), pr, seed);
        const runRoot = join(ctx.universeRoot, tag, '.elanous-test');
        const sc = 'JB-CRIT-EMPTY'; const h12 = r.b.slice(0, 12); const b12 = r.squash.slice(0, 12);
        const dir = (s: number) => join(runRoot, 'sim-world', `${pr}-${h12}-s${s}-${sc}`);
        const put = (s: number, verdict: string, build?: string) => {
          mkdirSync(dir(s), { recursive: true });
          writeFileSync(join(dir(s), 'summary.json'), JSON.stringify({ scenarios: ['legacy', 'graph'].map(e => ({ scenario: sc, engine: e, seed: s, verdict })) }));
          if (build) writeFileSync(join(dir(s), 'butler-build'), build);
        };
        // s1 failed, no build mark (an older build) · s2 failed on THIS build · s3..s5 passed
        put(1, 'unlisted'); put(2, 'regression', b12); put(3, 'pass'); put(4, 'pass'); put(5, 'pass');
        const ran: number[] = [];
        const out = runNamedScene({
          policy: loadSimEvidencePolicy(), git: r.git, buildSha: r.squash, runRoot, exists: existsSync,
          read: p => { try { return readFileSync(p, 'utf8'); } catch { return null; } },
          moveAside: (from, to) => { mkdirSync(dirname(to), { recursive: true }); renameSync(from, to); },
          write: (p, t) => writeFileSync(p, t),
          run: argv => {
            const s = Number(argv[argv.indexOf('--seed') + 1]); ran.push(s); put(s, 'pass');
            return { rc: 0, out: '' };
          },
        }, 'supervisors', sc, pr, r.b);
        if (out.rc !== 0) return fail('run', `seed ${seed} ${engine}: rc ${out.rc} ${out.out}`);
        if (!same(ran, [1])) return fail('reran', `seed ${seed} ${engine}: reran seeds ${JSON.stringify(ran)} (want [1])`);
        if (!out.out.startsWith('s1 stale→ · s1 rc 0 · s2 kept · s3 kept · s4 kept · s5 kept')) return fail('out', `seed ${seed} ${engine}: ${out.out}`);
        const aside = readdirSync(join(runRoot, 'sim-world-superseded'));
        if (!same(aside, [`${pr}-${h12}-s1-${sc}@unknown`])) return fail('aside', `seed ${seed} ${engine}: ${JSON.stringify(aside)}`);
        if (readFileSync(join(dir(1), 'butler-build'), 'utf8') !== b12) return fail('build-mark', `seed ${seed} ${engine}: s1 butler-build missing or wrong`);
        ctx.recorder.event('scene-from-pr:rerun', { seed, engine, reran: ran.length });
        return null;
      });
    },
  },
  {
    id: 'JB-SCENE-FAIL-CLOSED',
    title: 'JUDGE-SCENE-FAIL-CLOSED-FU: diff read failure, empty diff, receipt write failure / missing summary, and stale-seed rerun failures all fail closed with 0 false signs',
    async run(ctx) {
      return scene(ctx, 'fail-closed', async (seed, engine) => {
        const { stem, pr } = row(seed);
        // 1. Diff read failure (`ownChange` throws) → explicit refusal «PR diff 읽기 실패», 0 runs, 0 signs.
        {
          const cell = `${stem}-DIFFERR`;
          const ran: string[] = [];
          const out = await wake(
            ctx, `fc-differr-${engine}-s${seed}`, engine,
            [withCriterion(yellow(cell, `#${pr}`), CRIT)], [declared(pr, cell)], [], undefined, side([]),
            {
              ownChange: () => { throw new Error('git diff unreadable'); },
              ports: { runSimScene: (_w, sc) => { ran.push(sc); return { rc: 0, out: 'ok' }; } },
            },
          );
          const want = '완료조건이 시뮬/합성 사건 꼴(«시험 우주») — 같은 칸 E4 실행 영수 또는 장면 id 를 적은 sim world 영수 없음 · PR diff 읽기 실패 · 같은 head 영수 focused 에 PR 의 시뮬 시험 파일 없음';
          if (out.signed.length || ran.length || out.refused[cell] !== want) {
            return fail('diff-read-fail', `seed ${seed} ${engine}: signed=${JSON.stringify(out.signed)} ran=${JSON.stringify(ran)} refused=${JSON.stringify(out.refused[cell])}`);
          }
        }

        // 2. Empty diff → explicit refusal «PR diff 에 등록 장면 없음», 0 runs, 0 signs.
        {
          const cell = `${stem}-EMPTYDIFF`;
          const ran: string[] = [];
          const out = await wake(
            ctx, `fc-emptydiff-${engine}-s${seed}`, engine,
            [withCriterion(yellow(cell, `#${pr}`), CRIT)], [declared(pr, cell)], [], undefined, side([]),
            {
              ownChange: () => '',
              ports: { runSimScene: (_w, sc) => { ran.push(sc); return { rc: 0, out: 'ok' }; } },
            },
          );
          const want = '완료조건이 시뮬/합성 사건 꼴(«시험 우주») — 같은 칸 E4 실행 영수 또는 장면 id 를 적은 sim world 영수 없음 · PR diff 에 등록 장면 없음 · 같은 head 영수 focused 에 PR 의 시뮬 시험 파일 없음';
          if (out.signed.length || ran.length || out.refused[cell] !== want) {
            return fail('empty-diff', `seed ${seed} ${engine}: signed=${JSON.stringify(out.signed)} ran=${JSON.stringify(ran)} refused=${JSON.stringify(out.refused[cell])}`);
          }
        }

        // 3. Receipt write failure (butler-build write throws + summary.json missing after rc 0) & stale-seed fault paths.
        const tag = `fc-run-${engine}-s${seed}`;
        const r = repo(join(ctx.universeRoot, tag, 'repo'), pr, seed);
        const sc = 'JB-CRIT-EMPTY';
        const h12 = r.b.slice(0, 12);
        const b12 = r.squash.slice(0, 12);

        // 3a. summary.json missing even when child returned rc 0 → fail closed (rc=1, receipt missing).
        {
          const runRoot = join(ctx.universeRoot, tag, 'missing', '.elanous-test');
          const res = runNamedScene({
            policy: loadSimEvidencePolicy(), git: r.git, buildSha: r.squash, runRoot, exists: existsSync,
            read: p => { try { return readFileSync(p, 'utf8'); } catch { return null; } },
            moveAside: (from, to) => { mkdirSync(dirname(to), { recursive: true }); renameSync(from, to); },
            write: (p, t) => writeFileSync(p, t),
            run: () => ({ rc: 0, out: 'ok without writing summary.json' }),
          }, 'supervisors', sc, pr, r.b);
          if (res.rc === 0 || !res.out.includes('receipt missing')) {
            return fail('receipt-missing', `seed ${seed} ${engine}: rc=${res.rc} out=${res.out}`);
          }
        }

        // 3b. butler-build sidecar write throws ENOSPC → fail closed (rc=1, receipt write failed), never disguised as rc 0.
        {
          const runRoot = join(ctx.universeRoot, tag, 'writefail', '.elanous-test');
          const dir = (s: number) => join(runRoot, 'sim-world', `${pr}-${h12}-s${s}-${sc}`);
          const res = runNamedScene({
            policy: loadSimEvidencePolicy(), git: r.git, buildSha: r.squash, runRoot, exists: existsSync,
            read: p => { try { return readFileSync(p, 'utf8'); } catch { return null; } },
            moveAside: (from, to) => { mkdirSync(dirname(to), { recursive: true }); renameSync(from, to); },
            write: () => { throw new Error('simulated ENOSPC'); },
            run: argv => {
              const s = Number(argv[argv.indexOf('--seed') + 1]);
              mkdirSync(dir(s), { recursive: true });
              writeFileSync(join(dir(s), 'summary.json'), JSON.stringify({ scenarios: ['legacy', 'graph'].map(e => ({ scenario: sc, engine: e, seed: s, verdict: 'pass' })) }));
              return { rc: 0, out: '' };
            },
          }, 'supervisors', sc, pr, r.b);
          if (res.rc === 0 || !res.out.includes('receipt write failed') || !res.out.includes('simulated ENOSPC')) {
            return fail('receipt-write-fail', `seed ${seed} ${engine}: rc=${res.rc} out=${res.out}`);
          }
        }

        // 3c. Stale seed from older build: moveAside failure fails closed; valid moveAside + failed rerun fails closed; butler signs 0.
        {
          const runRoot = join(ctx.universeRoot, tag, 'stale', '.elanous-test');
          const dir = (s: number) => join(runRoot, 'sim-world', `${pr}-${h12}-s${s}-${sc}`);
          const put = (s: number, verdict: string, build?: string) => {
            mkdirSync(dir(s), { recursive: true });
            writeFileSync(join(dir(s), 'summary.json'), JSON.stringify({ scenarios: ['legacy', 'graph'].map(e => ({ scenario: sc, engine: e, seed: s, verdict })) }));
            if (build) writeFileSync(join(dir(s), 'butler-build'), build);
          };
          put(1, 'regression', 'oldbuild0001');
          for (const s of [2, 3, 4, 5]) put(s, 'pass', b12);

          const moveFail = runNamedScene({
            policy: loadSimEvidencePolicy(), git: r.git, buildSha: r.squash, runRoot, exists: existsSync,
            read: p => { try { return readFileSync(p, 'utf8'); } catch { return null; } },
            moveAside: () => { throw new Error('simulated rename EACCES'); },
            write: (p, t) => writeFileSync(p, t),
            run: () => ({ rc: 0, out: '' }),
          }, 'supervisors', sc, pr, r.b);
          if (moveFail.rc === 0 || !moveFail.out.includes('stale-move failed')) {
            return fail('stale-move-fail', `seed ${seed} ${engine}: rc=${moveFail.rc} out=${moveFail.out}`);
          }

          const rerunFail = runNamedScene({
            policy: loadSimEvidencePolicy(), git: r.git, buildSha: r.squash, runRoot, exists: existsSync,
            read: p => { try { return readFileSync(p, 'utf8'); } catch { return null; } },
            moveAside: (from, to) => { mkdirSync(dirname(to), { recursive: true }); renameSync(from, to); },
            write: (p, t) => writeFileSync(p, t),
            run: () => ({ rc: 1, out: 'seed 1 failed on new build' }),
          }, 'supervisors', sc, pr, r.b);
          if (rerunFail.rc !== 1 || !rerunFail.out.includes('s1 stale→ · s1 rc 1')) {
            return fail('stale-rerun-fail', `seed ${seed} ${engine}: rc=${rerunFail.rc} out=${rerunFail.out}`);
          }
          const aside = readdirSync(join(runRoot, 'sim-world-superseded'));
          if (!same(aside, [`${pr}-${h12}-s1-${sc}@oldbuild0001`])) {
            return fail('stale-aside', `seed ${seed} ${engine}: ${JSON.stringify(aside)}`);
          }

          // Wake butler when runSimScene returns that fail-closed rc=1 → 0 signed (no false sign).
          const cell = `${stem}-FAILRUN`;
          const own = 'diff --git a/src/ux-sim/worlds/sim-world-supervisors.yaml b/src/ux-sim/worlds/sim-world-supervisors.yaml\n'
            + '+  - { id: JB-CRIT-EMPTY, module: src/ux-sim/sim-world/supervisors/judge-criterion.ts }\n';
          const out = await wake(
            ctx, `fc-wake-${engine}-s${seed}`, engine,
            [withCriterion(yellow(cell, `#${pr}`), CRIT)], [declared(pr, cell)], [], undefined, side([]),
            { ownChange: () => own, ports: { runSimScene: () => rerunFail, simSummaries: () => [], simSourceAt: () => readFileSync(new URL('./judge-criterion.ts', import.meta.url), 'utf8') } },
          );
          if (out.signed.length || !out.refused[cell]) {
            return fail('false-sign-after-fail', `seed ${seed} ${engine}: signed=${JSON.stringify(out.signed)} refused=${JSON.stringify(out.refused)}`);
          }
        }

        ctx.recorder.event('scene-from-pr:fail-closed', { seed, engine, checked: ['diff-read-fail', 'empty-diff', 'receipt-missing', 'receipt-write-fail', 'stale-seed'] });
        return null;
      });
    },
  },
];
