// SIM-WORLD supervisors · SILENCE-WATCH-SOURCES (0.4.7 · P1):
// Exercises silence-watch-agent across all 4 observation sources (mail, seats, release-phase, main-red)
// wired through src/kit/silence-sources/index.ts, verifying:
//   - mail + seats overdue/dormant/stalled subjects & actions remain intact (KPI = unanswered mail past SLA)
//   - release-phase silence and unclaimed main-red silence surface as structured subjects & facts
//   - explicit release-phase hold & claimed main-red clear their silent subjects
//   - absorbed HQ silence script audit confirms zero duplicate standalone scripts
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  auditAbsorbedSilenceScripts,
  mainRedStatePath,
  readMainRedSilence,
  readReleasePhaseSilence,
  releasePhaseStatePath,
} from '../../../kit/silence-sources/index.js';
import { createBody, type SilenceDeps } from '../../../loop-agent/bodies/silence-watch.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-01T12:00:00.000Z');
const MIN = 60_000;

async function runSilenceWatchSources(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), `sim-sw-sources-${ctx.seed}-`));
  try {
    const now = new Date(T0 + Math.floor(ctx.random() * 10) * MIN);
    const ago = (m: number) => new Date(now.getTime() - m * MIN).toISOString();
    const card = readGraphBody('silence-watch-agent').card;
    const memory = fileAgentMemory(root, card.id, card.supervisor);

    mkdirSync(join(root, 'release-loop'), { recursive: true });
    mkdirSync(join(root, 'land-rail'), { recursive: true });
    writeFileSync(
      releasePhaseStatePath(root),
      JSON.stringify({ version: '0.4.7', phase: 'rehearsal', enteredAt: ago(45), ownerSeat: 'REL' }),
      'utf8',
    );
    writeFileSync(
      mainRedStatePath(root),
      JSON.stringify({ status: 'red', head: 'cafebabe12345678', redSince: ago(25), failingChecks: ['changed-tsc'] }),
      'utf8',
    );

    const rung: string[] = [];
    const bounced: string[] = [];
    const deps: SilenceDeps = {
      overdue: () => [
        { id: 8101, from: 'OP', to: 'TC', ageMin: 40, summary: 'cell ack request' },
        { id: 8102, from: 'OP', to: 'ORCHESTRATOR', ageMin: 60, summary: 'dormant addressee request' },
      ],
      readers: (_n, addrs) => new Map(addrs.map((a) => [a, a !== 'ORCHESTRATOR'] as const)),
      stalled: () => [{ name: 'loop:release-rocket', ageMin: 35 }],
      ring: (to) => { rung.push(to); return true; },
      post: (key, to) => { bounced.push(`${to}:${key}`); return bounced.length; },
      releasePhase: (n) => readReleasePhaseSilence(root, n),
      mainRed: (n) => readMainRedSilence(root, n),
    };

    const posts: string[] = [];
    const ports: AgentPorts = {
      memory,
      post: (key, to) => { posts.push(`${to}:${key}`); return posts.length; },
      beat: () => {},
      speak: () => {},
      llm: null,
    };

    const body = createBody({ stateRoot: root, card }, deps);
    const obs1 = await withPolicies(card.policies, async () =>
      body.observe({ now, card, state: memory.readState(), recall: null, level: 'live' }),
    );
    const kinds1 = new Set(obs1.subjects.map((s) => s.kind));
    const hasAll4 =
      kinds1.has('mail-overdue') &&
      kinds1.has('mail-no-reader') &&
      kinds1.has('stalled-supervisor') &&
      kinds1.has('release-phase-silent') &&
      kinds1.has('main-red-silent');

    const tick1 = await tickAgent(card, body, ports, now);

    // Clear release-phase (explicit hold) and claim main-red (fix PR opened) → silent subjects clear.
    writeFileSync(
      releasePhaseStatePath(root),
      JSON.stringify({ version: '0.4.7', phase: 'rehearsal', enteredAt: ago(50), holdReason: 'OP manual hold' }),
      'utf8',
    );
    writeFileSync(
      mainRedStatePath(root),
      JSON.stringify({ status: 'red', head: 'cafebabe12345678', redSince: ago(30), claimedBy: 'TC-H-1', fixPr: 41999 }),
      'utf8',
    );
    const later = new Date(now.getTime() + 5 * MIN);
    const obs2 = await withPolicies(card.policies, async () =>
      body.observe({ now: later, card, state: memory.readState(), recall: null, level: 'live' }),
    );
    const kinds2 = new Set(obs2.subjects.map((s) => s.kind));
    const cleared = !kinds2.has('release-phase-silent') && !kinds2.has('main-red-silent');
    const tick2 = await tickAgent(card, body, ports, later);

    const auditDirty = auditAbsorbedSilenceScripts(['op-overdue-doorbell.py', 'release-phase-silence.sh']);
    const auditClean = auditAbsorbedSilenceScripts(['silence-watch-agent']);

    ctx.recorder.event('sup:silence-watch-sources', {
      seed: ctx.seed,
      kpi1: tick1.kpi,
      subjects1: tick1.subjects,
      subjects2: tick2.subjects,
      hasAll4,
      cleared,
      rung,
      bounced,
      auditDirtyCount: auditDirty.stillActive.length,
      auditClean: auditClean.clean,
    });

    if (tick1.kpi !== 2) return { ok: false, reason: 'kpi-mismatch', diff: `expected kpi=2, got ${tick1.kpi}` };
    if (tick1.subjects !== 5) return { ok: false, reason: 'subjects-count-mismatch', diff: `expected 5 subjects, got ${tick1.subjects}` };
    if (!hasAll4) return { ok: false, reason: 'missing-source-subjects', diff: JSON.stringify([...kinds1].sort()) };
    if (!cleared) return { ok: false, reason: 'silence-not-cleared', diff: JSON.stringify([...kinds2].sort()) };
    if (rung.join(',') !== 'TC') return { ok: false, reason: 'ring-mismatch', diff: JSON.stringify(rung) };
    if (bounced.length !== 1) return { ok: false, reason: 'bounce-mismatch', diff: JSON.stringify(bounced) };
    if (auditDirty.clean || !auditClean.clean) return { ok: false, reason: 'audit-mismatch', diff: JSON.stringify({ auditDirty, auditClean }) };
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SILENCE-WATCH-SOURCES',
    title: 'SILENCE-WATCH-SOURCES: 4 observation source adapters (mail, seats, release-phase, main-red) + hold/claim clear + HQ script absorption audit',
    run: runSilenceWatchSources,
  },
];
