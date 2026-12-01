// ELS-AGENT-WORK-KIND (0.4.8 P1 · TC):
// Fixed 8-item agent work kind vocabulary (`build`, `test`, `review`, `land`, `release`, `docs`, `research`, `coordinate`),
// strictly derived from structured signals ONLY (claimed cell/mission kind + federation seat role; zero regex or
// command-string guessing), and unified `agents` row formatter (`status + workKind + name + currentCell`).

export const AGENT_WORK_KINDS = [
  'build',
  'test',
  'review',
  'land',
  'release',
  'docs',
  'research',
  'coordinate',
] as const;

export type AgentWorkKind = (typeof AGENT_WORK_KINDS)[number];
const WORK_KIND_SET: ReadonlySet<string> = new Set(AGENT_WORK_KINDS);

export interface WorkKindMeta {
  readonly kind: AgentWorkKind;
  readonly icon: string;
  readonly label: string;
}

export const WORK_KIND_META: Readonly<Record<AgentWorkKind, WorkKindMeta>> = {
  build: { kind: 'build', icon: '💻', label: 'build' },
  test: { kind: 'test', icon: '🧪', label: 'test' },
  review: { kind: 'review', icon: '🔍', label: 'review' },
  land: { kind: 'land', icon: '🛬', label: 'land' },
  release: { kind: 'release', icon: '🚀', label: 'release' },
  docs: { kind: 'docs', icon: '📝', label: 'docs' },
  research: { kind: 'research', icon: '🔬', label: 'research' },
  coordinate: { kind: 'coordinate', icon: '🧭', label: 'coordinate' },
};

/** Strictly structured input signals (zero shell command strings, zero regex parsing). */
export interface StructuredWorkSignal {
  /** Explicit structured work kind if emitted directly by the agent/mission. */
  readonly workKind?: string | null;
  /** Structured kind of the currently claimed checklist cell or mission (`features.sqlite` / mission ledger). */
  readonly claimKind?: string | null;
  /** Structured role declared for this seat in `federation.yaml` / org map. */
  readonly seatRole?: string | null;
}

const CLAIM_KIND_TABLE: Readonly<Record<string, AgentWorkKind>> = {
  build: 'build',
  feature: 'build',
  feat: 'build',
  fix: 'build',
  implement: 'build',
  code: 'build',
  refactor: 'build',
  test: 'test',
  qa: 'test',
  sim: 'test',
  verify: 'test',
  pregate: 'test',
  review: 'review',
  audit: 'review',
  judge: 'review',
  land: 'land',
  merge: 'land',
  train: 'land',
  release: 'release',
  ship: 'release',
  deploy: 'release',
  docs: 'docs',
  doc: 'docs',
  manual: 'docs',
  research: 'research',
  investigate: 'research',
  discover: 'research',
  analysis: 'research',
  coordinate: 'coordinate',
  dispatch: 'coordinate',
  triage: 'coordinate',
  supervise: 'coordinate',
};

const SEAT_ROLE_TABLE: Readonly<Record<string, AgentWorkKind>> = {
  coordinator: 'coordinate',
  'sub-coordinator': 'coordinate',
  dispatcher: 'coordinate',
  supervisor: 'coordinate',
  advisor: 'coordinate',
  op: 'coordinate',
  dsp: 'coordinate',
  reviewer: 'review',
  judge: 'review',
  auditor: 'review',
  'train-manager': 'land',
  lander: 'land',
  releaser: 'release',
  'release-manager': 'release',
  tester: 'test',
  qa: 'test',
  researcher: 'research',
  docs: 'docs',
  writer: 'docs',
  hand: 'build',
  worker: 'build',
  builder: 'build',
};

function norm(v: string | null | undefined): string {
  return typeof v === 'string' ? v.trim().toLowerCase() : '';
}

export function isAgentWorkKind(v: string): v is AgentWorkKind {
  return WORK_KIND_SET.has(v);
}

/** Classify agent work kind using ONLY structured claim/mission kind and federation seat role.
 *  Returns `null` when no structured signal matches (never guesses from command strings). */
export function classifyAgentWorkKind(signal: StructuredWorkSignal): AgentWorkKind | null {
  const direct = norm(signal.workKind);
  if (direct && isAgentWorkKind(direct)) return direct;

  const claim = norm(signal.claimKind);
  if (claim && Object.hasOwn(CLAIM_KIND_TABLE, claim)) {
    return CLAIM_KIND_TABLE[claim]!;
  }

  const role = norm(signal.seatRole);
  if (role && Object.hasOwn(SEAT_ROLE_TABLE, role)) {
    return SEAT_ROLE_TABLE[role]!;
  }

  return null;
}

export interface AgentWorkRowInput {
  readonly statusIcon: string;
  readonly workKind: AgentWorkKind | null;
  readonly name: string;
  readonly currentCell?: string | null;
}

/** Format one `agents` sidebar row: `status + workKind + name + currentCell`. */
export function formatAgentWorkRow(input: AgentWorkRowInput): string {
  const parts: string[] = [input.statusIcon];
  if (input.workKind) {
    parts.push(WORK_KIND_META[input.workKind].icon);
  }
  parts.push(input.name.trim());
  const cell = input.currentCell?.trim();
  if (cell) {
    parts.push(`· ${cell}`);
  }
  return parts.join(' ');
}
