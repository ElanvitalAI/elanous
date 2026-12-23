import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadOpsWorkPolicy } from '../ops-work/index.js';
import { parse } from 'yaml';
import { canaryLedger, queueCanary } from '../../worker/fleet-canary-ledger.js';
import { canaryPolicy } from '../pr-steward/fleet-canary.js';
import { hqInstalledSha, projectRail, readRailRows } from '../stage-ledger/rail.js';
import { landingPolicy } from '../../loops/rail-landing-policy.js';
import { RAIL_LOCK_FILENAME } from '../stage-ledger/rail-desired.js';
import type { ConductorDeps, Ledger } from './graph-nodes.js';
import type { BoardItem } from './index.js';

const yaml = (path: string) => parse(readFileSync(new URL('../../../graphs/' + path + '.yaml', import.meta.url), 'utf8'));
const minute = 60_000;
const bounded = (n: number, max: number) => Number.isFinite(n) ? Math.max(0, Math.min(max, Math.trunc(n))) : 0;
const lead = 'FLEET-LEAD';

export interface FleetDoors {
  railDir?: string;
  lastInstallAt?: () => string | undefined;
  sinceInstall(sha: string): string[] | null;
  railNow(cell: string): boolean;
  canary(request: string): Promise<void>;
}

export function throughput(l: Ledger, now: number) {
  const recent = Object.values(l.goals).filter(g => {
    if (g.askRunId && !g.batch && !g.host) return false; // Admission refusals never ran on the fleet.
    const elapsed = now - Date.parse(g.progressAt ?? g.at);
    return (g.status === 'done' || g.status === 'failed') && elapsed >= 0 && elapsed < 60 * minute;
  });
  const done = recent.filter(g => g.status === 'done').length;
  return { fleet_goals_done_per_hour: done, failed_1h: recent.length - done, fleet_fail_ratio: recent.length ? (recent.length - done) / recent.length : null };
}

type Result = { goal: string; stage: string; reason: string; owner?: string; sha?: string | null; pr?: number | null };
export async function supervise(d: ConductorDeps, l: Ledger, board: Map<string, BoardItem>, ports: FleetDoors) {
  const root = dirname(dirname(d.dir)), home = join(dirname(d.dir), 'fleet-lead');
  const now = d.now.getTime(), p = yaml('loop-agents/fleet-lead/agent').policies;
  const probe = yaml('policies/fleet-canary');
  const limits = yaml('policies/coordinator-authority').organs['fleet-lead'].decisions;
  const stall = bounded(p.stall_min, 1440), lease = bounded(p.lease_min, 1440);
  const matches = (id: string) => probe.blocking_prefixes.some((prefix: string) => id.startsWith(prefix));
  const cells = [...board.values()].filter(x => matches(x.id) && x.priority === 'P0' && d.policy.board.statuses.includes(x.status ?? ''));
  const progress = (x: BoardItem) => Math.max(...[l.goals[x.id]?.progressAt, l.goals[x.id]?.at, x.claim?.at, x.writer?.at,
    ...Object.values(l.pregates).filter(r => r.cell === x.id).map(r => r.at)].map(t => Date.parse(t ?? '') || 0));
  cells.sort((a,b) => progress(a) - progress(b));
  const cell = cells[0];
  const rows = readRailRows(root);
  const verified = new Set(rows.filter(r => r.phase === 'result' && r.meta?.rc === 0 &&
    /^[a-f0-9]{40}$/.test(String(r.meta.target))).map(r => r.id));
  const rails = projectRail(rows);
  const installs = rails.entries.filter(e => e.kind === 'rail' && e.outcome === 'ok' && e.endedAt && verified.has(e.id));
  const install = installs.sort((a,b) => Date.parse(b.endedAt!) - Date.parse(a.endedAt!))[0];
  const sha = install?.target ?? '';
  // FLEET-LEAD-INSTALLED-SHA: what still needs an install is read from the build HQ runs. `sha` is the last rail where every host
  // succeeded: on 12-22 it stayed 4 builds behind HQ (each rail lost a host), so cells that were already installed asked for rails.
  const here = hqInstalledSha(rails) ?? sha;
  const ops = loadOpsWorkPolicy().step;
  const graphLock = join(ops.lockDir.replace('{stateRoot}', root), 'rail');
  const cliLock = join(ports.railDir ?? join(root, 'rail'), RAIL_LOCK_FILENAME);
  const railBusy = () => {
    if (existsSync(cliLock) || existsSync(join(root, 'rail', RAIL_LOCK_FILENAME))) return true;
    try {
      const holder = JSON.parse(readFileSync(graphLock, 'utf8'));
      return now - Date.parse(holder.at) < bounded(ops.lockStaleMin, 1440) * minute;
    } catch { return existsSync(graphLock); }
  };
  let locked = railBusy();
  const db = canaryLedger(root);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS chain (run TEXT PRIMARY KEY, at INTEGER, row TEXT)');
    if (db.query('SELECT 1 FROM chain WHERE run=?').get(d.runId)) return;
    const previous = db.query('SELECT row FROM chain ORDER BY rowid DESC LIMIT 1').get() as {row: string} | null;
    const prev = previous && JSON.parse(previous.row);
    const recent = db.query('SELECT row FROM chain WHERE at>?').all(now - 60 * minute) as {row: string}[];
    const actions: string[] = [], errors: string[] = [];
    const pull = async (door: string, demand: number, act: () => boolean | Promise<boolean>) => {
      const rule = limits[door];
      if (rule?.owner !== lead || rule.mode !== 'act' || !demand) return;
      const used = recent.filter(r => JSON.parse(r.row).actions.includes(door)).length;
      const cap = Math.min(bounded(rule.per_hour_ceiling, 60), Math.max(bounded(rule.per_hour_floor, 60), demand));
      if (used >= cap) { errors.push(door + ' capped at ' + cap); return; }
      actions.push(door);
      try { if (!await act()) errors.push(door + ' refused'); } catch (e) { errors.push(door + String(e)); }
    };
    if (install && !db.query('SELECT 1 FROM events WHERE request=?').get(install.id)) queueCanary(root, install.id);
    const installed = db.query('SELECT started, fact, at FROM installs WHERE installSha=?').get(sha) as
      {started: number; fact: string; at: string} | null;
    const read = () => (db.query('SELECT row FROM results WHERE installSha=?').all(sha) as {row: string}[])
      .map(r => JSON.parse(r.row) as Result);
    if (installed?.started && lease && now - (installed.started === 1 ? Date.parse(installed.at) : installed.started) > lease * minute) {
      db.transaction(() => {
        if (!read().length) db.query('INSERT INTO results VALUES (?, ?, ?)').run(sha, 'lease',
          JSON.stringify({ goal: 'lease', stage: 'timeout', reason: 'lease expired', owner: lead }));
      }).immediate();
    }
    const results = read(), expected = bounded(probe.goals.length, 3);
    const identities = probe.goals.map((g: {kind: string}, i: number) => g.kind + '-' + sha.slice(0, 12) + '-' + (i + 1));
    const failed = results.find(r => r.stage !== probe.pass.stage || r.reason !== probe.pass.reason);
    // FLEET-CANARY-ONE-PROBE: the ops-value rule (bulk_open.required gating probes) or an OP decision row decides the fact ·
    // an observe failure still mails the autopsy owner.
    const rule = canaryPolicy();
    const passed = !!db.query('SELECT 1 FROM decisions WHERE installSha=?').get(sha) || rule.gates.filter(i => results.some(r =>
      r.goal === identities[i] && r.stage === probe.pass.stage && r.reason === probe.pass.reason && r.sha && r.pr)).length >= rule.required;
    const subjects = here && !locked ? ports.sinceInstall(here) : [];
    // The main fetch can outlast a concurrent rail start.
    locked ||= railBusy();
    if (!subjects) errors.push('Main history unavailable');
    const fix = subjects?.flatMap(s => s.match(/[A-Z][A-Z0-9]+(?:-[A-Z0-9]+)+/g) ?? []).find(matches);
    const blocker = locked ? 'rail lock' : fix ? 'install ' + fix : cell?.id ?? (failed && !passed ? 'autopsy ' + failed.goal :
      installed && !passed ? 'canary' : null);
    const owner = locked || fix ? 'GUARDIAN' : cell?.claim?.seat ?? cell?.writer?.seat ?? cell?.owner ?? failed?.owner ?? lead;
    const unchanged = prev?.blocker === blocker && prev?.sha === sha;
    const lastProgress = Math.max(0, ...cells.map(progress));
    const since = Math.max(unchanged ? prev.since : 0, !locked && !fix ? lastProgress : 0,
      !locked && !cell && !fix && install ? Date.parse(install.endedAt!) : 0) || now;
    const same = unchanged && since === prev.since;
    const age = blocker ? Math.max(0, (now - since) / minute) : 0;
    const chain = { blocker, owner, age, since, sha, request: install?.id, cells: cells.map(x => ({
      id: x.id, owner: x.claim?.seat ?? x.writer?.seat ?? x.owner, pr: l.goals[x.id]?.pr, evidence: x.evidence?.slice(0, 160),
    })), failed, actions, errors };
    const summary = () => JSON.stringify(chain);
    if (installed) {
      const fact = passed ? 'fleet-canary-open' : 'fleet-canary-pending';
      if (installed.fact !== fact || prev?.fact !== fact || prev?.sha !== sha || (failed && !prev?.failed))
        await pull(passed ? 'fleet-bulk-open' : 'fleet-bulk-hold', 1, () => db.transaction(() => {
          const current = read();
          if (current.length !== results.length || JSON.stringify(current) !== JSON.stringify(results)) return false;
          return !!db.query('UPDATE installs SET fact=? WHERE installSha=?').run(fact, sha).changes;
        }).immediate());
      if (failed && (prev?.sha !== sha || prev?.failed?.goal !== failed.goal || prev?.errors.includes('autopsy refused'))) {
        const to = failed.owner === lead ? 'TC' : failed.owner ?? 'TC';
        if (!d.ports.mail('fleet-autopsy:' + sha, lead, to, summary())) errors.push('autopsy refused');
      }
      if (!locked && !fix && sha.startsWith(here) && !installed.started && !results.length && install)
        await pull('fleet-canary-run', 1, async () => { await ports.canary(install.id); return true; });
    }
    let spacingHeld = false;
    if (!locked && fix) {
      let last = NaN, due = NaN;
      try { last = Date.parse(ports.lastInstallAt?.() ?? ''); due = last + landingPolicy(root).spacing_min * minute; } catch { /* hold if the record or policy cannot be read */ }
      if (!Number.isFinite(last) || !Number.isFinite(due)) { errors.push('install spacing held: last install time unreadable'); spacingHeld = true; }
      else if (now < due) { errors.push('install spacing held until ' + new Date(due).toISOString()); spacingHeld = true; }
    }
    if (!locked && (fix || cell) && !spacingHeld && (!same || !prev.pushed || now - prev.pushed >= stall * minute))
      await pull('fleet-chain-push', cells.length + Number(!!fix), () => fix ? ports.railNow(fix) :
        d.ports.mail('fleet-priority:' + cell!.id + ':' + since, lead, 'TRAIN-MANAGER', 'Prioritize fleet repair or re-pregate ' + summary()));
    if (age > stall && !(same && prev.escalated))
      await pull('fleet-escalate', 1, () => d.ports.mail('fleet-stall:' + since, lead, 'OP', summary()));
    const ok = (door: string) => actions.includes(door) && !errors.some(e => e.startsWith(door));
    const fact = (db.query('SELECT fact FROM installs WHERE installSha=?').get(sha) as {fact: string} | null)?.fact;
    const held = fact === 'fleet-bulk-hold';
    const heldSince = held ? prev?.heldSince ?? Date.parse(install!.endedAt!) : null;
    const health = { ...throughput(l, now), bulk_hold_hours: held ? Math.max(0, now - heldSince) / (60 * minute) : 0,
      canary_pass_ratio: installed ? results.filter(r => r.stage === probe.pass.stage && r.reason === probe.pass.reason).length / expected : null,
      // FLEET-CANARY-OPEN-DECIDED: the fleet is open for this install by an audited decision. The ratio stays what was measured.
      canary_decided_open: fact === 'fleet-canary-open',
      repair_chain_stall_min: age };
    const row = { ...chain, health, fact, heldSince, pushed: ok('fleet-chain-push') ? now : same && prev.pushed,
      escalated: ok('fleet-escalate') || (same && prev.escalated) };
    db.query('INSERT INTO chain VALUES (?, ?, ?)').run(d.runId, now, JSON.stringify(row));
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'health.tmp'), JSON.stringify({ ...health, at: now, kpiLine: 'fleet_goals_done_per_hour ' + health.fleet_goals_done_per_hour }));
    renameSync(join(home, 'health.tmp'), join(home, 'last-tick.json'));
  } finally { db.close(); }
}
