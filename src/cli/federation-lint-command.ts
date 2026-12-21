import type { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { WorkspaceConfig } from '../els/workspace-config.js';
import { elsHostsPath, loadHostRegistry, type HostRegistry } from '../els/hosts.js';
import { lintFlowTick } from '../federation/flow-kpi.js';
import type { LintFinding } from '../federation/lint.js';
import { readDeclaration, REPO } from './federation-command-inputs.js';

export function registerFederationLint(fed: Command): void {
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
export function lintElsPeers(config: WorkspaceConfig, registry: HostRegistry, perPeer = false): LintFinding[] {
  const authority = config.hq?.authorityLocation?.toLowerCase();
  const declared = new Set(Object.entries(config.hosts)
    .filter(([name, host]) => name.toLowerCase() !== authority && host.ssh.toLowerCase() !== authority)
    .map(([name]) => name));
  const registered = new Set(registry.hosts.filter(host => host.kind !== 'herdr').map(host => host.name));
  const missing = [...declared].filter(name => !registered.has(name)).sort();
  const unexpected = [...registered].filter(name => !declared.has(name)).sort();
  if (perPeer) return [
    ...(registry.problem ? [registry.problem] : []), ...registry.rejected,
    ...missing.map(h => 'missing ' + h), ...unexpected.map(h => 'unexpected ' + h),
  ].map(issue => ({ level: 'error', code: 'els-hosts-drift', message: 'els peers: ' + issue }));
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

/** The lint over the live readers — `eln org` and the org-change kit call this after a change. */
export async function federationLintLive(file?: string, perPeer = false): Promise<import('../federation/lint.js').LintFinding[]> {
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
    ...lintRemoteHostInventory(decl.config, elsHostName(), loadHostRegistry(elsHostsPath(effectiveInstanceRoot())), perPeer),
    ...decl.warnings.map(message => ({ level: 'warning' as const, code: 'declaration', message })),
    ...lintElsPeers(decl.config, loadHostRegistry(elsHostsPath(elanousStateRoot())), perPeer),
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
