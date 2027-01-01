// KIT agent-rights · live profile ports (COORDINATOR-RIGHTS-PROFILE) — argv exec (no shell · time cap) · federation hosts
// (els/hosts.json ⊕ federation.yaml hq.standby) · backups under <stateRoot>/<backup_dir> · one JSONL ledger line per exec.
// Shared by every loop agent voice (generic runtime · judge-butler · guardian) — no agent-specific code.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { GuardVerdict, ProfilePorts } from './profile.js';
import { installSeenFrom } from '../elan-organ/action-commands.js';
import { judgeVmStartBudget, loadVmBudgetPolicy, readMonthlyVmSpendKrw, type VmStartBudgetRequest } from '../budget-meter/vm-monthly-cap.js';
import { loadCatalog, type HostSpec } from '../../res-graphs/capacity.js';

/** Parse duration flag values (`3h`, `90m`, `4`) into positive hours, or null when invalid. */
function parseHoursToken(raw: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(h|hr|hrs|m|min)?$/iu.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = (m[2] ?? 'h').toLowerCase();
  return unit === 'm' || unit === 'min' ? n / 60 : n;
}

/**
 * Pure: extract a VM start budget request from a coordinator-profile command string (`vm start|up|resume <vm> [...]`).
 * Accepts explicit cost/rate flags (`--planned-krw`, `--cost-krw`, `--hourly-krw`, `--hourly-usd`, `--hours`, `--ttl`)
 * or looks up the VM hourly USD rate in the host catalog. Returns null (fail-closed) when VM or rate cannot be determined.
 */
export function parseVmStartBudgetCommand(text: string, catalog: readonly HostSpec[], defaultPlannedHours: number): VmStartBudgetRequest | null {
  const tokens = text.trim().split(/\s+/u).filter(Boolean);
  const vmIdx = tokens.findIndex((t, i) => t.toLowerCase() === 'vm' && /^(start|up|resume)$/iu.test(tokens[i + 1] ?? ''));
  if (vmIdx < 0) return null;
  let vm = '';
  let plannedHours: number | null = null;
  let hourlyRateKrw: number | undefined;
  let hourlyRateUsd: number | undefined;
  let plannedKrw: number | undefined;

  const rest = tokens.slice(vmIdx + 2);
  for (let i = 0; i < rest.length; i++) {
    const raw = rest[i]!;
    const eq = raw.indexOf('=');
    const flag = eq >= 0 ? raw.slice(0, eq) : raw;
    const nextVal = (): string | undefined => (eq >= 0 ? raw.slice(eq + 1) : rest[++i]);
    if (flag === '--vm' || flag === '--host') {
      const v = nextVal();
      if (v) vm = v;
    } else if (flag === '--hours' || flag === '--planned-hours' || flag === '--ttl') {
      const v = nextVal();
      if (v === undefined) return null;
      const h = parseHoursToken(v);
      if (h === null) return null;
      plannedHours = h;
    } else if (flag === '--hourly-krw' || flag === '--rate-krw') {
      const n = Number(nextVal());
      if (!Number.isFinite(n) || n < 0) return null;
      hourlyRateKrw = n;
    } else if (flag === '--hourly-usd' || flag === '--rate-usd') {
      const n = Number(nextVal());
      if (!Number.isFinite(n) || n < 0) return null;
      hourlyRateUsd = n;
    } else if (flag === '--planned-krw' || flag === '--cost-krw') {
      const n = Number(nextVal());
      if (!Number.isFinite(n) || n < 0) return null;
      plannedKrw = n;
    } else if (!raw.startsWith('-') && !vm) {
      vm = raw;
    }
  }
  if (!vm) return null;

  if (plannedKrw !== undefined) {
    return { vm, hourlyRateKrw: plannedKrw, plannedHours: 1 };
  }
  const hours = plannedHours ?? defaultPlannedHours;
  if (!Number.isFinite(hours) || hours <= 0) return null;
  if (hourlyRateKrw !== undefined) return { vm, hourlyRateKrw, plannedHours: hours };
  if (hourlyRateUsd !== undefined) return { vm, hourlyRateUsd, plannedHours: hours };

  const host = catalog.find(h => h.host.toLowerCase() === vm.toLowerCase());
  if (!host || !Number.isFinite(host.ratePerHourUsd) || host.ratePerHourUsd < 0) return null;
  return { vm: host.host, hourlyRateUsd: host.ratePerHourUsd, plannedHours: hours };
}

/**
 * VM-BUDGET-MONTHLY-CAP (0.4.3 P0 · GUARDIAN): live `budget-over` guard backed by `graphs/policies/vm-budget.yaml`
 * and `<stateRoot>/allocation/vm-spend.jsonl` (+ shared resource ledger).
 *   - projected <= 80% of monthly_cap_krw (3,000,000 KRW) -> allow (0 cards)
 *   - 80% < projected <= 100% -> allow + OP warning card
 *   - projected > 100% or unreadable policy/rate -> deny (fail-closed) + OP / CEO decision card
 */
export function evaluateVmBudgetGuard(
  stateRoot: string,
  text: string,
  opts: { now?: Date; policyPath?: string; catalogRoot?: string } = {},
): GuardVerdict {
  let policy;
  try {
    policy = loadVmBudgetPolicy(opts.policyPath, stateRoot);
  } catch (e) {
    return { deny: true, to: 'OP', why: `VM 예산 정책 판독 실패(fail-closed): ${(e as Error).message.slice(0, 120)}` };
  }
  const catalog = loadCatalog(opts.catalogRoot ?? join(stateRoot, 'res', 'graph-state'));
  const request = parseVmStartBudgetCommand(text, catalog, policy.defaultPlannedHours);
  if (!request) {
    return { deny: true, to: policy.overCapCardTo, why: 'VM 대상·시간당 단가·예정 시간 미확인(fail-closed)' };
  }
  let monthlyAccumulatedKrw: number;
  try {
    monthlyAccumulatedKrw = readMonthlyVmSpendKrw(stateRoot, opts.now ?? new Date(), policy);
  } catch (e) {
    return { deny: true, to: policy.overCapCardTo, why: '이번 달 VM 비용 판독 실패(fail-closed): ' + String(e).slice(0, 120) };
  }
  const verdict = judgeVmStartBudget({ policy, monthlyAccumulatedKrw, request });
  if (!verdict.allow) {
    return {
      deny: true,
      to: verdict.card?.to ?? policy.overCapCardTo,
      why: verdict.card?.detail ?? verdict.reason,
    };
  }
  if (verdict.card) {
    return {
      deny: false,
      warn: { to: verdict.card.to, title: verdict.card.title, detail: verdict.card.detail },
    };
  }
  return { deny: false };
}

/** `~` → home · `{state}` → this universe's state root · `{hq-repo}` → the HQ repository · `{seat-state}` → the HQ seat-state root (seat-identity) — the profile YAML names no absolute path. */
const expandIn = (stateRoot: string, p: string): string => {
  if (p.startsWith('{state}')) return join(stateRoot, p.slice('{state}'.length));
  // JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: `{hq-repo}` → the HQ repository (the profile's run cwd)
  if (p.startsWith('{hq-repo}')) return join((require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js')).HQ_REPO_DIR, p.slice('{hq-repo}'.length));
  if (p.startsWith('{seat-state}')) return join((require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js')).seatStateRoot(), p.slice('{seat-state}'.length));
  return p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
};
const stamp = (d: Date): string => d.toISOString().replace(/[:.]/gu, '-');

/** federation.yaml hq.standby (a host name or { host }) · [] = none / unreadable. */
function standbyHosts(stateRoot: string): string[] {
  for (const p of [join(stateRoot, 'federation.yaml')]) { // the universe's own federation.yaml (isolation: no homedir fallback)
    try {
      if (!existsSync(p)) continue;
      const doc = (require('yaml') as typeof import('yaml')).parse(readFileSync(p, 'utf8')) as { hq?: { standby?: unknown } } | null;
      const sb = doc?.hq?.standby;
      const name = typeof sb === 'string' ? sb : sb && typeof sb === 'object' ? String((sb as { host?: unknown }).host ?? (sb as { name?: unknown }).name ?? '') : '';
      return name ? [name] : [];
    } catch { /* next */ }
  }
  return [];
}

export function liveProfilePorts(
  stateRoot: string,
  opts: { sshHosts?: readonly string[]; now?: () => Date; budgetPolicyPath?: string; catalogRoot?: string } = {},
): ProfilePorts {
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  const sources = opts.sshHosts ?? ['els-hosts', 'hq-standby'];
  const expand = (p: string): string => expandIn(stateRoot, p);
  return {
    exec(argv, timeoutMs, cwd) {
      // JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: the profile's cwd (expanded) when it exists — else the process cwd (never a spawn failure)
      const dir = cwd ? expand(cwd) : null;
      const r = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', timeout: timeoutMs, ...(dir && existsSync(dir) ? { cwd: dir } : {}), maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }); // not-policy: output buffer bound
      const out = `${r.stdout ?? ''}${r.stderr ? `\n${r.stderr}` : ''}${r.error ? `\n${r.error.message}` : ''}`;
      return { rc: r.error || r.signal ? null : r.status, out };
    },
    installOf(binary, cwd) {
      const dir = cwd ? expand(cwd) : null;
      return installSeenFrom(binary, dir && existsSync(dir) ? dir : process.cwd());
    },
    hosts() {
      const out = new Set<string>();
      if (sources.includes('els-hosts')) {
        try {
          const { elsHostsPath, loadHostRegistry } = require('../../els/hosts.js') as typeof import('../../els/hosts.js');
          for (const h of loadHostRegistry(elsHostsPath(stateRoot)).hosts) if (h.kind !== 'herdr') out.add(h.name);
        } catch { /* none */ }
      }
      if (sources.includes('hq-standby')) for (const h of standbyHosts(stateRoot)) out.add(h);
      return [...out];
    },
    backup(req, backupDir) {
      const dir = join(stateRoot, backupDir); mkdirSync(dir, { recursive: true });
      const at = stamp(new Date());
      if (req.kind === 'crontab') {
        const r = spawnSync('crontab', ['-l'], { encoding: 'utf8', timeout: 10_000 }); // not-policy: crontab -l is local and instant
        const dest = join(dir, `${at}-crontab.txt`);
        writeFileSync(dest, r.status === 0 ? r.stdout : '');
        return dest;
      }
      const src = resolve(expand(req.path));
      if (!existsSync(src)) return null;
      const dest = join(dir, `${at}-${basename(src)}`);
      copyFileSync(src, dest);
      return dest;
    },
    readFile(path) { return readFileSync(resolve(expand(path)), 'utf8'); },
    writeFile(path, content) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); },
    realPath(path) {
      const p = resolve(expand(path));
      try { return realpathSync(p); } catch { try { return join(realpathSync(dirname(p)), basename(p)); } catch { return p; } }
    },
    ledger(row, ledger) { const p = join(stateRoot, ledger); mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, `${JSON.stringify(row)}\n`); },
    guard(name, text) {
      if (name === 'budget-over') {
        return evaluateVmBudgetGuard(stateRoot, text, {
          ...(opts.now ? { now: opts.now() } : {}),
          ...(opts.budgetPolicyPath ? { policyPath: opts.budgetPolicyPath } : {}),
          ...(opts.catalogRoot ? { catalogRoot: opts.catalogRoot } : {}),
        });
      }
      return true; // unknown guard = fail closed
    },
    ...(opts.now ? { now: opts.now } : {}),
  };
}
