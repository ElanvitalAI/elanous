// RES-OPS-SCRIPTS-ABSORB (0.4.2 P1):
// Absorbed `host-maint` (`host-maint-window.sh` + `host-maint-restore.py`):
//   - Guards HQ/primary host drains on explicit failover readiness receipt.
//   - Atomically drains & restores ONLY the target host's `taskAgent.parentHostDrained` and roster `admission` column.
//   - Records every drain/restore/refusal with explicit actor attribution in `actor-ledger.jsonl`.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { appendResOpsLedger } from './actor-ledger.js';

export interface HostMaintState {
  readonly host: string;
  readonly wasDrained: boolean;
  readonly rosterPrev: 'yes' | 'no';
}

export interface HostMaintPlanInput {
  readonly stateRoot: string;
  readonly actor: string;
  readonly host: string;
  readonly configPath: string;
  readonly rosterPath: string;
  readonly isPrimaryHqHost?: boolean;
  readonly failoverReceiptPath?: string;
  readonly dryRun?: boolean;
  readonly nowIso?: string;
}

export interface HostMaintResult {
  readonly ok: boolean;
  readonly action: 'drain' | 'restore' | 'refused';
  readonly reason: string;
  readonly previous?: HostMaintState;
}

function atomicWriteText(filePath: string, text: string): void {
  const tmp = join(dirname(filePath), `.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, filePath);
}

function readHostState(configPath: string, rosterPath: string, host: string): HostMaintState {
  const cfg = JSON.parse(readFileSync(configPath, 'utf8')) as {
    taskAgent?: { parentHostDrained?: Array<{ host?: string }> };
  };
  const drainedList = cfg.taskAgent?.parentHostDrained ?? [];
  const wasDrained = drainedList.some(
    (entry) => typeof entry === 'object' && entry !== null && String(entry.host ?? '').split('.')[0] === host,
  );
  const rows = readFileSync(rosterPath, 'utf8').split('\n');
  let rosterPrev: 'yes' | 'no' | null = null;
  for (const line of rows) {
    if (!line || line.startsWith('#')) continue;
    const fields = line.split('\t');
    if (fields[0] !== host) continue;
    if (fields.length < 9) throw new Error(`roster row malformed for host ${host}`);
    const val = fields[7];
    if (val !== 'yes' && val !== 'no') throw new Error(`roster admission state unreadable for host ${host}: ${String(val)}`);
    rosterPrev = val;
    break;
  }
  if (!rosterPrev) throw new Error(`host ${host} missing from roster`);
  return { host, wasDrained, rosterPrev };
}

function setHostAdmission(
  configPath: string,
  rosterPath: string,
  host: string,
  drained: boolean,
  admission: 'yes' | 'no',
  reason: string,
  atIso: string,
): void {
  const cfg = JSON.parse(readFileSync(configPath, 'utf8')) as {
    taskAgent?: { parentHostDrained?: Array<{ host?: string; reason?: string; at?: string }> };
  };
  if (!cfg.taskAgent) cfg.taskAgent = {};
  const kept = (cfg.taskAgent.parentHostDrained ?? []).filter(
    (entry) => !(typeof entry === 'object' && entry !== null && String(entry.host ?? '').split('.')[0] === host),
  );
  if (drained) {
    kept.push({ host, reason, at: atIso });
  }
  cfg.taskAgent.parentHostDrained = kept;
  atomicWriteText(configPath, `${JSON.stringify(cfg, null, 2)}\n`);

  const rows = readFileSync(rosterPath, 'utf8').split('\n');
  let found = false;
  const updated = rows.map((line) => {
    if (!line || line.startsWith('#')) return line;
    const fields = line.split('\t');
    if (fields[0] !== host) return line;
    if (fields.length < 9) throw new Error(`roster row malformed for host ${host}`);
    fields[7] = admission;
    found = true;
    return fields.join('\t');
  });
  if (!found) throw new Error(`host ${host} missing during roster update`);
  atomicWriteText(rosterPath, `${updated.filter((l, i, arr) => i < arr.length - 1 || l !== '').join('\n')}\n`);
}

/** Drain a single host for maintenance with failover guard and actor-attributed ledger recording. */
export function runHostMaintDrain(input: HostMaintPlanInput): HostMaintResult {
  const at = input.nowIso ?? new Date().toISOString();
  const dryRun = Boolean(input.dryRun);
  if (input.isPrimaryHqHost && (!input.failoverReceiptPath || !existsSync(input.failoverReceiptPath))) {
    const reason = 'HQ failover readiness receipt missing; refusing drain';
    appendResOpsLedger(input.stateRoot, {
      at,
      actor: input.actor,
      scriptId: 'host-maint',
      action: 'host-maint.refused',
      target: input.host,
      status: 'refused',
      reason,
      dryRun,
    });
    return { ok: false, action: 'refused', reason };
  }
  const previous = readHostState(input.configPath, input.rosterPath, input.host);
  if (!dryRun) {
    setHostAdmission(input.configPath, input.rosterPath, input.host, true, 'no', `host-maint by ${input.actor}`, at);
  }
  appendResOpsLedger(input.stateRoot, {
    at,
    actor: input.actor,
    scriptId: 'host-maint',
    action: 'host-maint.drain',
    target: input.host,
    status: 'ok',
    reason: `drained (wasDrained=${previous.wasDrained}, rosterPrev=${previous.rosterPrev})`,
    dryRun,
    detail: { wasDrained: previous.wasDrained, rosterPrev: previous.rosterPrev },
  });
  return { ok: true, action: 'drain', reason: 'drained', previous };
}

/** Restore ONLY the target host's pre-maintenance drain & roster admission state (equivalent to host-maint-restore.py). */
export function runHostMaintRestore(
  input: Omit<HostMaintPlanInput, 'isPrimaryHqHost' | 'failoverReceiptPath'> & { readonly previous: HostMaintState },
): HostMaintResult {
  const at = input.nowIso ?? new Date().toISOString();
  const dryRun = Boolean(input.dryRun);
  if (!dryRun) {
    setHostAdmission(
      input.configPath,
      input.rosterPath,
      input.host,
      input.previous.wasDrained,
      input.previous.rosterPrev,
      `host-maint-restore by ${input.actor}`,
      at,
    );
  }
  appendResOpsLedger(input.stateRoot, {
    at,
    actor: input.actor,
    scriptId: 'host-maint',
    action: 'host-maint.restore',
    target: input.host,
    status: 'ok',
    reason: `restored (wasDrained=${input.previous.wasDrained}, rosterPrev=${input.previous.rosterPrev})`,
    dryRun,
    detail: { wasDrained: input.previous.wasDrained, rosterPrev: input.previous.rosterPrev },
  });
  return { ok: true, action: 'restore', reason: 'restored', previous: input.previous };
}

export interface TailscaleHostState {
  readonly host: string;
  readonly online: boolean;
}

export interface TailscaleCheckInput {
  readonly stateRoot: string;
  readonly actor: string;
  readonly hosts: readonly string[];
  readonly nowIso?: string;
}

export interface TailscaleCheckResult {
  readonly ok: boolean;
  readonly action: 'tailscale-online' | 'tailscale-offline';
  readonly onlineHosts: readonly string[];
  readonly offlineHosts: readonly string[];
  readonly missingHosts: readonly string[];
  readonly reason: string;
}

export interface TailscaleCheckDeps {
  readonly runTailscale?: () => { readonly status: number | null; readonly stdout: string; readonly stderr: string };
}

function normalizeHostKey(raw: string): string {
  return raw.trim().toLowerCase().split('.')[0] ?? '';
}

/** Parses `tailscale status --json` or plain `tailscale status` text into normalized host → online states. */
export function parseTailscaleStatus(output: string): ReadonlyMap<string, boolean> {
  const states = new Map<string, boolean>();
  const trimmed = output.trim();
  if (!trimmed) return states;

  if (trimmed.startsWith('{')) {
    try {
      const doc = JSON.parse(trimmed) as {
        Self?: { HostName?: string; DNSName?: string; Online?: boolean };
        Peer?: Record<string, { HostName?: string; DNSName?: string; Online?: boolean }>;
      };
      const nodes = [doc.Self, ...Object.values(doc.Peer ?? {})];
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        const name = normalizeHostKey(String(node.HostName ?? node.DNSName ?? ''));
        if (!name) continue;
        const online = node.Online !== false;
        states.set(name, states.get(name) === true || online);
      }
      return states;
    } catch {
      return states;
    }
  }

  for (const line of trimmed.split(/\r?\n/u)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const cols = t.split(/\s+/u);
    if (cols.length < 2) continue;
    const name = normalizeHostKey(cols[1]!);
    if (!name) continue;
    const offline = /\boffline\b/i.test(t);
    states.set(name, !offline);
  }
  return states;
}

/** Checks that all requested hosts appear online in `tailscale status` and records the probe in the res-ops ledger. */
export function checkTailscaleHostsOnline(
  input: TailscaleCheckInput,
  deps: TailscaleCheckDeps = {},
): TailscaleCheckResult {
  const at = input.nowIso ?? new Date().toISOString();
  const targets = input.hosts.map((h) => h.trim()).filter(Boolean);
  if (!targets.length) {
    const reason = 'no target hosts specified for tailscale status check';
    appendResOpsLedger(input.stateRoot, {
      at,
      actor: input.actor,
      scriptId: 'host-maint',
      action: 'host-maint.tailscale-check',
      target: '-',
      status: 'failed',
      reason,
      dryRun: false,
    });
    return { ok: false, action: 'tailscale-offline', onlineHosts: [], offlineHosts: [], missingHosts: [], reason };
  }

  const probe = deps.runTailscale
    ? deps.runTailscale()
    : (() => {
        const res = spawnSync('tailscale', ['status', '--json'], { encoding: 'utf8', timeout: 10_000 });
        return {
          status: res.status,
          stdout: res.stdout ?? '',
          stderr: res.stderr || res.error?.message || '',
        };
      })();

  if (probe.status !== 0) {
    const reason = `tailscale status failed (exit=${String(probe.status ?? 'null')}): ${probe.stderr.trim() || 'unavailable'}`;
    appendResOpsLedger(input.stateRoot, {
      at,
      actor: input.actor,
      scriptId: 'host-maint',
      action: 'host-maint.tailscale-check',
      target: targets.join(','),
      status: 'failed',
      reason,
      dryRun: false,
    });
    return { ok: false, action: 'tailscale-offline', onlineHosts: [], offlineHosts: [], missingHosts: targets, reason };
  }

  const parsed = parseTailscaleStatus(probe.stdout);
  const onlineHosts: string[] = [];
  const offlineHosts: string[] = [];
  const missingHosts: string[] = [];

  for (const host of targets) {
    const key = normalizeHostKey(host);
    if (!parsed.has(key)) missingHosts.push(host);
    else if (parsed.get(key) === true) onlineHosts.push(host);
    else offlineHosts.push(host);
  }

  const ok = offlineHosts.length === 0 && missingHosts.length === 0;
  const reason = ok
    ? `all hosts online in tailscale status: ${onlineHosts.join(', ')}`
    : [
        offlineHosts.length ? `offline=${offlineHosts.join(',')}` : '',
        missingHosts.length ? `missing=${missingHosts.join(',')}` : '',
      ].filter(Boolean).join('; ');

  appendResOpsLedger(input.stateRoot, {
    at,
    actor: input.actor,
    scriptId: 'host-maint',
    action: 'host-maint.tailscale-check',
    target: targets.join(','),
    status: ok ? 'ok' : 'failed',
    reason,
    dryRun: false,
    detail: { onlineHosts, offlineHosts, missingHosts },
  });

  return {
    ok,
    action: ok ? 'tailscale-online' : 'tailscale-offline',
    onlineHosts,
    offlineHosts,
    missingHosts,
    reason,
  };
}
