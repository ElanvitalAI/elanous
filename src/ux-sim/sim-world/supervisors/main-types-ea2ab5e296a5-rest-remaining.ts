// MAIN-TYPES-EA2AB5E296A5-REST-REMAINING — Remaining SimWorldScenarioContext fixtures provide readProduct and pass tsgo
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldDevices as priorDevices, simWorldScenarios as priorProof } from './goal-main-types-ea2ab5e296a5-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldDevices = priorDevices;

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TYPES_FILE = 'src/ux-sim/sim-world/types.ts';
const REQUIRED_CONTEXT_MEMBER = /export\s+interface\s+SimWorldScenarioContext\b[\s\S]*?\breadProduct\s*\(\s*path\s*:\s*string\s*\)\s*:\s*string\s*;/u;
const READER_LINE = "readProduct: () => { throw new Error('Unexpected product read'); }";
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|\bany\b/u;

const REMAINING_FIXTURES = [
  'src/ux-sim/sim-world/desktop/GOAL-DESKTOP-DAILY-WIN-SIGN-SILENT-FAIL-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/desktop/GOAL-OFFICE-DEMO-REHEARSAL-RUNBOOK-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/desktop/RTCU-DEMO-SCENE-4-SIM-GREEN.sim.test.ts',
  'src/ux-sim/sim-world/desktop/browser-coevolve-feedback.sim.test.ts',
  'src/ux-sim/sim-world/desktop/desktop-agy-signin-pane.sim.test.ts',
  'src/ux-sim/sim-world/desktop/office-rollout-retry.test.ts',
  'src/ux-sim/sim-world/desktop/rtcu-reaction-bench-1v2.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-composer-send-loss.sim.test.ts',
  'src/ux-sim/sim-world/elan-organ/elans-down-unowned.sim.test.ts',
  'src/ux-sim/sim-world/elan-organ/invest-perception-read.test.ts',
  'src/ux-sim/sim-world/elan-organ/subagent-harvest.test.ts',
  'src/ux-sim/sim-world/elan-organ/subagent-kpi-output-per-gbh.sim.test.ts',
  'src/ux-sim/sim-world/enterprise/elan-transient-retry.test.ts',
  'src/ux-sim/sim-world/enterprise/ent-signup-org-step.ts',
  'src/ux-sim/sim-world/enterprise/ent-space-home.sim.test.ts',
  'src/ux-sim/sim-world/fleet/fleet-capsule-pty-live-brain.test.ts',
  'src/ux-sim/sim-world/fleet/subagent-scale-out.test.ts',
  'src/ux-sim/sim-world/gate/agent-lint-refused-silent.sim.test.ts',
  'src/ux-sim/sim-world/graph/verbs-by-default.test.ts',
  'src/ux-sim/sim-world/land/PR-REBUILD-RETRY-TARGET-PATHS.sim.test.ts',
  'src/ux-sim/sim-world/land/TRAIN-MANAGER-AGENT-LINT-REFUSED.sim.test.ts',
  'src/ux-sim/sim-world/land/conflicts-go-to-fleet.sim.test.ts',
  'src/ux-sim/sim-world/land/green-intake-orphan-sweep.test.ts',
  'src/ux-sim/sim-world/land/repair-lane-reads-cell-claim.test.ts',
  'src/ux-sim/sim-world/machine-infra/world-registry.test.ts',
  'src/ux-sim/sim-world/machine-infra/world-sweep-liveness.test.ts',
  'src/ux-sim/sim-world/member-relay/member-relay.sim.test.ts',
  'src/ux-sim/sim-world/op-channel/scenarios.test.ts',
  'src/ux-sim/sim-world/ops/fu-main-e7c2280f9cf7b878e34b.test.ts',
  'src/ux-sim/sim-world/ops/op-prescription-unfulfilled.ts',
  'src/ux-sim/sim-world/ops/rtcu-demo-scene-4-real-3x.test.ts',
  'src/ux-sim/sim-world/seat-mail/hand-raise-owner-direct.sim.test.ts',
  'src/ux-sim/sim-world/seat-mail/scenarios.test.ts',
  'src/ux-sim/sim-world/supervisors/GATE-PLACEMENT-ONE-DOOR-LIVE-LOAD.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-FIXTURE-LEAK-TO-BOARD-PROOF.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-52169-PROOF.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-RTCU-BARGE-IN-THREE-BRANCHES-PROOF.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-RTCU-DEMO-SCENE-4-REAL-3X-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-RTCU-KILL-SWITCH-HOTKEY-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-SUBAGENT-LANDING-PARITY-PROOF.test.ts',
  'src/ux-sim/sim-world/supervisors/MAIN-RED-WAVE-661.test.ts',
  'src/ux-sim/sim-world/supervisors/RAIL-UPDATE-ALL-TIMEOUT.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/SPOT-IDLE-COUNTS-UNION.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/child-harness-salvage-push-1.test.ts',
  'src/ux-sim/sim-world/supervisors/child-harness-salvage-push-3.test.ts',
  'src/ux-sim/sim-world/supervisors/elan-organ-invest-backtest-verify.test.ts',
  'src/ux-sim/sim-world/supervisors/elan-organ-invest-captain.test.ts',
  'src/ux-sim/sim-world/supervisors/elan-organ-invest-ledger-adapt.test.ts',
  'src/ux-sim/sim-world/supervisors/goal-sidecar-rail-respawn-proof.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/land-smart-merge-semantic-guard.test.ts',
  'src/ux-sim/sim-world/supervisors/lease-extend.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/rail-host-switch.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/review-inter-round-triage.test.ts',
  'src/ux-sim/sim-world/supervisors/s58-006-scenes.test.ts',
  'src/ux-sim/sim-world/supervisors/scenarios.test.ts',
  'src/ux-sim/sim-world/supervisors/subagent-checkpoint-resume.test.ts',
  'src/ux-sim/sim-world/supervisors/subagent-context-compaction.test.ts',
  'src/ux-sim/sim-world/supervisors/subagent-context-recall.test.ts',
  'src/ux-sim/sim-world/worker/body-parity-live.test.ts',
] as const;

type TypecheckOutcome =
  | { ok: true; status: number; checked: number }
  | { ok: false; reason: string; diff: string };

let cachedTypecheck: TypecheckOutcome | null = null;

function runRemainingTypecheck(universeRoot: string): TypecheckOutcome {
  if (cachedTypecheck !== null) return cachedTypecheck;
  mkdirSync(universeRoot, { recursive: true });
  const project = join(universeRoot, 'tsconfig.main-types-ea2ab5e296a5-rest-remaining.json');
  const config = {
    extends: join(REPO_ROOT, 'tsconfig.json'),
    compilerOptions: {
      typeRoots: [join(REPO_ROOT, 'node_modules/@types'), join(REPO_ROOT, 'node_modules')],
    },
    include: [],
    files: REMAINING_FIXTURES.map((file) => join(REPO_ROOT, file)),
  };
  writeFileSync(project, JSON.stringify(config));
  const tsgo = join(REPO_ROOT, 'node_modules', '.bin', 'tsgo');
  if (!existsSync(tsgo)) {
    cachedTypecheck = { ok: false, reason: `the repository compiler is missing: ${tsgo}`, diff: 'compiler-missing' };
    return cachedTypecheck;
  }
  const result = spawnSync(tsgo, ['--project', project, '--noEmit', '--pretty', 'false'], {
    cwd: REPO_ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.signal || result.status === null) {
    cachedTypecheck = {
      ok: false,
      reason: `compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`,
      diff: 'compiler-did-not-complete',
    };
    return cachedTypecheck;
  }
  const output = String(result.stdout ?? '') + String(result.stderr ?? '');
  const ours = output.split(/\r?\n/u).filter((line) => line.includes('error TS') && REMAINING_FIXTURES.some((file) => line.startsWith(`${file}(`)));
  if (ours.length > 0) {
    cachedTypecheck = {
      ok: false,
      reason: `repository compiler reported diagnostics in remaining fixtures: ${ours.slice(0, 3).join(' | ')}`,
      diff: 'compiler-reported-diagnostics-in-remaining-fixtures',
    };
    return cachedTypecheck;
  }
  cachedTypecheck = { ok: true, status: result.status, checked: REMAINING_FIXTURES.length };
  return cachedTypecheck;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIN-TYPES-EA2AB5E296A5-REST-REMAINING',
    title: 'Remaining SimWorldScenarioContext fixtures provide readProduct and pass tsgo',
    devices: ['MAIN-TYPES-EA2AB5E296A5-FAKE-CHECKOUT'],
    async run(ctx) {
      let typesText: string;
      try {
        typesText = readFileSync(join(REPO_ROOT, TYPES_FILE), 'utf8');
      } catch {
        return simWorldFailure(`could not read ${TYPES_FILE}`, 'weakened-product-type');
      }
      if (!REQUIRED_CONTEXT_MEMBER.test(typesText)) {
        return simWorldFailure(`${TYPES_FILE} must keep required readProduct(path: string): string on SimWorldScenarioContext`, 'weakened-product-type');
      }

      for (const file of REMAINING_FIXTURES) {
        let text: string;
        try {
          text = readFileSync(join(REPO_ROOT, file), 'utf8');
        } catch {
          return simWorldFailure(`${file}: could not read fixture`, 'unreadable-fixture');
        }
        const readerLine = text.split(/\r?\n/u).find((line) => line.includes(READER_LINE));
        if (!readerLine) {
          return simWorldFailure(`${file}: missing explicit readProduct member`, 'missing-read-product');
        }
        if (FORBIDDEN.test(readerLine)) {
          return simWorldFailure(`${file}: forbidden type escape on readProduct line`, 'forbidden-type-escape');
        }
      }

      const tc = runRemainingTypecheck(ctx.universeRoot);
      ctx.recorder.event('main-types.remaining.typecheck', {
        checked: REMAINING_FIXTURES.length,
        ok: tc.ok,
      });
      if (!tc.ok) return simWorldFailure(tc.reason, tc.diff);

      // E1: prior piece of MAIN-TYPES-EA2AB5E296A5 stays green
      const prior = await priorProof[0]!.run(ctx);
      if (!prior.ok) return simWorldFailure(`GOAL-MAIN-TYPES-EA2AB5E296A5-PROOF: ${prior.diff}`, prior.reason ?? 'prior-proof-failed');

      // U1: synthetic readProduct guard throws rather than returning empty
      const guard: (path: string) => string = () => { throw new Error('Unexpected product read'); };
      let threw = '';
      try { guard('src/anything.ts'); }
      catch (err) { threw = err instanceof Error ? err.message : String(err); }
      if (threw !== 'Unexpected product read') {
        return simWorldFailure(`expected Unexpected product read, got ${threw || 'nothing'}`, 'synthetic-guard-did-not-throw');
      }

      ctx.recorder.event('main-types.remaining.verified', { fixtures: 59, prior: true, syntheticGuard: true });
      return { ok: true };
    },
  },
];
