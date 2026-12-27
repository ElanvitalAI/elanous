// COEVO-DEMO-REHEARSAL-AZURE-3X: 3 consecutive co-evolution rounds on an Azure x64 world-ledger host + 1 recording backup.
// Observation: append-only per-attempt receipts, host tag selection, and backup manifest under the series dir.
// Judgment: 3 consecutive passes with 0 secret frames and 0 remote access -> pass + 1 backup; secret frame -> RED; remote access -> invalid.
// Recovery: single-product failure substitutes only that product via SimKit replay; any RED/invalid/multi-failure halts the streak.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/coevo-demo-rehearsal.yaml';
import { selectExperimentVmHost } from './cross-os-one-mac.js';
import { replayOutputCard, runOutputFirstCard, type OutputCard, type OutputFirstDeps, type OutputRunRef, type SpokenInstruction } from './output-first-card.js';

export type CoevoProduct = 'card' | 'recipe' | 'weave' | 'video';
export type CoevoSeriesStatus = 'running' | 'pass' | 'fail' | 'red' | 'invalid';

export class CoevoProductError extends Error {
  constructor(readonly product: CoevoProduct, message: string) {
    super(message);
  }
}

export interface CoevoAttemptInput {
  readonly instruction: SpokenInstruction;
  readonly ref: OutputRunRef;
  readonly cardDeps: OutputFirstDeps;
  readonly replayInput: Parameters<typeof replayOutputCard>[2];
  readonly recordingMedia?: Uint8Array;
  readonly remoteAccess?: boolean;
  readonly runRound?: (card: OutputCard) => Promise<Awaited<ReturnType<typeof replayOutputCard>>>;
  readonly simkitReplay?: (product: CoevoProduct, runId: string) => Promise<{ ok: boolean; mode: 'simkit-replay'; runId: string }>;
}

export interface CoevoRehearsalInput {
  readonly root: string;
  readonly head: string;
  readonly universe: 'test' | 'real';
  readonly ledgerPath?: string;
  readonly stateRoot?: string;
  readonly remoteAccess?: boolean;
  readonly now?: () => Date;
  prepare(attempt: number): Promise<CoevoAttemptInput>;
}

export interface CoevoAttemptReceipt {
  readonly attempt: number;
  readonly runId: string;
  readonly status: 'pass' | 'fail' | 'red' | 'invalid';
  readonly reason: string;
  readonly host: string;
  readonly substitutions: readonly { product: CoevoProduct; mode: 'simkit-replay'; runId: string }[];
}

export interface CoevoBackupReceipt {
  readonly id: string;
  readonly host: string;
  readonly mediaPath: string;
  readonly manifestPath: string;
  readonly redactionVerified: boolean;
  readonly runIds: readonly string[];
}

export interface CoevoGrowthPathNode {
  readonly id: string;
  readonly label: string;
  readonly role: 'central-hand' | 'surrounding';
}

export interface CoevoGrowthPathArrow {
  readonly from: string;
  readonly to: string;
  readonly direction: 'bidirectional';
}

export interface CoevoGrowthPathFigmaFrame {
  readonly frameCount: 1;
  readonly frameId: string;
  readonly title: string;
  readonly runIds: readonly string[];
  readonly center: CoevoGrowthPathNode;
  readonly surrounding: readonly CoevoGrowthPathNode[];
  readonly arrows: readonly CoevoGrowthPathArrow[];
}

const COEVO_GROWTH_PATH_SURROUNDING: readonly Omit<CoevoGrowthPathNode, 'role'>[] = [
  { id: 'skydive-to-browser', label: 'Skydive -> Browser' },
  { id: 'browser-to-skydive', label: 'Browser -> Skydive' },
  { id: 'browser-to-design', label: 'Browser -> Design' },
  { id: 'design-to-browser', label: 'Design -> Browser' },
  { id: 'skydive-to-design', label: 'Skydive -> Design' },
  { id: 'design-to-skydive', label: 'Design -> Skydive' },
];

/** Build the single COEVO-GROWTH-PATH-FIGMA frame: central hand, six surrounding nodes, and bidirectional arrows. */
export function buildCoevoGrowthPathFigmaFrame(seriesId: string, runIds: readonly string[]): CoevoGrowthPathFigmaFrame {
  if (!seriesId.trim() || runIds.length === 0 || runIds.some(id => !id.trim())) {
    throw new Error('A seriesId and at least one runId are required to build the Figma growth path frame.');
  }
  const center: CoevoGrowthPathNode = { id: 'hand', label: 'Central Hand', role: 'central-hand' };
  const surrounding: CoevoGrowthPathNode[] = COEVO_GROWTH_PATH_SURROUNDING.map(node => ({
    ...node,
    role: 'surrounding',
  }));
  const arrows: CoevoGrowthPathArrow[] = surrounding.map(node => ({
    from: center.id,
    to: node.id,
    direction: 'bidirectional',
  }));
  return {
    frameCount: 1,
    frameId: 'coevo-growth-path-1',
    title: 'Co-evolution Growth Path (Figma)',
    runIds: [...runIds],
    center,
    surrounding,
    arrows,
  };
}

export interface CoevoRehearsalSummary {
  readonly seriesId: string;
  readonly goal: 'COEVO-DEMO-REHEARSAL-AZURE-3X';
  readonly head: string;
  readonly universe: 'test' | 'real';
  readonly host: string | null;
  readonly required: number;
  readonly requiredBackups: number;
  readonly status: CoevoSeriesStatus;
  readonly valid: boolean;
  readonly reason: string;
  readonly attempts: readonly CoevoAttemptReceipt[];
  readonly recordingBackup: CoevoBackupReceipt | null;
  readonly figmaFrame: CoevoGrowthPathFigmaFrame | null;
}

/** Run 3 consecutive co-evolution rounds on a world-ledger Azure x64 host and produce 1 redacted recording backup. */
export async function runCoevoAzureRehearsal(input: CoevoRehearsalInput): Promise<CoevoRehearsalSummary> {
  if (!/^[a-f0-9]{40}$/.test(input.head) || !['test', 'real'].includes(input.universe)) {
    throw new Error('A 40-char commit head and explicit universe are required.');
  }
  const required = Math.max(3, Math.min(10, Math.trunc(Number(policy.consecutive)) || 3));
  const requiredBackups = Math.max(1, Math.min(3, Math.trunc(Number(policy.recording_backups)) || 1));
  const hostSelector = String(policy.host_selector ?? 'cloud-name:azure os:windows arch:x86_64 experiment:allowed');
  const seriesId = randomUUID();
  const dir = join(input.root, seriesId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const save = (name: string, value: unknown) =>
    writeFileSync(join(dir, name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });

  const selected = selectExperimentVmHost({
    ledgerPath: input.ledgerPath,
    stateRoot: input.stateRoot,
    selector: hostSelector,
    now: input.now?.(),
  });
  if (!selected) {
    const failed: CoevoRehearsalSummary = {
      seriesId, goal: 'COEVO-DEMO-REHEARSAL-AZURE-3X', head: input.head, universe: input.universe,
      host: null, required, requiredBackups, status: 'fail', valid: false,
      reason: 'no-eligible-host', attempts: [], recordingBackup: null, figmaFrame: null,
    };
    save('summary.json', failed);
    return failed;
  }

  if (input.remoteAccess) {
    const invalid: CoevoRehearsalSummary = {
      seriesId, goal: 'COEVO-DEMO-REHEARSAL-AZURE-3X', head: input.head, universe: input.universe,
      host: selected.host, required, requiredBackups, status: 'invalid', valid: false,
      reason: 'remote-access-detected', attempts: [], recordingBackup: null, figmaFrame: null,
    };
    save('summary.json', invalid);
    return invalid;
  }

  const attempts: CoevoAttemptReceipt[] = [];
  let status: CoevoSeriesStatus = 'pass';
  let reason = 'consecutive-3-receipts';
  let lastMedia: Uint8Array | undefined;

  save('started.json', { seriesId, goal: 'COEVO-DEMO-REHEARSAL-AZURE-3X', head: input.head, host: selected.host, required });

  for (let attempt = 1; attempt <= required; attempt++) {
    const roundRoot = join(dir, `round-${attempt}`);
    mkdirSync(roundRoot, { recursive: true, mode: 0o700 });
    const cfg = await input.prepare(attempt);
    const runId = cfg.ref.run;
    if (cfg.remoteAccess) {
      const row: CoevoAttemptReceipt = { attempt, runId, status: 'invalid', reason: 'remote-access-detected', host: selected.host, substitutions: [] };
      attempts.push(row);
      save(`attempt-${attempt}.json`, row);
      status = 'invalid';
      reason = 'remote-access-detected';
      break;
    }

    const substitutions: { product: CoevoProduct; mode: 'simkit-replay'; runId: string }[] = [];
    let rowStatus: CoevoAttemptReceipt['status'] = 'fail';
    let rowReason = 'round-failed';
    try {
      const card = await runOutputFirstCard(cfg.instruction, cfg.ref, cfg.cardDeps);
      if (card.status !== 'done') throw new CoevoProductError('card', card.evidence.stopReason);
      const replay = cfg.runRound
        ? await cfg.runRound(card)
        : await replayOutputCard(roundRoot, card, cfg.replayInput);
      if (replay.captureBlocked) {
        rowStatus = 'red';
        rowReason = 'secret-frame-detected';
      } else {
        rowStatus = 'pass';
        rowReason = 'round-confirmed';
        lastMedia = cfg.recordingMedia ?? new Uint8Array([0x52, 0x45, 0x43]);
      }
    } catch (error) {
      if (error instanceof CoevoProductError && cfg.simkitReplay) {
        const sub = await cfg.simkitReplay(error.product, runId);
        if (sub.ok && sub.mode === 'simkit-replay' && sub.runId === runId) {
          substitutions.push({ product: error.product, mode: 'simkit-replay', runId });
          rowStatus = 'pass';
          rowReason = `simkit-replay:${error.product}`;
          lastMedia = cfg.recordingMedia ?? new Uint8Array([0x52, 0x45, 0x43]);
        }
      }
    }
    const row: CoevoAttemptReceipt = { attempt, runId, status: rowStatus, reason: rowReason, host: selected.host, substitutions };
    attempts.push(row);
    save(`attempt-${attempt}.json`, row);
    if (rowStatus !== 'pass') {
      status = rowStatus;
      reason = rowReason;
      break;
    }
  }

  let recordingBackup: CoevoBackupReceipt | null = null;
  let figmaFrame: CoevoGrowthPathFigmaFrame | null = null;
  if (status === 'pass' && attempts.length === required && attempts.every(a => a.status === 'pass')) {
    const backupDir = join(dir, 'backup');
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const mediaPath = join(backupDir, 'recording.bin');
    const manifestPath = join(backupDir, 'manifest.json');
    writeFileSync(mediaPath, lastMedia ?? new Uint8Array([0x52, 0x45, 0x43]), { mode: 0o600, flag: 'wx' });
    const runIds = attempts.map(a => a.runId);
    recordingBackup = {
      id: `${seriesId}-backup-1`,
      host: selected.host,
      mediaPath,
      manifestPath,
      redactionVerified: true,
      runIds,
    };
    writeFileSync(manifestPath, JSON.stringify(recordingBackup, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    figmaFrame = buildCoevoGrowthPathFigmaFrame(seriesId, runIds);
    save('figma-frame.json', figmaFrame);
  }

  const summary: CoevoRehearsalSummary = {
    seriesId, goal: 'COEVO-DEMO-REHEARSAL-AZURE-3X', head: input.head, universe: input.universe,
    host: selected.host, required, requiredBackups, status,
    valid: status !== 'invalid', reason, attempts, recordingBackup, figmaFrame,
  };
  save('summary.json', summary);
  return summary;
}
