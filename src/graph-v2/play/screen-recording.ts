// RTCU-WEAVE-PLAY-NODE · 내부 문서 `REALTIME-COMPUTER-USE` §3e — the «화면 행동» node inside a weave ▶ Play.
//
// S: a weave node `requires: computer-use.run@1` (RTCU-CAPABILITY-ADAPTER) was answered in a sim Play by the generic echo
//    stub — Play said «done» without any plan.
// C: Play is sim only (0원 · no input device); the adapter already speaks the upstream dry-run protocol through a host
//    boundary (bind · MCP transport), so a recorded brain can stand behind it with no network and no OS client.
// Q: what does ▶ show for a screen-action node, and what when nothing was recorded?
// A: `screenActionProvider(recordings)` runs the real adapter provider against the recording for the node's `target_app`
//    (recorded brain · tokens 0) and turns its evidence into Play outputs — command lines (terminal) ⊕ the observed frame
//    (design thumbnail), titled «계획 미리보기» (never proof). No recording → «녹화 없음» (needs-human, the pending badge).
//    A recording that is not dry-run or carries injected input is refused before it is replayed.
//
// 세 얼굴: 관측 = outputs ⊕ `inputs` (every `freefall_act` call reaching the boundary — must stay 0) / 판단 근거 = only the
//          recording of the node's live `target_app` and the adapter's own verdict / 수복과 인계 = pending → needs-human
//          (a person records or edits target_app); refused → `rejected` with the reason as a JSON output.
import { createHash } from 'node:crypto';
import { createComputerUseProvider, type ComputerUseHost, type ComputerUseTransport } from '../../graph-runner/capability-providers/computer-use.js';
import type { InProcessHandlerContext, InProcessHandlerResult } from '../../graph-runner/in-process-registry.js';
import type { PlayOutput } from '../../nexus/api/weave-play-wire.js';

/** The capability contract a screen-action node requires (RTCU-CAPABILITY-ADAPTER). */
export const SCREEN_ACTION_CONTRACT = 'computer-use.run@1';
export const PLAN_PREVIEW_LABEL = '계획 미리보기';
/** The upstream revision and brain the adapter pins (computer-use.ts) — a recording replays exactly that protocol. */
const PINNED = { revision: '3353e6265c6103ae8f437257df86f4077e17bda8', brain: 'freefall/0.2' } as const;

/** A recorded dry-run of the upstream brain for one target app. */
export interface ScreenRecording {
  readonly id: string;
  readonly targetApp: string;
  readonly mode: string;
  readonly lines: readonly string[];
  /** Observed frames as base64 JPEG (what `freefall_observe` answered). */
  readonly frames: readonly string[];
  /** Input events the recorded run sent to the OS — must be 0. */
  readonly inputsInjected: number;
}

export function recordingProblem(rec: ScreenRecording): string | null {
  if (rec.mode !== 'dry-run') return `녹화 모드 ${rec.mode} — dry-run 만 재생`;
  if (rec.inputsInjected !== 0) return `녹화에 입력 주입 ${rec.inputsInjected}건 — 재생 거절`;
  if (!rec.lines.length || !rec.frames.length) return '명령 줄 또는 프레임이 없음';
  return null;
}

/** The recorded brain behind the adapter's host boundary. `acts` counts `freefall_act` calls (input injection). */
export function recordedBrainHost(rec: ScreenRecording) {
  const seen = { acts: 0, frames: [] as string[], runModes: [] as string[] };
  let frame = 0;
  const session = {
    revision: PINNED.revision, protocolVersion: 1,
    created: { type: 'session.created', id: `${rec.id}-hello`, session: rec.id, ts: 0, data: { session: rec.id, brain: PINNED.brain } },
    targetApp: rec.targetApp, confirmations: true, capture: 'app',
    async commands() {
      return [{ type: 'computer.commands', id: rec.id, session: rec.id, ts: 1,
        data: { cmds: rec.lines.map((line, i) => ({ cmd_id: `${rec.id}-${i + 1}`, line, mode: rec.mode })) } }];
    },
    // The supervisor's single execution boundary (#47644). A recorded dry-run applies nothing: the admitted line is
    // acknowledged as planned — no input reaches any screen.
    async execute(cmd: Record<string, unknown>, _signal: AbortSignal): Promise<unknown> {
      return { cmd_id: cmd.cmd_id, ok: true, observed: { via: 'dry-run', planned: [cmd.line] } };
    },
    async close() {},
  };
  const transport = (): ComputerUseTransport => ({
    async start() {},
    async listTools() {
      return ['freefall_set_mode', 'freefall_observe', 'freefall_run_task', 'freefall_task_status', 'freefall_stop', 'freefall_act'].map(name => ({ name }));
    },
    async callTool(name, args) {
      if ((name as string) === 'freefall_act') seen.acts++;
      switch (name) {
        case 'freefall_set_mode': return { structuredContent: { mode: 'dry-run' } };
        case 'freefall_observe': {
          const data = rec.frames[Math.min(frame++, rec.frames.length - 1)]!;
          seen.frames.push(data);
          return { content: [{ type: 'text', text: JSON.stringify({ mode: 'dry-run', seq: frame }) }, { type: 'image', mimeType: 'image/jpeg', data }] };
        }
        case 'freefall_run_task': seen.runModes.push(String(args.mode)); return { structuredContent: { task_id: 1, state: 'active' } };
        case 'freefall_task_status': return { structuredContent: { task_id: 1, state: 'done' } };
        case 'freefall_stop': return { structuredContent: { stopped: true } };
        default: return { isError: true, content: [] };
      }
    },
    async dispose() {},
  });
  // The recorded brain never reaches a gateway: the key only satisfies the adapter's «local guardian gateway» check.
  const host: ComputerUseHost = {
    gateway: { key: `recorded-${rec.id}`, baseUrl: 'http://localhost/recorded', model: `recorded:${rec.id}` },
    policy: { timeoutMs: 5000, pollMs: 1 },
    async bind() { return session; },
    transport,
  };
  return { host, seen };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export interface ScreenActionProvider {
  invoke(c: InProcessHandlerContext): Promise<{ result: InProcessHandlerResult; outputs: PlayOutput[]; answer: 'replay' | 'stub' }>;
  /** Every `freefall_act` call that reached a recorded brain in this Play. */
  readonly inputs: () => number;
}

/** The sim Play's answer for `computer-use.run@1` nodes (no stub in the set). */
export function screenActionProvider(recordings: readonly ScreenRecording[], stateRoot?: string): ScreenActionProvider {
  let inputs = 0;
  return {
    inputs: () => inputs,
    async invoke(c) {
      const request = isObj(c.nodeInput) ? c.nodeInput : isObj(c.input) ? c.input : {};
      const targetApp = typeof request.target_app === 'string' ? request.target_app.trim() : '';
      const card = (badge: string, reason: string): PlayOutput => ({ kind: 'json', node: c.nodeId, contract: SCREEN_ACTION_CONTRACT,
        title: `${c.nodeId} · ${PLAN_PREVIEW_LABEL} · ${badge}`, body: JSON.stringify({ badge, targetApp, reason }) });
      const rec = targetApp ? recordings.find(r => r.targetApp === targetApp) : undefined;
      if (!rec) {
        const reason = targetApp ? `${targetApp} 녹화 없음` : '대상 앱 없음';
        return { answer: 'stub', outputs: [card('pending', reason)],
          result: { ok: true, outcome: 'needs-human', result: { outcome: 'needs-human', badge: 'pending', reason }, costUsd: 0 } };
      }
      const problem = recordingProblem(rec);
      if (problem) return { answer: 'stub', outputs: [card('refused', problem)],
        result: { ok: true, outcome: 'rejected', result: { outcome: 'rejected', badge: 'refused', reason: problem }, costUsd: 0 } };
      const brain = recordedBrainHost(rec);
      const ran = await createComputerUseProvider({ ...brain.host, supervisor: { stateRoot } })(c);
      inputs += brain.seen.acts;
      const evidence = isObj(ran.evidence) ? ran.evidence : {};
      const lines = Array.isArray(evidence.lines) ? evidence.lines.filter((l): l is string => typeof l === 'string') : [];
      const hashes = Array.isArray(evidence.frameHashes) ? evidence.frameHashes.filter((h): h is string => typeof h === 'string') : [];
      const outputs: PlayOutput[] = ran.outcome !== 'done' ? [card(String(ran.outcome), String(evidence.stopReason ?? ''))] : [
        { kind: 'terminal', node: c.nodeId, contract: SCREEN_ACTION_CONTRACT, title: `${c.nodeId} · ${PLAN_PREVIEW_LABEL} · 명령 줄 · ${targetApp}`, body: lines.join('\n') },
        ...brain.seen.frames.map((data, i): PlayOutput => {
          const sha = createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex');
          return { kind: 'design', node: c.nodeId, contract: SCREEN_ACTION_CONTRACT,
            title: `${c.nodeId} · ${PLAN_PREVIEW_LABEL} · 프레임 ${i + 1} · ${(hashes[i] === sha ? sha : 'hash?').slice(0, 12)}`,
            body: `data:image/jpeg;base64,${data}` };
        }),
      ];
      return { answer: 'replay', outputs, result: { ...ran, costUsd: 0 } as InProcessHandlerResult };
    },
  };
}

/** The first picture of a recorded run, for a Play in which no step showed the screen. Nothing runs for it. */
export function screenPreviewOutput(node: string, rec?: ScreenRecording): PlayOutput[] {
  return rec && !recordingProblem(rec) ? [{ kind: 'design', node, contract: SCREEN_ACTION_CONTRACT,
    title: `${node} · ${PLAN_PREVIEW_LABEL}`, body: `data:image/jpeg;base64,${rec.frames[0]}` }] : [];
}

/** Read a stored recordings sidecar (`<store>/play/<graph>.screen.json` — a JSON list). Throws on a malformed row. */
export function parseScreenRecordings(text: string): ScreenRecording[] {
  const raw: unknown = JSON.parse(text);
  if (!Array.isArray(raw)) throw new Error('screen recordings: expected a JSON list');
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(s => typeof s === 'string');
  return raw.map((row, i) => {
    if (!isObj(row) || typeof row.id !== 'string' || typeof row.targetApp !== 'string' || typeof row.mode !== 'string'
      || !strings(row.lines) || !strings(row.frames) || typeof row.inputsInjected !== 'number')
      throw new Error(`screen recordings[${i}]: id · targetApp · mode · lines[] · frames[] · inputsInjected required`);
    return { id: row.id, targetApp: row.targetApp, mode: row.mode, lines: row.lines, frames: row.frames, inputsInjected: row.inputsInjected };
  });
}
