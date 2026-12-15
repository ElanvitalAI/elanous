// WORLD-PHASE-PRODUCER-MISSING (0.4.16 P0 · A RELEASE-ROCKET · R TC) — the producer door for the `world.phase` fact.
// S: graph:rail installs through `eln rail run --world-hosts`, gated on the world.phase fact (world-phase.yaml · unknown = rail
//    closed). C: nothing in the live path ever wrote that fact — fed-state/facts.jsonl held 0 rows on 12-15 and graph:rail refused
//    59 of 60 runs since 12-02 (rc 78), each one a P1 incident with «no reason given».
// A: `eln fed phase set <phase>` (or `--default` = world-phase.yaml default_phase) writes the fact through the one writer
//    (recordWorldPhaseFact) · `eln fed phase show` reads it back with the rail verdict the gate will give.
// 세 얼굴: 관측 = `eln fed phase show` (phase · writer · time · rail open/closed and why) / 판단 근거 = world-phase.yaml
//          (rules per phase · default_phase) / 수복과 인계 = the release graph writes its windows and returns to default_phase;
//          a missing fact keeps rail closed and names this door in the refusal.
import {
  WORLD_PHASES, defaultWorldPhase, defaultWorldPhasePolicyPath, isWorldPhase, readWorldPhase, recordWorldPhaseFact,
  worldPhaseRailRefusal, type WorldPhase,
} from './index.js';

export interface FedPhaseIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  /** Federation ledger file (tests) · default = this universe's fed-state/facts.jsonl. */
  readonly path?: string;
  readonly policyPath?: string;
}

const liveIo = (): FedPhaseIo => ({
  out: line => process.stdout.write(`${line}\n`),
  err: line => process.stderr.write(`${line}\n`),
  env: process.env,
});

/** `eln fed phase set <phase> | --default` — 0 written · 1 ledger write failed · 2 bad phase / no default declared. */
export function runFedPhaseSet(phaseArg: string | undefined, opts: { default?: boolean; source?: string; ref?: string }, io: FedPhaseIo = liveIo()): number {
  const policyPath = io.policyPath ?? defaultWorldPhasePolicyPath();
  let phase: WorldPhase | null;
  if (opts.default) {
    if (phaseArg) { io.err('fed phase set: give a phase or --default, not both'); return 2; }
    phase = defaultWorldPhase(policyPath);
    if (!phase) { io.err(`fed phase set: --default but ${policyPath} declares no default_phase`); return 2; }
  } else {
    phase = isWorldPhase(phaseArg) ? phaseArg : null;
    if (!phase) { io.err(`fed phase set: unknown phase ${phaseArg ?? '(none)'} — one of ${WORLD_PHASES.join(' · ')} (or --default)`); return 2; }
  }
  const source = (opts.source ?? io.env.ELANOUS_ACTOR ?? io.env.ELANOUS_TRACK ?? '').trim() || 'cli';
  const r = recordWorldPhaseFact({ phase, source, ...(opts.ref ? { ref: opts.ref } : {}), ...(io.path ? { path: io.path } : {}) });
  if (!r.ok) { io.err(`fed phase set: ledger write failed (${r.path})`); return 1; }
  const snap = readWorldPhase({ ...(io.path ? { path: io.path } : {}), policyPath });
  const refusal = worldPhaseRailRefusal(snap);
  io.out(`world.phase = ${phase} · by ${source}${opts.default ? ' (default_phase)' : ''} · rail ${refusal ? `closed — ${refusal}` : 'open'}`);
  return 0;
}

/** `eln fed phase show [--json]` — the fact the rail gate reads and the verdict it gives. Always 0 (a read). */
export function runFedPhaseShow(opts: { json?: boolean }, io: FedPhaseIo = liveIo()): number {
  const snap = readWorldPhase({ ...(io.path ? { path: io.path } : {}), ...(io.policyPath ? { policyPath: io.policyPath } : {}) });
  const refusal = worldPhaseRailRefusal(snap);
  if (opts.json) { io.out(JSON.stringify({ ...snap, rail: refusal ? { open: false, why: refusal } : { open: true } })); return 0; }
  io.out(`world.phase = ${snap.phase} · source ${snap.source}${snap.writer ? ` · by ${snap.writer}` : ''}${snap.ts ? ` · at ${snap.ts}` : ''}`);
  io.out(`rail ${refusal ? `closed — ${refusal}` : 'open'}`);
  return 0;
}
