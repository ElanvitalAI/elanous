// ELAN-ASK-RUN-B616CBCB-80BB-4023-9532-FE6925869D64-6-REST-E1 — weekly-lesson.test.ts passes with old-form graphs while preserving C1 Weave form
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { graphTick } from '../../../graph-runner/graph-tick.js';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { oldFormText, readGraphFile } from '../../../graph-v2/graph-document.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { sameEngineInput } from '../../../graph-v2/same-engine-input.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'ELAN-ASK-RUN-B616CBCB-80BB-4023-9532-FE6925869D64-6-REST-E1';
const TESTS_ONLY_BODY = 'Changes: tests only — proves weekly-lesson.test.ts accepts old-form graphs while preserving the existing Weave graph behavior.';

export function runWeeklyLessonTest(testFile: string, stateRoot: string, tmpDir?: string): { ok: boolean; status: number | null; output: string } {
  const res = spawnSync('bun', ['test', testFile], {
    cwd: resolve('.'),
    env: { ...process.env, ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ...(tmpDir ? { TMPDIR: tmpDir } : {}) },
    encoding: 'utf8',
    timeout: 120_000,
  });
  const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  const counts = [...output.matchAll(/^[\t ]*(\d+) (pass|fail)[\t ]*\r?$/gmu)];
  const passed = res.status === 0 && counts.length === 2
    && counts.filter((match) => match[2] === 'pass' && match[1] === '5').length === 1
    && counts.filter((match) => match[2] === 'fail' && match[1] === '0').length === 1;
  return { ok: passed, status: res.status, output };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL,
    title: 'weekly-lesson.test.ts passes with old-form graphs while preserving C1 Weave graphs and clears proof-only with a tests-only declaration',
    async run(ctx) {
      const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
      const prFiles = [
        { path: 'src/ux-sim/sim-world/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.test.ts', removed: '0' },
        { path: 'src/ux-sim/sim-world/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.json', removed: '0' },
      ];
      const baseFacts: Omit<ProofFacts, 'body'> = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        names: [CELL],
        cells: [{ id: CELL, kind: 'code', owner: 'TC' }],
      };
      const refused = proofOnly(prFiles, { ...baseFacts, body: `칸: ${CELL}` });
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'proof-only graph PR without tests-only declaration must be refused');
      }
      const cleared = proofOnly(prFiles, { ...baseFacts, body: TESTS_ONLY_BODY });
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'PR #57318 with «Changes: tests only — <why>» must pass proofOnly');
      }

      const demoDir = resolve('graphs/demo/persona-teacher');
      const weeklyFile = join(demoDir, 'weekly-lesson.yaml');
      const packFile = join(demoDir, 'lesson-pack.yaml');
      const weeklySource = readFileSync(weeklyFile, 'utf8');
      const packSource = readFileSync(packFile, 'utf8');

      // Verify oldFormText lowering produces valid old-form declarations
      const weeklyLowered = oldFormText(weeklySource, weeklyFile);
      const packLowered = oldFormText(packSource, packFile);
      if (weeklyLowered.includes('apiVersion: elanous.dev/graph/v2') || packLowered.includes('apiVersion: elanous.dev/graph/v2')) {
        return simWorldFailure('oldFormText did not remove Weave apiVersion header');
      }
      if (!weeklyLowered.includes('graph_id: weekly-lesson') || !packLowered.includes('graph_id: lesson-pack')) {
        return simWorldFailure('oldFormText did not emit old-form graph_id headers');
      }

      const oldDir = mkdtempSync(join(resolve('graphs/demo'), 'persona-teacher-e1-old-'));
      try {
        const legacyWeeklyPath = join(oldDir, 'weekly-lesson.yaml');
        const legacyPackPath = join(oldDir, 'lesson-pack.yaml');
        // Replace both PR-head graph files with their legacy form, then run the existing scenario unchanged.
        writeFileSync(legacyWeeklyPath, weeklyLowered);
        writeFileSync(legacyPackPath, packLowered);
        copyFileSync(join(demoDir, 'recipes.yaml'), join(oldDir, 'recipes.yaml'));
        copyFileSync(join(demoDir, 'weekly-lesson.test.ts'), join(oldDir, 'weekly-lesson.test.ts'));

        // Verify direct parsing of old-form declarations via both readGraphFile and parseGraphTemplateYaml
        const parsedWeekly = parseGraphTemplateYaml(weeklyLowered, 'weekly-lesson.yaml', legacyWeeklyPath);
        const parsedPack = parseGraphTemplateYaml(packLowered, 'lesson-pack.yaml', legacyPackPath);
        const checkedInDoc = readGraphFile(weeklyFile) as { graph_id?: string };
        const legacyDoc = readGraphFile(legacyWeeklyPath) as { graph_id?: string; loop?: { trigger?: { cron?: string; timezone?: string } } };
        if (parsedWeekly.errors.length !== 0 || parsedPack.errors.length !== 0 || !legacyDoc.graph_id || legacyDoc.graph_id !== checkedInDoc.graph_id) {
          return simWorldFailure('old-form weekly-lesson or lesson-pack failed declaration parsing');
        }

        // C1: run the full weekly-lesson.test.ts suite against legacy old-form graph files
        const oldState = join(ctx.universeRoot, 'state-old');
        const oldTmp = join(ctx.universeRoot, 'tmp-old');
        mkdirSync(oldTmp, { recursive: true });
        const oldRun = runWeeklyLessonTest(join(oldDir, 'weekly-lesson.test.ts'), oldState, oldTmp);
        ctx.recorder.event('old-form', { ok: oldRun.ok, status: oldRun.status });
        if (!oldRun.ok || !oldRun.output.includes('5 pass') || !oldRun.output.includes('0 fail')) {
          return simWorldFailure('C1 old-form weekly-lesson.test.ts failed', oldRun.output.slice(-500));
        }

        // U1: synthetic Sunday 20:00 Asia/Seoul ticks at the real graphTick entry point on old-form graphs
        const synthState = join(ctx.universeRoot, 'state-synthetic');
        const synthMine = join(synthState, 'mine');
        mkdirSync(synthState, { recursive: true });
        const prevStateDir = process.env.ELANOUS_STATE_DIR;
        const prevStateSource = process.env.ELANOUS_STATE_DIR_SOURCE;
        try {
          process.env.ELANOUS_STATE_DIR = synthState;
          process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
          const firstTick = await graphTick(legacyWeeklyPath, {
            startIfIdle: true,
            input: { scheduledAt: '2026-11-01T11:00:00.000Z', timezone: 'Asia/Seoul' },
            mineDir: synthMine,
            deps: { root: synthState },
          });
          const secondTick = await graphTick(legacyWeeklyPath, {
            startIfIdle: true,
            input: { scheduledAt: '2026-11-08T11:00:00.000Z', timezone: 'Asia/Seoul' },
            mineDir: synthMine,
            deps: { root: synthState },
          });
          const inboxFile = join(synthState, 'lesson-pack', 'inbox', 'unit-2.json');
          const inboxReady = existsSync(inboxFile)
            && (JSON.parse(readFileSync(inboxFile, 'utf8')) as { lesson?: string }).lesson === 'unit-2';
          ctx.recorder.event('synthetic-old-tick', {
            first: firstTick.status,
            second: secondTick.status,
            inboxReady,
          });
          if (firstTick.status !== 'done' || secondTick.status !== 'awaiting-approval' || !inboxReady) {
            return simWorldFailure('U1 synthetic graphTick on old-form weekly-lesson did not reach awaiting-approval with unit-2 inbox');
          }
        } finally {
          if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
          else process.env.ELANOUS_STATE_DIR = prevStateDir;
          if (prevStateSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
          else process.env.ELANOUS_STATE_DIR_SOURCE = prevStateSource;
        }
      } finally {
        rmSync(oldDir, { recursive: true, force: true });
      }

      const testPath = resolve('graphs/demo/persona-teacher/weekly-lesson.test.ts');
      const weeklyPath = resolve('graphs/demo/persona-teacher/weekly-lesson.yaml');
      const packPath = resolve('graphs/demo/persona-teacher/lesson-pack.yaml');

      // Run the real weekly-lesson.test.ts against the repo's graph files inside isolated state/tmp dirs.
      const stateDir = join(ctx.universeRoot, 'state');
      const tmpDir = join(ctx.universeRoot, 'tmp');
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(tmpDir, { recursive: true });
      const repoRun = runWeeklyLessonTest(testPath, stateDir, tmpDir);
      const combined = repoRun.output;
      ctx.recorder.event('weekly-lesson.old-form', { status: repoRun.status, pass: /^[\t ]*5 pass[\t ]*\r?$/mu.test(combined), fail: /^[\t ]*0 fail[\t ]*\r?$/mu.test(combined) });
      if (!repoRun.ok) {
        return simWorldFailure(combined, 'weekly-lesson.test.ts failed on repo graphs');
      }

      // 2. Verify weekly-lesson.test.ts uses readGraphFile and passes file paths to parseGraphTemplateYaml so Weave files work too.
      const testSource = readFileSync(testPath, 'utf8');
      const usesReadGraphFile = /readGraphFile\s*\(\s*GRAPH\s*\)/u.test(testSource);
      const passesGraphFileArg = /parseGraphTemplateYaml\s*\(\s*readFileSync\s*\(\s*GRAPH\s*,\s*'utf8'\s*\)\s*,\s*'weekly-lesson\.yaml'\s*,\s*GRAPH\s*\)/u.test(testSource);
      const passesPackFileArg = /parseGraphTemplateYaml\s*\(\s*readFileSync\s*\(\s*LESSON_PACK\s*,\s*'utf8'\s*\)\s*,\s*'lesson-pack\.yaml'\s*,\s*LESSON_PACK\s*\)/u.test(testSource);
      ctx.recorder.event('weekly-lesson.test-wiring', { usesReadGraphFile, passesGraphFileArg, passesPackFileArg });
      if (!usesReadGraphFile || !passesGraphFileArg || !passesPackFileArg) {
        return simWorldFailure(
          JSON.stringify({ usesReadGraphFile, passesGraphFileArg, passesPackFileArg }),
          'weekly-lesson.test.ts is not wired for Weave graph files',
        );
      }

      // 3. Convert both graphs to Weave in ctx.universeRoot and verify identical engine input + declaration expectations.
      const weaveDir = join(ctx.universeRoot, 'weave');
      mkdirSync(weaveDir, { recursive: true });
      const weeklyOld = readFileSync(weeklyPath, 'utf8');
      const packOld = readFileSync(packPath, 'utf8');
      const weeklyWeave = weaveFromOldForm(weeklyOld);
      const packWeave = weaveFromOldForm(packOld);
      writeFileSync(join(weaveDir, 'weekly-lesson.yaml'), weeklyWeave.text);
      writeFileSync(join(weaveDir, 'lesson-pack.yaml'), packWeave.text);

      const isWeave = (text: string): boolean => /^apiVersion:\s*['"]?elanous\.dev\/graph\/v2['"]?\b/mu.test(text);
      const weeklyDiff = isWeave(weeklyOld) ? [] : sameEngineInput(weeklyOld, weeklyWeave.text, { trustedRecipes: true });
      const packDiff = isWeave(packOld) ? [] : sameEngineInput(packOld, packWeave.text, { trustedRecipes: true });
      const loweredWeekly = lowerGraphV2(weeklyWeave.text, {
        label: 'weekly-lesson.yaml',
        trustedRecipes: true,
        warnUnknownWords: false,
        withoutUnits: true,
      });
      const loweredPack = lowerGraphV2(packWeave.text, {
        label: 'lesson-pack.yaml',
        trustedRecipes: true,
        warnUnknownWords: false,
        withoutUnits: true,
      });
      const decl = loweredWeekly.oldForm as { graph_id?: string; loop?: { trigger?: { cron?: string; timezone?: string } } } | undefined;
      const nodesById = new Map((loweredWeekly.template?.nodes ?? []).map((node) => [node.nodeId, node]));
      const approval = nodesById.get('teacher-approval');
      const subgraph = nodesById.get('lesson-pack');
      const actualSummary = [
        decl?.graph_id,
        decl?.loop?.trigger,
        approval ? [approval.kind, approval.recipe] : undefined,
        subgraph ? [subgraph.kind, subgraph.call] : undefined,
        loweredPack.template?.unit,
      ];
      const expectedSummary = [
        'weekly-lesson',
        { cron: '0 20 * * 0', timezone: 'Asia/Seoul' },
        ['hitl', 'approval:teacher'],
        ['subgraph', 'lesson-pack@1'],
        { inputs: ['select-next'], outputs: ['lesson'], exits: ['ok', 'fail'] },
      ];

      ctx.recorder.event('weekly-lesson.weave-form', {
        weeklyNotCarried: weeklyWeave.notCarried.length,
        packNotCarried: packWeave.notCarried.length,
        weeklyDiff: weeklyDiff.length,
        packDiff: packDiff.length,
        weeklyErrors: loweredWeekly.errors.length,
        packErrors: loweredPack.errors.length,
        graphId: decl?.graph_id,
      });

      if (
        weeklyWeave.notCarried.length !== 0 ||
        packWeave.notCarried.length !== 0 ||
        weeklyDiff.length !== 0 ||
        packDiff.length !== 0 ||
        loweredWeekly.errors.length !== 0 ||
        loweredPack.errors.length !== 0 ||
        JSON.stringify(actualSummary) !== JSON.stringify(expectedSummary)
      ) {
        return simWorldFailure(
          JSON.stringify({ weeklyDiff, packDiff, weeklyErrors: loweredWeekly.errors, packErrors: loweredPack.errors, actualSummary }),
          'Weave-form weekly-lesson or lesson-pack failed declaration checks',
        );
      }

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3, costUsd: 0, timeMs: 0 });
      return { ok: true, summary: 'weekly-lesson.test.ts passed in old form and pinned Weave form, plus synthetic old-form graphTick' };
    },
  },
];
