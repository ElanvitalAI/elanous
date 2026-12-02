// kit/cell-data-pointer — CELL-DATA-POINTER (0.4.5 P1):
// Root fix for «자료 접근» hand-raises (122/630): attach canonical paths and read/measure commands
// directly to cells/goals, show them FIRST in `eln work next` and TA/seat-assign cards, warn before
// claiming cells without a pointer, and track open-cell pointer coverage.

export interface CellDataPointer {
  /** Canonical repo / ledger / doc paths the hand should read first. */
  readonly paths?: readonly string[];
  /** Exact read / measure / test commands to inspect live or synthetic state. */
  readonly commands?: readonly string[];
  /** Optional concise note on how to read the source of truth. */
  readonly note?: string;
}

export interface CellPointerLike {
  readonly id: string;
  readonly title?: string;
  readonly body?: string;
  readonly refs?: readonly string[];
  readonly doneCriterion?: string;
  readonly doneProof?: { readonly universe: string; readonly command: string };
  readonly dataPointer?: CellDataPointer;
  readonly status?: string;
}

export interface ResolvedCellDataPointer {
  readonly cellId: string;
  readonly present: boolean;
  readonly source: 'explicit' | 'inferred' | 'none';
  readonly paths: readonly string[];
  readonly commands: readonly string[];
  readonly note: string | null;
  readonly warning: string | null;
}

export interface PointerCoverageReport {
  readonly total: number;
  readonly covered: number;
  readonly explicit: number;
  readonly inferred: number;
  readonly missing: readonly string[];
  readonly coverageRatio: number;
}

export interface DataPointerSimResult {
  readonly startedWithPointer: number;
  readonly startedWithoutPointer: number;
  readonly dataAccessHandRaisesWithPointer: number;
  readonly dataAccessHandRaisesWithoutPointer: number;
  readonly preClaimWarnings: readonly string[];
}

const controlCharsRe = /[\r\n\x00-\x1f\x7f]/u;
const repoPathRe = /(?:^|[\s(`'"·])((?:src|apps|scripts|graphs|docs|plugins|test|templates|\.rules)\/[A-Za-z0-9._/@#-]+)/gu;
const commandRe = /(?:완료 경계 증거 명령:\s*([^\n·]+)|`((?:eln|elanous|bun|git|rg)\s+[^`]+)`)/gu;

function cleanList(items: readonly string[] | undefined): string[] {
  if (!items) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** Validates an optional `dataPointer` field fail-closed before writing it into the checklist ledger. */
export function validateCellDataPointer(pointer: unknown): void {
  if (pointer === undefined || pointer === null) return;
  if (typeof pointer !== 'object' || Array.isArray(pointer)) {
    throw new Error('dataPointer must be an object with paths and/or commands');
  }
  const obj = pointer as Record<string, unknown>;
  const paths = obj.paths;
  const commands = obj.commands;
  const note = obj.note;
  if (paths !== undefined) {
    if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string' || !p.trim() || controlCharsRe.test(p))) {
      throw new Error('dataPointer.paths must be a list of non-empty single-line strings');
    }
  }
  if (commands !== undefined) {
    if (!Array.isArray(commands) || commands.some((c) => typeof c !== 'string' || !c.trim() || controlCharsRe.test(c))) {
      throw new Error('dataPointer.commands must be a list of non-empty single-line strings');
    }
  }
  if (note !== undefined && (typeof note !== 'string' || !note.trim() || controlCharsRe.test(note))) {
    throw new Error('dataPointer.note must be a non-empty single-line string');
  }
  const pathCount = Array.isArray(paths) ? paths.length : 0;
  const cmdCount = Array.isArray(commands) ? commands.length : 0;
  if (pathCount === 0 && cmdCount === 0) {
    throw new Error('dataPointer must declare at least one path or command');
  }
}

/** Normalizes a validated `CellDataPointer` for ledger storage. */
export function normalizeCellDataPointer(pointer: CellDataPointer): CellDataPointer {
  validateCellDataPointer(pointer);
  const paths = cleanList(pointer.paths);
  const commands = cleanList(pointer.commands);
  const note = pointer.note?.trim();
  return {
    ...(paths.length ? { paths } : {}),
    ...(commands.length ? { commands } : {}),
    ...(note ? { note } : {}),
  };
}

/** Resolves a cell's data pointer: explicit `dataPointer` field first, then deterministic extraction from refs/doneProof/text. */
export function extractDataPointer(cell: CellPointerLike): ResolvedCellDataPointer {
  if (cell.dataPointer) {
    const paths = cleanList(cell.dataPointer.paths);
    const commands = cleanList(cell.dataPointer.commands);
    if (paths.length > 0 || commands.length > 0) {
      return {
        cellId: cell.id,
        present: true,
        source: 'explicit',
        paths,
        commands,
        note: cell.dataPointer.note?.trim() || null,
        warning: null,
      };
    }
  }

  const inferredPaths = new Set<string>();
  const inferredCommands = new Set<string>();
  for (const ref of cell.refs ?? []) {
    const trimmed = ref.trim();
    if (trimmed) inferredPaths.add(trimmed);
  }
  if (cell.doneProof?.command?.trim()) {
    inferredCommands.add(cell.doneProof.command.trim());
  }
  const haystack = [cell.title ?? '', cell.body ?? '', cell.doneCriterion ?? ''].join('\n');
  for (const match of haystack.matchAll(repoPathRe)) {
    const candidate = match[1]?.replace(/[),.:;]+$/u, '');
    if (candidate) inferredPaths.add(candidate);
  }
  for (const match of haystack.matchAll(commandRe)) {
    const candidate = (match[1] ?? match[2] ?? '').trim();
    if (candidate) inferredCommands.add(candidate);
  }

  const paths = [...inferredPaths];
  const commands = [...inferredCommands];
  if (paths.length > 0 || commands.length > 0) {
    return {
      cellId: cell.id,
      present: true,
      source: 'inferred',
      paths,
      commands,
      note: null,
      warning: null,
    };
  }

  return {
    cellId: cell.id,
    present: false,
    source: 'none',
    paths: [],
    commands: [],
    note: null,
    warning: `자료 포인터 없음(${cell.id}): 정본 경로(paths)·재는 명령(commands) 미선언 — claim 전 칸에 자료 포인터를 채워라`,
  };
}

/** One-line presentation shown first in `eln work next` and TA/seat-assign cards (or pre-claim warning when missing). */
export function formatDataPointerLine(resolved: ResolvedCellDataPointer): string {
  if (!resolved.present) {
    return `⚠ ${resolved.warning}`;
  }
  const parts: string[] = [];
  if (resolved.paths.length) parts.push(`경로 ${resolved.paths.slice(0, 4).join(', ')}`);
  if (resolved.commands.length) parts.push(`명령 ${resolved.commands.slice(0, 2).join(' | ')}`);
  if (resolved.note) parts.push(resolved.note);
  return `📎 자료 포인터(${resolved.source}): ${parts.join(' · ')}`;
}

/** Computes pointer coverage across open (non-green/non-done) checklist cells. */
export function pointerCoverageReport(items: readonly CellPointerLike[]): PointerCoverageReport {
  const open = items.filter((item) => item.status !== 'green' && item.status !== 'done');
  let explicit = 0;
  let inferred = 0;
  const missing: string[] = [];
  for (const item of open) {
    const resolved = extractDataPointer(item);
    if (resolved.source === 'explicit') explicit += 1;
    else if (resolved.source === 'inferred') inferred += 1;
    else missing.push(item.id);
  }
  const covered = explicit + inferred;
  const coverageRatio = open.length === 0 ? 1 : Math.round((covered / open.length) * 1000) / 1000;
  return { total: open.length, covered, explicit, inferred, missing, coverageRatio };
}

/**
 * Deterministic simulation for CELL-DATA-POINTER done-when:
 * - A hand starting a cell that carries a resolved data pointer (paths/commands) raises 0 «자료 접근» ✋.
 * - A cell missing a data pointer emits a pre-claim warning before the hand starts.
 */
export function simulateDataAccessHandRaises(cells: readonly CellPointerLike[]): DataPointerSimResult {
  let startedWithPointer = 0;
  let startedWithoutPointer = 0;
  let dataAccessHandRaisesWithPointer = 0;
  let dataAccessHandRaisesWithoutPointer = 0;
  const preClaimWarnings: string[] = [];

  for (const cell of cells) {
    const resolved = extractDataPointer(cell);
    if (resolved.present) {
      startedWithPointer += 1;
      // Canonical path/command pointer is shown up-front in work-next & TA card -> zero «자료 접근» hand-raises.
    } else {
      startedWithoutPointer += 1;
      if (resolved.warning) preClaimWarnings.push(resolved.warning);
      dataAccessHandRaisesWithoutPointer += 1;
    }
  }

  return {
    startedWithPointer,
    startedWithoutPointer,
    dataAccessHandRaisesWithPointer,
    dataAccessHandRaisesWithoutPointer,
    preClaimWarnings,
  };
}
