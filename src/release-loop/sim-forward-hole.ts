import { formatSimForwardMixVector } from './sim-forward-mix.js';
export { formatSimForwardMixVector } from './sim-forward-mix.js';
import {
  countsAsReal,
  inheritProvenance,
  provenanceEvidenceLine,
  validateProvenance,
  type Provenance,
  type ProvenanceUniverse,
} from '../provenance/provenance.js';
import {
  createOutboundGuardSim,
  type OutboundGuardAction,
  type OutboundGuardObservation,
  type OutboundGuardProvenance,
} from '../ux-sim/outbound-guard-sim.js';
import {
  addItem,
  listChecklist,
  setItem,
  type Checklist,
  type ChecklistAddInput,
  type ChecklistItem,
  type ChecklistStatus,
} from './checklist.js';

const BOUNDARY_NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
const CELL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export interface SimForwardHoleSpec {
  /** Checklist cell whose real boundary is unavailable right now. */
  readonly cellId: string;
  /** Release checklist version where the source cell and generated -LIVE debt live. */
  readonly version: string;
  /** Real boundary filled by the simulator device (e.g. device, human-approval, external-approval). */
  readonly boundary: string;
  /** Why the real boundary is currently unavailable. */
  readonly missingReason: string;
  /** Simulator/stub device id filling the hole (required by RFC-hybrid-sim-real I1). */
  readonly device: string;
  /** Optional scenario identifier. */
  readonly scenario?: string;
  /** Universe in which the forward chain runs (prod requires a lease per I3). */
  readonly universe: ProvenanceUniverse;
  /** Required lease identifier when universe === 'prod' (RFC-hybrid-sim-real I3). */
  readonly lease?: string;
  /** Optional clock provenance marker. */
  readonly clock?: 'real' | 'sim';
  /** Optional owner for the generated -LIVE debt cell. */
  readonly owner?: string;
  /** Priority for the generated -LIVE debt cell (defaults to P1). */
  readonly priority?: ChecklistItem['priority'];
}

export interface SimForwardStepOutcome {
  readonly ok: boolean;
  readonly summary: string;
  /** Optional step-local provenance; downstream steps inherit lower-trust causes (I2). */
  readonly provenance?: Provenance;
  /** Optional real-world side-effect action gated by the I2 outbound guard. */
  readonly outboundAction?: OutboundGuardAction;
}

export interface SimForwardStepContext {
  readonly provenance: Provenance;
  readonly priorResults: readonly SimForwardStepResult[];
}

export interface SimForwardStep {
  readonly id: string;
  readonly kind: 'hole' | 'downstream' | 'outbound-side-effect';
  readonly boundary?: string;
  readonly run: (ctx: SimForwardStepContext) => Promise<SimForwardStepOutcome> | SimForwardStepOutcome;
  /** Optional real-world sink — invoked only if the I2 outbound guard allows it. */
  readonly outboundSink?: (action: OutboundGuardAction) => void;
}

export interface SimForwardStepResult {
  readonly id: string;
  readonly kind: SimForwardStep['kind'];
  readonly boundary: string;
  readonly ok: boolean;
  readonly blockedByOutboundGuard: boolean;
  readonly summary: string;
  readonly provenance: Provenance;
}

export interface SimForwardChecklistPort {
  list(version: string): Checklist;
  addItem(version: string, input: ChecklistAddInput): Checklist;
  setItem(
    version: string,
    id: string,
    patch: { evidence?: string; provenance?: Provenance; status?: ChecklistStatus; disposition?: 'block' },
    by: string,
  ): Checklist;
}

export interface LiveDebtCellRecord {
  readonly id: string;
  readonly sourceCellId: string;
  readonly version: string;
  readonly boundary: string;
  readonly device: string;
  readonly status: 'created' | 'already-exists';
  readonly input: ChecklistAddInput;
}

export type SimForwardGrade = 'green(sim)' | 'green(hybrid)' | 'yellow';

export type SimForwardChainResult =
  | {
      readonly ok: false;
      readonly errors: readonly string[];
    }
  | {
      readonly ok: true;
      readonly grade: SimForwardGrade;
      readonly holeProvenance: Provenance;
      readonly finalProvenance: Provenance;
      readonly mixVector: string;
      readonly provenanceLine: string;
      readonly steps: readonly SimForwardStepResult[];
      readonly outboundObservations: readonly OutboundGuardObservation[];
      readonly liveDebt: LiveDebtCellRecord;
    };

export type SimForwardRejudgeResult =
  | {
      readonly ok: false;
      readonly reason: string;
    }
  | {
      readonly ok: true;
      readonly liveDebtCellId: string;
      readonly sourceCellId: string;
      readonly boundary: string;
      readonly realProvenance: Provenance;
      readonly provenanceLine: string;
      readonly eligibleForGreen: true;
      readonly updatedChecklist: boolean;
    };

/** Canonical -LIVE debt cell identifier for a sim-filled hole (RFC-hybrid-sim-real §4 H6). */
export function liveDebtCellId(cellId: string): string {
  const trimmed = cellId.trim();
  if (!trimmed || trimmed !== cellId || !CELL_ID_PATTERN.test(trimmed)) {
    throw new Error(`invalid cellId for sim-forward hole: ${JSON.stringify(cellId)}`);
  }
  return trimmed.endsWith('-LIVE') ? trimmed : `${trimmed}-LIVE`;
}

/** Validate a sim-forward hole declaration against RFC-hybrid-sim-real invariants I1 and I3. */
export function validateSimForwardHoleSpec(
  spec: SimForwardHoleSpec,
): { readonly ok: true; readonly provenance: Provenance } | { readonly ok: false; readonly errors: readonly string[] } {
  const errors: string[] = [];
  if (!spec.cellId || spec.cellId.trim() !== spec.cellId || !CELL_ID_PATTERN.test(spec.cellId)) {
    errors.push('cellId must be a non-empty identifier without surrounding whitespace');
  }
  if (!spec.version || !spec.version.trim()) {
    errors.push('version is required');
  }
  if (!spec.boundary || !BOUNDARY_NAME_PATTERN.test(spec.boundary)) {
    errors.push('boundary must be a lowercase kebab-case token');
  }
  if (!spec.missingReason || !spec.missingReason.trim()) {
    errors.push('missingReason is required');
  }
  if (!spec.device || !spec.device.trim()) {
    errors.push('device is required for sim-forward hole provenance (I1)');
  }
  if (spec.universe === 'prod' && (!spec.lease || !spec.lease.trim())) {
    errors.push('prod universe sim-forward hole requires an explicit lease (I3)');
  }

  const provenance: Provenance = {
    universe: spec.universe,
    source: 'sim',
    device: spec.device,
    ...(spec.scenario ? { scenario: spec.scenario } : {}),
    ...(spec.lease ? { lease: spec.lease } : {}),
    ...(spec.clock ? { clock: spec.clock } : {}),
  };
  if (!validateProvenance(provenance)) {
    errors.push('hole provenance failed validation (I1)');
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, provenance: Object.freeze(provenance) };
}

/** Build the checklist input for the automatic -LIVE debt cell created when a hole is sim-filled. */
export function buildLiveDebtChecklistInput(
  spec: SimForwardHoleSpec,
  provenance: Provenance,
  mixVector: string,
): ChecklistAddInput {
  const debtId = liveDebtCellId(spec.cellId);
  const provLine = provenanceEvidenceLine(provenance);
  return {
    id: debtId,
    origin: { by: 'generator', generator: 'sim-forward-hole', purpose: 'work' },
    disposition: 'block',
    dispatchKind: 'ops',
    title: `[H6 -LIVE 빚] ${spec.cellId} 실물 경계(${spec.boundary}) 재판정 — 장치(${spec.device}) 선행 통과`,
    ...(spec.owner ? { owner: spec.owner } : {}),
    priority: spec.priority ?? 'P1',
    predecessors: [spec.cellId],
    doneCriterion: `${spec.cellId}의 실물 경계(${spec.boundary})를 실물 출처(source=real)로 재판정해 ${debtId} 근거에 기록한다.`,
    body: [
      `H6 sim-forward hole debt for ${spec.cellId}.`,
      `Missing real boundary: ${spec.boundary} (${spec.missingReason}).`,
      `Filled by simulator device: ${spec.device}.`,
      // In words, not as a checked reference: the installed copy carries no docs/, and the cell was refused there.
      'Rule: docs/conductor/RFC-hybrid-sim-real.md §4 H6.',
      mixVector,
      provLine,
    ].join('\n'),
    source: `sim-forward-hole:${spec.cellId}:${spec.device}`,
  };
}

/** Default checklist port backed by the release checklist store. */
export function createChecklistSimForwardPort(): SimForwardChecklistPort {
  return {
    list: (version) => listChecklist(version),
    addItem: (version, input) => addItem(version, input),
    setItem: (version, id, patch, by) => setItem(version, id, patch, by),
  };
}

function toOutboundProvenance(provenance: Provenance, causes: readonly Provenance[]): OutboundGuardProvenance {
  return {
    universe: provenance.universe,
    source: provenance.source === 'unknown' ? undefined : provenance.source,
    ...(provenance.device ? { device: provenance.device } : {}),
    ...(provenance.scenario ? { scenario: provenance.scenario } : {}),
    ...(causes.length > 0
      ? {
          causedBy: causes.map((cause) => ({
            universe: cause.universe,
            source: cause.source === 'unknown' ? undefined : cause.source,
            ...(cause.device ? { device: cause.device } : {}),
            ...(cause.scenario ? { scenario: cause.scenario } : {}),
          })),
        }
      : {}),
  };
}

/**
 * Execute an H6 sim-forward chain:
 * 1. Validates the missing-real hole against I1 (device/provenance) and I3 (prod lease).
 * 2. Runs the hole step with sim provenance and continues through all downstream steps,
 *    propagating provenance via inheritProvenance (I2) so no downstream step can promote to real.
 * 3. Gates outbound side-effect steps with createOutboundGuardSim so sim-tainted chains
 *    cannot leak real external side effects (I2).
 * 4. Records an honest mix vector + provenance line (I4) and idempotently auto-creates the
 *    `<cellId>-LIVE` debt cell in the checklist.
 */
export async function runSimForwardHoleChain(input: {
  readonly hole: SimForwardHoleSpec;
  readonly steps: readonly SimForwardStep[];
  readonly checklist?: SimForwardChecklistPort;
  readonly actor?: string;
}): Promise<SimForwardChainResult> {
  const validated = validateSimForwardHoleSpec(input.hole);
  if (!validated.ok) {
    return { ok: false, errors: validated.errors };
  }
  if (input.steps.length === 0) {
    return { ok: false, errors: ['sim-forward chain requires at least one step'] };
  }
  const holeSteps = input.steps.filter((step) => step.kind === 'hole');
  if (holeSteps.length !== 1) {
    return { ok: false, errors: ['sim-forward chain must declare exactly one hole step'] };
  }

  const holeProvenance = validated.provenance;
  const outboundGuard = createOutboundGuardSim();
  const results: SimForwardStepResult[] = [];
  const causes: Provenance[] = [];
  let currentProvenance: Provenance | undefined;
  let seenRealDownstream = false;

  for (const step of input.steps) {
    const boundary = step.boundary ?? (step.kind === 'hole' ? input.hole.boundary : step.id);
    const stepInputProvenance = step.kind === 'hole'
      ? holeProvenance
      : currentProvenance ?? holeProvenance;

    const outcome = await step.run({
      provenance: stepInputProvenance,
      priorResults: [...results],
    });

    if (step.kind === 'hole') {
      currentProvenance = holeProvenance;
      causes.push(holeProvenance);
    } else {
      const own = outcome.provenance && validateProvenance(outcome.provenance)
        ? outcome.provenance
        : stepInputProvenance;
      if (own.source === 'real' && own.clock !== 'sim') {
        seenRealDownstream = true;
      }
      const nextProvenance = inheritProvenance(
        currentProvenance ? [currentProvenance, own] : [own],
      );
      currentProvenance = nextProvenance;
      causes.push(nextProvenance);
    }

    let blockedByOutboundGuard = false;
    if (step.kind === 'outbound-side-effect') {
      const action = outcome.outboundAction ?? { kind: boundary, id: `${input.hole.cellId}:${step.id}` };
      const decision = outboundGuard.attempt(
        toOutboundProvenance(currentProvenance, causes),
        action,
        (allowedAction) => {
          step.outboundSink?.(allowedAction);
        },
      );
      blockedByOutboundGuard = !decision.allowed;
    }

    results.push({
      id: step.id,
      kind: step.kind,
      boundary,
      ok: outcome.ok,
      blockedByOutboundGuard,
      summary: outcome.summary,
      provenance: currentProvenance,
    });
  }

  const finalProvenance = currentProvenance ?? holeProvenance;
  const mixEntries = results.map((step) => {
    if (step.kind === 'hole') {
      return { boundary: step.boundary, mode: `sim(${input.hole.device})` };
    }
    if (step.blockedByOutboundGuard) {
      return { boundary: step.boundary, mode: 'blocked(I2)' };
    }
    return { boundary: step.boundary, mode: step.provenance.source };
  });
  const mixVector = formatSimForwardMixVector(mixEntries);
  const provenanceLine = provenanceEvidenceLine(finalProvenance);

  const debtInput = buildLiveDebtChecklistInput(input.hole, holeProvenance, mixVector);
  const debtId = debtInput.id;
  const actor = input.actor ?? 'SIM-FORWARD-HOLE';

  let debtStatus: LiveDebtCellRecord['status'] = 'created';
  if (input.checklist) {
    const board = input.checklist.list(input.hole.version);
    const existingDebt = board.items.find((item) => item.id === debtId);
    if (existingDebt) {
      debtStatus = 'already-exists';
      input.checklist.setItem(
        input.hole.version,
        debtId,
        {
          evidence: `H6 sim-forward re-run (${input.hole.device}) · ${mixVector}`,
          provenance: holeProvenance,
          // PLACEHOLDER-PROOF-CELL-CREATORS (Terra must 1) — an older proofless -LIVE row is re-judged, not just refreshed.
          ...(!existingDebt.contract && !existingDebt.doneProof && existingDebt.disposition !== 'block' ? { disposition: 'block' as const } : {}),
        },
        actor,
      );
    } else {
      input.checklist.addItem(input.hole.version, debtInput);
    }

    const sourceItem = board.items.find((item) => item.id === input.hole.cellId);
    if (sourceItem) {
      input.checklist.setItem(
        input.hole.version,
        input.hole.cellId,
        {
          evidence: `H6 sim-forward hole filled (${input.hole.boundary}←${input.hole.device}) · debt=${debtId} · ${mixVector}`,
          provenance: finalProvenance,
        },
        actor,
      );
    }
  }

  const allStepsPassed = results.every((step) => step.ok);
  // I4: a sim-filled chain is NEVER green(real); it is at best green(sim) or green(hybrid).
  const grade: SimForwardGrade = !allStepsPassed
    ? 'yellow'
    : seenRealDownstream
      ? 'green(hybrid)'
      : 'green(sim)';

  return {
    ok: true,
    grade,
    holeProvenance,
    finalProvenance,
    mixVector,
    provenanceLine,
    steps: results,
    outboundObservations: outboundGuard.observations(),
    liveDebt: {
      id: debtId,
      sourceCellId: input.hole.cellId,
      version: input.hole.version,
      boundary: input.hole.boundary,
      device: input.hole.device,
      status: debtStatus,
      input: debtInput,
    },
  };
}

/**
 * Re-judge ONLY the `<cellId>-LIVE` debt cell when the real boundary becomes available.
 * Rejects non-real, sim-clocked, or invalid provenance fail-closed (I1/I4).
 */
export function rejudgeSimForwardHoleLive(input: {
  readonly version: string;
  readonly cellId: string;
  readonly boundary: string;
  readonly realProvenance: Provenance;
  readonly evidence: string;
  readonly checklist?: SimForwardChecklistPort;
  readonly actor?: string;
}): SimForwardRejudgeResult {
  if (!input.boundary || !BOUNDARY_NAME_PATTERN.test(input.boundary)) {
    return { ok: false, reason: 'invalid boundary name' };
  }
  if (!input.evidence.trim()) {
    return { ok: false, reason: 'real re-judgment requires non-empty evidence' };
  }
  const p = input.realProvenance;
  const isAcceptableReal = validateProvenance(p)
    && p.source === 'real'
    && p.clock !== 'sim'
    && (countsAsReal(p) || p.universe === 'test');
  if (!isAcceptableReal) {
    return { ok: false, reason: 're-judgment requires real provenance (source=real, universe=prod|test, clock!=sim)' };
  }

  const debtId = liveDebtCellId(input.cellId);
  const provLine = provenanceEvidenceLine(p);
  let updatedChecklist = false;

  if (input.checklist) {
    const board = input.checklist.list(input.version);
    const debtItem = board.items.find((item) => item.id === debtId);
    if (!debtItem) {
      return { ok: false, reason: `live debt cell not found: ${debtId}` };
    }
    input.checklist.setItem(
      input.version,
      debtId,
      {
        evidence: `H6 -LIVE real re-judgment (${input.boundary}): ${input.evidence.trim()} · mix: ${input.boundary}=real(${p.universe})`,
        provenance: p,
      },
      input.actor ?? 'SIM-FORWARD-LIVE-REJUDGE',
    );
    updatedChecklist = true;
  }

  return {
    ok: true,
    liveDebtCellId: debtId,
    sourceCellId: input.cellId,
    boundary: input.boundary,
    realProvenance: Object.freeze({ ...p }),
    provenanceLine: provLine,
    eligibleForGreen: true,
    updatedChecklist,
  };
}

/** Create the debt once and verify that an existing row is the debt for this source.
 * A duplicate-ID race succeeds only when the winner wrote the same debt. */
export function ensureLiveDebt(
  version: string,
  input: ChecklistAddInput,
  port: Pick<SimForwardChecklistPort, 'list' | 'addItem'> = createChecklistSimForwardPort(),
): Checklist {
  const matches = (board: Checklist): boolean => board.items.some(item => item.id === input.id && item.source === input.source &&
    (input.predecessors ?? []).every(id => item.predecessors?.includes(id)));
  let board = port.list(version);
  if (board.items.some(item => item.id === input.id)) {
    if (!matches(board)) throw new Error(`${input.id}: existing cell is not this live debt`);
    return board;
  }
  try { port.addItem(version, input); }
  catch (error) { board = port.list(version); if (!matches(board)) throw error; return board; }
  board = port.list(version);
  if (!matches(board)) throw new Error(`${input.id}: registration could not be verified`);
  return board;
}
