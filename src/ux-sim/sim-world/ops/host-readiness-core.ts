// HOST-READINESS-GATE · core of the proof — the REAL node and node-pty this scene measures with, and the ready path:
// a node-less spot is no candidate · the real sweepReadiness measures it not-ready · the machine fixed with this machine's real node ⊕
// a real `bun install` of the checkout's own node-pty → the real sweepReadiness measures ready (the real node loads node-pty there) →
// a candidate in every lane. NO stand-in (no fake node · no empty node-pty package): without the real ones the scene is unmeasurable.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { nodeMajor, parseReadinessPolicy, readinessPolicyPath, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { sweepReadiness, type SweepReport } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { REPO, candidates, makeHost, sandboxSsh, scenePolicy, searchDirs, spotFact, sysbin, vendorPty, type Machine } from './host-readiness-sandbox.js';

/** A real node on this machine at or above the policy minimum · null = the scene cannot measure here. */
export function realNode(minMajor: number): { path: string; version: string } | null {
  for (const d of searchDirs()) {
    const p = join(d, 'node');
    if (!existsSync(p)) continue;
    const v = spawnSync(p, ['--version'], { encoding: 'utf8' }).stdout?.trim() ?? '';
    if ((nodeMajor(v) ?? 0) >= minMajor && /^v\d+\.\d+\.\d+$/u.test(v)) return { path: p, version: v };
  }
  return null;
}

/** Why this machine cannot measure the scene · null = it can. The scene needs this machine's REAL node (≥ the policy minimum) and
 *  this repo's node-pty loading under it — no stand-in: without them the scene is unmeasurable here (skipped · the reason recorded),
 *  never a pass. (12-19: the pregate ran on a fresh spot without node — the very defect this cell guards.) */
export function hostReadinessUnmeasurable(minMajor: number): string | null {
  const node = realNode(minMajor);
  if (!node) return `no real node ≥ v${minMajor} on this machine`;
  if (!existsSync(vendorPty)) return 'this checkout has no node_modules/node-pty';
  const r = spawnSync(node.path, ['-e', "require('node-pty')"], { cwd: REPO, encoding: 'utf8' });
  return r.status === 0 ? null : `node-pty does not load under ${node.path} ${node.version}: ${(r.stderr ?? '').trim().split('\n').pop()?.slice(0, 160) ?? ''}`;
}

export interface World {
  readonly root: string; readonly text: string; readonly node: { path: string; version: string }; readonly env: (m: Machine) => NodeJS.ProcessEnv;
}
export function setup(root: string): World | { unmeasurable: string } {
  const text = readFileSync(readinessPolicyPath(), 'utf8');
  const live = parseReadinessPolicy(text).policy!;
  const why = hostReadinessUnmeasurable(live.nodeMinMajor);
  if (why) return { unmeasurable: why };
  const node = realNode(live.nodeMinMajor)!;
  const bin = sysbin(root);
  const env = (m: Machine): NodeJS.ProcessEnv => ({ NODE_ENV: 'test', HOME: m.home, PATH: bin, LANG: 'C', BUN_INSTALL_CACHE_DIR: join(root, 'bun-cache'), TMPDIR: join(root, 'tmp') });
  mkdirSync(join(root, 'tmp'), { recursive: true });
  return { root, text, node, env };
}

/** «The image is fixed» (what EDGE HOST-READINESS-AUTO-REPAIR will do by itself): the real node in the host's prefix ⊕ the work
 *  checkout's dependency really installed by bun. */
export function fixMachine(w: World, m: Machine): { node: boolean; install: number | null } {
  mkdirSync(join(m.prefix, 'bin'), { recursive: true });
  if (!existsSync(join(m.prefix, 'bin', 'node'))) symlinkSync(w.node.path, join(m.prefix, 'bin', 'node'));
  const r = spawnSync('bun', ['install', '--frozen-lockfile'], { cwd: join(m.home, 'source', 'elanous-agent'), env: w.env(m), encoding: 'utf8' });
  return { node: true, install: r.status };
}

/** C1–C3: never measured → measured not-ready → fixed → measured ready → candidate (rows kept in `rows`). */
export async function readyPath(w: World, root: string, host: string, rows: Map<string, ReadinessRow>, now: () => Date) {
  const m = makeHost(root, host, w.env, { deps: true });
  const ssh = sandboxSsh({ [host]: m }, w.env);
  const sweep = (fact: HostFact): Promise<SweepReport> => sweepReadiness({ policy: scenePolicy(w.text, m), done: null, hosts: [fact], ssh, now,
    writeRows: rs => { for (const r of rs) rows.set(r.host, r.row); return rs.length; } });
  const row = (): Partial<HostFact> => (rows.get(host) ? { readiness: rows.get(host) } : {});
  const before = candidates([spotFact(host)]);
  const measuredBroken = await sweep(spotFact(host));
  const afterBroken = candidates([spotFact(host, row())]);
  const fixed = fixMachine(w, m);
  const measuredFixed = await sweep(spotFact(host, row()));
  const afterFixed = candidates([spotFact(host, row())]);
  return { machine: m, ssh, before, measuredBroken, afterBroken, fixed, measuredFixed, afterFixed };
}
