import type { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import type { WorkspaceConfig } from '../els/workspace-config.js';
import type { Observed, UpStep } from '../federation/up-plan.js';
import { liveListing, loadPolicy, readDeclaration, REPO } from './federation-command-inputs.js';

export function registerFederationUp(fed: Command): void {
  fed.command('up').description('Apply federation.yaml idempotently: services → loop bodies ⊕ view tabs → seat tabs (OP → coordinators → the rest) → empty spaces')
    .option('--dry-run', 'print the plan only')
    .option('--file <path>', 'the declaration (default: the federation.yaml els reads)')
    .option('--host <host>', 'retarget HQ onto a standby or cloud host (HQ-STANDBY-MSB1)')
    .option('--lazy-hands', 'open coordinators & loops immediately and defer hand tabs until assignment (HQ-SEAT-REOPEN-LAZY)')
    .option('--eager-seat <seat>', 'eagerly open a hand seat even when --lazy-hands is set (repeatable)', (v: string, acc: string[]) => [...acc, v], [] as string[])
    .option('--after-restart', 'record a process restart checkpoint when updating persisted lazy-reopen state')
    .action(async (opts: { dryRun?: boolean; file?: string; host?: string; lazyHands?: boolean; eagerSeat?: string[]; afterRestart?: boolean }) => {
      try {
        const decl = readDeclaration(opts.file);
        for (const w of decl.warnings) console.error(w);
        if (!decl.config) { console.error(decl.errors.join('\n')); process.exitCode = 2; return; }
        let config = decl.config;
        if (opts.host) {
          const { retargetFederationForHost } = await import('../federation/hq-retarget.js');
          config = retargetFederationForHost(config, opts.host);
        }
        const policy = loadPolicy();
        const { effectiveInstanceRoot } = await import('../instance/resolve.js');
        const stateRoot = effectiveInstanceRoot();
        const { elsFederationDoors } = await import('./els-cli.js');
        const { requestEls } = await import('../els/client.js');
        const { elsSocketPath } = await import('../els/server.js');
        const { lazyReopenStatePath } = await import('../els/core.js');
        if (!opts.dryRun) elsFederationDoors.adoptOwner();
        const ask = async (r: import('../els/server.js').ElsRequest) => { const x = await requestEls(elsSocketPath(), r); return x.exitCode ? x.message : null; };
        const { spawnElanousSync } = await import('../instance/spawn-elanous.js');
        const self = (args: string[]) => { const r = spawnElanousSync(args, { stateDir: stateRoot, encoding: 'utf8', timeout: 120_000 }); return r.status === 0 ? null : (String(r.stderr || r.stdout || '') || `exit ${r.status}`).trim().split('\n').pop()!; };
        const opened = new Set<string>();
        const { federationUp, upLedgerPath } = await import('../federation/up.js');
        const eagerSeats = opts.eagerSeat ?? [];
        const lazyPath = lazyReopenStatePath(stateRoot);
        const result = await federationUp(config, {
          observe: () => observeLive(config, stateRoot),
          registerLoop: async (agent) => {
            const { readAgents } = await import('../kit/supervisor-index/owners.js');
            const a = readAgents(REPO).find(x => x.id === agent);
            if (!a?.trigger) return `${agent}: no wake.registered_as in its agent.yaml`;
            const reg = await import('../loops/trigger-registry.js');
            const db = reg.openTriggerRegistry(stateRoot);
            try {
              const r = reg.registerTrigger(db, reg.readTriggerDecl(join('graphs', 'triggers', `${a.trigger}.yaml`), REPO), { update: true });
              if (r.row.stage === 'retired') reg.setTriggerStage(db, r.row.graphId, 'live');
              return null;
            } finally { db.close(); }
          },
          openLoopView: async (agent, space) => self(['side', 'loop', 'open', agent, '--ws', space]),
          openSeat: async (step: Extract<UpStep, { kind: 'seat' }>) => {
            if (step.host === 'local') {
              const e = await ask({ op: 'new', ws: step.space, cwd: step.cwd, title: step.seat, command: step.command, uniqueSeat: step.seat });
              if (!e) opened.add(step.seat.toUpperCase());
              return e;
            }
            return self(['side', 'new', '--host', step.host, '--ws', step.space, '--cwd', step.cwd, '--title', step.seat, '--', ...step.command]);
          },
          moveTab: (tab, space) => ask({ op: 'move-tab', tab, ws: space }),
          closePane: (pane) => ask({ op: 'close', pane, confirmed: true }),
          closeSpace: (id) => ask({ op: 'close-workspace', ws: id, confirmed: true }),
          print: (line) => console.log(line),
          pause: async (step) => {
            if (step.host !== 'local') return;
            const sec = loadavg()[1]! > policy.loadThreshold ? policy.openGapHighLoadSec : policy.openGapSec;
            await new Promise(r => setTimeout(r, sec * 1000));
          },
        }, {
          ...(opts.dryRun ? { dryRun: true } : {}),
          policy: {
            keepSpaces: policy.keepSpaces,
            ...(opts.lazyHands ? { lazyHands: true } : {}),
            ...(eagerSeats.length ? { eagerSeats } : {}),
          },
          ledger: upLedgerPath(stateRoot),
          stateRoot,
          ...(opts.lazyHands ? { lazyStatePath: lazyPath } : {}),
          ...(opts.afterRestart ? { recordRestart: true } : {}),
        });
        if (opened.size) await elsFederationDoors.syncSeatRegistry(opened);
        process.exitCode = result.exitCode;
      } catch (e) { console.error(`federation up: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
}

function launchdPids(): Map<string, string> {
  const r = spawnSync('launchctl', ['list'], { encoding: 'utf8', timeout: 20_000 });
  const out = new Map<string, string>();
  for (const line of (r.stdout ?? '').split('\n').slice(1)) { const [pid, , label] = line.split('\t'); if (label) out.set(label.trim(), pid!.trim()); }
  return out;
}

async function observeLive(config: WorkspaceConfig, stateRoot: string): Promise<Observed> {
  const listing = await liveListing();
  const pids = launchdPids();
  const services: Record<string, { up: boolean; detail?: string }> = {};
  for (const [name, s] of Object.entries(config.services ?? {})) {
    const pid = pids.get(s.launchd);
    services[name] = pid === undefined ? { up: false, detail: `${s.launchd} not loaded` } : /^\d+$/.test(pid) ? { up: true } : { up: false, detail: `${s.launchd} loaded · not running` };
  }
  const { TRIGGER_TICK_MARKER } = await import('../loops/trigger-cli.js');
  const { findTickDriverLine } = await import('../kit/judge-queue/presence.js');
  const cron = spawnSync('crontab', ['-l'], { encoding: 'utf8', timeout: 10_000 });
  const tickDriverLine = cron.status === 0 ? findTickDriverLine(cron.stdout ?? '', stateRoot, TRIGGER_TICK_MARKER) : null;
  const tickDriver = tickDriverLine !== null;
  const { readAgents } = await import('../kit/supervisor-index/owners.js');
  const agents = readAgents(REPO);
  const { loopRowsForListing } = await import('../els/federation-client.js');
  const rows = await loopRowsForListing(listing as { panes?: unknown[]; workspaces?: unknown[] });
  const byAgent = new Map(('loops' in rows ? rows.loops as { agent: string; state: string; lastTickAgeMin: number | null }[] : []).map(r => [r.agent, r]));
  const reg = await import('../loops/trigger-registry.js');
  const db = reg.openTriggerRegistry(stateRoot);
  let triggers: { graphId: string; stage: string }[] = [];
  try { triggers = reg.listTriggers(db); } finally { db.close(); }
  const loops: Record<string, Observed['loops'][string]> = {};
  for (const a of agents) {
    const t = a.trigger ? triggers.find(x => x.graphId === a.trigger) : undefined;
    const row = byAgent.get(a.id);
    loops[a.id] = { registered: !!t && t.stage !== 'retired', state: row?.state ?? 'unknown', ageMin: row?.lastTickAgeMin ?? null, names: [a.address, ...(a.voices ?? [])] };
  }
  const localHost = listing.hosts?.find(h => h.reach === 'local')?.name ?? (await import('../els/server.js')).elsHostName();
  return { localHost, services, tickDriver, ...(tickDriverLine ? { tickDriverLine } : {}), loops, workspaces: (listing.workspaces ?? []).map(w => ({ id: w.id, name: w.name, ...(w.host ? { host: w.host } : {}) })), panes: listing.panes ?? [] };
}
