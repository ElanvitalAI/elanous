import { Database } from 'bun:sqlite';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { effectiveInstanceRoot, normRoot } from '../instance/resolve.js';
import { CARD_ID_RE, cardsRoot } from '../loop-agent/card.js';
import { hasBody, BESPOKE_AGENTS } from '../loop-agent/registry.js';
import { agentGoalPath, agentYamlBesideTrigger } from '../loop-agent/v3/agent-trigger.js';
import type { CompiledAgent } from '../loop-agent/v3/agent-yaml.js';
import { nodeKind } from '../loop-agent/v3/node-kinds.js';
import { isLiveWakeUniverse, isLocalWakeHost, resolveElsSeat, resolveHerdrSeatLiveness, resolveRemoteSeatLiveness, resolveSeatStateRoot } from '../loops/msg-wake.js';
import { readSeatRegistryV2, seatRegistryPath, type SeatRegistryEntryV2 } from '../loops/seat-registry.js';
import { listTriggers, triggerRegistryPath, type TriggerRow } from '../loops/trigger-registry.js';
import { loadOrgMap, orgParentOf, type OrgMap, type OrgRole } from './org-map.js';
import { bundledAgentDir, manifestLoopAgents } from '../plugins/install/loop-agents.js';
import { listInstalledPlugins } from '../plugins/install/plugin-install.js';
import { isOrgAuthority, type OrgAuthority, type OrgRegistryRow, type OrgRegistrySnapshot } from './org-contract.js';

interface OrgRegistrySources {
  seatRoot?: string;
  packageRoot?: string;
  seatActive?: (seat: SeatRegistryEntryV2) => boolean | Promise<boolean>;
  now?: Date;
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function yaml(file: string): Record<string, unknown> | undefined {
  let text: string;
  try { text = readFileSync(file, 'utf8'); }
  catch (error) { if (missing(error)) return undefined; throw error; }
  const value: unknown = parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid YAML mapping in ${file}`);
  return value as Record<string, unknown>;
}

function triggerRows(stateRoot: string): TriggerRow[] {
  const file = triggerRegistryPath(stateRoot);
  try { statSync(file); }
  catch (error) { if (missing(error)) return []; throw error; }
  const db = new Database(file, { readonly: true });
  try { return listTriggers(db).filter(row => row.stage !== 'retired'); }
  finally { db.close(); }
}

function catalog(root: string, stateRoot: string): Set<string> {
  const ids = new Set<string>();
  const cards = cardsRoot(root);
  let dirs: string[];
  try { dirs = readdirSync(cards); }
  catch (error) { if (!missing(error)) throw error; dirs = []; }
  for (const id of dirs.filter(id => CARD_ID_RE.test(id))) {
    if (yaml(join(cards, id, 'agent.yaml')) ?? yaml(join(cards, id, 'goal.yaml'))) ids.add(id);
  }
  for (const plugin of listInstalledPlugins(stateRoot)) {
    for (const agent of manifestLoopAgents(plugin.path)) {
      if (CARD_ID_RE.test(agent.id) && yaml(join(bundledAgentDir(plugin.path, agent), 'agent.yaml'))) ids.add(agent.id);
    }
  }
  return ids;
}

function fromAgent(row: TriggerRow, file: string): string | undefined {
  if (row.loopAgent !== undefined) {
    if (!CARD_ID_RE.test(row.loopAgent)) throw new Error(`Invalid loop agent in trigger row ${row.graphId}`);
    return row.loopAgent;
  }
  // Older declarations can recover their agent identity from the shim or the canonical tick goal.
  if (!row.supervisor || !CARD_ID_RE.test(row.supervisor)) return;
  const definition = yaml(file);
  if (!definition) return row.goal.path === agentGoalPath(row.supervisor) ? row.supervisor : undefined;
  const shim = definition.loop as { from_agent?: unknown } | undefined;
  return typeof shim?.from_agent === 'string' && CARD_ID_RE.test(shim.from_agent) ? shim.from_agent : undefined;
}

function loopActive(row: TriggerRow, now: Date): boolean {
  if (row.stage !== 'live' || (row.lastStatus !== 'done' && row.lastStatus !== 'running')) return false;
  const at = row.lastAt ? Date.parse(row.lastAt) : NaN;
  const age = now.getTime() - at;
  return age >= 0 && age <= row.staleAfterMin * 60_000;
}

async function liveSeat(seat: SeatRegistryEntryV2): Promise<boolean> {
  const tmux = seat.session === `seat-${seat.address}`;
  const els = await resolveElsSeat(seat.address, {}, {
    host: seat.host, wake: tmux ? 'tmux' : 'none', source: 'seat-registry',
  });
  if (els.liveness?.state === 'live') return true;
  const other = isLocalWakeHost(seat.host)
    ? await resolveHerdrSeatLiveness(seat.address)
    : await resolveRemoteSeatLiveness(seat.address, seat.host);
  return other?.state === 'live';
}

function legacySeatAuthority(role: OrgRole | undefined): OrgAuthority {
  switch (role) {
    case 'coo': case 'cto': case 'cmo': case 'cxo': case 'leader': case 'judge': return 'coordinator';
    default: return 'hand';
  }
}

function loopL0(agent: Record<string, unknown> | undefined, owner: string, org: OrgMap): string {
  const supervisor = agent?.supervisor as CompiledAgent['supervisor'] | undefined;
  const address = (agent?.identity as { address?: unknown } | undefined)?.address;
  const self = typeof address === 'string' ? address.toUpperCase() : undefined;
  if (self && supervisor?.liaison === 'up') return orgParentOf(org, self);
  const recipient = supervisor?.seat ?? (supervisor?.duty ? org.duties[supervisor.duty] : undefined) ?? owner;
  return self && self === recipient.toUpperCase() ? orgParentOf(org, self) : recipient;
}

/** Read the seat and trigger registries without mutating them. Liveness only colors an existing registry row. */
export async function readOrgRegistry(stateRoot: string, sources: OrgRegistrySources = {}): Promise<OrgRegistrySnapshot> {
  const root = sources.packageRoot ?? resolve(import.meta.dir, '../..');
  const matchingInstance = normRoot(stateRoot) === normRoot(effectiveInstanceRoot());
  const seatRoot = sources.seatRoot ?? (matchingInstance ? resolveSeatStateRoot() : join(stateRoot, 'seat-state'));
  const seats = readSeatRegistryV2(seatRegistryPath(seatRoot));
  if (seats.status === 'invalid') throw new Error(`Seat registry read failed: ${seats.reason}`);
  const triggers = triggerRows(stateRoot);
  const definitions = catalog(root, stateRoot);
  const now = sources.now ?? new Date();
  const live = matchingInstance && !sources.seatRoot && isLiveWakeUniverse();
  const { org, errors } = loadOrgMap(live ? {} : { cwd: root, home: root });
  if (errors.length) throw new Error(`Organization policy read failed: ${errors.join('; ')}`);
  const seatActive = sources.seatActive ?? (live ? liveSeat : () => false);
  const rows: OrgRegistryRow[] = await Promise.all((seats.status === 'ready' ? seats.registry.seats : []).map(async (seat) => ({
    id: seat.address, kind: 'seat', authority: seat.authority ?? legacySeatAuthority(org.seats[seat.address]?.role),
    l0: orgParentOf(org, seat.address), active: await seatActive(seat),
  })));
  for (const row of triggers) {
    const file = resolve(root, row.file);
    const id = fromAgent(row, file);
    if (!id) continue;
    const agentFile = agentYamlBesideTrigger(file, id);
    const agent = yaml(agentFile);
    if (agent && agent.authority !== undefined && !isOrgAuthority(agent.authority) && (typeof agent.authority !== 'object' || agent.authority === null || Array.isArray(agent.authority))) {
      throw new Error(`Invalid authority profile in ${agentFile}`);
    }
    definitions.add(id);
    const body = agent?.body as { entry_node?: unknown; nodes?: Array<{ node_id: unknown; kind: unknown }> } | undefined;
    const entry = Array.isArray(body?.nodes) ? body.nodes.find(node => node?.node_id === body?.entry_node) : undefined;
    const hasEntry = typeof entry?.kind === 'string' && !!nodeKind(entry.kind);
    const legacyBody = !!yaml(join(dirname(agentFile), 'goal.yaml')) && (hasBody(id) || Object.hasOwn(BESPOKE_AGENTS, id));
    const runnable = hasEntry || legacyBody;
    rows.push({
      id: row.graphId, kind: 'loop',
      authority: isOrgAuthority(agent?.authority) ? agent.authority : 'supervisor',
      l0: loopL0(agent, row.owner, org),
      active: runnable && loopActive(row, now), ...(runnable ? { definitionId: id } : {}),
    });
  }
  return { rows, definitions: [...definitions].sort() };
}
