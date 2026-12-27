// CORE-FINDING-53765-NEXT-WAKE — Next wake starts new work while over-budget review tick finishes without judging the same PR twice
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { subThreadDir, withMainThreadDeps } from '../../../graph-runner/main-thread.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { recipesFor } from '../../../graph-runner/runner/handler-call.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDING-53765-NEXT-WAKE',
    title: 'Next wake starts new work while over-budget review tick finishes without judging the same PR twice',
    async run(ctx) {
      const repo = resolve(import.meta.dir, '../../../..');
      const graphPath = join(repo, 'graphs/triggers/review-loop-agent.yaml');
      const recipe = recipesFor(graphPath, readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8'))['review-loop-agent-tick'];
      const main = recipe && 'main_thread' in recipe ? recipe.main_thread : undefined;
      if (!main || main.budget_ms !== 90000 || main.sub_timeout_ms !== 600000 || main.start_next !== true) {
        return simWorldFailure(
          'unexpected review-loop-agent-tick main_thread recipe',
          `expected budget_ms=90000, sub_timeout_ms=600000, start_next=true; got ${JSON.stringify(main)}`,
        );
      }

      const root = ctx.universeRoot;
      const stateRoot = join(root, 'state');
      const fakeBin = join(root, 'bin');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(fakeBin, { recursive: true });

      const realBun = process.execPath;
      const enginePath = join(repo, 'src/kit/review-loop/engine.ts');
      const deviceScript = join(root, 'tick-device.ts');
      const verdict101 = join(root, 'tick1-verdict');
      const tick1LeftoverDone = join(root, 'tick1-leftover-done');
      const tick2Started = join(root, 'tick2-started');
      const judgedLog = join(root, 'judged.log');

      writeFileSync(deviceScript, [
        `import { appendFileSync, writeFileSync } from 'node:fs';`,
        `import { join } from 'node:path';`,
        `import { readReviewLoopState, withReviewLoopStateLock, writeReviewLoopState } from ${JSON.stringify(enginePath)};`,
        `const home = join(${JSON.stringify(stateRoot)}, 'loop-agents', 'review-loop');`,
        `const pr = withReviewLoopStateLock(home, () => {`,
        `  const st = readReviewLoopState(home);`,
        `  const active = new Set(st.runs.map((r: { pr: number }) => r.pr));`,
        `  const picked = [101, 102].find(n => !active.has(n));`,
        `  if (picked !== undefined) {`,
        `    st.runs.push({ pr: picked, head: 'head-' + picked, runKey: picked + '@head-' + picked, reviewer: 'codex', token: 'tok-' + picked, pid: process.pid, startedAt: new Date().toISOString(), attempt: 1 });`,
        `    writeReviewLoopState(home, st);`,
        `  }`,
        `  return picked;`,
        `});`,
        `appendFileSync(${JSON.stringify(judgedLog)}, String(pr ?? 'none') + '\\n');`,
        `if (pr === 101) {`,
        `  writeFileSync(${JSON.stringify(verdict101)}, '101\\n');`,
        `  await Bun.sleep(1200);`,
        `  writeFileSync(${JSON.stringify(tick1LeftoverDone)}, 'done\\n');`,
        `} else if (pr === 102) {`,
        `  writeFileSync(${JSON.stringify(tick2Started)}, '102\\n');`,
        `}`,
        `console.log(JSON.stringify({ ok: true, pr }));`,
      ].join('\n'));

      const bunShim = join(fakeBin, 'bun');
      writeFileSync(bunShim, [
        '#!/usr/bin/env bash',
        `if [[ "$*" == *"loop agent review-loop tick"* ]]; then`,
        `  exec ${JSON.stringify(realBun)} ${JSON.stringify(deviceScript)}`,
        'fi',
        `exec ${JSON.stringify(realBun)} "$@"`,
      ].join('\n'));
      chmodSync(bunShim, 0o755);

      const prevPath = process.env.PATH ?? '';
      process.env.PATH = `${fakeBin}:${prevPath}`;

      let clock = Date.parse('2026-12-25T06:00:00Z');
      const runTrigger = (runId: string) => withMainThreadDeps(
        { now: () => (clock += 30_000), pollMs: 10 },
        () => runGraph(graphPath, {
          runId,
          quiet: true,
          deps: { root: stateRoot },
        }),
      );

      const dir = subThreadDir(stateRoot, 'review-loop-agent', 'tick');
      const killActiveSubThreads = () => {
        const dirs = [dir];
        const nextRoot = `${dir}.next`;
        if (existsSync(nextRoot)) {
          for (const entry of readdirSync(nextRoot)) dirs.push(join(nextRoot, entry));
        }
        for (const d of dirs) {
          const metaPath = join(d, 'meta.json');
          if (!existsSync(metaPath)) continue;
          try {
            const pid = (JSON.parse(readFileSync(metaPath, 'utf8')) as { pid: number }).pid;
            process.kill(-pid, 'SIGKILL');
          } catch { /* already exited */ }
        }
      };

      const nodeOutput = (run: Awaited<ReturnType<typeof runGraph>>, nodeId: string): string => {
        const out = run.nodes.find(n => n.nodeId === nodeId)?.output;
        return typeof out === 'string' ? out : out == null ? '' : JSON.stringify(out);
      };

      try {
        const wake1 = await runTrigger('wake-1');
        const wake1Out = nodeOutput(wake1, 'tick');
        const wake1Json = JSON.parse(wake1Out.trim().split('\n').at(-1) ?? '{}') as { mainThread?: { verdict?: string } };
        if (wake1Json.mainThread?.verdict !== 'offloaded') {
          return simWorldFailure('first tick did not offload past budget', `wake1 output: ${wake1Out}`);
        }

        const verdictDeadline = Date.now() + 5_000;
        while (!existsSync(verdict101) && Date.now() < verdictDeadline) await Bun.sleep(15);
        if (!existsSync(verdict101)) {
          return simWorldFailure('first tick did not write its verdict', 'tick1-verdict missing');
        }
        if (existsSync(tick1LeftoverDone) || existsSync(join(dir, 'exit'))) {
          return simWorldFailure('first tick already finished before second wake', 'test timing setup failed');
        }

        const wake2 = await runTrigger('wake-2');
        const wake2Out = nodeOutput(wake2, 'tick');
        const startDeadline = Date.now() + 3_000;
        while (!existsSync(tick2Started) && Date.now() < startDeadline) await Bun.sleep(15);

        const tick2StartedWhileTick1Running = existsSync(tick2Started) && !existsSync(tick1LeftoverDone);
        if (!existsSync(tick2Started)) {
          ctx.recorder.event('next-wake-blocked', { wake2Out, tick1LeftoverDone: existsSync(tick1LeftoverDone) });
          return simWorldFailure(
            'second wake did not start new work while first tick was still running',
            `wake2 output=${wake2Out.trim()} · tick2Started=false`,
          );
        }

        const leftoverDeadline = Date.now() + 5_000;
        while (!existsSync(tick1LeftoverDone) && Date.now() < leftoverDeadline) await Bun.sleep(20);
        if (!existsSync(tick1LeftoverDone)) {
          return simWorldFailure('first tick left-over work did not complete', 'tick1-leftover-done missing');
        }

        const judged = existsSync(judgedLog) ? readFileSync(judgedLog, 'utf8').trim().split('\n') : [];
        if (judged.length !== 2 || judged[0] !== '101' || judged[1] !== '102') {
          return simWorldFailure(
            'two ticks judged the same PR or missed new work',
            `expected judged=[101, 102], got ${JSON.stringify(judged)}`,
          );
        }

        ctx.recorder.event('next-wake-started-new-work', {
          wake1Verdict: wake1Json.mainThread?.verdict,
          tick2StartedWhileTick1Running,
          judged,
        });
        return { ok: true };
      } finally {
        process.env.PATH = prevPath;
        killActiveSubThreads();
      }
    },
  },
];
