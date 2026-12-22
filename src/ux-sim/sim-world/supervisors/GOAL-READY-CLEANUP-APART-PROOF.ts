// READY-CLEANUP-APART — 12-22 msb1: the capsule folder cleanup ran inside the 40 s readiness probe and took minutes, so the whole
// probe was cut and every measured value was lost. The product's own probe text runs here in a real shell; only `eln` is a stand-in
// that keeps cleaning until it is told to finish.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepHost, type SshResult } from '../../../kit/host-readiness/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const SCENES = ['slow-cleanup', 'still-cleaning', 'cleanup-hung', 'cleanup-missing'] as const;
export type Scene = typeof SCENES[number];
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await wait(50); return ok(); };

/** The ssh door: the script in a local shell, cut at the time limit exactly as ssh is. */
const shell = (home: string, path: string) => (_host: string, script: string, timeoutMs: number): Promise<SshResult> => new Promise(done => {
  const startMs = Date.now(); let stdout = '';
  const env = { ...process.env, HOME: home, PATH: path, TMPDIR: home };
  const child = spawn('bash', ['-c', script], { env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const cut = setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* ended */ } }, timeoutMs);
  child.stdout.on('data', c => { stdout += String(c); });
  child.on('close', status => { clearTimeout(cut); done({ status, stdout, stderr: '', startMs, endMs: Date.now() }); });
});

export async function cleanupScene(scene: Scene): Promise<{ outcomes: string[]; answered: boolean; started: number; finished: number }> {
  const home = mkdtempSync(join(tmpdir(), 'ready-cleanup-'));
  const bin = join(home, '.bun', 'bin'); mkdirSync(bin, { recursive: true });
  const [starts, ends, release] = ['starts', 'ends', 'release'].map(f => join(home, f)) as [string, string, string];
  const count = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).length : 0);
  if (scene !== 'cleanup-missing') {
    writeFileSync(join(bin, 'eln'), `#!/bin/bash\n[ "$*" = "capsule ws sweep --json" ] || exit 0\necho x >> "${starts}"\nwhile [ -d "${home}" ] && [ ! -e "${release}" ]; do sleep 0.1; done\necho x >> "${ends}"\n`);
    chmodSync(join(bin, 'eln'), 0o755);
  }
  // tools of this machine that the probe asks about must not decide the scene's time
  for (const t of ['gh', 'docker', 'tailscale', 'codex']) { writeFileSync(join(bin, t), '#!/bin/bash\nexit 1\n'); chmodSync(join(bin, t), 0o755); }
  const base = loadReadinessPolicy();
  const policy = { ...base, sweep: { ...base.sweep, probeTimeoutS: 12, cleanupTimeoutS: scene === 'cleanup-hung' ? 1 : 60 } }; // not-policy: scene clock, the live limits are in host-readiness.yaml
  const h = { host: 'lane-a', state: 'active', health: 'ready', roles: ['hand'], tags: ['role:hand'] } as unknown as HostFact;
  const d = { policy, done: null, hosts: [h], now: () => new Date(), writeRows: () => 0, ssh: shell(home, `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`) };
  try {
    const first = await sweepHost(d, h);
    if (scene !== 'cleanup-missing') await until(() => count(starts) > 0);
    if (scene === 'cleanup-hung') await wait(2_000); // the first cleanup never ends by itself; its own limit ends it
    const rest = scene === 'still-cleaning' || scene === 'cleanup-hung' ? [await sweepHost(d, h)] : [];
    if (scene === 'cleanup-hung') await until(() => count(starts) > 1);
    writeFileSync(release, '');
    if (scene !== 'cleanup-missing') await until(() => count(ends) > 0);
    const all = [first, ...rest];
    return { outcomes: all.map(r => r.outcome), answered: all.every(r => r.checks.length > 0), started: count(starts), finished: count(ends) };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

export async function redOf(scene: Scene): Promise<string | null> {
  const r = await cleanupScene(scene);
  const [started, finished] = scene === 'cleanup-missing' ? [0, 0] : scene === 'cleanup-hung' ? [2, 1] : [1, 1];
  return !r.answered || r.outcomes.includes('unreachable') || r.started !== started || r.finished !== finished ? JSON.stringify(r) : null;
}
export const simWorldScenarios: readonly SimWorldScenario[] = SCENES.map(scene => ({
  id: `GOAL-READY-CLEANUP-APART-PROOF${scene === 'slow-cleanup' ? '' : `-${scene.toUpperCase()}`}`,
  title: `The folder cleanup never costs the measurement: ${scene}`,
  async run() { const red = await redOf(scene); return red ? simWorldFailure(red) : { ok: true }; },
}));
