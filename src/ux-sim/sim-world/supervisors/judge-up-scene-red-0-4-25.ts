// JUDGE-UP-SCENE-RED-0-4-25 — Prevent repeated judge refusals for scene-red on FU-MAIN-356E3F7B0A8A3C19DE7C.
// Real paths: assessSimEvidence (sim-evidence.ts), refusalCode / countRefusal / registerUpstream (sign-orders.ts),
// loadJudgeStandards (judge-standards), and runSimWorldPackInProcess running ops/FU-MAIN-356E3F7B0A8A3C19DE7C.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadJudgeStandards } from '../../../kit/judge-standards/index.js';
import { countRefusal, refusalCode, registerUpstream, type RefusalState } from '../../../kit/judge-standards/sign-orders.js';
import { assessSimEvidence, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'FU-MAIN-356E3F7B0A8A3C19DE7C';
const SCENE = 'ops/FU-MAIN-356E3F7B0A8A3C19DE7C';
const WORLDS = resolve(import.meta.dir, '../../worlds');
const REPO = resolve(import.meta.dir, '../../../..');
const HEAD = '1234567890ab'.padEnd(40, 'c');
const PR = 49859;

const rec = (verdict: 'pass' | 'regression', engine: 'legacy' | 'graph', seed: number) => ({
  world: 'ops', scenario: CELL, engine, seed, expected: 'green',
  actual: verdict === 'pass' ? 'pass' : 'fail', verdict, diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1,
});

const runSummary = (seed: number, rows: ReturnType<typeof rec>[]): SimSummaryIn =>
  ({ runId: `${PR}-${HEAD.slice(0, 12)}-s${seed}-${CELL}`, summary: { scenarios: rows } }) as never;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JUDGE-UP-SCENE-RED-0-4-25',
    title: 'Prevent repeated judge refusals for scene-red on FU-MAIN-356E3F7B0A8A3C19DE7C',
    async run(ctx) {
      const std = loadJudgeStandards();
      const index = new Map([[CELL, 'ops']]);
      const prs = [{ pr: PR, head: HEAD, scenes: [SCENE] }];
      const sourceAt = (_head: string, path: string) => readFileSync(join(REPO, path), 'utf8');

      // 1. Reproduce scene-red on FU-MAIN-356E3F7B0A8A3C19DE7C and preserve the sign check + upstream registration.
      const redAssess = assessSimEvidence(
        { cellId: CELL, criterion: `${SCENE} green`, e4Line: null, prs, requiredScenes: [SCENE] },
        { summaries: [runSummary(1, [rec('regression', 'legacy', 1), rec('regression', 'graph', 1)])], index, sourceAt },
      );
      if (redAssess.need !== 'missing' || !redAssess.why.includes(`scene-red ${SCENE} regression`)) {
        return simWorldFailure(JSON.stringify(redAssess), 'scene-red must still be refused when the scene fails');
      }
      const code = refusalCode(std.signRefusal, redAssess.why);
      if (code !== 'scene-red') {
        return simWorldFailure(`Expected refusalCode scene-red, got ${code} from ${redAssess.why}`, 'refusalCode did not classify scene-red');
      }
      const state: RefusalState = { version: '0.4.25' };
      const added: string[] = [];
      const now = Date.parse('2026-12-25T01:00:00.000Z');
      countRefusal(state, std.signRefusal, code, CELL, now);
      countRefusal(state, std.signRefusal, code, CELL, now + 1000);
      countRefusal(state, std.signRefusal, code, CELL, now + 2000);
      registerUpstream(state, std.signRefusal, now + 2000, (v, c) => {
        const id = `JUDGE-UP-${c.toUpperCase()}-${v.replace(/[^a-z0-9]/gi, '-')}`;
        added.push(id);
        return id;
      });
      if (added.length !== 1 || added[0] !== 'JUDGE-UP-SCENE-RED-0-4-25') {
        return simWorldFailure(JSON.stringify({ added }), 'repeated scene-red must register JUDGE-UP-SCENE-RED-0-4-25');
      }

      // 2. Drive the real upstream evidence producer ops/FU-MAIN-356E3F7B0A8A3C19DE7C and verify it passes and clears assessment.
      const opsRun = await runSimWorldPackInProcess({
        world: 'ops', seed: ctx.seed, engine: 'legacy', only: CELL,
        runDir: join(ctx.universeRoot, 'ops-run'), packRoot: WORLDS,
        expectFile: join(WORLDS, 'sim-world-expect.json'), expectBaseFile: null,
      });
      const row = opsRun.rows[0];
      if (opsRun.rows.length !== 1 || !row || row.actual !== 'pass' || row.verdict !== 'pass') {
        return simWorldFailure(JSON.stringify(opsRun.rows), 'upstream ops/FU-MAIN-356E3F7B0A8A3C19DE7C must pass on the working board');
      }
      const passingSummaries = [1, 2, 3, 4, 5].map(seed =>
        runSummary(seed, [rec('pass', 'legacy', seed), rec('pass', 'graph', seed)]));
      const greenAssess = assessSimEvidence(
        { cellId: CELL, criterion: `${SCENE} green`, e4Line: null, prs, requiredScenes: [SCENE] },
        { summaries: passingSummaries, index, sourceAt },
      );
      if (greenAssess.need !== 'met') {
        return simWorldFailure(JSON.stringify(greenAssess), 'passing ops/FU-MAIN-356E3F7B0A8A3C19DE7C must satisfy judge evidence without refusal');
      }

      ctx.recorder.event('judge-up-scene-red-0-4-25', { code, added: added[0], opsVerdict: row.verdict, greenNeed: greenAssess.need });
      return { ok: true };
    },
  },
];
