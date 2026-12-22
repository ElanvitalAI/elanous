// Local capability restoration; no remote shell or credential-bearing installer.
import { readFileSync, appendFileSync, copyFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { elanousStateRoot } from '../../autopilot/state-paths.js';

export type HealRow = { detected: string; gap: 'disk' | 'runtime' | 'lease'; recipe: string; result: 'GREEN' | 'RED' | 'retire' };
export function healPolicy() {
  const raw = Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/spot-heal.yaml'), 'utf8')) as Record<string, number>;
  const clamp = (key: string, lo: number, hi: number) => {
    if (!Number.isFinite(raw[key])) throw Error('Missing spot heal policy');
    return Math.min(hi, Math.max(lo, raw[key]!));
  };
  return { usedPercent: clamp('scratch_used_percent', 1, 99), timeout: clamp('runtime_probe_ms', 100, 30000) };
}
export const spotRuntimePath = () => join(homedir(), '.bun/bin') + delimiter + (process.env.PATH ?? '');
const jobsRoot = () => join(elanousStateRoot(), 'spot', 'jobs');
export function spotScratch() {
  const root = jobsRoot();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return mkdtempSync(join(root, 'job-'));
}
export function releaseSpotScratch(dir: string) {
  // Only completed jobs can be reclaimed, including after a worker restart.
  try { writeFileSync(join(dir, '.completed'), ''); } catch { /* a full disk must not prevent immediate cleanup */ }
  try { rmSync(dir, { recursive: true }); } catch { /* the probe loop retries */ }
}
export function createSpotHeal(options: {
  root?: string; home?: string; used?: () => number; runtime?: () => boolean;
} = {}) {
  const root = options.root ?? join(elanousStateRoot(), 'spot');
  const home = options.home ?? homedir();
  const policy = healPolicy();
  const jobs = join(root, 'jobs'), target = process.platform === 'win32' ? process.execPath : join(home, '.bun/bin/bun');
  const bundled = join(home, '.local/share/elanous/spot-heal/bun');
  mkdirSync(jobs, { recursive: true, mode: 0o700 });
  const used = options.used ?? (() => {
    const s = statfsSync(jobs);
    return 100 * (1 - s.bavail / s.blocks);
  });
  const runtime = options.runtime ?? (() => spawnSync(target, ['--version'], {
    timeout: policy.timeout, stdio: 'ignore', env: process.env,
  }).status === 0);
  const rows: HealRow[] = [];
  const unresolved = new Set<HealRow['gap']>();
  const record = (gap: HealRow['gap'], recipe: string, result: HealRow['result']) => {
    const row = { detected: new Date().toISOString(), gap, recipe, result };
    appendFileSync(join(root, 'heal-actions.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 });
    const previous = rows.findIndex(r => r.gap === gap);
    if (previous >= 0) rows.splice(previous, 1);
    rows.push(row);
    if (result === 'RED') unresolved.add(gap); else unresolved.delete(gap);
  };
  return {
    rows,
    probe(busy: boolean) {
      let green = true;
      if (used() >= policy.usedPercent || unresolved.has('disk')) {
        for (const name of readdirSync(jobs)) {
          const dir = join(jobs, name);
          if (!name.startsWith('job-') || !lstatSync(dir).isDirectory() || !existsSync(join(dir, '.completed'))) continue;
          try { rmSync(dir, { recursive: true }); } catch { /* failed re-probe remains RED */ }
        }
        const ok = used() < policy.usedPercent;
        record('disk', 'own-completed-scratch', ok ? 'GREEN' : busy ? 'RED' : 'retire');
        green &&= ok;
      }
      if (!runtime() || unresolved.has('runtime')) {
        if (!busy && !runtime()) {
          try {
            mkdirSync(join(home, '.bun/bin'), { recursive: true });
            copyFileSync(bundled, target + '.restore');
            chmodSync(target + '.restore', 0o755);
            renameSync(target + '.restore', target);
          } catch { /* re-probe decides; never log command output or values */ }
        }
        const ok = runtime();
        record('runtime', 'bundled-runtime-reinstall', ok ? 'GREEN' : busy ? 'RED' : 'retire');
        green &&= ok;
      }
      return green ? 'GREEN' : busy ? 'RED' : 'retire';
    },
    lease(result: HealRow['result']) { record('lease', 'relay-heartbeat-renewal', result); },
    ack(count: number) { rows.splice(0, count); },
  };
}
