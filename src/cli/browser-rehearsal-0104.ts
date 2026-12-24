// Observation: JSONL device receipts per platform (Mac/Win) and scene.
// Judgment: Policy-clamped Win+Mac draft check reusing device-lane validation.
// Recovery: Fail closed on missing, mixed, or failing receipts with explicit next action.
import type { Command } from 'commander';
import { readFileSync } from 'node:fs';
import policy from '../../graphs/policies/browser-rehearsal-0104.yaml';
import { deviceAttemptPath } from './browser-device-daily.js';
import { deviceReceiptFailure, validateDeviceReceipt } from './browser-device-lane.js';

type Row = Record<string, unknown>;
class RehearsalError extends Error {
  constructor(reason: string, readonly missing: string[], readonly next: string) { super(reason); }
}
type PolicyDoc = {
  version?: unknown;
  cell?: unknown;
  platforms?: unknown;
  scenes?: unknown;
  runsPerPlatform?: unknown;
  maxLedgers?: unknown;
};

function clampInt(raw: unknown, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min) throw new Error('Invalid rehearsal-0104 policy');
  return Math.min(n, max);
}

function rehearsalPolicy(sceneFilter?: string) {
  const p = policy as PolicyDoc;
  if (p?.version !== 1 || !Array.isArray(p.platforms) || !Array.isArray(p.scenes)) {
    throw new Error('Invalid rehearsal-0104 policy');
  }
  const platforms = p.platforms.map(String);
  const allScenes = p.scenes.map(String);
  if (platforms.length !== 2 || !platforms.includes('darwin') || !platforms.includes('win32')) {
    throw new Error('rehearsal-0104 requires darwin and win32 platforms');
  }
  const missingScenes = ['A', 'B', 'C'].filter(scene => !allScenes.includes(scene));
  if (missingScenes.length) {
    throw new RehearsalError('Rehearsal policy is missing required scenes', missingScenes.map(scene => `policy:${scene}`),
      'Restore the required A, B and C scenes in the rehearsal policy.');
  }
  const scenes = sceneFilter ? [sceneFilter] : allScenes;
  if (sceneFilter && !allScenes.includes(sceneFilter)) throw new Error('Unknown rehearsal-0104 scene');
  return {
    cell: typeof p.cell === 'string' && p.cell ? p.cell : 'BROWSER-DEMO-REHEARSAL-0104',
    platforms,
    scenes,
    runsPerPlatform: clampInt(p.runsPerPlatform, 1, 10),
    maxLedgers: clampInt(p.maxLedgers, 1, 20),
  };
}

/** Evaluate Win + Mac 01-04 rehearsal draft receipts from JSONL ledgers. */
export function rehearsal0104Report(files: string[], opts: { scene?: string } = {}) {
  const cfg = rehearsalPolicy(opts.scene);
  if (!files.length || files.length > cfg.maxLedgers) {
    throw new Error('Provide between 1 and policy maxLedgers receipt files');
  }
  const rows: Row[] = [];
  const last = new Map<unknown, Row>();
  for (const file of files) {
    let raw: string;
    try { raw = readFileSync(file, 'utf8').trim(); }
    catch { throw new RehearsalError('Receipt ledger could not be read', ['ledger'], 'Provide a readable receipt ledger.'); }
    if (!raw) continue;
    for (const line of raw.split(/\r?\n/)) {
      let row: Row;
      try { row = JSON.parse(line) as Row; }
      catch { throw new RehearsalError('Invalid JSON in receipt ledger', ['ledger'], 'Repair the JSON ledger and retry.'); }
      try { validateDeviceReceipt(row); }
      catch { throw new RehearsalError('Invalid receipt', ['ledger'], 'Repair invalid receipt fields and retry.'); }
      const prev = last.get(row.platform);
      if (rows.length && rows[0]!.version !== row.version) {
        throw new RehearsalError('Mixed versions', ['ledger'], 'Use receipts from one version.');
      }
      if (prev && prev.device !== row.device) {
        throw new RehearsalError('Mixed devices', ['ledger'], 'Use one device per platform.');
      }
      if (prev && Number(prev.at) >= Number(row.at)) {
        throw new RehearsalError('Non-chronological receipts', ['ledger'], 'Restore chronological receipt order.');
      }
      last.set(row.platform, row);
      rows.push(row);
    }
  }
  const requiredReceiptsPerScene = cfg.runsPerPlatform * cfg.platforms.length;
  const missing: string[] = [];
  const matrix = cfg.scenes.map(scene => {
    const lanes = cfg.platforms.map(platform => {
      const attempts = rows.filter(r => r.scene === scene && r.platform === platform);
      const passing: Row[] = [];
      for (const attempt of attempts) {
        if (deviceReceiptFailure(attempt)) passing.length = 0;
        else passing.push(attempt);
      }
      const lastAttempt = attempts.at(-1);
      const reason = passing.length >= cfg.runsPerPlatform
        ? null
        : lastAttempt ? (deviceReceiptFailure(lastAttempt) ?? 'Repeat the scene') : 'Missing platform attempt';
      if (reason) missing.push(`${scene}:${platform}`);
      return { platform, passing: passing.length, reason };
    });
    const receipts = lanes.reduce((sum, l) => sum + Math.min(l.passing, cfg.runsPerPlatform), 0);
    return { scene, ok: lanes.every(l => l.reason === null), receipts, lanes };
  });
  const ok = matrix.every(r => r.ok);
  return {
    ok,
    cell: cfg.cell,
    requiredReceiptsPerScene,
    platforms: cfg.platforms,
    matrix,
    missing,
    next: ok ? '01-04 rehearsal draft ready (Win + Mac).' : 'Record missing Win/Mac rehearsal receipts before 01-04.',
  };
}

export function registerRehearsal0104(lane: Command, report: (r: { ok: boolean; reason?: string; missing?: string[]; next?: string; matrix?: unknown[] }) => void) {
  lane.command('rehearsal-0104 [ledgers...]')
    .description('Verify 01-04 rehearsal draft receipts across Win and Mac (2 receipts per scene)')
    .option('--scene <id>', 'Verify a single scene from policy (A, B, or C)')
    .action((files: string[], opts: { scene?: string }) => {
      try {
        report(rehearsal0104Report(files.length ? files : [deviceAttemptPath()], opts));
      } catch (error) {
        const failure = error instanceof RehearsalError ? error : new RehearsalError(
          '01-04 rehearsal draft failed', ['configuration'], 'Check rehearsal policy, scene and receipt inputs.',
        );
        report({ ok: false, reason: failure.message, missing: failure.missing, next: failure.next, matrix: [] });
      }
    });
}
