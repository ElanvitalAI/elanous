// RTCU-CROSS-OS-ONE-MAC (0.4.21 · SKYDIVE-RESPONSE §0a ⑦ · §6a).
//
// One Mac, one spoken instruction → Windows (Parallels VM) hand + Mac hand collaborate in the background and return
// exactly one result card.
//
// Contract invariants:
// - Host selection: VM host comes ONLY from world ledger hosts tagged `experiment:allowed` (zero host literals).
// - VM safety: Windows hand runs inside Parallels `withSnapshot` (snapshot-switch → resume → work → snapshot-switch
//   → suspend). A failed snapshot restore invalidates the run (`restore.ok !== true`).
// - Artifact hand-off (E-ARTIFACT-REF): Windows hand records its produced artifact in the screen ledger; Mac hand
//   resolves that artifact reference from the screen ledger rather than from unledgered literals.
// - Partial failure (E1): if one OS hand fails, the other OS leg's result stays on the single card alongside the
//   failed step and a one-line redacted reason.
// - User protection: focus stays unchanged (focus steal turns the run into failed), only THINKING_LINE reaches chat,
//   and secrets/tool lines never appear in the card.
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecretText } from '../debug/secret-redaction.js';
import {
  OUTPUT_CARD_KIND, REPLAY_LABEL, THINKING_LINE, defaultReplayLink,
  outputCardButtons, type FocusProbe, type OutputCard, type OutputCardStatus, type OutputRunRef,
} from './output-first-card.js';
import {
  withSnapshot, type PrlRun, type PrlTarget, type PrlUnstick,
} from '../land-graph/win-scenario-prlctl-transport.js';
import { readResourceLedgerShared, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { hostRowOf } from '../resource-ledger/host-registry.js';
import {
  effectiveTags, parseSelector, selectFrom, tryHostTagSchema, type SelectableHost,
} from '../kit/resource-facts/host-tags.js';
import type {
  LedgeredActResult, RedactedFrame, ScreenArtifactRef, ScreenFrame, ScreenLedger,
} from '../../apps/desktop/src/computer-use-ledger.js';
import { desktopOnly } from '../platform/desktop-only.js';
import { cardMap, stopAll, type PlaceRow } from './multi-os/card-map.js';
import type { GuestRow } from './multi-os/guests.js';
import { PaceMonitor, type PaceAction, type PaceCard, type PaceProbes } from './multi-os/pace.js';
import officeFanoutPolicy from '../../graphs/policies/office-fanout.yaml';

export type CrossOsLegStatus = OutputCardStatus | 'skipped' | 'stopped' | 'unsure';

export interface CrossOsLegResult {
  readonly os: 'windows' | 'macos';
  readonly host: string;
  readonly app: string;
  readonly status: CrossOsLegStatus;
  readonly step: string;
  readonly reason: string;
  readonly artifactRef?: ScreenArtifactRef;
  readonly restore?: { readonly ok: boolean; readonly state: string; readonly switched: boolean; readonly unstuck?: string };
}

export interface CrossOsOutputCard extends OutputCard {
  readonly guests?: readonly GuestRow[];
  readonly legs: readonly [CrossOsLegResult, CrossOsLegResult];
  readonly artifactRef?: ScreenArtifactRef;
  readonly pace?: PaceCard;
}

export interface SelectedVmHost {
  readonly host: string;
  readonly tags: readonly string[];
  readonly vm?: string;
  readonly snapshot?: string;
}

export interface CrossOsInstruction {
  readonly say: string;
  readonly windows: {
    readonly app: string;
    readonly task: string;
    readonly artifactWhat: string;
    /** Resolved virtual PC and file labels used by the single cross-OS result card. */
    readonly guestName?: string;
    readonly artifactName?: string;
    /** File and cell of the value when known by the caller. */
    readonly source?: string;
    readonly frame: () => ScreenFrame | Promise<ScreenFrame>;
  };
  readonly mac: {
    readonly app: string;
    readonly task: string;
    readonly frame: (artifact: ScreenArtifactRef) => ScreenFrame | Promise<ScreenFrame>;
  };
}

export interface CrossOsHandStepOutcome {
  readonly ok: boolean;
  readonly needsHuman?: boolean;
  readonly step?: string;
  readonly reason: string;
  readonly artifact?: ScreenArtifactRef;
  /** The host the step really ran on, when the hand knows it. */
  readonly host?: string;
}

export interface CrossOsDeps {
  readonly eligible?: (host: SelectedVmHost) => boolean;
  readonly unavailableReason?: () => string | undefined;
  readonly ledger: ScreenLedger;
  readonly focus: FocusProbe;
  /** Accept only a focus transition independently observed as the person's action. */
  readonly focusChangeAllowed?: (before: string, after: string) => boolean;
  readonly prlRun: PrlRun;
  readonly prlUnstick?: PrlUnstick;
  /** Isolated or live state root holding the world ledger (used when `ledgerPath` is omitted). */
  readonly stateRoot?: string;
  readonly ledgerPath?: string;
  /** Additional tag selector terms on top of the mandatory `experiment:allowed`. */
  readonly vmSelector?: string;
  /** Resolves the Parallels VM name and clean snapshot for a ledger-selected host (no hardcoded host literals). */
  readonly vmTargetFor: (selected: SelectedVmHost) => Pick<PrlTarget, 'vm' | 'snapshot'> | null;
  readonly macHostName?: string;
  /** Directory on macOS where Windows result files are staged before snapshot restore (defaults to `<ledger.dir>/artifacts`). */
  readonly macArtifactDir?: string;
  /** Stages the Windows result file into `macDir` while the VM is still running (before snapshot restore). */
  readonly stageWindowsArtifact?: (ctx: {
    readonly target: PrlTarget;
    readonly artifact: ScreenArtifactRef;
    readonly macDir: string;
    readonly signal: AbortSignal;
  }) => Promise<string | null> | string | null;
  readonly runWindows: (ctx: {
    readonly target: PrlTarget;
    readonly frame: RedactedFrame;
    readonly signal: AbortSignal;
    readonly initialFocus: string;
  }) => Promise<CrossOsHandStepOutcome>;
  readonly runMac: (ctx: {
    readonly artifact: ScreenArtifactRef;
    readonly frame: RedactedFrame;
    readonly signal: AbortSignal;
  }) => Promise<CrossOsHandStepOutcome>;
  /** Host-provided, read-only guest observations. Adapters must not start or alter a person's VM. */
  /** How long the other PCs get to answer once the first pair is done. */
  readonly guestAnswerMs?: number;
  readonly additionalGuests?: readonly {
    readonly label: string;
    readonly did: string;
    readonly source?: string;
    readonly stepKind?: string;
    readonly needs?: string;
    readonly read: (signal: AbortSignal, pace?: { picture(hash: string): void; response(): void }) => Promise<'done' | 'failed' | 'needs-human'>;
    /** Resolves only after this guest has acknowledged the stop. */
    readonly stop: () => Promise<void>;
  }[];
  readonly pace?: {
    readonly historyPath?: string;
    readonly probes?: PaceProbes;
    readonly silentAfterMs?: number;
    readonly pollMs?: number;
    readonly onPaceCard?: (card: PaceCard) => PaceAction | { readonly sideId?: string; readonly action: PaceAction } | Promise<PaceAction | { readonly sideId?: string; readonly action: PaceAction } | void> | void;
  };
  readonly onProgress?: (line: string) => void;
  readonly replayLink?: (ref: OutputRunRef, frames: readonly string[]) => string;
  readonly now?: () => Date;
}

const clean = (text: string): string => redactSecretText(text).replace(/\s+/gu, ' ').trim();

/** Select the first active, ready world-ledger host carrying the mandatory `experiment:allowed` tag. */
export function selectExperimentVmHost(opts: {
  readonly eligible?: (host: SelectedVmHost) => boolean;
  readonly stateRoot?: string;
  readonly ledgerPath?: string;
  readonly selector?: string;
  readonly now?: Date;
} = {}): SelectedVmHost | null {
  const path = opts.ledgerPath ?? resourceLedgerPath(opts.stateRoot);
  const events = readResourceLedgerShared(path);
  const declarations = events.filter(e => e.event === 'world-actor' && e.actor.mode === 'owner'
    && (e.actor.kind === 'host' || e.actor.kind === 'vm'));
  const view = foldWorld(declarations, opts.now ?? new Date());
  const schema = tryHostTagSchema();
  const seen = new Set<string>();
  const rows: Array<SelectableHost & { vm?: string; snapshot?: string }> = [];
  for (const actor of view.actors) {
    if ((actor.kind !== 'host' && actor.kind !== 'vm') || !actor.registered) continue;
    const host = actor.host ?? actor.id.replace(/^(?:host|vm):/u, '');
    if (!host || seen.has(host)) continue;
    const row = hostRowOf(view.actors, host);
    if (!row) continue;
    seen.add(host);
    rows.push({
      host: row.host,
      tags: effectiveTags(row.tags, [], schema),
      state: row.state,
      registryHealth: row.health ?? 'ready',
      ...(typeof actor.meta.prlVm === 'string' ? { vm: actor.meta.prlVm } : {}),
      ...(typeof actor.meta.prlSnapshot === 'string' ? { snapshot: actor.meta.prlSnapshot } : {}),
    });
  }
  const extraTerms = opts.selector ? parseSelector(opts.selector) : [];
  const hasExperimentTag = extraTerms.some(t => t.length === 1 && t[0] === 'experiment:allowed');
  const fullSelector = hasExperimentTag ? opts.selector! : ['experiment:allowed', opts.selector ?? ''].filter(Boolean).join(' ');
  const picked = selectFrom(rows, fullSelector, schema).find(row => !opts.eligible || opts.eligible(row));
  if (!picked) return null;
  return {
    host: picked.host,
    tags: picked.tags,
    ...(picked.vm ? { vm: picked.vm } : {}),
    ...(picked.snapshot ? { snapshot: picked.snapshot } : {}),
  };
}

function buildCard(input: {
  readonly status: OutputCardStatus;
  readonly instruction: CrossOsInstruction;
  readonly ref: OutputRunRef;
  readonly legs: readonly [CrossOsLegResult, CrossOsLegResult];
  readonly artifactRef?: ScreenArtifactRef;
  readonly stopReason: string;
  readonly blocked?: { readonly what: string; readonly humanAction: string };
  readonly focus: { readonly before: string; readonly after: string; readonly changed: boolean };
  readonly ledger: ScreenLedger;
  readonly replayLink?: (ref: OutputRunRef, frames: readonly string[]) => string;
}): CrossOsOutputCard {
  const actionRows = input.ledger.rows().filter(r => r.kind === 'action');
  const frameHashes = actionRows.map(r => r.frameSha256).filter((h): h is string => typeof h === 'string');
  const guest = clean(input.instruction.windows.guestName ?? 'Windows guest');
  const artifact = clean(input.instruction.windows.artifactName ?? input.instruction.windows.artifactWhat);
  const title = `On ${guest}, ${clean(input.instruction.say) || 'complete the request'}; bring ${artifact} back to this Mac`;
  const app = `${clean(input.instruction.windows.app)} → ${clean(input.instruction.mac.app)}`;
  const [winLeg, macLeg] = input.legs;
  const result = input.status === 'done'
    ? `Transferred ${artifact} from ${guest} to this Mac in ${macLeg.app} via E-ARTIFACT-REF`
    : `${input.status === 'needs-human' ? 'Needs a person' : 'Failed'} — ${input.blocked?.what ?? clean(input.stopReason)}`;
  return {
    kind: OUTPUT_CARD_KIND,
    ref: { ...input.ref },
    buttons: outputCardButtons(input.ref.run, input.status),
    irreversible: [],
    status: input.status,
    title,
    app,
    result,
    placeLines: cardMap(input.ref.run, input.legs.map(leg => ({
      place: leg.os === 'macos' ? 'mac' : 'guest',
      name: leg.os === 'macos' ? 'This Mac' : guest,
      did: `${clean(leg.app)}: ${clean(leg.status === 'done' ? leg.reason : leg.step)}`,
      status: leg.status === 'skipped' || leg.status === 'stopped' || leg.status === 'unsure' ? 'needs-human' : leg.status,
      ...(leg.os === 'windows' && input.instruction.windows.source ? { source: clean(input.instruction.windows.source) } : {}),
    }))).lines,
    evidence: {
      mode: 'cross-os-prl-mac',
      steps: actionRows.filter(r => r.result === 'done').length,
      frameHashes,
      stopReason: clean(input.stopReason),
      startedAt: actionRows[0]?.at ? new Date(actionRows[0].at).toISOString() : null,
      endedAt: actionRows.at(-1)?.at ? new Date(actionRows.at(-1)!.at).toISOString() : null,
    },
    replay: { label: REPLAY_LABEL, href: (input.replayLink ?? defaultReplayLink)(input.ref, frameHashes) },
    ...(input.blocked ? { blocked: { what: clean(input.blocked.what), humanAction: clean(input.blocked.humanAction) } } : {}),
    focus: input.focus,
    legs: input.legs,
    ...(input.artifactRef ? { artifactRef: input.artifactRef } : {}),
  };
}

/**
 * Execute one cross-OS instruction across a Parallels Windows VM hand (inside `withSnapshot`) and a Mac hand
 * (consuming the artifact via `E-ARTIFACT-REF` from the screen ledger), returning exactly one result card.
 */
async function runCrossOsPair(
  instruction: CrossOsInstruction,
  ref: OutputRunRef,
  deps: CrossOsDeps,
): Promise<CrossOsOutputCard> {
  const { resolveArtifactRef, runLedgeredAction } = await desktopOnly(() => import('../../apps/desktop/src/computer-use-ledger.js'));
  deps.onProgress?.(THINKING_LINE);
  const beforeFocus = await deps.focus.current();
  const winApp = clean(instruction.windows.app);
  const macApp = clean(instruction.mac.app);

  // 1. Select VM host strictly via world-ledger tag `experiment:allowed`.
  const selected = selectExperimentVmHost({
    eligible: deps.eligible,
    stateRoot: deps.stateRoot,
    ledgerPath: deps.ledgerPath,
    selector: deps.vmSelector,
    now: deps.now?.(),
  });
  const vmMeta = selected ? deps.vmTargetFor(selected) : null;
  const macHost = clean(deps.macHostName ?? selected?.host ?? 'unavailable');
  if (!selected || !vmMeta?.vm || !vmMeta.snapshot) {
    const why = deps.unavailableReason?.() ?? (!selected
      ? 'No available Parallels VM host has the experiment:allowed ledger tag'
      : 'The selected VM or clean snapshot could not be reserved');
    const afterFocus = await deps.focus.current();
    const winLeg: CrossOsLegResult = {
      os: 'windows', host: selected?.host ?? '-', app: winApp, status: 'needs-human', step: 'vm-select', reason: why,
    };
    const macLeg: CrossOsLegResult = {
      os: 'macos', host: macHost, app: macApp, status: 'skipped', step: 'artifact-ref',
      reason: 'Mac step skipped because no Windows VM was selected',
    };
    return buildCard({
      status: 'needs-human',
      instruction,
      ref,
      legs: [winLeg, macLeg],
      stopReason: 'vm-select: ' + why,
      blocked: {
        what: `Blocked at vm-select — ${why}`,
        humanAction: 'Check the VM lock and register an experiment:allowed host with a clean snapshot, then retry',
      },
      focus: { before: beforeFocus, after: afterFocus, changed: beforeFocus !== afterFocus },
      ledger: deps.ledger,
      replayLink: deps.replayLink,
    });
  }

  const target: PrlTarget = { host: selected.host, vm: vmMeta.vm, snapshot: vmMeta.snapshot };
  const initiallyStopped = deps.ledger.stopped;
  const stopRequested = () => initiallyStopped || deps.ledger.rows().some(row =>
    row.kind === 'stop' && (row.reason === 'person' || row.reason === 'tray'));

  // A stop is a barrier, not a best-effort hint: do not even enter the VM after it.
  if (stopRequested()) {
    const afterFocus = await deps.focus.current();
    return buildCard({
      status: 'needs-human',
      instruction,
      ref,
      legs: [
        { os: 'windows', host: target.host, app: winApp, status: 'stopped', step: 'stop', reason: 'Stopped before the Windows hand started' },
        { os: 'macos', host: macHost, app: macApp, status: 'stopped', step: 'stop', reason: 'Stopped before the Mac hand started' },
      ],
      stopReason: 'Stopped before either computer hand started',
      focus: { before: beforeFocus, after: afterFocus, changed: beforeFocus !== afterFocus },
      ledger: deps.ledger,
      replayLink: deps.replayLink,
    });
  }

  // 2. Run Windows Parallels VM hand strictly inside `withSnapshot`.
  type WinInner = {
    readonly stepOutcome: CrossOsHandStepOutcome;
    readonly ledgeredOk: boolean;
    readonly ledgerRecorded: boolean;
    readonly winRowSeq?: number;
    readonly winRunId?: string;
    readonly ledgerReason?: string;
  };
  const macDir = deps.macArtifactDir ?? join(deps.ledger.dir, 'artifacts');
  const snapOut = await withSnapshot<WinInner>(target, deps.prlRun, async () => {
    const frame = await instruction.windows.frame();
    let stepOutcome: CrossOsHandStepOutcome = { ok: false, step: 'windows-hand', reason: 'The Windows hand did not finish' };
    const ledgered = await runLedgeredAction(
      deps.ledger,
      { frame, line: instruction.windows.task, reason: `${winApp}: ${instruction.windows.task}` },
      async (redacted, signal): Promise<LedgeredActResult> => {
        if (stopRequested() || signal.aborted) {
          stepOutcome = { ok: false, step: 'stop', reason: 'Stopped before the Windows hand reached the PC' };
          return 'failed';
        }
        if (redacted.blocked) {
          stepOutcome = { ok: false, step: 'windows-hand', reason: redacted.blockedReason ?? 'A blocked app is in the foreground' };
          return 'failed';
        }
        try {
          stepOutcome = await deps.runWindows({ target, frame: redacted, signal, initialFocus: beforeFocus });
        } catch (err) {
          stepOutcome = {
            ok: false,
            step: 'windows-hand',
            reason: err instanceof Error ? err.message : String(err),
          };
          return 'failed';
        }
        if (!stepOutcome.ok) return 'failed';
        const rawArtifact = stepOutcome.artifact;
        if (!rawArtifact || !rawArtifact.id?.trim() || !rawArtifact.where?.trim()
          || rawArtifact.os !== 'windows' || rawArtifact.app !== winApp
          || rawArtifact.what !== instruction.windows.artifactWhat) {
          stepOutcome = { ok: false, step: 'artifact-ref', reason: 'The Windows hand did not provide a valid artifact reference' };
          return 'failed';
        }
        // Place the Windows result file where macOS can read it before `withSnapshot` restores the snapshot.
        let macPath = rawArtifact.where;
        if (deps.stageWindowsArtifact) {
          try {
            mkdirSync(macDir, { recursive: true });
            const staged = await deps.stageWindowsArtifact({ target, artifact: rawArtifact, macDir, signal });
            macPath = staged?.trim() ?? '';
          } catch (err) {
            stepOutcome = {
              ok: false,
              step: 'artifact-handoff',
              reason: err instanceof Error ? err.message : String(err),
            };
            return 'failed';
          }
        }
        if (!macPath || !existsSync(macPath) || !statSync(macPath).isFile()) {
          stepOutcome = {
            ok: false,
            step: 'artifact-handoff',
            reason: 'Windows result file is missing on macOS before snapshot restore',
          };
          return 'failed';
        }
        return { result: 'done', artifact: { ...rawArtifact, where: macPath } };
      },
    );
    const ledgerRecorded = !ledgered.acted || ledgered.outcome.recorded;
    const ledgerReason = !ledgered.acted
      ? ledgered.reason
      : !ledgerRecorded
        ? 'Applied but not recorded'
        : undefined;
    return {
      stepOutcome,
      ledgeredOk: ledgered.acted && ledgered.result === 'done' && ledgerRecorded,
      ledgerRecorded,
      ...(ledgered.acted && ledgered.row ? { winRowSeq: ledgered.row.seq, winRunId: ledgered.row.runId } : {}),
      ...(ledgerReason ? { ledgerReason } : {}),
    };
  }, deps.prlUnstick, undefined, null);

  const restore = {
    ok: snapOut.restore.ok,
    state: snapOut.restore.state,
    switched: snapOut.restore.switched,
    ...(snapOut.restore.unstuck ? { unstuck: snapOut.restore.unstuck } : {}),
  };

  let winLeg: CrossOsLegResult;
  if ('error' in snapOut) {
    const step = snapOut.error === 'snapshot-switch' || snapOut.error === 'resume' ? snapOut.error : 'windows-hand';
    const reason = snapOut.error === 'snapshot-switch'
      ? 'Snapshot switching failed; the guest was not started'
      : snapOut.error === 'resume'
        ? 'VM resume failed; the Windows hand was not reached'
        // An inner code («snapshot-state») says nothing to a person.
        : /^[a-z]+(?:-[a-z]+)+$/u.test(snapOut.error ?? '') ? 'The virtual PC could not be made ready' : clean(snapOut.error ?? 'Windows hand failed');
    winLeg = { os: 'windows', host: target.host, app: winApp, status: 'failed', step, reason, restore };
  } else if (stopRequested()) {
    // A person stop is a barrier. A confirmed rollback is stopped; an unconfirmed
    // rollback is deliberately unsure, never a success or a guessed failure.
    winLeg = {
      os: 'windows',
      host: target.host,
      app: winApp,
      status: restore.ok ? 'stopped' : 'unsure',
      step: restore.ok ? 'stop' : 'snapshot-restore',
      reason: restore.ok
        ? 'Stopped after the Windows hand rolled back'
        : `Windows rollback could not be confirmed (${restore.state})`,
      restore,
    };
  } else if (!restore.ok) {
    // Stop rule: a failed snapshot restore invalidates the run even if the guest work succeeded.
    winLeg = {
      os: 'windows',
      host: target.host,
      app: winApp,
      status: 'failed',
      step: 'snapshot-restore',
      reason: `Snapshot rollback failed (${restore.state}); the result is invalid`,
      restore,
    };
  } else if (!snapOut.value.ledgerRecorded) {
    winLeg = {
      os: 'windows',
      host: target.host,
      app: winApp,
      status: 'failed',
      step: 'ledger-record',
      reason: 'Applied but not recorded',
      restore,
    };
  } else if (!snapOut.value.ledgeredOk || !snapOut.value.stepOutcome.ok) {
    const st = snapOut.value.stepOutcome;
    const status: OutputCardStatus = st.needsHuman ? 'needs-human' : 'failed';
    winLeg = {
      os: 'windows',
      host: target.host,
      app: winApp,
      status,
      step: st.step ?? 'windows-hand',
      reason: clean(snapOut.value.ledgerReason ?? st.reason),
      restore,
    };
  } else {
    const resolved = snapOut.value.winRowSeq === undefined
      ? null
      : resolveArtifactRef(deps.ledger.rows(), {
          app: winApp,
          what: instruction.windows.artifactWhat,
          os: 'windows',
          ...(snapOut.value.winRunId ? { runId: snapOut.value.winRunId } : {}),
          seq: snapOut.value.winRowSeq,
        });
    if (!resolved) {
      winLeg = {
        os: 'windows',
        host: target.host,
        app: winApp,
        status: 'failed',
        step: 'artifact-ref',
        reason: 'The screen ledger has no Windows artifact reference (E-ARTIFACT-REF)',
        restore,
      };
    } else if (!existsSync(resolved.where) || !statSync(resolved.where).isFile()) {
      winLeg = {
        os: 'windows',
        host: target.host,
        app: winApp,
        status: 'failed',
        step: 'artifact-handoff',
        reason: 'Windows result file is missing on macOS',
        restore,
      };
    } else {
      winLeg = {
        os: 'windows',
        host: target.host,
        app: winApp,
        status: 'done',
        step: 'windows-hand',
        reason: clean(snapOut.value.stepOutcome.reason || 'Artifact created and snapshot restored'),
        artifactRef: resolved,
        restore,
      };
    }
  }

  // If Windows leg did not succeed, skip Mac leg and return one card preserving Windows failure & restore state.
  if (winLeg.status !== 'done' || !winLeg.artifactRef) {
    const afterFocus = await deps.focus.current();
    const stoppedMac = stopRequested();
    const macLeg: CrossOsLegResult = {
      os: 'macos',
      host: macHost,
      app: macApp,
      status: stoppedMac ? 'stopped' : 'skipped',
      step: stoppedMac ? 'stop' : 'artifact-ref',
      reason: stoppedMac ? 'Mac hand stopped without reaching the Mac' : 'Mac step skipped because the Windows VM step did not finish',
    };
    const status: OutputCardStatus = winLeg.status === 'needs-human' || winLeg.status === 'unsure' ? 'needs-human' : 'failed';
    return buildCard({
      status,
      instruction,
      ref,
      legs: [winLeg, macLeg],
      stopReason: `${winLeg.step}: ${winLeg.reason}`,
      blocked: {
        what: `${winLeg.step} — ${winLeg.reason}`,
        humanAction: winLeg.step === 'snapshot-restore'
          ? 'Check the Parallels VM snapshot and restore it manually'
          : 'Review the blocked step in replay, check the VM, then retry',
      },
      focus: { before: beforeFocus, after: afterFocus, changed: beforeFocus !== afterFocus },
      ledger: deps.ledger,
      replayLink: deps.replayLink,
    });
  }

  // 3. Run Mac hand using the E-ARTIFACT-REF resolved from the screen ledger.
  // The stop can arrive in the hand-off gap. The Windows rollback has already completed,
  // but the Mac hand must not be admitted after the barrier.
  if (stopRequested()) {
    const afterFocus = await deps.focus.current();
    return buildCard({
      status: 'needs-human',
      instruction,
      ref,
      legs: [
        winLeg,
        { os: 'macos', host: macHost, app: macApp, status: 'stopped', step: 'stop', reason: 'Stopped before the Mac hand started' },
      ],
      artifactRef: winLeg.artifactRef,
      stopReason: 'Stopped between Windows rollback and the Mac hand',
      blocked: { what: 'Stopped between computer hands', humanAction: 'Review the Windows result before retrying the Mac hand' },
      focus: { before: beforeFocus, after: afterFocus, changed: beforeFocus !== afterFocus },
      ledger: deps.ledger,
      replayLink: deps.replayLink,
    });
  }
  const artifact = winLeg.artifactRef;
  let macOutcome: CrossOsHandStepOutcome = { ok: false, step: 'mac-hand', reason: 'The Mac hand did not finish' };
  let macLedgeredOk = false;
  let macLedgerReason: string | undefined;
  try {
    const macFrame = await instruction.mac.frame(artifact);
    const macLedgered = await runLedgeredAction(
      deps.ledger,
      { frame: macFrame, line: instruction.mac.task, reason: `${macApp}: ${instruction.mac.task} (from ${artifact.id})` },
      async (redacted, signal): Promise<LedgeredActResult> => {
        if (stopRequested() || signal.aborted) {
          macOutcome = { ok: false, step: 'stop', reason: 'Stopped before the Mac hand reached the PC' };
          return 'failed';
        }
        if (redacted.blocked) {
          macOutcome = { ok: false, step: 'mac-hand', reason: redacted.blockedReason ?? 'A blocked app is in the foreground' };
          return 'failed';
        }
        try {
          macOutcome = await deps.runMac({ artifact, frame: redacted, signal });
        } catch (err) {
          macOutcome = {
            ok: false,
            step: 'mac-hand',
            reason: err instanceof Error ? err.message : String(err),
          };
          return 'failed';
        }
        return macOutcome.ok ? 'done' : 'failed';
      },
    );
    const macLedgerRecorded = !macLedgered.acted || macLedgered.outcome.recorded;
    macLedgeredOk = macLedgered.acted && macLedgered.result === 'done' && macLedgerRecorded;
    if (!macLedgered.acted) macLedgerReason = macLedgered.reason;
    else if (!macLedgerRecorded) {
      macLedgerReason = 'Applied but not recorded';
      macOutcome = { ok: false, step: 'ledger-record', reason: 'Applied but not recorded' };
    }
  } catch (err) {
    macOutcome = {
      ok: false,
      step: 'mac-hand',
      reason: err instanceof Error ? err.message : String(err),
    };
  }

  const afterFocus = await deps.focus.current();
  const focusChanged = beforeFocus !== afterFocus;
  const macRanOn = clean(macOutcome.host ?? '') || macHost;

  let macLeg: CrossOsLegResult;
  if (focusChanged && macLedgerReason !== 'Applied but not recorded' && !deps.focusChangeAllowed?.(beforeFocus, afterFocus)) {
    macLeg = {
      os: 'macos',
      host: macRanOn,
      app: macApp,
      status: 'failed',
      step: 'focus',
      reason: 'Background execution changed the focused window',
    };
  } else if (!macLedgeredOk || !macOutcome.ok) {
    macLeg = {
      os: 'macos',
      host: macRanOn,
      app: macApp,
      status: macOutcome.needsHuman ? 'needs-human' : 'failed',
      step: macOutcome.step ?? 'mac-hand',
      reason: clean(macLedgerReason ?? macOutcome.reason),
    };
  } else {
    macLeg = {
      os: 'macos',
      host: macRanOn,
      app: macApp,
      status: 'done',
      step: 'mac-hand',
      reason: clean(macOutcome.reason || `Imported ${artifact.what}`),
      artifactRef: artifact,
    };
  }

  const cardStatus: OutputCardStatus = macLeg.status === 'done'
    ? 'done'
    : macLeg.status === 'needs-human' || macLeg.status === 'stopped' || macLeg.status === 'unsure'
      ? 'needs-human'
      : 'failed';

  return buildCard({
    status: cardStatus,
    instruction,
    ref,
    legs: [winLeg, macLeg],
    artifactRef: artifact,
    stopReason: macLeg.status === 'done' ? 'task completed' : `${macLeg.step}: ${macLeg.reason}`,
    ...(macLeg.status !== 'done' ? {
      blocked: {
        what: `${macLeg.step} — ${macLeg.reason}`,
        humanAction: macLedgerReason === 'Applied but not recorded'
          ? 'Review the applied action and its missing record; do not repeat this run.'
          : macLeg.step === 'focus'
            ? 'Return to the original window and report this run as a defect'
            : 'Review the Mac failure in replay, then retry',
      },
    } : {}),
    focus: { before: beforeFocus, after: afterFocus, changed: focusChanged },
    ledger: deps.ledger,
    replayLink: deps.replayLink,
  });
}

function paceHistoryPath(deps: CrossOsDeps): string | undefined {
  return deps.pace?.historyPath ?? (deps.stateRoot ? join(deps.stateRoot, 'computer-use', 'pace-history.json') : undefined);
}

/** One run and one card. The existing ledger stop is also the fan-out stop. */
export async function runCrossOsOneMac(instruction: CrossOsInstruction, ref: OutputRunRef, deps: CrossOsDeps): Promise<CrossOsOutputCard> {
  const guests = deps.additionalGuests ?? [];
  if (!guests.length) {
    const historyPath = paceHistoryPath(deps);
    if (!deps.pace && !historyPath) return runCrossOsPair(instruction, ref, deps);
    const monitor = new PaceMonitor({
      historyPath,
      silentAfterMs: deps.pace?.silentAfterMs ?? deps.guestAnswerMs ?? officeFanoutPolicy.perPcTimeoutMs,
      now: deps.now ? () => deps.now!().getTime() : undefined,
      probes: deps.pace?.probes,
    });
    const startedAt = deps.now ? deps.now().getTime() : Date.now();
    monitor.addSide({ id: 'windows', label: 'Windows', stepKind: `windows:${clean(instruction.windows.app)}`, startedAt });
    monitor.addSide({ id: 'mac', label: 'This Mac', stepKind: `mac:${clean(instruction.mac.app)}`, needs: 'windows', startedAt });
    let pairDone = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    const pollMs = deps.pace?.pollMs ?? officeFanoutPolicy.stopPollMs;
    const schedulePairPoll = () => {
      if (pairDone || !deps.pace?.onPaceCard) return;
      pollTimer = setTimeout(async () => {
        if (pairDone) return;
        const paceCard = monitor.evaluate();
        if (paceCard.needsAsk) {
          const choice = await deps.pace!.onPaceCard!(paceCard);
          if (!pairDone && choice) {
            const action = typeof choice === 'string' ? choice : choice.action;
            const sideId = typeof choice === 'string' ? paceCard.slowOrSilentIds[0] : (choice.sideId ?? paceCard.slowOrSilentIds[0]);
            if (sideId) {
              const res = monitor.chooseAction(sideId, action);
              if (res.stoppedIds.includes('windows') || res.stoppedIds.includes('mac')) deps.ledger.stop(action);
            }
          }
        }
        schedulePairPoll();
      }, pollMs);
    };
    if (deps.pace?.onPaceCard) schedulePairPoll();
    try {
      const card = await runCrossOsPair(instruction, ref, deps);
      if (card.legs[0].status === 'done') monitor.finishSide('windows', 'done');
      else if (!monitor.isStoppedOrLeftOut('windows')) monitor.finishSide('windows', 'failed', false);
      if (card.legs[1].status === 'done') monitor.finishSide('mac', 'done');
      else if (!monitor.isStoppedOrLeftOut('mac')) monitor.finishSide('mac', 'failed', false);
      const pace = deps.pace ? monitor.evaluate() : undefined;
      return pace ? { ...card, pace } : card;
    } finally {
      pairDone = true;
      if (pollTimer) clearTimeout(pollTimer);
    }
  }
  const rows: PlaceRow[] = guests.map(g => ({ place: 'guest', name: clean(g.label), did: clean(g.did), status: 'running', ...(g.source ? { source: clean(g.source) } : {}) }));
  const monitor = (deps.pace || deps.stateRoot) ? new PaceMonitor({
    historyPath: paceHistoryPath(deps),
    silentAfterMs: deps.pace?.silentAfterMs ?? deps.guestAnswerMs ?? officeFanoutPolicy.perPcTimeoutMs,
    now: deps.now ? () => deps.now!().getTime() : undefined,
    probes: deps.pace?.probes,
  }) : undefined;
  const guestIds = guests.map((_, i) => `guest-${i}`);
  if (monitor) {
    guests.forEach((g, i) => {
      const needsIdx = g.needs ? guests.findIndex((other, j) => guestIds[j] === g.needs || clean(other.label) === clean(g.needs!)) : -1;
      monitor.addSide({
        id: guestIds[i]!,
        label: clean(g.label),
        stepKind: g.stepKind ?? `guest:${clean(g.did)}`,
        ...(needsIdx >= 0 ? { needs: guestIds[needsIdx] } : {}),
      });
    });
  }
  const guestControllers = guests.map(() => new AbortController());
  const onLedgerAbort = () => { for (const c of guestControllers) c.abort(); };
  deps.ledger.signal.addEventListener('abort', onLedgerAbort, { once: true });
  if (deps.ledger.signal.aborted) onLedgerAbort();
  let sealed = false;
  let stopping: Promise<{ stopped: number; unsure: number }> | undefined;
  const stop = () => {
    stopping ??= stopAll(ref.run, guests.flatMap((g, i) => rows[i]!.status !== 'running' ? [] : [async () => {
      await g.stop();
      if (!sealed && rows[i]!.status === 'running') rows[i]!.status = 'stopped';
    }]));
  };
  const unsubscribe = deps.ledger.onStop(stop);
  if (deps.ledger.stopped) stop();
  let paceTimer: ReturnType<typeof setTimeout> | undefined;
  const pacePollMs = deps.pace?.pollMs ?? officeFanoutPolicy.stopPollMs;
  const schedulePacePoll = () => {
    if (sealed || !monitor || !deps.pace?.onPaceCard) return;
    paceTimer = setTimeout(async () => {
      if (sealed) return;
      const paceCard = monitor.evaluate();
      if (paceCard.needsAsk) {
        const choice = await deps.pace!.onPaceCard!(paceCard);
        if (!sealed && choice) {
          const action = typeof choice === 'string' ? choice : choice.action;
          const sideId = typeof choice === 'string' ? paceCard.slowOrSilentIds[0] : (choice.sideId ?? paceCard.slowOrSilentIds[0]);
          if (sideId) {
            const { stoppedIds, leftOutIds } = monitor.chooseAction(sideId, action);
            const targetIdx = guestIds.indexOf(sideId);
            const targetLabel = targetIdx >= 0 ? clean(guests[targetIdx]!.label) : sideId;
            for (const id of stoppedIds) {
              const idx = guestIds.indexOf(id);
              if (idx >= 0 && rows[idx]!.status === 'running') {
                guestControllers[idx]!.abort();
                void guests[idx]!.stop().catch(() => {});
                rows[idx]!.status = 'stopped';
                rows[idx]!.detail = action === 'go-on-without-it' ? 'skipped without waiting' : 'stopped by person';
              }
            }
            for (const id of leftOutIds) {
              const idx = guestIds.indexOf(id);
              if (idx >= 0 && rows[idx]!.status === 'running') {
                guestControllers[idx]!.abort();
                rows[idx]!.status = 'left-out';
                rows[idx]!.detail = `needs ${targetLabel}`;
              }
            }
          }
        }
      }
      schedulePacePoll();
    }, pacePollMs);
  };
  if (monitor && deps.pace?.onPaceCard) schedulePacePoll();
  const reads = guests.map((g, i) => {
    if (deps.ledger.stopped) return Promise.resolve();
    const id = guestIds[i]!;
    return Promise.resolve().then(() => g.read(guestControllers[i]!.signal, monitor ? {
      picture: (hash: string) => monitor.recordPicture(id, hash),
      response: () => monitor.recordResponse(id),
    } : undefined)).then(status => {
      if (!sealed && !deps.ledger.stopped && rows[i]!.status === 'running') {
        if (['done', 'failed', 'needs-human'].includes(status)) {
          rows[i]!.status = status;
          monitor?.finishSide(id, status === 'done' ? 'done' : 'failed', status === 'done');
        } else {
          rows[i]!.status = 'failed';
          rows[i]!.detail = 'response was not understood';
          monitor?.finishSide(id, 'failed', false);
        }
      }
    }, () => {
      if (!sealed && !deps.ledger.stopped && rows[i]!.status === 'running') {
        rows[i]!.status = 'failed';
        rows[i]!.detail = 'could not read response';
        monitor?.finishSide(id, 'failed', false);
      }
    });
  });
  try {
    const card = await runCrossOsPair(instruction, ref, deps);
    if (!deps.ledger.stopped) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // The first pair is done; the other PCs get this long to answer before their lines say «no answer».
      await Promise.race([Promise.all(reads), new Promise<void>(resolve => { timer = setTimeout(resolve, deps.guestAnswerMs ?? 30_000); })]);
      if (timer) clearTimeout(timer);
    }
    const stopped = stopping ? await stopping : undefined;
    sealed = true;
    for (const row of rows) if (row.status === 'running') row.status = 'no-answer';
    const mapped = cardMap(ref.run, rows);
    const status: OutputCardStatus = card.status === 'failed' || mapped.status === 'failed' ? 'failed'
      : card.status !== 'done' || mapped.status !== 'done' || deps.ledger.stopped ? 'needs-human' : 'done';
    const placeLines = [...(card.placeLines ?? []), ...mapped.lines];
    if (stopped) placeLines.push(`Stop: ${stopped.stopped} acknowledged, ${stopped.unsure} unsure`);
    const pace = monitor && deps.pace ? monitor.evaluate() : undefined;
    return { ...card, status, ...(card.status === 'done' && status !== 'done' ? { result: `${card.result} Another computer did not finish.` } : {}), buttons: outputCardButtons(ref.run, status), placeLines, ...(pace ? { pace } : {}),
      ...(status !== 'done' && !card.blocked ? { blocked: { what: 'A computer did not finish', humanAction: 'Review the computer lines before retrying' } } : {}) };
  } finally {
    sealed = true;
    if (paceTimer) clearTimeout(paceTimer);
    deps.ledger.signal.removeEventListener('abort', onLedgerAbort);
    unsubscribe();
  }
}

/** Render one cross-OS card for chat: preserves both OS leg results, artifact ref, and blocked step/reason. */
export function renderCrossOsCard(card: CrossOsOutputCard): string {
  const head = card.status === 'done' ? '✓ Done' : card.status === 'needs-human' ? '✋ Needs a person' : '✗ Failed';
  const rows = [`${head} · ${card.title}`, card.result];
  if (card.placeLines) rows.push(`Run: ${card.ref.run}`, ...card.placeLines);
  for (const guest of card.guests ?? []) {
    rows.push(`${clean(guest.name)} · ${guest.state} · ${guest.memoryMb === null ? 'memory unknown' : `${guest.memoryMb} MB`} · ${guest.can === 'ready' ? 'ready' : 'not yet'} — ${clean(guest.why)}`);
  }
  for (const leg of card.legs) {
    const tag = leg.os === 'windows' ? 'Windows VM' : 'Mac';
    const restoreText = leg.restore ? ` · rollback ${leg.restore.ok ? 'ok' : `failed(${leg.restore.state})`}` : '';
    rows.push(`[${tag}] ${leg.status} · ${leg.app} · ${leg.step} — ${leg.reason}${restoreText}`);
  }
  if (card.artifactRef) {
    rows.push(`Artifact (E-ARTIFACT-REF): ${card.artifactRef.what} · ${card.artifactRef.app} · ${card.artifactRef.where}`);
  }
  if (card.blocked) rows.push(`Blocked: ${card.blocked.what}`, `Next action: ${card.blocked.humanAction}`);
  rows.push(`Evidence: frames ${card.evidence.frameHashes.length} · ${card.evidence.mode}`, `${card.replay.label}: ${card.replay.href}`);
  return redactSecretText(rows.join('\n'));
}
