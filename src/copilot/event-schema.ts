// COPILOT-GOAL-CONDUCTOR — the copilot event stream schema v1, with no I/O (내부 문서 `COPILOT-GOAL-CONDUCTOR` §3).
// Split out of events.ts so a browser bundle (the desktop copilot view · DESKTOP-COPILOT-VIEW) reads the SAME types and the SAME
// validator as the conductor and the TUI — events.ts re-exports all of it and keeps the ledger (node:fs) side.
// No imports: this file must load in the PWA bundle.

export const COPILOT_EVENT_VERSION = 1 as const;

export type CopilotBodyId = 'elanous' | 'codex' | 'claude' | 'agy';
export const COPILOT_BODIES: readonly CopilotBodyId[] = ['elanous', 'codex', 'claude', 'agy'];
/** How the conductor reaches a body: native Elanous events · an external CLI's structured adapter · PTY screen (fallback only). */
export type CopilotVia = 'native' | 'structured' | 'pty';

/** One done-when check. Verified against the folder, never against what a model said. */
export type CopilotCheck =
  | { readonly id: string; readonly kind: 'file'; readonly path: string; readonly contains?: string; readonly minBytes?: number; readonly part?: string }
  | { readonly id: string; readonly kind: 'command'; readonly argv: readonly string[]; readonly expectExit?: number; readonly part?: string }
  | { readonly id: string; readonly kind: 'judge'; readonly question: string; readonly paths: readonly string[]; readonly part?: string };

export interface CopilotPart {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly brief: string;
  readonly dependsOn: readonly string[];
  /** Check ids this part is answerable for (verify red on one → this part is retried). */
  readonly checks: readonly string[];
}

export interface CopilotArtifact {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  /** A copy the view can open safely (null = too big or binary-unknown). Absolute path. */
  readonly preview: string | null;
  readonly mime: string;
}

export interface CopilotCheckResult { readonly check: string; readonly ok: boolean; readonly detail: string }

/** Every part returns this — the same shape whatever body ran it. Built by the conductor from the folder and the body's events. */
export interface CopilotReceipt {
  readonly part: string;
  readonly body: CopilotBodyId;
  readonly via: CopilotVia;
  readonly attempt: number;
  /** The body ended without an error (its own claim — verify decides done). */
  readonly ended: 'ok' | 'error' | 'timeout' | 'asks';
  readonly artifacts: readonly CopilotArtifact[];
  /** Files created / changed / removed in the folder during this part (the diff — git or not). */
  readonly diff: { readonly added: readonly string[]; readonly changed: readonly string[]; readonly removed: readonly string[] };
  /** Check ids the conductor ran for this part right after it ended. */
  readonly checks: readonly CopilotCheckResult[];
  readonly turns: number;
  readonly summary: string;
  /** The body asked something instead of finishing (goes to the one decision card, never dripped). */
  readonly asks: readonly string[];
}

export type CopilotEventBody =
  | { readonly type: 'goal'; readonly goal: string; readonly workdir: string; readonly git: boolean; readonly mode: string; readonly bodies?: readonly CopilotBodyId[]; readonly project?: string }
  | { readonly type: 'clarified'; readonly doneWhen: readonly CopilotCheck[]; readonly deliverable: string; readonly constraints: readonly string[] }
  | { readonly type: 'needs-you'; readonly card: string | null; readonly questions: readonly string[]; readonly choices?: readonly (readonly string[])[]; readonly why: string }
  | { readonly type: 'answered'; readonly card: string | null; readonly answers: Readonly<Record<string, string>> }
  | { readonly type: 'plan'; readonly round: number; readonly parts: readonly CopilotPart[] }
  | { readonly type: 'part-assigned'; readonly part: string; readonly body: CopilotBodyId; readonly via: CopilotVia; readonly attempt: number; readonly reason: string; readonly supplyPct: number | null }
  | { readonly type: 'pane-message'; readonly part: string; readonly body: CopilotBodyId; readonly direction: 'to' | 'from'; readonly kind: 'brief' | 'handoff' | 'steer' | 'progress' | 'tool' | 'reply'; readonly text: string }
  | { readonly type: 'artifact-landed'; readonly part: string; readonly body: CopilotBodyId; readonly artifact: CopilotArtifact }
  | { readonly type: 'receipt'; readonly receipt: CopilotReceipt }
  | { readonly type: 'verify'; readonly round: number; readonly pass: boolean; readonly results: readonly CopilotCheckResult[] }
  | { readonly type: 'autopsy'; readonly round: number; readonly parts: readonly string[]; readonly route: string; readonly cls: string; readonly next: 'retry' | 'reassign' | 'card' }
  | { readonly type: 'done'; readonly verdict: 'done' | 'needs-you' | 'failed'; readonly rounds: number; readonly turns: number; readonly humanAsks: number; readonly artifacts: readonly string[]; readonly reason: string };

export type CopilotEventType = CopilotEventBody['type'];
export const COPILOT_EVENT_TYPES: readonly CopilotEventType[] = ['goal', 'clarified', 'needs-you', 'answered', 'plan', 'part-assigned', 'pane-message', 'artifact-landed', 'receipt', 'verify', 'autopsy', 'done'];

export type CopilotEvent = CopilotEventBody & { readonly v: typeof COPILOT_EVENT_VERSION; readonly seq: number; readonly at: string; readonly run: string };

/** Schema check for one event (the desktop / TUI contract test and the scenes use it). Returns the problems, [] = valid. */
export function copilotEventProblems(e: unknown): string[] {
  if (!e || typeof e !== 'object') return ['not an object'];
  const o = e as Record<string, unknown>;
  const p: string[] = [];
  if (o.v !== COPILOT_EVENT_VERSION) p.push('v');
  if (typeof o.seq !== 'number' || o.seq < 1) p.push('seq');
  if (typeof o.at !== 'string' || Number.isNaN(Date.parse(o.at))) p.push('at');
  if (typeof o.run !== 'string' || !o.run) p.push('run');
  if (typeof o.type !== 'string' || !(COPILOT_EVENT_TYPES as readonly string[]).includes(o.type)) p.push('type');
  const need = (keys: string[]): void => { for (const k of keys) if (!(k in o)) p.push(`${String(o.type)}.${k}`); };
  switch (o.type) {
    case 'goal': need(['goal', 'workdir', 'git', 'mode']); break;
    case 'clarified': need(['doneWhen', 'deliverable', 'constraints']); break;
    case 'needs-you': need(['card', 'questions', 'why']); break;
    case 'answered': need(['card', 'answers']); break;
    case 'plan': need(['round', 'parts']); break;
    case 'part-assigned': need(['part', 'body', 'via', 'attempt', 'reason', 'supplyPct']); break;
    case 'pane-message': need(['part', 'body', 'direction', 'kind', 'text']); break;
    case 'artifact-landed': need(['part', 'body', 'artifact']); break;
    case 'receipt': need(['receipt']); break;
    case 'verify': need(['round', 'pass', 'results']); break;
    case 'autopsy': need(['round', 'parts', 'route', 'cls', 'next']); break;
    case 'done': need(['verdict', 'rounds', 'turns', 'humanAsks', 'artifacts', 'reason']); break;
    default: break;
  }
  return p;
}
