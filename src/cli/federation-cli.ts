// `eln federation export | up | lint` — FEDERATION-ONE-SHOT-UP (대표 11-30 16:0x). federation.yaml is the one declaration of the
// federation (hosts · spaces · seats · loops · services · org); everything else is derived from it or checked against it.
//   export  the live world → a federation.yaml draft on stdout (or --out) for a person to review · what the declaration already says wins
//   up      apply the declaration idempotently: services → loop bodies (⊕ view tabs) → seat tabs (OP → coordinators → the rest) → empty spaces
//           (--dry-run = the plan only) · one line per step ⊕ <state>/federation/up.jsonl
//   lint    drift between federation.yaml and org-map · seat-roles.yaml · addresses.yaml · graphs/loop-agents ⊕ the liaison map (exit 1 on an error)
import { lintFlowTick } from '../federation/flow-kpi.js';
import type { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { WorkspaceConfig } from '../els/workspace-config.js';
import { elsHostsPath, loadHostRegistry, type HostRegistry } from '../els/hosts.js';
import type { LintFinding } from '../federation/lint.js';
import type { Observed, ObservedPane, UpStep } from '../federation/up-plan.js';

const REPO = resolve(import.meta.dir, '../..');

interface UpPolicyFile { keepSpaces: string[]; openGapSec: number; openGapHighLoadSec: number; loadThreshold: number; servicesSeed: Record<string, { launchd: string }> }
export function parseFederationUpPolicy(text: string): UpPolicyFile {
  const raw = parse(text) as Record<string, unknown> | null;
  if (!raw || raw.version !== 1) throw new Error('federation-up policy: version must be 1');
  const num = (k: string) => { const v = raw[k]; if (typeof v !== 'number' || v < 0) throw new Error(`federation-up policy: ${k} must be a number ≥ 0`); return v; };
  const keep = raw.keep_spaces;
  if (!Array.isArray(keep) || !keep.every(x => typeof x === 'string')) throw new Error('federation-up policy: keep_spaces must be a list of space names');
  const seed = raw.services_seed;
  if (!seed || typeof seed !== 'object' || Array.isArray(seed) || !Object.values(seed).every(v => typeof v === 'string')) throw new Error('federation-up policy: services_seed must map a name to a launchd label');
  return { keepSpaces: keep as string[], openGapSec: num('open_gap_sec'), openGapHighLoadSec: num('open_gap_high_load_sec'), loadThreshold: num('load_threshold'),
    servicesSeed: Object.fromEntries(Object.entries(seed as Record<string, string>).map(([k, v]) => [k, { launchd: v }])) };
}
const loadPolicy = () => parseFederationUpPolicy(readFileSync(join(REPO, 'graphs', 'policies', 'federation-up.yaml'), 'utf8'));

type Listing = { hosts?: { name: string; reach: string }[]; workspaces?: { id: string; name: string; host?: string }[]; panes?: (ObservedPane & { cwd?: string; address?: string })[] };

async function liveListing(): Promise<Listing> {
  const { elsFederationDoors } = await import('./els-cli.js');
  const r = await elsFederationDoors.list();
  if (r.exitCode !== 0) throw new Error(`els ls: ${r.message}`);
  const parsed = JSON.parse(r.message) as Listing;
  // a pane row names its workspace by name and carries the space id in its address `host:w…/t…/p…`
  parsed.panes = (parsed.panes ?? []).map(p => ({ ...p, workspaceId: /:(w[0-9a-f]+)\//.exec(p.address ?? '')?.[1] ?? p.workspaceId }));
  return parsed;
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
  const cron = spawnSync('crontab', ['-l'], { encoding: 'utf8', timeout: 10_000 });
  const tickDriver = (cron.stdout ?? '').split('\n').some(l => !l.trim().startsWith('#') && l.includes(TRIGGER_TICK_MARKER));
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
  return { localHost, services, tickDriver, loops, workspaces: (listing.workspaces ?? []).map(w => ({ id: w.id, name: w.name, ...(w.host ? { host: w.host } : {}) })), panes: listing.panes ?? [] };
}

function readDeclaration(path?: string): { path?: string; config?: WorkspaceConfig; errors: string[]; warnings: string[]; raw?: Record<string, unknown> | null } {
  const wc = require('../els/workspace-config.js') as typeof import('../els/workspace-config.js');
  const file = path ?? wc.findWorkspaceFile(process.cwd(), homedir());
  if (!file || !existsSync(file)) return { errors: ['no federation.yaml (elanous config dir) — eln federation export > it first'], warnings: [] };
  const text = readFileSync(file, 'utf8');
  return { path: file, ...wc.parseWorkspaceConfig(text, file, homedir()), raw: parse(text) as Record<string, unknown> | null };
}

export function registerFederationCommands(program: Command): void {
  const fed = program.command('federation').description('federation.yaml — the one declaration of hosts · spaces · seats · loops · services: export · up · lint');

  fed.command('export').description('Write a federation.yaml draft from the live world (els ls · loop agents) — what the declaration already says wins · no secrets')
    .option('--file <path>', 'the declaration to start from (default: the federation.yaml els reads)')
    .option('--out <path>', 'write here instead of stdout (never the live declaration — review it, then copy)')
    .action(async (opts: { file?: string; out?: string }) => {
      try {
        const decl = readDeclaration(opts.file);
        if (opts.out && decl.path && resolve(opts.out) === resolve(decl.path)) throw new Error('--out is the live declaration — write a draft elsewhere and review it');
        const listing = await liveListing();
        const { loopRowsForListing } = await import('../els/federation-client.js');
        const rows = await loopRowsForListing(listing as { panes?: unknown[]; workspaces?: unknown[] });
        const { liveSeatRoles } = await import('../kit/seat-area/index.js');
        const roles = liveSeatRoles().policy;
        const { federationExportYaml } = await import('../federation/export.js');
        const text = federationExportYaml({
          base: decl.raw ?? null, hosts: listing.hosts ?? [], workspaces: listing.workspaces ?? [], panes: listing.panes ?? [],
          loops: 'loops' in rows ? rows.loops as { agent: string; address: string; workspace: string; viewTab: string | null }[] : [],
          ...(roles.hands && roles.naming ? { hands: { home: roles.hands.homeWorkspace, prefix: roles.naming.hand.prefix } } : {}),
          services: loadPolicy().servicesSeed, home: homedir(), rnrDuties: rnrDuties(), now: new Date().toISOString(),
        }, `federation.yaml draft · eln federation export · ${new Date().toISOString()}\nfrom: ${decl.path ?? '(no declaration)'} ⊕ els ls ⊕ graphs/loop-agents — review, then copy over the live declaration\napply: eln federation lint && eln federation up --dry-run && eln federation up`);
        if (opts.out) { mkdirSync(dirname(opts.out), { recursive: true }); writeFileSync(opts.out, text); console.log(`federation export → ${opts.out}`); }
        else process.stdout.write(text);
      } catch (e) { console.error(`federation export: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });

  fed.command('cadence').description('1-hour cadence compliance (graphs/policies/fed-cadence.yaml): coordinator report arrival · 4-line format · COS brief · OP bulletin · OP inbound/h — read-only')
    .option('--hours <n>', 'hours of ledger to score', '24')
    .option('--json', 'the full report as JSON')
    .option('--line', 'the one fed-board line only')
    .option('--db <path>', 'msg ledger file (default: this host\'s state root — on a remote hand the real ledger is on HQ)')
    .action(async (opts: { hours: string; json?: boolean; line?: boolean; db?: string }) => {
      try {
        const hours = Number(opts.hours);
        if (!(hours > 0 && hours <= 24 * 7)) throw new Error('--hours: 1..168');
        const { liveCadence } = await import('../kit/fed-cadence/live.js');
        const { cadenceLine } = await import('../kit/fed-cadence/index.js');
        const { policy, report } = liveCadence(hours, Date.now(), opts.db);
        if (opts.json) { console.log(JSON.stringify({ ...report, line: cadenceLine(report, policy) }, null, 2)); return; }
        console.log(cadenceLine(report, policy));
        if (opts.line) return;
        for (const a of report.alerts.slice(-20)) console.log(`  ⚠ ${a}`);
        if (report.whyCard.length) { console.log('COS «왜?» 카드:'); for (const w of report.whyCard.slice(-10)) console.log(`  ❓ ${w}`); }
      } catch (e) { console.error(`federation cadence: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });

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
          ...(opts.lazyHands ? { lazyStatePath: lazyPath } : {}),
          ...(opts.afterRestart ? { recordRestart: true } : {}),
        });
        if (opened.size) await elsFederationDoors.syncSeatRegistry(opened);
        process.exitCode = result.exitCode;
      } catch (e) { console.error(`federation up: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });

  fed.command('lint').description('Check federation.yaml against ELS hosts and organization registries (exit 1 on an error)')
    .option('--file <path>', 'the declaration (default: the federation.yaml els reads)')
    .option('--json', 'JSON rows')
    .action(async (opts: { file?: string; json?: boolean }) => {
      const { effectiveInstanceRoot } = await import('../instance/resolve.js');
      const root = effectiveInstanceRoot();
      const findings = [...await federationLintLive(opts.file), ...coordinatorTickLint(root), ...retiredLiveAgentLint(root)];
      if (opts.json) console.log(JSON.stringify(findings, null, 2));
      else { for (const f of findings) console.log(`${f.level === 'error' ? '✗' : '⚠'} ${f.code} · ${f.message}`); const stages = stageLedgerSummaryLine(); if (stages) console.log(stages); console.log(`federation lint: ${findings.filter(f => f.level === 'error').length} error · ${findings.filter(f => f.level === 'warning').length} warning`); }
      if (findings.some(f => f.level === 'error')) process.exitCode = 1;
    });
}

/** Compare the on-disk peer list before ELS can fill missing entries from the declaration. */
export function lintElsPeers(config: WorkspaceConfig, registry: HostRegistry): LintFinding[] {
  const authority = config.hq?.authorityLocation?.toLowerCase();
  const declared = new Set(Object.entries(config.hosts)
    .filter(([name, host]) => name.toLowerCase() !== authority && host.ssh.toLowerCase() !== authority)
    .map(([name]) => name));
  const registered = new Set(registry.hosts.filter(host => host.kind !== 'herdr').map(host => host.name));
  const missing = [...declared].filter(name => !registered.has(name)).sort();
  const unexpected = [...registered].filter(name => !declared.has(name)).sort();
  const details = [
    ...(registry.problem ? [registry.problem] : []),
    ...registry.rejected,
    ...(missing.length ? [`missing peers: ${missing.join(', ')}`] : []),
    ...(unexpected.length ? [`unexpected peers: ${unexpected.join(', ')}`] : []),
  ];
  return details.length ? [{
    level: 'error', code: 'els-hosts-drift',
    message: `els/hosts.json differs from federation.yaml remote hosts (${details.join(' | ')})`,
  }] : [];
}

/** RNR-MAP-ONE-SOURCE: org duty → the A of the R&R domain that names it (export fills an undeclared duty from here). */
function rnrDuties(): Record<string, string> {
  const k = require('../kit/liaison/index.js') as typeof import('../kit/liaison/index.js');
  const map = k.loadLiaisonMap();
  const out: Record<string, string> = {};
  for (const d of map?.rnr.domains.values() ?? []) if (d.duty && d.A.length === 1 && out[d.duty] === undefined) out[d.duty] = d.A[0]!;
  return out;
}

/** The lint over the live readers — `eln org` and the org-change kit call this after a change. */
export async function federationLintLive(file?: string): Promise<import('../federation/lint.js').LintFinding[]> {
  const decl = readDeclaration(file);
  if (!decl.config) return decl.errors.map(message => ({ level: 'error' as const, code: 'declaration', message }));
  const { mergeOrg, LOOP_AGENT_ROLES } = await import('../org/org-map.js');
  const org = mergeOrg((decl.raw as { org?: unknown } | null)?.org).org;
  const { liveSeatRoles } = await import('../kit/seat-area/index.js');
  const roles = liveSeatRoles().policy;
  const { readMailAddressBook } = await import('../kit/mail-door/addresses.js');
  const book = readMailAddressBook();
  const { readAgents } = await import('../kit/supervisor-index/owners.js');
  const { lintFederationDrift, lintRemoteHostInventory } = await import('../federation/lint.js');
  const { effectiveInstanceRoot } = await import('../instance/resolve.js');
  const { elsHostName } = await import('../els/protocol.js');
  const { elanousStateRoot } = await import('../autopilot/state-paths.js');
  return [
    ...lintRemoteHostInventory(decl.config, elsHostName(), loadHostRegistry(elsHostsPath(effectiveInstanceRoot()))),
    ...decl.warnings.map(message => ({ level: 'warning' as const, code: 'declaration', message })),
    ...lintElsPeers(decl.config, loadHostRegistry(elsHostsPath(elanousStateRoot()))),
    ...lintFederationDrift({
      config: decl.config, org, nonTabRoles: [...LOOP_AGENT_ROLES, 'proxy'],
      seatRoles: { exact: roles.seats.filter(s => !/[*?[]/.test(s.key)).map(s => ({ seat: s.key, kind: s.rule.kind })), ...(roles.hands ? { handsHome: roles.hands.homeWorkspace } : {}), ...(roles.naming ? { handPrefix: roles.naming.hand.prefix } : {}) },
      deadAddresses: [...book.rows.keys()], // every row is answer: none or forward — nobody answers there as a seat
      loopAgents: readAgents(REPO).map(a => ({ id: a.id, address: a.address, ...(a.voices ? { voices: a.voices } : {}) })),
    }),
    ...liaisonLint(org, book),
    ...opInboundBudgetLint(),
  ];
}

/** TRIGGER-REVIVE-DOOR: a loop agent that starts live while its trigger row is retired never ticks (12-09 tc/ux/mk-super-agent). */
function retiredLiveAgentLint(stateRoot: string): import('../federation/lint.js').LintFinding[] {
  const reg = require('../loops/trigger-registry.js') as typeof import('../loops/trigger-registry.js');
  const { parse } = require('yaml') as typeof import('yaml');
  const { readdirSync, existsSync } = require('node:fs') as typeof import('node:fs');
  if (!existsSync(reg.triggerRegistryPath(stateRoot))) return [];
  const dir = join(REPO, 'graphs', 'loop-agents');
  const agents = readdirSync(dir).filter(id => !id.startsWith('_')).flatMap(id => {
    try {
      const y = parse(readFileSync(join(dir, id, 'agent.yaml'), 'utf8')) as { levels?: { start?: unknown }; wake?: { registered_as?: unknown } };
      return [{ id, trigger: typeof y.wake?.registered_as === 'string' ? y.wake.registered_as : id, levelStart: typeof y.levels?.start === 'string' ? y.levels.start : null }];
    } catch { return []; }
  });
  const db = reg.openTriggerRegistry(stateRoot);
  try { return reg.retiredLiveAgentFindings(reg.listTriggers(db), agents); } finally { db.close(); }
}

function coordinatorTickLint(stateRoot: string): import('../federation/lint.js').LintFinding[] {
  const { loadLiaisonMap, readLoopAgentFacts } = require('../kit/liaison/index.js') as typeof import('../kit/liaison/index.js');
  const map = loadLiaisonMap();
  const agents = readLoopAgentFacts(REPO).flatMap(agent => {
    const expected = map?.actors.get(agent.address)?.primaryKpi ??
      (agent.id === 'tc-super-agent' ? agent.declaredKpis?.[0]?.name : undefined);
    return expected ? [{ id: agent.id, address: agent.address, expected }] : [];
  });
  agents.push({ id: 'fleet-conductor', address: 'fleet-conductor', expected: 'fleet_goals_to_pr_ratio' });
  return agents.flatMap(({ id, address, expected }) => {
    let tick: unknown;
    try { tick = JSON.parse(readFileSync(join(stateRoot, 'loop-agents', id, 'last-tick.json'), 'utf8')); } catch { /* missing or unreadable */ }
    return lintFlowTick(address, expected, tick);
  });
}

/** COS-LOOP-V4 PR-3: graphs/policies/op-inbound-budget.yaml — refused table · expired guard · an exceptions kind decision-routing lacks. */
function opInboundBudgetLint(nowMs = Date.now()): import('../federation/lint.js').LintFinding[] {
  const ob = require('../kit/mail-door/op-inbound-budget.js') as typeof import('../kit/mail-door/op-inbound-budget.js');
  const dr = require('../kit/decision-routing/index.js') as typeof import('../kit/decision-routing/index.js');
  let text: string;
  try { text = readFileSync(ob.OP_INBOUND_BUDGET_FILE, 'utf8'); } catch { return [{ level: 'warning', code: 'op-inbound-budget', message: `${ob.OP_INBOUND_BUDGET_FILE} unreadable — senders mail OP as before` }]; }
  const routing = dr.loadDecisionRouting();
  return ob.lintOpInboundBudget(text, nowMs, routing ? new Set(routing.kinds.keys()) : null)
    .map(f => ({ level: f.level === 'error' ? 'error' as const : 'warning' as const, code: f.code, message: f.line }));
}

/** LIAISON-MAP (E): graphs/policies/liaison-map.yaml against addresses.yaml · org-map · graphs/loop-agents · throughput-targets.yaml. */
function liaisonLint(org: import('../org/org-map.js').OrgMap, book: import('../kit/mail-door/addresses.js').MailAddressBook): import('../federation/lint.js').LintFinding[] {
  const k = require('../kit/liaison/index.js') as typeof import('../kit/liaison/index.js');
  let text: string;
  try { text = readFileSync(k.LIAISON_MAP_PATH, 'utf8'); } catch { return [{ level: 'error', code: 'liaison-map', message: `${k.LIAISON_MAP_PATH} unreadable` }]; }
  const { map, errors } = k.parseLiaisonMap(text);
  if (!map) return errors.map(message => ({ level: 'error' as const, code: 'liaison-map', message }));
  let targetKeys: string[] = [];
  try { targetKeys = Object.keys((parse(readFileSync(join(REPO, map.kpiTree.targets), 'utf8')) as { targets?: Record<string, unknown> } | null)?.targets ?? {}); } catch { /* kpi-root reports it */ }
  const loopAgents = k.readLoopAgentFacts(REPO, duty => org.duties[duty] ?? null);
  const { DEFAULT_ORG } = require('../org/org-map.js') as typeof import('../org/org-map.js');
  return [
    ...k.lintLiaisonMap({
      map, targetKeys, orgSeats: Object.keys(org.seats),
      deadOrForwarded: new Map([...book.rows.values()].map(r => [r.address, r.forward ?? r.automation ?? ''])),
      loopAgents,
    }),
    // RNR-MAP-ONE-SOURCE: the R&R map against the KPI tree · events · federation.yaml duties/spaces · the org-map defaults
    ...k.lintRnr({ map, loopKpis: new Map(loopAgents.map(l => [l.address.toUpperCase(), Object.keys(l.kpis)])), org, defaultOrg: DEFAULT_ORG }),
    // STAGE-LEDGER-1TO1: 단계 ↔ 원장 ↔ 주인 1:1:1 — graphs/policies/stage-ledger/*.yaml against the map's rnr A per stage
    ...stageLedgerLint(map).findings,
    // PIPELINE-RNR-ONE-STREAM: graphs/contracts/pipeline.yaml against the map (A · KPI measure · up) · decision-routing · agent.yaml · stage-slots
    ...(require('../kit/pipeline/live.js') as typeof import('../kit/pipeline/live.js')).pipelineLintFindings(map, REPO),
  ];
}

/** STAGE-LEDGER-1TO1 (§3a): the stage-ledger YAMLs ⊕ chain.yaml against the liaison map (findings ⊕ one row per stage). */
function stageLedgerLint(map: import('../kit/liaison/index.js').LiaisonMap): import('../kit/stage-ledger/lint.js').StageLedgerLintResult {
  const s = require('../kit/stage-ledger/lint.js') as typeof import('../kit/stage-ledger/lint.js');
  return s.lintStageLedgers(s.readStageLedgerLintInput(s.liaisonStageFacts(map.rnr.domains.values()), s.stagePolicyDir(REPO)));
}

/** The «단계 원장 1:1:1 n/8 …» footer of `eln federation lint` (null = the liaison map does not parse — its lint already says so). */
function stageLedgerSummaryLine(): string | null {
  const k = require('../kit/liaison/index.js') as typeof import('../kit/liaison/index.js');
  let text: string;
  try { text = readFileSync(k.LIAISON_MAP_PATH, 'utf8'); } catch { return null; }
  const { map } = k.parseLiaisonMap(text);
  if (!map) return null;
  const s = require('../kit/stage-ledger/lint.js') as typeof import('../kit/stage-ledger/lint.js');
  return s.stageLedgerSummary(stageLedgerLint(map).rows);
}
