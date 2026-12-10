// SIM-WORLD supervisors · ELAN-MEMORY-WRITE-HOOK (내부 문서 `ELAN-V2` §1 · §5 · cell ELAN-MEMORY-WRITE-HOOK-1).
//
// origin/main RED baseline (recorded before kit:elan-memory):
//   1. `agent.yaml` `v2:` was an unknown top-level key (`warning: unknown top-level key`) and `elan-memory` was absent from
//      `INSTALLED_KITS`.
//   2. `tickAgent` / `supervisorTick` had no `v2.memory.write_hook` (`kit:elan-memory.after-outcome`): non-immune Elans closed
//      incidents with 0 lesson rows written to `lessons.jsonl` and no MTTR reduction on re-injection.
//
// This scene drives the REAL processing entry points (`lintAgentDir` · `supervisorTick` · `tickAgent` · `afterOutcomeWriteHook` ·
// `recallOutcomeLesson` · optional `bin/elanous.mjs --test --config-dir`) in an isolated temporary config-dir universe:
//   M1 matching compliant v2 Elan  — incident closes → lesson row written (`lessons.jsonl`) → re-injection recalls it → lower MTTR
//   E1 non-compliant (no v2 block) — keeps running without crashing, is reported (`non-compliant-reported`), writes 0 hook lessons
//   E2 non-closed event            — non-matching open event passed to `afterOutcomeWriteHook` writes 0 lessons (main equivalence)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simCli } from '../../in-process-cli.js';
import {
  ELAN_MEMORY_WRITE_HOOK_ID,
  afterOutcomeWriteHook,
  recallOutcomeLesson,
  type ElanMemoryWriteHookResult,
} from '../../../kit/elan-memory/index.js';
import { type AgentCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentBody, AgentPorts } from '../../../loop-agent/runtime.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const SIM_TICK_CADENCE_MINUTES = 2; // not-policy: synthetic scenario tick spacing for MTTR comparison

export const ORIGIN_MAIN_RED_BASELINE = {
  missingKit: 'elan-memory',
  missingHook: 'kit:elan-memory.after-outcome',
  preChangeLessonsWrittenOnClosure: 0,
  preChangeNonV2TopKeyWarning: 'v2: unknown top-level key — nothing reads it (typo, or a field that is not built)',
} as const;

export interface WriteHookProbeRow {
  readonly step: string;
  readonly compliant: boolean;
  readonly status: string;
  readonly lessonsCount: number;
  readonly mttrTicks?: number;
  readonly mttrMin?: number;
}

export interface RunMemoryWriteHookResult {
  readonly rows: readonly WriteHookProbeRow[];
  readonly firstMttrMin: number;
  readonly reinjectMttrMin: number;
  readonly nonCompliantResult: ElanMemoryWriteHookResult | null;
  readonly nonMatchingResult: ElanMemoryWriteHookResult;
  readonly lintErrors: readonly string[];
  readonly lintWarnings: readonly string[];
  readonly error?: string;
}

const makeAgentYaml = (id: string, includeV2: boolean): string => `apiVersion: elanous/loop-agent@3
manifest:
  name: ${id}
  version: 0.1.0
  requires:
    executor: loop-agent@3
    kits: [kpi${includeV2 ? ', elan-memory' : ''}]
    node_kinds: [loop-agent.observe, loop-agent.act, loop-agent.learn, loop-agent.judge, loop-agent.finish, gate]
    facts: []
  provides:
    agent: ${id}
    kpis: [open_faults]
identity:
  id: ${id}
  address: ${id.toUpperCase()}
  soul: soul.md
soul:
  purpose: heal open faults once verified
  values: [facts first]
  do_not: [never guess]
  voice: short
  serves: [OP]
supervisor:
  duty: landing
policies:
  faults_max: 0
  max_per_tick: 2
  cooldown_min: 0
  escalate_after_min: 60
  heartbeat_every_min: 2
kpis:
  - name: open_faults
    at_most: $policies.faults_max
wake:
  trigger:
    condition:
      predicate: { kind: state-changed, parts: [{ file: '{stateRoot}/sim/wake' }] }
body:
  entry_node: observe
  terminal_nodes: [done]
  nodes:
    - { node_id: observe, kind: loop-agent.observe }
    - { node_id: act, kind: loop-agent.act }
    - { node_id: learn, kind: loop-agent.learn }
    - { node_id: judge, kind: loop-agent.judge }
    - { node_id: finish, kind: loop-agent.finish }
    - { node_id: done, kind: gate }
  edges:
    - { from: observe, map: { ok: act, breach: act, unknown: act, off: finish, error: finish } }
    - { from: act, map: { ok: learn } }
    - { from: learn, map: { ok: judge } }
    - { from: judge, map: { ok: finish } }
    - { from: finish, map: { ok: done } }
${includeV2 ? `v2:\n  memory:\n    write_hook: ${ELAN_MEMORY_WRITE_HOOK_ID}\n` : ''}`;

const makeCard = (id: string): AgentCard => ({
  id,
  address: id.toUpperCase(),
  supervisor: 'OP',
  name: id,
  role: 'queue recovery',
  temperament: 'calm',
  values: ['facts first'],
  subject: 'queue',
  goal: 'close stuck queue faults',
  kpi: { name: 'open_faults', target: 0, dir: 'at_most', unit: 'items' },
  doneWhen: ['open_faults <= 0'],
  rights: { actions: ['probe', 'recover'], neverAuto: [], maxPerTick: 2, cooldownMin: 0 },
  wake: { events: ['queue-fault'], maxWaitMin: 10 },
  heartbeatEveryMin: 2,
  voice: { perHourMax: 0, role: 'coordinator', model: null, timeoutS: 0 },
  escalateAfterMin: 60,
  soulText: `${id} soul`,
  focus: '',
  startLevel: 'live',
});

/** Synthetic elan body that needs a discovery probe tick before acting on cold start,
 *  and acts in 1 tick as soon as `recallOutcomeLesson` hits a stored v2 lesson row. */
function makeRecoverBody(
  state: { faulty: boolean; probed: boolean; ticksSinceInject: number },
  mem: ReturnType<typeof fileAgentMemory>,
): AgentBody {
  const INCIDENT = 'queue-stuck';
  const TARGET = 'car-1';
  return {
    observe() {
      return {
        kpi: state.faulty ? 1 : 0,
        subjects: state.faulty ? [{ id: TARGET, kind: 'queue-item', summary: INCIDENT }] : [],
        facts: state.faulty ? [`incident:${INCIDENT}`] : ['healthy'],
        ...(state.faulty ? { incidents: [{ key: INCIDENT, owner: 'OP', detail: 'stuck car-1' }] } : {}),
      };
    },
    plan(obs) {
      if (obs.kpi === null || obs.kpi <= 0) return [];
      const learned = recallOutcomeLesson(mem, INCIDENT);
      if (learned && learned.action === 'recover') {
        return [{ action: learned.action, target: learned.target, why: `recalled ${learned.lesson.id}` }];
      }
      if (!state.probed) {
        return [{ action: 'probe', target: TARGET, why: 'cold-start discovery before recover' }];
      }
      return [{ action: 'recover', target: TARGET, why: 'verified after discovery' }];
    },
    actions: {
      probe: {
        describe: 'inspect stuck item before recovering',
        run(target) {
          state.probed = true;
          state.ticksSinceInject += 1;
          return { ok: true, line: `probed ${target}` };
        },
      },
      recover: {
        describe: 'recover stuck queue item',
        run(target) {
          state.faulty = false;
          state.ticksSinceInject += 1;
          return { ok: true, line: `recovered ${target}` };
        },
      },
    },
  };
}

export async function runMemoryWriteHookScene(root: string, seed = 1): Promise<RunMemoryWriteHookResult> {
  const cfgDir = join(root, 'cfg');
  const agentsRoot = join(root, 'agents');
  const stateRoot = join(root, 'state');
  const compliantDir = join(agentsRoot, 'elan-compliant');
  const legacyDir = join(agentsRoot, 'elan-legacy');
  mkdirSync(cfgDir, { recursive: true });
  mkdirSync(compliantDir, { recursive: true });
  mkdirSync(legacyDir, { recursive: true });
  mkdirSync(stateRoot, { recursive: true });

  writeFileSync(join(compliantDir, 'soul.md'), '# compliant elan\n');
  writeFileSync(join(compliantDir, 'agent.yaml'), makeAgentYaml('elan-compliant', true));
  writeFileSync(join(legacyDir, 'soul.md'), '# legacy elan without v2\n');
  writeFileSync(join(legacyDir, 'agent.yaml'), makeAgentYaml('elan-legacy', false));

  const prev = getElanousConfigDirOverride();
  setElanousConfigDir(cfgDir, 'programmatic');

  try {
    const lintRes = lintAgentDir(compliantDir);
    if (!lintRes.ok || !lintRes.compiled?.v2) {
      return {
        rows: [], firstMttrMin: 0, reinjectMttrMin: 0, nonCompliantResult: null,
        nonMatchingResult: {
          agentId: 'elan-compliant', address: 'ELAN-COMPLIANT', compliant: true, status: 'no-closed-event',
          reason: null, at: '', wrote: 0, lessonIds: [], report: null,
        },
        lintErrors: lintRes.errors, lintWarnings: lintRes.warnings,
        error: `compliant agent.yaml refused: ${lintRes.errors.join('; ')}`,
      };
    }

    const baseTime = Date.parse('2026-12-09T12:00:00.000Z') + seed * 60_000;
    const atMin = (m: number) => new Date(baseTime + m * 60_000);
    const noopPorts = (id: string, supervisor = 'OP') => {
      const mem = fileAgentMemory(stateRoot, id, supervisor);
      const ports: AgentPorts = { memory: mem, post: () => null, beat: () => {} };
      return { mem, ports };
    };

    const rows: WriteHookProbeRow[] = [];

    // ── M1: Compliant v2 Elan closes an incident via real supervisorTick → lesson written → reinjection heals faster ──
    const compliantCard = makeCard('elan-compliant');
    const cState = { faulty: true, probed: false, ticksSinceInject: 0 };
    const c1 = noopPorts('elan-compliant');
    const t1 = await supervisorTick(compliantCard, makeRecoverBody(cState, c1.mem), c1.ports, atMin(0), agentsRoot);
    // Tick 2 confirms KPI recovered (0 <= 0): probe finished (tick 1) -> recover & observe clean recovery.
    const t2 = await supervisorTick(compliantCard, makeRecoverBody(cState, c1.mem), c1.ports, atMin(2), agentsRoot);
    const t3 = await supervisorTick(compliantCard, makeRecoverBody(cState, c1.mem), c1.ports, atMin(4), agentsRoot);
    const firstMttrTicks = cState.ticksSinceInject;
    const firstMttrMin = firstMttrTicks * SIM_TICK_CADENCE_MINUTES;
    const lessonsAfterFirst = c1.mem.lessons();
    rows.push({
      step: 'M1-first-close',
      compliant: true,
      status: t3.report.v2MemoryWrite?.status ?? 'none',
      lessonsCount: lessonsAfterFirst.length,
      mttrTicks: firstMttrTicks,
      mttrMin: firstMttrMin,
    });
    if (!t1.report || !t2.report || t3.report.v2MemoryWrite?.status !== 'recorded' || lessonsAfterFirst.length !== 1) {
      return {
        rows, firstMttrMin, reinjectMttrMin: firstMttrMin, nonCompliantResult: null,
        nonMatchingResult: afterOutcomeWriteHook({
          agentId: 'elan-compliant', address: 'ELAN-COMPLIANT', memory: c1.mem,
          hasV2Block: true, writeHook: ELAN_MEMORY_WRITE_HOOK_ID, events: [], now: atMin(6),
        }),
        lintErrors: lintRes.errors, lintWarnings: lintRes.warnings,
        error: `expected 1 recorded lesson on close, got status=${t3.report.v2MemoryWrite?.status} lessons=${lessonsAfterFirst.length}`,
      };
    }

    // Re-inject the exact same fault on a fresh memory handle loaded from disk.
    const cReState = { faulty: true, probed: false, ticksSinceInject: 0 };
    const c2 = noopPorts('elan-compliant');
    const r1 = await supervisorTick(compliantCard, makeRecoverBody(cReState, c2.mem), c2.ports, atMin(10), agentsRoot);
    const r2 = await supervisorTick(compliantCard, makeRecoverBody(cReState, c2.mem), c2.ports, atMin(12), agentsRoot);
    const reinjectMttrTicks = cReState.ticksSinceInject;
    const reinjectMttrMin = reinjectMttrTicks * SIM_TICK_CADENCE_MINUTES;
    rows.push({
      step: 'M1-reinject-recall',
      compliant: true,
      status: r2.report.v2MemoryWrite?.status ?? r1.report.v2MemoryWrite?.status ?? 'recalled',
      lessonsCount: c2.mem.lessons().length,
      mttrTicks: reinjectMttrTicks,
      mttrMin: reinjectMttrMin,
    });

    // ── E1: Non-compliant Elan (missing `v2:` block) keeps running & is reported, never crashed, writes 0 lessons ──
    const legacyCard = makeCard('elan-legacy');
    const lState = { faulty: true, probed: false, ticksSinceInject: 0 };
    const l1 = noopPorts('elan-legacy');
    await supervisorTick(legacyCard, makeRecoverBody(lState, l1.mem), l1.ports, atMin(20), agentsRoot);
    await supervisorTick(legacyCard, makeRecoverBody(lState, l1.mem), l1.ports, atMin(22), agentsRoot);
    const l3 = await supervisorTick(legacyCard, makeRecoverBody(lState, l1.mem), l1.ports, atMin(24), agentsRoot);
    const nonCompliantResult = l3.report.v2MemoryWrite ?? null;
    rows.push({
      step: 'E1-non-v2-reported',
      compliant: nonCompliantResult?.compliant ?? false,
      status: nonCompliantResult?.status ?? 'none',
      lessonsCount: l1.mem.lessons().length,
    });

    // ── E2: Non-matching (still open / non-closed) event passed directly to real entry point leaves lessons unchanged ──
    const beforeNonMatch = c2.mem.lessons().length;
    const nonMatchingResult = afterOutcomeWriteHook({
      agentId: 'elan-compliant',
      address: 'ELAN-COMPLIANT',
      memory: c2.mem,
      hasV2Block: true,
      writeHook: ELAN_MEMORY_WRITE_HOOK_ID,
      events: [{
        incidentKey: 'queue-still-open',
        action: 'probe',
        target: 'car-9',
        closed: false,
        outcome: 'open',
        at: atMin(26).toISOString(),
      }],
      now: atMin(26),
    });
    rows.push({
      step: 'E2-non-closed-event',
      compliant: nonMatchingResult.compliant,
      status: nonMatchingResult.status,
      lessonsCount: c2.mem.lessons().length - beforeNonMatch,
    });

    return {
      rows,
      firstMttrMin,
      reinjectMttrMin,
      nonCompliantResult,
      nonMatchingResult,
      lintErrors: lintRes.errors,
      lintWarnings: lintRes.warnings,
    };
  } finally {
    resetElanousConfigDir();
    if (prev) setElanousConfigDir(prev, 'programmatic');
  }
}

/** Verify the real CLI tree (`bun bin/elanous.mjs --test=<state> --config-dir <cfg> ...`) via `simCli`. */
export async function runRealCliHelpProbe(root: string): Promise<{ readonly exitCode: number; readonly stdout: string }> {
  const cfgDir = join(root, 'cli-cfg');
  const stateDir = join(root, 'cli-state');
  mkdirSync(cfgDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  const res = await simCli(
    ['--config-dir', cfgDir, 'loop', 'agent', 'dsp', 'status', '--json'],
    { mode: 'spawn', stateRoot: stateDir, allowPaths: [['loop', 'agent', 'dsp']] },
  );
  const jsonLine = res.stdout.split('\n').find((l) => l.trim().startsWith('{')) ?? '';
  return { exitCode: res.exitCode, stdout: jsonLine.trim() };
}

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-MEMORY-WRITE-HOOK',
    title: 'Real test-universe event triggers the completion condition while non-matching input retains main behavior',
    async run(ctx: SimWorldScenarioContext) {
      const res = await runMemoryWriteHookScene(ctx.universeRoot, ctx.seed);
      ctx.recorder.event('elan-memory-write-hook', {
        rows: res.rows,
        firstMttrMin: res.firstMttrMin,
        reinjectMttrMin: res.reinjectMttrMin,
      });
      if (res.error) return fail('hook-scene-error', res.error);
      if (res.reinjectMttrMin >= res.firstMttrMin) {
        return fail('mttr-not-lowered', `first=${res.firstMttrMin}m reinject=${res.reinjectMttrMin}m`);
      }
      if (res.nonCompliantResult?.status !== 'non-compliant-reported' || res.nonCompliantResult.reason !== 'missing-v2-block') {
        return fail('non-compliant-not-reported', JSON.stringify(res.nonCompliantResult));
      }
      if (res.nonMatchingResult.status !== 'no-closed-event' || res.nonMatchingResult.wrote !== 0) {
        return fail('non-matching-mutated', JSON.stringify(res.nonMatchingResult));
      }
      return { ok: true };
    },
  },
];
