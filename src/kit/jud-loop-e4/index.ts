/**
 * JUD-LOOP-E4 — judge capsule E4 execution loop (replaces JUD-B / JUD-C hand tabs with 0 hand tabs).
 *
 * For each yellow/E4-pending cell candidate with a declared done-when E4 command:
 *  1. Runs the command in an isolated test universe (0 hand tabs opened).
 *  2. Captures raw stdout/stderr + sha256 + exit code + headSha + buildSha into an atomic E4Receipt
 *     under `<stateRoot>/jud-loop-e4/receipts/` and appends to `ledger.jsonl`.
 *  3. On exit 0 (PASS): binds the receipt evidence line onto the cell for signing.
 *  4. On exit != 0 or runner error (FAIL): never signs (0 false signs) and sends 1 actionable card
 *     to the cell owner (deduplicated per cell × head × build).
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface JudLoopE4Policy {
  readonly schema: 1;
  readonly sceneMissing: { supplySeat: string; noMatch: RegExp; missingPath: RegExp };
  readonly execution: {
    readonly maxRunsPerTick: number;
    readonly retryCooldownMin: number;
    readonly requireIsolatedUniverse: boolean;
    readonly requireBuildSha: boolean;
    readonly handTabsAllowed: 0;
  };
  readonly receipt: {
    readonly requireCommandLine: boolean;
    readonly requireExitCode: boolean;
    readonly requireHeadSha: boolean;
    readonly attachToCellEvidence: boolean;
  };
  readonly failure: {
    readonly notifyCellOwnerCard: boolean;
    readonly dedupeOwnerCardPerBuild: boolean;
    readonly neverFalseSignOnFail: boolean;
  };
}

export interface E4CellCandidate {
  readonly cellId: string;
  readonly owner: string;
  readonly prNumber: number;
  readonly headSha: string;
  readonly command: string;
  readonly version: string;
}

export interface E4CommandExecInput {
  readonly cellId: string;
  readonly command: string;
  readonly headSha: string;
  readonly buildSha: string;
  readonly runId: string;
  readonly isolatedRoot: string;
}

export interface E4CommandExecOutput {
  readonly rc: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface E4Receipt {
  readonly schema: 'jud-e4-receipt/v1';
  readonly cellId: string;
  readonly version: string;
  readonly prNumber: number;
  readonly headSha: string;
  readonly buildSha: string;
  readonly runId: string;
  readonly command: string;
  readonly rc: number;
  readonly status: 'pass' | 'fail';
  readonly rawOutputPath: string;
  readonly rawSha256: string;
  readonly receiptPath: string;
  readonly at: string;
}

export interface OwnerFailureCard {
  readonly cellId: string;
  readonly to: string;
  readonly prNumber: number;
  readonly headSha: string;
  readonly buildSha: string;
  readonly runId: string;
  readonly command: string;
  readonly rc: number;
  readonly rawOutputPath: string;
  readonly receiptPath: string;
  readonly summary: string;
  readonly at: string;
}

export interface JudLoopE4State {
  readonly schema: 'jud-loop-e4-state/v1';
  readonly seq: number;
  readonly updatedAt: string;
  /** Key: `<cellId>@<head12>@<build12>` -> latest receipt summary. */
  readonly completed: Readonly<Record<string, { readonly status: 'pass' | 'fail'; readonly at: string; readonly runId: string; readonly receiptPath: string }>>;
  /** Keys for which an owner failure card was already sent. */
  readonly ownerCardsSent: readonly string[];
}

export interface JudLoopE4Deps {
  runCommand(input: E4CommandExecInput): Promise<E4CommandExecOutput> | E4CommandExecOutput;
  attachEvidence(cellId: string, line: string, receipt: E4Receipt): Promise<boolean> | boolean;
  sendOwnerCard(card: OwnerFailureCard): Promise<boolean> | boolean;
}

export interface JudLoopE4TickResult {
  readonly state: JudLoopE4State;
  readonly executed: number;
  readonly passed: number;
  readonly failed: number;
  readonly receipts: readonly E4Receipt[];
  readonly attachedEvidence: readonly { readonly cellId: string; readonly line: string }[];
  readonly ownerCards: readonly OwnerFailureCard[];
  readonly signingEligibleCells: readonly string[];
  readonly skipped: readonly { readonly cellId: string; readonly reason: string }[];
  readonly handTabsOpened: 0;
}

export const judLoopE4PolicyPath = (repoRoot = resolve(import.meta.dir, '../../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'jud-loop-e4.yaml');

function posInt(obj: Record<string, unknown>, key: string, path: string): number {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
    throw new Error(`jud-loop-e4 policy: invalid ${path}.${key}`);
  }
  return v;
}

function reqBool(obj: Record<string, unknown>, key: string, path: string): boolean {
  const v = obj[key];
  if (typeof v !== 'boolean') throw new Error(`jud-loop-e4 policy: invalid ${path}.${key}`);
  return v;
}

/** Strict parser for graphs/policies/jud-loop-e4.yaml (enforces hand_tabs_allowed === 0). */
export function parseJudLoopE4Policy(text: string): JudLoopE4Policy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('jud-loop-e4 policy: root must be a mapping');
  if (raw.schema !== 1) throw new Error('jud-loop-e4 policy: schema must be 1');
  const scene = raw.scene_missing as Record<string, unknown> | undefined;
  if (typeof scene?.supply_seat !== 'string' || !/^[A-Z][A-Z0-9-]*$/u.test(scene.supply_seat)
    || typeof scene.no_match !== 'string' || !scene.no_match.trim()
    || typeof scene.missing_path !== 'string' || !scene.missing_path.trim()) throw new Error('Invalid E4 scene supply policy');
  const ex = raw.execution as Record<string, unknown> | undefined;
  const rc = raw.receipt as Record<string, unknown> | undefined;
  const fl = raw.failure as Record<string, unknown> | undefined;
  if (!ex || typeof ex !== 'object') throw new Error('jud-loop-e4 policy: missing execution');
  if (!rc || typeof rc !== 'object') throw new Error('jud-loop-e4 policy: missing receipt');
  if (!fl || typeof fl !== 'object') throw new Error('jud-loop-e4 policy: missing failure');
  if (ex.hand_tabs_allowed !== 0) throw new Error('jud-loop-e4 policy: execution.hand_tabs_allowed must be 0');
  return {
    schema: 1,
    sceneMissing: { supplySeat: scene.supply_seat, noMatch: new RegExp(scene.no_match, 'iu'), missingPath: new RegExp(scene.missing_path, 'iu') },
    execution: {
      maxRunsPerTick: posInt(ex, 'max_runs_per_tick', 'execution'),
      retryCooldownMin: posInt(ex, 'retry_cooldown_min', 'execution'),
      requireIsolatedUniverse: reqBool(ex, 'require_isolated_universe', 'execution'),
      requireBuildSha: reqBool(ex, 'require_build_sha', 'execution'),
      handTabsAllowed: 0,
    },
    receipt: {
      requireCommandLine: reqBool(rc, 'require_command_line', 'receipt'),
      requireExitCode: reqBool(rc, 'require_exit_code', 'receipt'),
      requireHeadSha: reqBool(rc, 'require_head_sha', 'receipt'),
      attachToCellEvidence: reqBool(rc, 'attach_to_cell_evidence', 'receipt'),
    },
    failure: {
      notifyCellOwnerCard: reqBool(fl, 'notify_cell_owner_card', 'failure'),
      dedupeOwnerCardPerBuild: reqBool(fl, 'dedupe_owner_card_per_build', 'failure'),
      neverFalseSignOnFail: reqBool(fl, 'never_false_sign_on_fail', 'failure'),
    },
  };
}

export function loadJudLoopE4Policy(path = judLoopE4PolicyPath()): JudLoopE4Policy {
  return parseJudLoopE4Policy(readFileSync(path, 'utf8'));
}

export function emptyJudLoopE4State(now: Date): JudLoopE4State {
  return {
    schema: 'jud-loop-e4-state/v1',
    seq: 0,
    updatedAt: now.toISOString(),
    completed: {},
    ownerCardsSent: [],
  };
}

export function judLoopE4Paths(stateRoot: string): {
  readonly dir: string;
  readonly statePath: string;
  readonly receiptsDir: string;
  readonly runsDir: string;
  readonly ledgerPath: string;
} {
  const dir = join(stateRoot, 'jud-loop-e4');
  return {
    dir,
    statePath: join(dir, 'state.json'),
    receiptsDir: join(dir, 'receipts'),
    runsDir: join(dir, 'runs'),
    ledgerPath: join(dir, 'ledger.jsonl'),
  };
}

export function readJudLoopE4State(
  stateRoot: string,
): { readonly ok: true; readonly state: JudLoopE4State } | { readonly ok: false; readonly missing: boolean; readonly error: string } {
  const { statePath } = judLoopE4Paths(stateRoot);
  if (!existsSync(statePath)) return { ok: false, missing: true, error: `jud-loop-e4 state missing: ${statePath}` };
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<JudLoopE4State>;
    if (!parsed || parsed.schema !== 'jud-loop-e4-state/v1' || !parsed.completed || !Array.isArray(parsed.ownerCardsSent)) {
      return { ok: false, missing: false, error: 'jud-loop-e4 state invalid schema' };
    }
    return { ok: true, state: parsed as JudLoopE4State };
  } catch (error) {
    return { ok: false, missing: false, error: `jud-loop-e4 state corrupt: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function writeJudLoopE4State(
  stateRoot: string,
  state: JudLoopE4State,
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  const { dir, statePath } = judLoopE4Paths(stateRoot);
  try {
    mkdirSync(dir, { recursive: true });
    const tmp = `${statePath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    renameSync(tmp, statePath);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function e4RunKey(cellId: string, headSha: string, buildSha: string): string {
  return `${cellId}@${headSha.slice(0, 12)}@${buildSha.slice(0, 12)}`;
}

export function formatE4EvidenceLine(r: E4Receipt): string {
  return `[JUD-LOOP-E4] ${r.status.toUpperCase()} cell=${r.cellId} pr=#${r.prNumber} head=${r.headSha.slice(0, 12)} build=${r.buildSha.slice(0, 12)} runId=${r.runId} rc=${r.rc} cmd="${r.command}" receipt=${r.receiptPath} raw=${r.rawOutputPath} sha256=${r.rawSha256.slice(0, 16)}`;
}

/**
 * Execute one Judge E4 capsule tick across up to `maxRunsPerTick` candidates with 0 hand tabs.
 * Binds durable receipts on PASS and sends 1 deduplicated owner card on FAIL (never false-signs).
 */
export async function runJudLoopE4Tick(
  input: {
    readonly stateRoot: string;
    readonly state: JudLoopE4State;
    readonly candidates: readonly E4CellCandidate[];
    readonly buildSha: string | null;
    readonly policy: JudLoopE4Policy;
    readonly now: Date;
    readonly seedTag?: string;
  },
  deps: JudLoopE4Deps,
): Promise<JudLoopE4TickResult> {
  const { stateRoot, policy, now } = input;
  const iso = now.toISOString();
  const paths = judLoopE4Paths(stateRoot);
  const completed: Record<string, { readonly status: 'pass' | 'fail'; readonly at: string; readonly runId: string; readonly receiptPath: string }> = {
    ...input.state.completed,
  };
  const ownerCardsSent = new Set<string>(input.state.ownerCardsSent);
  const receipts: E4Receipt[] = [];
  const attachedEvidence: Array<{ cellId: string; line: string }> = [];
  const ownerCards: OwnerFailureCard[] = [];
  const signingEligibleCells: string[] = [];
  const skipped: Array<{ cellId: string; reason: string }> = [];

  if (policy.execution.requireBuildSha && (!input.buildSha || !input.buildSha.trim())) {
    for (const c of input.candidates) skipped.push({ cellId: c.cellId, reason: 'unknown-build-sha' });
    return {
      state: input.state,
      executed: 0,
      passed: 0,
      failed: 0,
      receipts,
      attachedEvidence,
      ownerCards,
      signingEligibleCells,
      skipped,
      handTabsOpened: 0,
    };
  }
  const buildSha = (input.buildSha ?? 'unknown').trim();
  mkdirSync(paths.receiptsDir, { recursive: true });
  mkdirSync(paths.runsDir, { recursive: true });

  const cooldownMs = policy.execution.retryCooldownMin * 60_000;
  let seq = input.state.seq;
  let executed = 0;
  let passed = 0;
  let failed = 0;

  for (const c of input.candidates) {
    if (executed >= policy.execution.maxRunsPerTick) {
      skipped.push({ cellId: c.cellId, reason: 'tick-cap-reached' });
      continue;
    }
    if (policy.receipt.requireCommandLine && !c.command.trim()) {
      skipped.push({ cellId: c.cellId, reason: 'missing-e4-command' });
      continue;
    }
    if (policy.receipt.requireHeadSha && !c.headSha.trim()) {
      skipped.push({ cellId: c.cellId, reason: 'missing-head-sha' });
      continue;
    }
    const key = e4RunKey(c.cellId, c.headSha, buildSha);
    const prev = completed[key];
    if (prev?.status === 'pass') {
      skipped.push({ cellId: c.cellId, reason: 'already-passed-on-build' });
      continue;
    }
    if (prev?.status === 'fail' && now.getTime() - Date.parse(prev.at) < cooldownMs) {
      skipped.push({ cellId: c.cellId, reason: 'retry-cooldown-active' });
      continue;
    }

    seq += 1;
    executed += 1;
    const runId = `e4-${c.cellId.toLowerCase().replace(/[^a-z0-9-]/gu, '-')}-${input.seedTag ?? 't'}-${seq}`;
    const isolatedRoot = join(paths.runsDir, runId);
    mkdirSync(isolatedRoot, { recursive: true });
    const rawOutputPath = join(isolatedRoot, 'output.raw');

    let execOut: E4CommandExecOutput;
    try {
      execOut = await deps.runCommand({
        cellId: c.cellId,
        command: c.command,
        headSha: c.headSha,
        buildSha,
        runId,
        isolatedRoot,
      });
    } catch (error) {
      execOut = {
        rc: 1,
        stdout: '',
        stderr: `e4 runner exception: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    const combinedRaw = `COMMAND: ${c.command}\nHEAD: ${c.headSha}\nBUILD: ${buildSha}\nEXIT: ${execOut.rc}\n--- STDOUT ---\n${execOut.stdout}\n--- STDERR ---\n${execOut.stderr}\n`;
    writeFileSync(rawOutputPath, combinedRaw, 'utf8');
    const rawSha256 = createHash('sha256').update(combinedRaw).digest('hex');

    const status: 'pass' | 'fail' = execOut.rc === 0 ? 'pass' : 'fail';
    const receiptPath = join(paths.receiptsDir, `${c.cellId}-${c.headSha.slice(0, 12)}-${runId}.json`);
    const receipt: E4Receipt = {
      schema: 'jud-e4-receipt/v1',
      cellId: c.cellId,
      version: c.version,
      prNumber: c.prNumber,
      headSha: c.headSha,
      buildSha,
      runId,
      command: c.command,
      rc: execOut.rc,
      status,
      rawOutputPath,
      rawSha256,
      receiptPath,
      at: iso,
    };
    const tmpReceipt = `${receiptPath}.${process.pid}.tmp`;
    writeFileSync(tmpReceipt, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
    renameSync(tmpReceipt, receiptPath);
    appendFileSync(paths.ledgerPath, `${JSON.stringify(receipt)}\n`, 'utf8');
    receipts.push(receipt);

    completed[key] = { status, at: iso, runId, receiptPath };

    if (status === 'pass') {
      passed += 1;
      const line = formatE4EvidenceLine(receipt);
      if (policy.receipt.attachToCellEvidence) {
        await deps.attachEvidence(c.cellId, line, receipt);
        attachedEvidence.push({ cellId: c.cellId, line });
      }
      signingEligibleCells.push(c.cellId);
    } else {
      failed += 1;
      // Fail-closed: never add to signingEligibleCells; send 1 owner failure card per cell x head x build
      if (policy.failure.notifyCellOwnerCard && (!policy.failure.dedupeOwnerCardPerBuild || !ownerCardsSent.has(key))) {
        const tail = (execOut.stderr || execOut.stdout).trim().slice(-200) || `exit ${execOut.rc}`;
        const card: OwnerFailureCard = {
          cellId: c.cellId,
          to: c.owner.trim() || 'OP',
          prNumber: c.prNumber,
          headSha: c.headSha,
          buildSha,
          runId,
          command: c.command,
          rc: execOut.rc,
          rawOutputPath,
          receiptPath,
          summary: `[JUD-LOOP-E4 FAIL] ${c.cellId} (#${c.prNumber}@${c.headSha.slice(0, 12)}) rc=${execOut.rc}: ${tail}`,
          at: iso,
        };
        await deps.sendOwnerCard(card);
        ownerCards.push(card);
        ownerCardsSent.add(key);
      }
    }
  }

  const nextState: JudLoopE4State = {
    schema: 'jud-loop-e4-state/v1',
    seq,
    updatedAt: iso,
    completed,
    ownerCardsSent: [...ownerCardsSent],
  };
  writeJudLoopE4State(stateRoot, nextState);

  return {
    state: nextState,
    executed,
    passed,
    failed,
    receipts,
    attachedEvidence,
    ownerCards,
    signingEligibleCells,
    skipped,
    handTabsOpened: 0,
  };
}
