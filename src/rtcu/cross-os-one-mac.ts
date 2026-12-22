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

export type CrossOsLegStatus = OutputCardStatus | 'skipped';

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
  readonly legs: readonly [CrossOsLegResult, CrossOsLegResult];
  readonly artifactRef?: ScreenArtifactRef;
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
}

export interface CrossOsDeps {
  readonly ledger: ScreenLedger;
  readonly focus: FocusProbe;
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
  readonly runWindows: (ctx: {
    readonly target: PrlTarget;
    readonly frame: RedactedFrame;
    readonly signal: AbortSignal;
  }) => Promise<CrossOsHandStepOutcome>;
  readonly runMac: (ctx: {
    readonly artifact: ScreenArtifactRef;
    readonly frame: RedactedFrame;
    readonly signal: AbortSignal;
  }) => Promise<CrossOsHandStepOutcome>;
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
  const title = clean(input.instruction.say) || '(빈 지시)';
  const app = `${clean(input.instruction.windows.app)} → ${clean(input.instruction.mac.app)}`;
  const [winLeg, macLeg] = input.legs;
  const result = input.status === 'done'
    ? `${winLeg.app} 산출물을 화면 원장(E-ARTIFACT-REF)으로 ${macLeg.app} 에 전달했다`
    : `${input.status === 'needs-human' ? '사람 확인 필요' : '실패'} — ${input.blocked?.what ?? clean(input.stopReason)}`;
  return {
    kind: OUTPUT_CARD_KIND,
    ref: { ...input.ref },
    buttons: outputCardButtons(input.ref.run, input.status),
    irreversible: [],
    status: input.status,
    title,
    app,
    result,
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
export async function runCrossOsOneMac(
  instruction: CrossOsInstruction,
  ref: OutputRunRef,
  deps: CrossOsDeps,
): Promise<CrossOsOutputCard> {
  const { resolveArtifactRef, runLedgeredAction } = await desktopOnly(() => import('../../apps/desktop/src/computer-use-ledger.js'));
  deps.onProgress?.(THINKING_LINE);
  const beforeFocus = await deps.focus.current();
  const macHost = clean(deps.macHostName ?? 'local-mac');
  const winApp = clean(instruction.windows.app);
  const macApp = clean(instruction.mac.app);

  // 1. Select VM host strictly via world-ledger tag `experiment:allowed`.
  const selected = selectExperimentVmHost({
    stateRoot: deps.stateRoot,
    ledgerPath: deps.ledgerPath,
    selector: deps.vmSelector,
    now: deps.now?.(),
  });
  const vmMeta = selected ? deps.vmTargetFor(selected) : null;
  if (!selected || !vmMeta?.vm || !vmMeta.snapshot) {
    const why = !selected
      ? '원장 태그(experiment:allowed)를 가진 가용 Parallels VM 호스트를 찾지 못했다'
      : '선택된 VM 호스트의 Parallels VM·스냅샷 대상이 지정되지 않았다';
    const afterFocus = await deps.focus.current();
    const winLeg: CrossOsLegResult = {
      os: 'windows', host: selected?.host ?? '-', app: winApp, status: 'needs-human', step: 'vm-select', reason: why,
    };
    const macLeg: CrossOsLegResult = {
      os: 'macos', host: macHost, app: macApp, status: 'skipped', step: 'artifact-ref',
      reason: 'Windows VM 호스트 미선택으로 Mac 단계를 건너뛰었다',
    };
    return buildCard({
      status: 'needs-human',
      instruction,
      ref,
      legs: [winLeg, macLeg],
      stopReason: 'vm-select: ' + why,
      blocked: {
        what: `vm-select 단계 막힘 — ${why}`,
        humanAction: '원장에 experiment:allowed 호스트와 VM 스냅샷을 등록한 뒤 다시 시킨다',
      },
      focus: { before: beforeFocus, after: afterFocus, changed: beforeFocus !== afterFocus },
      ledger: deps.ledger,
      replayLink: deps.replayLink,
    });
  }

  const target: PrlTarget = { host: selected.host, vm: vmMeta.vm, snapshot: vmMeta.snapshot };

  // 2. Run Windows Parallels VM hand strictly inside `withSnapshot`.
  type WinInner = {
    readonly stepOutcome: CrossOsHandStepOutcome;
    readonly ledgeredOk: boolean;
    readonly ledgerReason?: string;
  };
  const snapOut = await withSnapshot<WinInner>(target, deps.prlRun, async () => {
    const frame = await instruction.windows.frame();
    let stepOutcome: CrossOsHandStepOutcome = { ok: false, step: 'windows-hand', reason: 'Windows 손 실행이 끝나지 않았다' };
    const ledgered = await runLedgeredAction(
      deps.ledger,
      { frame, line: instruction.windows.task, reason: `${winApp}: ${instruction.windows.task}` },
      async (redacted, signal): Promise<LedgeredActResult> => {
        if (redacted.blocked) {
          stepOutcome = { ok: false, step: 'windows-hand', reason: redacted.blockedReason ?? '차단된 앱이 앞에 있다' };
          return 'failed';
        }
        try {
          stepOutcome = await deps.runWindows({ target, frame: redacted, signal });
        } catch (err) {
          stepOutcome = {
            ok: false,
            step: 'windows-hand',
            reason: err instanceof Error ? err.message : String(err),
          };
          return 'failed';
        }
        if (!stepOutcome.ok) return 'failed';
        const artifact: ScreenArtifactRef = stepOutcome.artifact ?? {
          id: `${ref.run}-win-artifact`,
          what: instruction.windows.artifactWhat,
          app: winApp,
          where: `${target.vm}:${winApp}`,
          os: 'windows',
        };
        return { result: 'done', artifact };
      },
    );
    return {
      stepOutcome,
      ledgeredOk: ledgered.acted && ledgered.result === 'done',
      ...(!ledgered.acted ? { ledgerReason: ledgered.reason } : {}),
    };
  }, deps.prlUnstick);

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
      ? 'VM 스냅샷 전환에 실패해 게스트 실행을 열지 않았다'
      : snapOut.error === 'resume'
        ? 'VM resume 에 실패해 Windows 손에 닿지 못했다'
        : clean(snapOut.error ?? 'Windows hand failed');
    winLeg = { os: 'windows', host: target.host, app: winApp, status: 'failed', step, reason, restore };
  } else if (!restore.ok) {
    // Stop rule: a failed snapshot restore invalidates the run even if the guest work succeeded.
    winLeg = {
      os: 'windows',
      host: target.host,
      app: winApp,
      status: 'failed',
      step: 'snapshot-restore',
      reason: `VM 스냅샷 되돌림 실패(${restore.state})로 실기 결과를 무효 처리했다`,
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
    const resolved = resolveArtifactRef(deps.ledger.rows(), {
      app: winApp,
      what: instruction.windows.artifactWhat,
      os: 'windows',
    });
    if (!resolved) {
      winLeg = {
        os: 'windows',
        host: target.host,
        app: winApp,
        status: 'failed',
        step: 'artifact-ref',
        reason: '화면 원장(E-ARTIFACT-REF)에 Windows 산출물 참조가 기록되지 않았다',
        restore,
      };
    } else {
      winLeg = {
        os: 'windows',
        host: target.host,
        app: winApp,
        status: 'done',
        step: 'windows-hand',
        reason: clean(snapOut.value.stepOutcome.reason || '산출물 생성 및 스냅샷 되돌림 완료'),
        artifactRef: resolved,
        restore,
      };
    }
  }

  // If Windows leg did not succeed, skip Mac leg and return one card preserving Windows failure & restore state.
  if (winLeg.status !== 'done' || !winLeg.artifactRef) {
    const afterFocus = await deps.focus.current();
    const macLeg: CrossOsLegResult = {
      os: 'macos',
      host: macHost,
      app: macApp,
      status: 'skipped',
      step: 'artifact-ref',
      reason: '앞선 Windows VM 단계가 완료되지 않아 Mac 단계를 건너뛰었다',
    };
    const status: OutputCardStatus = winLeg.status === 'needs-human' ? 'needs-human' : 'failed';
    return buildCard({
      status,
      instruction,
      ref,
      legs: [winLeg, macLeg],
      stopReason: `${winLeg.step}: ${winLeg.reason}`,
      blocked: {
        what: `${winLeg.step} — ${winLeg.reason}`,
        humanAction: winLeg.step === 'snapshot-restore'
          ? 'Parallels VM 스냅샷 상태를 확인하고 수동 복구한다'
          : '«과정 보기» 로 막힌 단계를 보고 VM 상태를 점검한 뒤 다시 시킨다',
      },
      focus: { before: beforeFocus, after: afterFocus, changed: beforeFocus !== afterFocus },
      ledger: deps.ledger,
      replayLink: deps.replayLink,
    });
  }

  // 3. Run Mac hand using the E-ARTIFACT-REF resolved from the screen ledger.
  const artifact = winLeg.artifactRef;
  let macOutcome: CrossOsHandStepOutcome = { ok: false, step: 'mac-hand', reason: 'Mac 손 실행이 끝나지 않았다' };
  let macLedgeredOk = false;
  let macLedgerReason: string | undefined;
  try {
    const macFrame = await instruction.mac.frame(artifact);
    const macLedgered = await runLedgeredAction(
      deps.ledger,
      { frame: macFrame, line: instruction.mac.task, reason: `${macApp}: ${instruction.mac.task} (from ${artifact.id})` },
      async (redacted, signal): Promise<LedgeredActResult> => {
        if (redacted.blocked) {
          macOutcome = { ok: false, step: 'mac-hand', reason: redacted.blockedReason ?? '차단된 앱이 앞에 있다' };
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
    macLedgeredOk = macLedgered.acted && macLedgered.result === 'done';
    if (!macLedgered.acted) macLedgerReason = macLedgered.reason;
  } catch (err) {
    macOutcome = {
      ok: false,
      step: 'mac-hand',
      reason: err instanceof Error ? err.message : String(err),
    };
  }

  const afterFocus = await deps.focus.current();
  const focusChanged = beforeFocus !== afterFocus;

  let macLeg: CrossOsLegResult;
  if (focusChanged) {
    macLeg = {
      os: 'macos',
      host: macHost,
      app: macApp,
      status: 'failed',
      step: 'focus',
      reason: '백그라운드 실행이 사용자 창 포커스를 바꿨다',
    };
  } else if (!macLedgeredOk || !macOutcome.ok) {
    macLeg = {
      os: 'macos',
      host: macHost,
      app: macApp,
      status: macOutcome.needsHuman ? 'needs-human' : 'failed',
      step: macOutcome.step ?? 'mac-hand',
      reason: clean(macLedgerReason ?? macOutcome.reason),
    };
  } else {
    macLeg = {
      os: 'macos',
      host: macHost,
      app: macApp,
      status: 'done',
      step: 'mac-hand',
      reason: clean(macOutcome.reason || `${artifact.what} 붙이기 완료`),
      artifactRef: artifact,
    };
  }

  const cardStatus: OutputCardStatus = macLeg.status === 'done'
    ? 'done'
    : macLeg.status === 'needs-human'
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
        humanAction: macLeg.step === 'focus'
          ? '원래 창으로 돌아가고 이 런을 결함으로 보고한다'
          : '«과정 보기» 로 Mac 단계 실패를 확인하고 다시 시킨다',
      },
    } : {}),
    focus: { before: beforeFocus, after: afterFocus, changed: focusChanged },
    ledger: deps.ledger,
    replayLink: deps.replayLink,
  });
}

/** Render one cross-OS card for chat: preserves both OS leg results, artifact ref, and blocked step/reason. */
export function renderCrossOsCard(card: CrossOsOutputCard): string {
  const head = card.status === 'done' ? '✓ 완료' : card.status === 'needs-human' ? '✋ 사람 확인' : '✗ 실패';
  const rows = [`${head} · ${card.title}`, card.result];
  for (const leg of card.legs) {
    const tag = leg.os === 'windows' ? 'Windows VM' : 'Mac';
    const restoreText = leg.restore ? ` · 되돌림 ${leg.restore.ok ? 'ok' : `실패(${leg.restore.state})`}` : '';
    rows.push(`[${tag}] ${leg.status} · ${leg.app} · ${leg.step} — ${leg.reason}${restoreText}`);
  }
  if (card.artifactRef) {
    rows.push(`산출물(E-ARTIFACT-REF): ${card.artifactRef.what} · ${card.artifactRef.app} · ${card.artifactRef.where}`);
  }
  if (card.blocked) rows.push(`막힘: ${card.blocked.what}`, `할 일 하나: ${card.blocked.humanAction}`);
  rows.push(`증거: 프레임 ${card.evidence.frameHashes.length} · ${card.evidence.mode}`, `${card.replay.label}: ${card.replay.href}`);
  return redactSecretText(rows.join('\n'));
}
