import { registerDeviceDaily, deviceAttemptPath } from './browser-device-daily.js';
import { registerRehearsal0104 } from './browser-rehearsal-0104.js';
import { demoBackupStatus } from './browser-demo-backup.js';
import { runParallelsSceneARehearsal, type ParallelsRehearsalDeps } from './browser-device-parallels.js';
import type { Command } from 'commander';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, readFileSync, statSync } from 'node:fs';
import policy from '../../graphs/policies/browser-real-device.yaml';
import { bindRecipeBridge } from '../tool-runtime/desktop-browser-runtimes.js';

const platforms = ['darwin', 'win32'];
const archs = ['arm64', 'x64', 'x86_64'];
const scenes = ['A', 'B', 'C'];
const dailyScenes = [...scenes, 'D'];
type Row = Record<string, unknown>;
const count = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
const digest = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);

function bounds() {
  const p = policy as { consecutive: number; A: Row; B: Row; C: Row };
  function limit(n: unknown, min: number, max: number) {
    if (!count(n) || n < min) throw new Error('Invalid policy');
    return Math.min(n, max);
  }
  return { runs: limit(p.consecutive, 2, 100), taps: limit(p.A.taps, 0, 100),
    seconds: [p.A, p.B, p.C].map(s => limit(s.seconds, 1, 3600)) };
}

export function validateDeviceReceipt(r: Row) {
  if (r.packaged !== true || !platforms.includes(String(r.platform)) || typeof r.platform !== 'string'
    || (r.arch !== undefined && (typeof r.arch !== 'string' || !archs.includes(r.arch)))
    || (r.auxiliary !== undefined && (r.auxiliary !== 'parallels' || r.platform !== 'win32' || r.arch !== 'arm64'))
    || !digest(r.device) || typeof r.launch !== 'string' || !/^[a-f0-9-]{36}$/.test(r.launch)
    || typeof r.version !== 'string' || !/^\d+\.\d+\.\d+([+-][\w.-]+)?$/.test(r.version)
    || typeof r.scene !== 'string' || !dailyScenes.includes(r.scene)
    || !count(r.at) || typeof r.signatureVerified !== 'boolean' || typeof r.completed !== 'boolean'
    || (r.recording !== undefined && !digest(r.recording))) throw new Error('Invalid receipt');
}

export function deviceReceiptFailure(r: Row, b = bounds()) {
  if (!r.signatureVerified) return 'Verify the installed signature';
  if (!r.completed) return 'Scene incomplete';
  if (r.canaries !== 0) return 'Canary check failed or missing';
  if (r.scene === 'D') return r.previewVerified === true ? null : 'Check edited browser preview';
  const seconds = b.seconds[scenes.indexOf(String(r.scene))]!;
  if (!count(r.seconds) || r.seconds > seconds) return 'Timing missing or over budget';
  switch (r.scene) {
    case 'A': return count(r.taps) && r.taps <= b.taps && r.handleVerified === true ? null : 'Check taps and handle verification';
    case 'B': return r.modelCalls === 0 && r.regressionGenerated === true ? null : 'Check replay calls and regression generation';
    case 'C': return r.roundTrip === true && r.secretFrames === 0 ? null : 'Check canvas signature and secret frames';
    default: throw new Error('Unknown scene');
  }
}

function gate(rows: Row[]) {
  const b = bounds();
  const matrix = scenes.flatMap(scene => {
    let recorded = false;
    const lanes = platforms.map(platform => {
      // Auxiliary arm64 Parallels rehearsals never substitute for primary x64 release-gate streaks.
      const attempts = rows.filter(r => r.scene === scene && r.platform === platform && r.auxiliary !== 'parallels');
      const streak: Row[] = [];
      let reason: string | null = 'Missing attempt';
      for (const r of attempts) {
        reason = deviceReceiptFailure(r, b);
        if (reason) streak.length = 0;
        else streak.push(r);
      }
      const recent = streak.slice(-b.runs);
      recorded ||= recent.some(r => r.recording !== undefined);
      if (!reason && recent.length < b.runs) reason = 'Repeat the scene';
      if (!reason && new Set(recent.map(r => r.launch)).size < 2) reason = 'Restart the desktop and rerun';
      return { scene, platform, consecutive: streak.length, reason };
    });
    return lanes.map(l => ({ ...l, reason: l.reason ?? (recorded ? null : 'Back up a recording') }));
  });
  const auxRows = rows.filter(r => r.auxiliary === 'parallels');
  const auxSceneA = auxRows.filter(r => r.scene === 'A' && !deviceReceiptFailure(r, b)).length;
  const replay = scenes.filter(scene => matrix.some(l => l.scene === scene && l.reason));
  return { ok: !replay.length, required: b.runs, matrix, replay,
    ...(auxRows.length ? { auxiliary: { parallelsArm64SceneA: auxSceneA } } : {}),
    next: replay.length ? 'Use SimKit replay for listed scenes and document the recovery plan.' : 'Ready for live demonstration.' };
}

function readReceipts(files: string[]) {
  const rows: Row[] = [];
  const last = new Map<unknown, Row>();
  for (const file of files) {
    for (const line of readFileSync(file, 'utf8').trim().split(/\r?\n/)) {
      const row: Row = JSON.parse(line);
      validateDeviceReceipt(row);
      const key = `${row.platform}:${row.auxiliary ?? 'primary'}`;
      const prev = last.get(key);
      if ((rows.length && rows[0]!.version !== row.version) ||
        (prev && (prev.device !== row.device || Number(prev.at) >= Number(row.at)))) throw new Error('Mixed evidence');
      last.set(key, row);
      rows.push(row);
    }
  }
  return rows;
}

function lastAt(ledger: string, platform: unknown): number {
  let text = '';
  try { text = readFileSync(ledger, 'utf8'); } catch { return 0; }
  let at = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line) as Row; if (r.platform === platform && count(r.at)) at = Math.max(at, Number(r.at)); } catch { /* the gate reports malformed rows */ }
  }
  return at;
}

async function recordingHash(path: string) {
  const file = statSync(path);
  if (!file.isFile() || !file.size) throw new Error('Missing recording');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export function registerDeviceLane(
  browser: Command,
  log: (s: string) => void,
  exit: (n: number) => void,
  parallelsDeps?: ParallelsRehearsalDeps,
) {
  const lane = browser.command('device-lane').description('Record signed desktop rehearsals and check the Mac and Windows release gate');
  function report<T extends { ok: boolean }>(result: T) {
    log(JSON.stringify(result));
    if (!result.ok) exit(1);
  }
  registerDeviceDaily(lane, report);
  registerRehearsal0104(lane, report);
  lane.command('state').description('Read the connected desktop identity for a rehearsal')
    .option('--json', 'Output JSON')
    .option('--instance <name>', 'Desktop discovery file name')
    .action(async (opts) => {
      try {
        const state = await bindRecipeBridge(opts.instance)('desktop_browser_state', { rehearsal: true });
        report(state as { ok: boolean });
      } catch {
        report({ ok: false, reason: 'Desktop instance unavailable' });
      }
    });
  lane.command('record [ledger]').description('Append one observed attempt, including failures, to a local JSONL file')
    .requiredOption('--scene <id>', 'A, B, C or D')
    .requiredOption('--metrics <file>', 'Operator observations as JSON, or - for stdin')
    .option('--signature-verified', 'Attest that the installed build signature was checked')
    .option('--instance <name>', 'Desktop discovery file name')
    .option('--recording <file>', 'Hash a backed-up recording')
    .addHelpText('after', [
      'All scenes: completed (boolean), canaries (count), seconds (round up).',
      'A: login to key verification, taps and handleVerified (boolean).',
      'B: correction to r2, fourth-row modelCalls and regressionGenerated (boolean).',
      'C: render time, roundTrip (canvas signatures match) and secretFrames (count).',
      'D: previewVerified (edited canvas rendered in the browser).',
      'Default ledger: config-dir/browser-device-lane/attempts.jsonl.',
    ].join('\n'))
    .action(async (ledger, opts) => {
      ledger ??= deviceAttemptPath();
      try {
        const m = JSON.parse(readFileSync(opts.metrics === '-' ? 0 : opts.metrics, 'utf8'));
        const state = await bindRecipeBridge(opts.instance)('desktop_browser_state', { rehearsal: true });
        if (state.ok !== true) throw new Error('Unavailable');
        const { packaged, version, platform, arch, launch, device } = state;
        const row: Row = { packaged, version, platform, ...(typeof arch === 'string' ? { arch } : {}),
          launch, device, at: Date.now(), scene: opts.scene,
          signatureVerified: opts.signatureVerified === true, completed: m.completed === true };
        // Never persist arbitrary operator text, page data or bridge credentials.
        for (const key of ['canaries', 'seconds', 'taps', 'modelCalls', 'secretFrames']) {
          if (count(m[key])) row[key] = m[key];
        }
        for (const key of ['handleVerified', 'regressionGenerated', 'roundTrip', 'previewVerified']) row[key] = m[key] === true;
        validateDeviceReceipt(row);
        const reason = deviceReceiptFailure(row);
        if (!reason && opts.recording) row.recording = await recordingHash(opts.recording);
        // The gate demands strictly increasing times per platform; two attempts inside one millisecond must not read as mixed evidence.
        row.at = Math.max(Number(row.at), lastAt(ledger, platform) + 1);
        appendFileSync(ledger, JSON.stringify(row) + '\n', { mode: 0o600 });
        report({ ok: !reason, scene: row.scene, platform, reason });
      } catch {
        report({ ok: false, reason: 'Attempt not recorded. Check packaged desktop, metrics, recording and ledger.' });
      }
    });
  lane.command('rehearse-parallels [ledger]').description('Run Scene A auxiliary rehearsal on an arm64 Parallels VM inside snapshot rollback')
    .option('--signature-verified', 'Attest that the installed build signature was checked')
    .option('--recording <file>', 'Hash a backed-up recording')
    .option('--ledger-path <path>', 'Resource ledger path for Parallels host selection')
    .action(async (ledger, opts) => {
      ledger ??= deviceAttemptPath();
      const result = await runParallelsSceneARehearsal({
        ledgerFile: ledger,
        signatureVerified: opts.signatureVerified === true,
        recording: opts.recording,
        validateReceipt: validateDeviceReceipt,
        receiptFailure: deviceReceiptFailure,
        lastAt,
        recordingHash,
      }, { ...parallelsDeps, ...(opts.ledgerPath ? { ledgerPath: opts.ledgerPath } : {}) });
      report(result);
    });
  lane.command('check <ledger>').description('Check one scene against the connected packaged desktop')
    .requiredOption('--scene <id>', 'A, B or C')
    .requiredOption('--platform <platform>', 'win32 or darwin')
    .option('--instance <name>', 'Desktop discovery file name')
    .action(async (ledger, opts) => {
      try {
        const rows = readReceipts([ledger]);
        const state = await bindRecipeBridge(opts.instance)('desktop_browser_state', { rehearsal: true });
        if (state.ok !== true || state.packaged !== true || state.platform !== opts.platform ||
          !platforms.includes(opts.platform) || !scenes.includes(opts.scene)) throw new Error('Wrong desktop or scene');
        const local = rows.filter(r => r.platform === opts.platform && r.auxiliary !== 'parallels');
        if (!local.length || local[0]!.device !== state.device || local[0]!.version !== state.version) {
          return report({ ok: false, reason: 'Use receipts from this installed device and version.' });
        }
        const { matrix, required } = gate(local);
        const lane = matrix.find(r => r.platform === opts.platform && r.scene === opts.scene)!;
        report({ ok: !lane.reason, required, ...lane });
      } catch {
        report({ ok: false, reason: 'Check the ledger, scene and connected packaged desktop platform.' });
      }
    });
  lane.command('gate <ledgers...>').description('Check chronological JSONL receipts for one release, one device per platform')
    .option('--backup <directory>', 'Verify the A/B/C backup set and expose replay readiness')
    .action(async (files: string[], opts) => {
      try {
        const rows = readReceipts(files);
        const result = gate(rows);
        const backup = opts.backup ? await demoBackupStatus(opts.backup) : undefined;
        report({ ...result, ok: result.ok && (!backup || backup.ok), ...(backup ? { backup } : {}),
          next: backup && !backup.ok ? 'Restore missing recordings or SimKit replays before the demonstration.' : result.next });
      } catch {
        report({ ok: false, reason: 'Check receipt format, version, device and chronological order.' });
      }
    });
}
