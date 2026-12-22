import type { Command } from 'commander';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { replayBrowserScene } from '../ux-sim/simkit/browser-run.js';

const scenes = ['A', 'B', 'C'] as const;
function sceneDir(root: string, scene: string) {
  if (!scenes.includes(scene as typeof scenes[number])) throw new Error('Choose scene A, B or C.');
  return join(root, scene);
}
async function hash(path: string) {
  if (!statSync(path).isFile() || !statSync(path).size) throw new Error('Empty or missing artifact.');
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}
async function checkedReplay(dir: string) {
  const receipt = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'));
  if (receipt.schema !== 'browser-demo-backup@1' || receipt.redactionVerified !== true ||
      receipt.replay !== await hash(join(dir, 'replay.simkit.json'))) throw new Error('Invalid replay receipt.');
  const replay = await replayBrowserScene(join(dir, 'replay.simkit.json'));
  if (!replay.ok) throw new Error('Replay differs from the recorded browser run.');
  return receipt;
}

/** A backup is published only after both copied artifacts are verified. Existing sets are immutable. */
async function save(root: string, scene: string, recording: string, replay: string, redactionVerified: boolean) {
  const destination = sceneDir(root, scene);
  if (!redactionVerified) throw new Error('Review the recording for secrets before backing it up.');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(root, '.backup-'));
  try {
    copyFileSync(recording, join(staging, 'recording'));
    copyFileSync(replay, join(staging, 'replay.simkit.json'));
    const receipt = { schema: 'browser-demo-backup@1', scene, redactionVerified,
      recording: await hash(join(staging, 'recording')), replay: await hash(join(staging, 'replay.simkit.json')) };
    writeFileSync(join(staging, 'receipt.json'), JSON.stringify(receipt), { mode: 0o600 });
    await checkedReplay(staging);
    renameSync(staging, destination);
    debug.log('browser.demo', 'backup-saved', { scene });
    return { ok: true, scene, recording: receipt.recording, replay: receipt.replay };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export async function demoBackupStatus(root: string) {
  const rows = await Promise.all(scenes.map(async scene => {
    const dir = sceneDir(root, scene);
    let replayReady = false, recordingReady = false;
    try {
      const receipt = await checkedReplay(dir);
      replayReady = receipt.scene === scene;
      recordingReady = replayReady && receipt.recording === await hash(join(dir, 'recording'));
    } catch { /* Missing or corrupt artifacts remain explicitly unavailable. */ }
    return { scene, recordingReady, replayReady,
      next: replayReady ? 'Use demo-backup replay if the live scene fails.' : 'Restore the matching SimKit recording.' };
  }));
  return { ok: rows.every(r => r.recordingReady && r.replayReady), rows };
}

export function registerDemoBackup(browser: Command, log: (s: string) => void, exit: (n: number) => void) {
  const backup = browser.command('demo-backup').description('Keep one reviewed A/B/C recording set with matching SimKit replays');
  const report = async (work: () => Promise<{ ok: boolean }>) => {
    try {
      const result = await work();
      log(JSON.stringify(result));
      if (!result.ok) exit(1);
    } catch {
      log(JSON.stringify({ ok: false, reason: 'Backup unavailable. Check scene, reviewed recording, SimKit replay and destination; use a new directory to replace a set.' }));
      exit(1);
    }
  };
  backup.command('save <directory>').requiredOption('--scene <id>', 'A, B or C')
    .requiredOption('--recording <file>', 'Reviewed video recording')
    .requiredOption('--replay <file>', 'Matching browser-run SimKit JSON')
    .option('--redaction-verified', 'Attest that the video contains no exposed secrets')
    .action((root, opts) => report(() => save(root, opts.scene, opts.recording, opts.replay, opts.redactionVerified === true)));
  backup.command('status <directory>').action(root => report(() => demoBackupStatus(root)));
  backup.command('replay <directory>').requiredOption('--scene <id>', 'Failed live scene: A, B or C')
    .description('Run the backed-up scene through SimKit; no live browser actions')
    .action((root, opts) => report(async () => {
      const receipt = await checkedReplay(sceneDir(root, opts.scene));
      if (receipt.scene !== opts.scene) throw new Error('Scene mismatch.');
      debug.log('browser.demo', 'backup-replayed', { scene: opts.scene });
      return { ok: true, scene: opts.scene, mode: 'simkit-replay' };
    }));
}
