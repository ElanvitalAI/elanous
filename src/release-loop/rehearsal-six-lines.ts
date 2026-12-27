// DESKTOP-SIX-LINES-REAL-APP (0.4.26 roster · CEO 2026-12-24): the rehearsal table has six
// measured lines for each system — Mac and Windows real apps, one line per lifecycle stage
// (build · sign · install · launch · update · uninstall). A missing line stops the release
// from being called ready (releaseReadiness 'six-lines-blocked'), and a system without a
// machine is shown as «못 잼» — visible, never a zero, never hidden (ELAN-ORGANS: 못 잰 숫자).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const SIX_LINES = ['build', 'sign', 'install', 'launch', 'update', 'uninstall'] as const;
export type SixLine = (typeof SIX_LINES)[number];
export const SIX_LINE_SYSTEMS = ['mac', 'windows'] as const;
export type SixLineSystem = (typeof SIX_LINE_SYSTEMS)[number];

/** The first release whose readiness verdict requires the six-lines table. */
export const SIX_LINES_FIRST_VERSION = '0.4.26';

const STABLE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

export type SixLineCell =
  | { line: SixLine; measured: true; at: string; evidence: string }
  | { line: SixLine; measured: false; cause: 'no-machine' | 'unmeasured' | 'invalid-receipt' };

export interface SixLinesRow {
  system: SixLineSystem;
  /** A system is a machine system once any one of its six lines has a valid measured receipt. */
  machine: boolean;
  lines: readonly SixLineCell[];
}

export interface SixLinesTable {
  version: string;
  rows: readonly SixLinesRow[];
  /** `system/line` for every line that is not measured — each one blocks ready. */
  missing: string[];
}

export interface SixLineReceiptInput {
  version: string;
  system: SixLineSystem;
  line: SixLine;
  at: string;
  evidence: string;
}

export type SixLinesReadiness =
  | { ready: true; table: SixLinesTable }
  | { ready: false; missing: string[]; table: SixLinesTable };

/** The six-lines directory lives beside the rehearsal receipt: `<release version dir>/rehearsal/six-lines`. */
export function sixLinesDirFor(releaseVersionDir: string): string {
  return join(releaseVersionDir, 'rehearsal', 'six-lines');
}

export function sixLineReceiptPath(sixLinesDir: string, system: SixLineSystem, line: SixLine): string {
  return join(sixLinesDir, `${system}-${line}.json`);
}

/** Write one measured line (atomic rename, mode 0600). Strict: a measured line must carry when and evidence. */
export function writeSixLineReceipt(sixLinesDir: string, receipt: SixLineReceiptInput): string {
  if (!STABLE_VERSION.test(receipt.version)) throw new Error(`six-line receipt version must be x.y.z: ${receipt.version}`);
  if (!SIX_LINE_SYSTEMS.includes(receipt.system)) throw new Error(`six-line receipt system must be mac or windows: ${String(receipt.system)}`);
  if (!SIX_LINES.includes(receipt.line)) throw new Error(`six-line receipt line must be one of ${SIX_LINES.join(',')}: ${String(receipt.line)}`);
  if (!Number.isFinite(Date.parse(receipt.at))) throw new Error(`six-line receipt at must be a parseable date: ${receipt.at}`);
  if (!receipt.evidence?.trim()) throw new Error(`six-line receipt needs non-empty evidence: ${receipt.system}/${receipt.line}`);
  const path = sixLineReceiptPath(sixLinesDir, receipt.system, receipt.line);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ schemaVersion: 1, ...receipt })}\n`, { mode: 0o600 });
  renameSync(temporary, path);
  return path;
}

function readLineReceipt(sixLinesDir: string, version: string, system: SixLineSystem, line: SixLine): SixLineCell {
  const path = sixLineReceiptPath(sixLinesDir, system, line);
  if (!existsSync(path)) return { line, measured: false, cause: 'unmeasured' };
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<SixLineReceiptInput> & { schemaVersion?: unknown };
    if (value?.schemaVersion === 1 && value.version === version && value.system === system && value.line === line
      && typeof value.at === 'string' && Number.isFinite(Date.parse(value.at))
      && typeof value.evidence === 'string' && value.evidence.trim()) {
      return { line, measured: true, at: value.at, evidence: value.evidence };
    }
  } catch { /* unreadable receipt — invalid, not measured */ }
  return { line, measured: false, cause: 'invalid-receipt' };
}

/** Read the rehearsal table. An absent directory is the honest empty table: every line «못 잼», ready blocked. */
export function readSixLinesTable(sixLinesDir: string, version: string): SixLinesTable {
  const rows = SIX_LINE_SYSTEMS.map(system => {
    const lines = SIX_LINES.map(line => readLineReceipt(sixLinesDir, version, system, line));
    const machine = lines.some(cell => cell.measured);
    // DESKTOP-SIX-LINES-REAL-APP: a system without a machine (no valid receipt at all) shows every
    // line as «못 잼» with the no-machine cause — the row stays visible instead of collapsing to zero.
    const rendered = machine
      ? lines
      : lines.map(cell => cell.measured || cell.cause === 'invalid-receipt' ? cell : { ...cell, cause: 'no-machine' as const });
    return { system, machine, lines: rendered };
  });
  const missing = rows.flatMap(row => row.lines.filter(cell => !cell.measured).map(cell => `${row.system}/${cell.line}`));
  return { version, rows, missing };
}

/** The rehearsal table as text lines: `system | build | sign | install | launch | update | uninstall`. */
export function renderSixLinesTable(table: SixLinesTable): string[] {
  const header = `system | ${SIX_LINES.join(' | ')}`;
  const rows = table.rows.map(row =>
    `${row.system} | ${row.lines.map(cell => cell.measured ? 'measured' : `못 잼 (${cell.cause})`).join(' | ')}`);
  return [header, ...rows];
}

/** Ready only when every system has all six lines measured — a machine-less system blocks the same way. */
export function sixLinesReadiness(sixLinesDir: string, version: string): SixLinesReadiness {
  const table = readSixLinesTable(sixLinesDir, version);
  return table.missing.length
    ? { ready: false, missing: table.missing, table }
    : { ready: true, table };
}

/** Stable x.y.z order comparison (releaseReadiness already guarantees the shape). */
export function versionAtLeast(version: string, floor: string): boolean {
  const parse = (value: string) => value.split('.').map(part => Number(part));
  const left = parse(version);
  const right = parse(floor);
  for (let index = 0; index < 3; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

/**
 * The lines the release rehearsal graph itself can measure on its real hosts
 * (step ids from graphs/policies/release-desktop-steps.yaml and MAC_SIGN_CHECK_STEP).
 * Every other line — install · launch · update · uninstall on the real apps — needs a
 * real-machine receipt and stays «못 잼» (blocking) until one lands.
 */
export const GRAPH_SIX_LINE_STEPS: ReadonlyArray<{ system: SixLineSystem; line: SixLine; step: string }> = [
  { system: 'mac', line: 'build', step: 'desktop-build' },
  { system: 'mac', line: 'sign', step: 'mac-sign-check' },
  { system: 'windows', line: 'build', step: 'desktop-build' },
  { system: 'windows', line: 'sign', step: 'desktop-win-sign' },
];

export interface SixLineStepSource { status?: string; exit?: number | null }

/** Rehearsal-graph line receipts: only steps that ran to done with exit 0 count as measured. */
export function graphSixLineReceipts(
  steps: Readonly<Record<string, SixLineStepSource | undefined>>,
  version: string,
  at: string,
): SixLineReceiptInput[] {
  return GRAPH_SIX_LINE_STEPS.flatMap(({ system, line, step }) => {
    const state = steps[step];
    if (state?.status !== 'done' || state.exit !== 0) return [];
    return [{ version, system, line, at, evidence: `rehearsal-graph:${step}` }];
  });
}
