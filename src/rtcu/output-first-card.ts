// RTCU-OUTPUT-FIRST-CARD (0.4.19 · SKYDIVE-RESPONSE §0a ① · REALTIME-COMPUTER-USE §f).
//
// One spoken instruction → a background computer-use run that never touches the user's focused window → one
// result card. The chat shows a single «생각 중» line while the run goes; tool calls and intermediate output never
// reach the chat. A failure or a needs-human stop is also exactly one card: what was blocked and the one thing a
// person does next. No silent failure: a throw, an unknown outcome or a focus change all end in a card.
//
// This module does not execute anything itself. It consumes the landed computer-use capability provider
// (src/graph-runner/capability-providers/computer-use.ts · #46951) from outside. Real screen operation stays closed
// until RTCU-NATIVE-SCREEN-LEDGER: the request carries no `mode`, so the provider runs its dry-run path.
//
// Three faces —
//   observe:  the provider outcome, its evidence (frame hashes, stop reason, step count) and the focused window
//             before and after the run.
//   judge:    the outcome decides the card status; a focus change overrides «done» (the background promise broke).
//   repair:   failed / needs-human cards carry the blocked step and one human action — the hand-off.
import { redactSecretText } from '../debug/secret-redaction.js';
import { createComputerUseProvider, type ComputerUseHost } from '../graph-runner/capability-providers/computer-use.js';
import type { GraphCapabilityProvider } from '../graph-runner/capabilities.js';

export const OUTPUT_CARD_KIND = 'rtcu.output-card@1';
/** The only progress line the chat ever shows for a run (사용자 브레인 보호 · 대표 12-09). */
export const THINKING_LINE = '생각 중…';
export const REPLAY_LABEL = '과정 보기';

export type OutputCardStatus = 'done' | 'failed' | 'needs-human';

/** What the chat layer hands over after addressee/app resolution. */
export interface SpokenInstruction {
  readonly say: string;
  readonly app: string;
  readonly irreversible?: readonly string[];
}

/** Where this run sits in the run ledger. Supplied by the host, never parsed from the utterance. */
export interface OutputRunRef {
  readonly graph: string;
  readonly run: string;
  readonly node: string;
}

/** Reads the user's focused window. The run must leave it unchanged. */
export interface FocusProbe {
  current(): string | Promise<string>;
}

export interface OutputFirstDeps {
  /** The computer-use provider. Default = the landed adapter bound to `host`. */
  readonly provider?: GraphCapabilityProvider;
  readonly host?: ComputerUseHost;
  readonly focus: FocusProbe;
  /** Receives progress. Only THINKING_LINE is ever sent — never a tool line. */
  readonly onProgress?: (line: string) => void;
  /** «과정 보기» link for the run's recording. */
  readonly replayLink?: (ref: OutputRunRef, frames: readonly string[]) => string;
  readonly signal?: AbortSignal;
}

export interface OutputCard {
  readonly kind: typeof OUTPUT_CARD_KIND;
  readonly status: OutputCardStatus;
  readonly title: string;
  readonly app: string;
  /** One line. For a failed / needs-human card, the outcome in words. */
  readonly result: string;
  readonly evidence: {
    readonly mode: string;
    readonly steps: number;
    readonly frameHashes: readonly string[];
    readonly stopReason: string;
    readonly startedAt: string | null;
    readonly endedAt: string | null;
  };
  readonly replay: { readonly label: typeof REPLAY_LABEL; readonly href: string };
  /** Present exactly when status is not «done». */
  readonly blocked?: { readonly what: string; readonly humanAction: string };
  readonly focus: { readonly before: string; readonly after: string; readonly changed: boolean };
}

interface HumanStep { readonly what: string; readonly humanAction: string }

// Stop reasons the adapter emits → the one human action. Unknown reasons fall back to RETRY_STEP.
const HUMAN_STEP_FOR_STOP: Readonly<Record<string, HumanStep>> = {
  'guardian gateway key required': {
    what: '화면 손이 쓸 수호자 게이트웨이 키가 없다',
    humanAction: '수호자 게이트웨이 키를 eln secret 에 등록한다',
  },
  'local guardian gateway required': {
    what: '화면 손이 로컬 수호자 게이트웨이에 닿지 않는다',
    humanAction: '수호자 게이트웨이를 이 기기에서 켠다',
  },
  'execution modes open after RTCU-NATIVE-SCREEN-LEDGER': {
    what: '실제 화면 조작은 화면 원장이 열린 뒤에만 된다',
    humanAction: '미리보기 결과를 확인하고 화면 원장 칸 착지를 기다린다',
  },
  'goal, target app or irreversible list invalid': {
    what: '무엇을 어느 앱에서 할지 알아듣지 못했다',
    humanAction: '할 일과 앱 이름을 한 마디로 다시 말한다',
  },
  'Freefall unavailable': {
    what: '화면 손 실행기가 응답하지 않는다',
    humanAction: '화면 손 실행기를 설치하거나 다시 켠다',
  },
  'cancelled or timed out': {
    what: '시간 안에 끝나지 않아 멈췄다',
    humanAction: '«과정 보기» 로 멈춘 단계를 보고 다시 시킨다',
  },
};
const RETRY_STEP: HumanStep = { what: '화면 손이 끝까지 가지 못했다', humanAction: '«과정 보기» 로 막힌 단계를 보고 다시 시킨다' };
const FOCUS_STEP: HumanStep = {
  what: '백그라운드 실행이 사용자 창 포커스를 바꿨다',
  humanAction: '원래 창으로 돌아가고 이 런을 결함으로 보고한다',
};

function clean(text: string): string {
  return redactSecretText(text).replace(/\s+/g, ' ').trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export function defaultReplayLink(ref: OutputRunRef, frames: readonly string[]): string {
  const query = new URLSearchParams({ graph: ref.graph, run: ref.run, node: ref.node, frames: String(frames.length) });
  return `elanous://rtcu-replay?${query.toString()}`;
}

function statusOf(outcome: unknown): OutputCardStatus {
  if (outcome === 'done') return 'done';
  if (outcome === 'needs-human') return 'needs-human';
  return 'failed';
}

/**
 * Run one spoken instruction in the background and return exactly one card. Never throws for a run failure.
 */
export async function runOutputFirstCard(
  instruction: SpokenInstruction, ref: OutputRunRef, deps: OutputFirstDeps,
): Promise<OutputCard> {
  const provider = deps.provider ?? createComputerUseProvider(deps.host);
  const before = await deps.focus.current();
  deps.onProgress?.(THINKING_LINE);
  let outcome: unknown = 'failed';
  let evidence: Record<string, unknown> = {};
  let thrown = false;
  try {
    const reply = await provider({
      graphId: ref.graph, runId: ref.run, nodeId: ref.node, outputs: {},
      input: { goal: instruction.say, target_app: instruction.app, irreversible: [...(instruction.irreversible ?? [])] },
      signal: deps.signal,
    } as Parameters<GraphCapabilityProvider>[0]);
    outcome = reply.outcome;
    evidence = asRecord(reply.evidence) ?? asRecord(asRecord(reply.result)) ?? {};
  } catch {
    thrown = true;
  }
  const after = await deps.focus.current();
  const focusChanged = before !== after;
  const frames = strings(evidence.frameHashes);
  const steps = strings(evidence.lines).filter(line => !line.startsWith('cleanup:')).length;
  const stopReason = thrown ? 'Freefall unavailable' : clean(typeof evidence.stopReason === 'string' ? evidence.stopReason : 'no stop reason');
  let status = thrown ? 'failed' as OutputCardStatus : statusOf(outcome);
  let step: HumanStep | undefined;
  if (focusChanged) {
    status = 'failed';
    step = FOCUS_STEP;
  } else if (status !== 'done') {
    step = HUMAN_STEP_FOR_STOP[stopReason] ?? RETRY_STEP;
  }
  const app = clean(instruction.app);
  const title = clean(instruction.say) || '(빈 지시)';
  const result = status === 'done'
    ? `${app} 에서 ${steps}단계 계획을 끝냈다(미리보기 · 화면 조작 0)`
    : `${status === 'needs-human' ? '사람 확인 필요' : '실패'} — ${step!.what}`;
  return {
    kind: OUTPUT_CARD_KIND,
    status,
    title,
    app,
    result,
    evidence: {
      mode: typeof evidence.mode === 'string' ? evidence.mode : 'dry-run',
      steps,
      frameHashes: frames,
      stopReason,
      startedAt: typeof evidence.startedAt === 'string' ? evidence.startedAt : null,
      endedAt: typeof evidence.endedAt === 'string' ? evidence.endedAt : null,
    },
    replay: { label: REPLAY_LABEL, href: (deps.replayLink ?? defaultReplayLink)(ref, frames) },
    ...(step ? { blocked: { what: step.what, humanAction: step.humanAction } } : {}),
    focus: { before, after, changed: focusChanged },
  };
}

/** The chat text for a card. Tool lines and intermediate output are never part of it. */
export function renderOutputCard(card: OutputCard): string {
  const head = card.status === 'done' ? '✓ 완료' : card.status === 'needs-human' ? '✋ 사람 확인' : '✗ 실패';
  const rows = [`${head} · ${card.title}`, card.result];
  if (card.blocked) rows.push(`막힘: ${card.blocked.what}`, `할 일 하나: ${card.blocked.humanAction}`);
  rows.push(`증거: 프레임 ${card.evidence.frameHashes.length} · ${card.evidence.mode}`, `${card.replay.label}: ${card.replay.href}`);
  return rows.join('\n');
}
