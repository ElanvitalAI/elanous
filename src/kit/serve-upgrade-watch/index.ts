// SERVE-UPGRADE-SELF-RESTART — «a long-lived eln service runs the code that is installed».
// 12-07 11:0x: `eln land train serve` ran its 12-06 23:29 code for 12 h after a rail had installed #43181 · #43641 (the rail restarts
// nexus · telegram only; 11-23 the els server ran 1.5 days of old code the same way). Patching the rail script to restart one more
// unit is the same hole next time; the service itself knows when it is behind.
// Three faces:
//   observe — the install identity this process booted from (its own version dir's install.json, captured at boot) vs
//             `<prefix>/current/install.json`, read at most every check_every_sec.
//   judge   — a different identity that has stayed the same for settle_sec is an upgrade; a checkout (test universe) never is.
//   repair  — the caller stops taking new work at its tick boundary, waits for in-flight work (lands · pushes · repairs are never
//             cut), calls restart() — one `upgrade-restart from→to` ledger row — and exits with exit_code; launchd KeepAlive /
//             systemd Restart=on-failure start it on the new code. A drain past drain_warn_sec writes one slow row (never a kill).
// Policy = graphs/policies/serve-upgrade-watch.yaml (also the list of long-lived services and which ones are wired).
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface ServeUpgradeService { readonly name: string; readonly command: string; readonly unit?: string; readonly wired: boolean }
export interface ServeUpgradePolicy {
  readonly enabled: boolean;
  readonly checkEverySec: number;
  readonly settleSec: number;
  readonly drainWarnSec: number;
  readonly exitCode: number;
  readonly services: readonly ServeUpgradeService[];
}

const DEFAULT_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/serve-upgrade-watch.yaml');
const PACKAGE_ROOT = resolve(import.meta.dir, '..', '..', '..');

export function parseServeUpgradePolicy(text: string): ServeUpgradePolicy {
  const raw = (parseYaml(text) ?? {}) as Record<string, unknown>;
  const num = (k: string, min: number): number => {
    const v = Number(raw[k]);
    if (!Number.isFinite(v) || v < min) throw new Error(`serve-upgrade-watch policy: ${k} must be a number ≥ ${min}`);
    return v;
  };
  const services = (Array.isArray(raw.services) ? raw.services : []).map((s) => {
    const o = (s ?? {}) as Record<string, unknown>;
    return { name: String(o.name ?? ''), command: String(o.command ?? ''), ...(typeof o.unit === 'string' ? { unit: o.unit } : {}), wired: o.wired === true };
  }).filter((s) => s.name);
  const exitCode = num('exit_code', 1);
  if (!Number.isInteger(exitCode) || exitCode > 255) throw new Error('serve-upgrade-watch policy: exit_code must be an integer 1..255');
  return { enabled: raw.enabled !== false, checkEverySec: num('check_every_sec', 1), settleSec: num('settle_sec', 0), drainWarnSec: num('drain_warn_sec', 1), exitCode, services };
}

export function loadServeUpgradePolicy(path: string = DEFAULT_POLICY_PATH): ServeUpgradePolicy {
  return parseServeUpgradePolicy(readFileSync(path, 'utf8'));
}

/** What an install is: `<version>@<commit12>` (or the version dir name when install.json is unreadable). */
export interface InstallIdentity { readonly id: string; readonly commit?: string; readonly version?: string; readonly versionDir: string }

export function installIdentityAt(versionRoot: string, readText: (p: string) => string = (p) => readFileSync(p, 'utf8')): InstallIdentity {
  const dir = basename(versionRoot);
  try {
    const j = JSON.parse(readText(join(versionRoot, 'install.json'))) as Record<string, unknown>;
    const commit = typeof j.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(j.commit) ? j.commit : undefined;
    const version = typeof j.version === 'string' ? j.version : undefined;
    return { id: commit ? `${version ?? dir}@${commit.slice(0, 12)}` : dir, versionDir: dir, ...(commit ? { commit } : {}), ...(version ? { version } : {}) };
  } catch { return { id: dir, versionDir: dir }; }
}

/** `swappedAt` (epoch ms) = when `current` was pointed at it — the settle clock; absent = from the first sighting. */
export interface InstallProbe { readonly running: InstallIdentity; installed(): (InstallIdentity & { readonly swappedAt?: number }) | undefined;
  /** Entry script of whatever build is installed when it is started. */
  readonly entry?: string }

/** The live probe. Call it at boot: the running identity is read once, from this process's own version dir (a later
 *  realpath of `current` would already name the new one). undefined = not an installed version (a checkout never restarts). */
export function liveInstallProbe(packageRoot: string = PACKAGE_ROOT): InstallProbe | undefined {
  let root: string;
  try { root = realpathSync(packageRoot); } catch { return undefined; }
  // installer layout only: <prefix>/versions/<v>/node_modules/elanous (src/version/stale-install.ts installPrefixOf, without its nexus imports)
  if (basename(root) !== 'elanous' || basename(resolve(root, '..')) !== 'node_modules' || basename(resolve(root, '..', '..', '..')) !== 'versions') return undefined;
  const prefix = resolve(root, '..', '..', '..', '..');
  const running = installIdentityAt(resolve(root, '..', '..'));
  return {
    running,
    entry: join(prefix, 'current', 'node_modules', 'elanous', 'bin', 'elanous.mjs'),
    installed: () => {
      try {
        const link = join(prefix, 'current');
        return { ...installIdentityAt(realpathSync(link)), swappedAt: lstatSync(link).mtimeMs };
      } catch { return undefined; }
    },
  };
}

export interface UpgradePending { readonly from: string; readonly to: string }
export interface UpgradeWatch {
  /** At a tick boundary: the upgrade to drain for, or null. Reads the install at most every check_every_sec. */
  pending(): UpgradePending | null;
  /** The drain is over (nothing in flight): one `upgrade-restart` row. The caller exits with exitCode next. */
  restart(extra?: Record<string, unknown>): void;
  readonly exitCode: number;
}

export function createUpgradeWatch(o: {
  readonly service: string;
  readonly probe: InstallProbe | undefined;
  readonly policy: ServeUpgradePolicy;
  readonly ledger: (row: Record<string, unknown>) => void;
  readonly now?: () => number;
  /** event prefix of the ledger rows (`<prefix>.upgrade-drain` …) — default `serve` */
  readonly eventPrefix?: string;
}): UpgradeWatch {
  const now = o.now ?? (() => Date.now());
  const ev = (name: string): string => `${o.eventPrefix ?? 'serve'}.${name}`;
  const row = (name: string, data: Record<string, unknown>): void => { try { o.ledger({ event: ev(name), service: o.service, ...data }); } catch { /* observation only */ } };
  let lastCheck = -Infinity;
  let candidate: { id: string; since: number } | null = null;
  let pending: (UpgradePending & { at: number; slowLogged: boolean }) | null = null;
  return {
    exitCode: o.policy.exitCode,
    pending() {
      const probe = o.probe;
      if (!o.policy.enabled || !probe) return null;
      const t = now();
      if (t - lastCheck >= o.policy.checkEverySec * 1000) {
        lastCheck = t;
        const cur = probe.installed();
        if (!cur || cur.id === probe.running.id) {
          if (pending) row('upgrade-cancel', { from: pending.from, to: pending.to, why: cur ? 'current is the running install again' : 'current unreadable' });
          candidate = null; pending = null;
        } else if (!pending || pending.to !== cur.id) {
          // current moved again during a drain: the old target is void — the new one must settle before any restart
          if (pending) { row('upgrade-cancel', { from: pending.from, to: pending.to, why: `current moved again to ${cur.id}` }); pending = null; }
          // settle clock: the swap time of `current` when known (a serve busy in a long train sees it late — no extra wait), else
          // the first sighting
          if (!candidate || candidate.id !== cur.id) candidate = { id: cur.id, since: cur.swappedAt !== undefined && cur.swappedAt <= t ? cur.swappedAt : t };
          if (t - candidate.since >= o.policy.settleSec * 1000) {
            pending = { from: probe.running.id, to: cur.id, at: t, slowLogged: false };
            row('upgrade-drain', { from: pending.from, to: pending.to, line: `upgrade-drain ${pending.from}→${pending.to}` });
          }
        }
      }
      if (pending && !pending.slowLogged && t - pending.at >= o.policy.drainWarnSec * 1000) {
        pending.slowLogged = true;
        row('upgrade-drain-slow', { from: pending.from, to: pending.to, waitedSec: Math.round((t - pending.at) / 1000) });
      }
      return pending ? { from: pending.from, to: pending.to } : null;
    },
    restart(extra) {
      if (!pending) return;
      row('upgrade-restart', { from: pending.from, to: pending.to, drainSec: Math.round((now() - pending.at) / 1000), exitCode: o.policy.exitCode,
        line: `upgrade-restart ${pending.from}→${pending.to}`, ...(extra ?? {}) });
    },
  };
}
