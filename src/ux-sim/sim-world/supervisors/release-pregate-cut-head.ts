// SIM-WORLD supervisors · RELEASE-PREGATE-CUT-HEAD (0.4.5 P1):
// Verifies that a PR-less release cut head (`base..head` on `refs/heads/release/<v>` or `refs/heads/rehearsal/<v>-...`)
// is accepted by `pregate.py --light --release-ref ...` and verified into a separate `PREGATE-RELEASE` receipt lane,
// while invalid release-ref arguments, moved refs, rehearsal/release crossovers, and tampered digests fail closed.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { rehearsalSteps, releaseSteps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const TOOLS_DIR = join(REPO, 'seat-state', 'RES', 'tools');
const PREGATE_PY = join(TOOLS_DIR, 'pregate.py');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const clockIso = (hour: number): string => new Date(Date.UTC(2026, 11, 1, hour, 0)).toISOString();

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-RELEASE-PREGATE-CUT-HEAD',
    title: 'RELEASE-PREGATE-CUT-HEAD: release graph pregate passes --release-ref for PR-less cut head (base..head), rehearsal isolates ref, invalid args fail closed, and release receipt sync/verify tests pass',
    async run(ctx) {
      const version = `0.4.${ctx.seed}`;
      const cutSha = `a${ctx.seed.toString(16).padStart(39, '0')}`;
      const baseSha = 'f'.repeat(40);
      const releaseRef = `refs/heads/release/${version}`;
      const clock = { rehearsalAt: clockIso(13), cutAt: clockIso(19), publishAt: clockIso(21) };
      const files = { notesFile: join(ctx.universeRoot, 'notes.md'), prepDir: join(ctx.universeRoot, 'prep') };

      // 1. Release DAG & rehearsal DAG wire --release-ref and wait on cut-push.
      const relPregate = releaseSteps(version, clock, files, { seatState: join(ctx.universeRoot, 'seat'), pregateHosts: ['sim-release-worker'] }).find((s) => s.id === 'pregate');
      if (!relPregate || JSON.stringify(relPregate.needs) !== JSON.stringify(['cut-push'])) {
        return fail('release-needs', `seed ${ctx.seed}: pregate needs=${JSON.stringify(relPregate?.needs)} want ["cut-push"]`);
      }
      if (!relPregate.cmd?.includes(`--release-ref ${releaseRef}`) || !relPregate.cmd.includes('--release-repo ')) {
        return fail('release-cmd', `seed ${ctx.seed}: pregate cmd missing --release-ref/--release-repo: ${relPregate.cmd}`);
      }
      const rehPregate = rehearsalSteps(version, clock, files, { seatState: join(ctx.universeRoot, 'seat'), pregateHosts: ['sim-release-worker'] }).find((s) => s.id === 'pregate');
      if (!rehPregate?.cmd?.includes(`refs/heads/rehearsal/${version}-`) || rehPregate.cmd.includes(releaseRef)) {
        return fail('rehearsal-cmd', `seed ${ctx.seed}: rehearsal pregate cmd did not isolate rehearsal ref: ${rehPregate?.cmd}`);
      }

      const cli = join(ctx.universeRoot, 'placement');
      writeFileSync(cli, `#!/bin/sh\necho '["sim-release-worker"]'\n`, { mode: 0o700 });
      const pyEnv = { ...process.env, RES_FACTS_CLI: cli };
      // 2. Real pregate.py --plan accepts PR-less cut head (base..head) with --release-ref (no pr-unresolved-from-head).
      const planRun = spawnSync('python3', [
        PREGATE_PY,
        '--plan',
        '--light',
        '--focused',
        'test/rules-contract.test.ts',
        '--release-ref',
        releaseRef,
        '--release-repo',
        ctx.universeRoot,
        '--base',
        baseSha,
        cutSha,
      ], { encoding: 'utf8', timeout: 30_000, env: pyEnv });
      if (planRun.status !== 0) {
        return fail('plan-failed', `seed ${ctx.seed}: rc=${planRun.status} stderr=${planRun.stderr} stdout=${planRun.stdout}`);
      }
      const planLine = planRun.stdout.trim().split('\n').filter(Boolean).at(-1) ?? '';
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(planLine) as Record<string, unknown>; } catch {
        return fail('plan-json', `seed ${ctx.seed}: non-JSON stdout=${planRun.stdout}`);
      }
      if (parsed.status !== 'PLAN_ONLY_NOT_EXECUTED' || parsed.head !== cutSha || parsed.base !== baseSha || parsed.pr !== 0 || parsed.releaseRef !== releaseRef) {
        return fail('plan-payload', `seed ${ctx.seed}: unexpected plan payload=${JSON.stringify(parsed)}`);
      }

      // 3. Invalid --release-ref invocations fail closed (non-light or non-release branch ref).
      const badRef = spawnSync('python3', [
        PREGATE_PY,
        '--plan',
        '--light',
        '--release-ref',
        'refs/heads/main',
        '--release-repo',
        ctx.universeRoot,
        '--base',
        baseSha,
        cutSha,
      ], { encoding: 'utf8', timeout: 30_000, env: pyEnv });
      if (badRef.status === 0) {
        return fail('bad-ref-accepted', `seed ${ctx.seed}: refs/heads/main was unexpectedly accepted`);
      }
      const noLight = spawnSync('python3', [
        PREGATE_PY,
        '--plan',
        '--release-ref',
        releaseRef,
        '--release-repo',
        ctx.universeRoot,
        '--base',
        baseSha,
        cutSha,
      ], { encoding: 'utf8', timeout: 30_000, env: pyEnv });
      if (noLight.status === 0) {
        return fail('non-light-accepted', `seed ${ctx.seed}: --release-ref without --light was unexpectedly accepted`);
      }

      // 4. Real Python unittest for verify_release_receipt + sync_release_receipt (proof sync + ref movement + tamper).
      const pyTest = spawnSync('python3', ['-m', 'unittest', 'discover', '-s', TOOLS_DIR, '-p', 'test_release_receipt.py'], {
        encoding: 'utf8',
        timeout: 30_000,
        env: pyEnv,
      });
      if (pyTest.status !== 0) {
        return fail('py-unittest-failed', `seed ${ctx.seed}: rc=${pyTest.status} stderr=${pyTest.stderr} stdout=${pyTest.stdout}`);
      }

      ctx.recorder.event('sup:release-pregate-cut-head', {
        seed: ctx.seed,
        version,
        releaseRef,
        planStatus: parsed.status,
        badRefExit: badRef.status,
        noLightExit: noLight.status,
        pyTestExit: pyTest.status,
      });
      return { ok: true };
    },
  },
];
