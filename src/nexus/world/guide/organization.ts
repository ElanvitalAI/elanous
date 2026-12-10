// Federation organization graph. YAML declares the edges; tick receipts and
// heartbeat leases provide evidence. Read at observation time so a cached world
// guide cannot hide a death. Missing evidence stays visible in the graph.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { beatLedgerPath, readBeats, staleness, type Beat } from '../../../kit/heartbeat/index.js';
import { mergeOrg } from '../../../org/org-map.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { valueAt } from '../../../loop-agent/v3/listed.js';

type Row = Record<string, unknown>;
type Status = 'alive' | 'zombie' | 'dead' | 'unknown';
const record = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.map(record) : [];
const str = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null;
const strings = (value: unknown): string[] => Array.isArray(value) ? value.map(str).filter((s): s is string => s !== null) : [];
const timestamp = (value: unknown): string | null => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
const numeric = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;
const readJson = (path: string): Row => {
  try { return record(JSON.parse(readFileSync(path, 'utf8'))); } catch { return {}; }
};
const defaultRepo = join(import.meta.dir, '../../../..');
const yamlCache = new Map<string, { fingerprint: string; data: Row }>();

export interface OrganizationNode {
  readonly id: string;
  readonly kind: string;
  readonly goal: string | null;
  readonly owner: string | null;
  readonly deputy: string | null;
  readonly bodies: readonly string[];
  readonly channels: readonly string[];
  readonly kpis: readonly { name: string; value: number | null; observedAt: string | null }[];
  readonly status: Status;
  readonly observedAt: string | null;
  readonly ageMin: number | null;
  readonly basis: string;
}
export interface DependencyEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: string;
  readonly source: string;
}
export interface OrganizationModel {
  readonly asOf: string;
  readonly nodes: readonly OrganizationNode[];
  readonly dependencies: readonly DependencyEdge[];
  readonly gaps: readonly string[];
}

export function readOrganizationModel(stateRoot: string, now = new Date(), repo = defaultRepo): OrganizationModel {
  const gaps: string[] = [];
  const yaml = (path: string, optional = false): Row => {
    try {
      const stat = statSync(path);
      const fingerprint = [stat.ino, stat.mtimeMs, stat.ctimeMs, stat.size].join(':');
      const cached = yamlCache.get(path);
      if (cached?.fingerprint === fingerprint) return cached.data;
      const data = record(parse(readFileSync(path, 'utf8')));
      if (!Object.keys(data).length) { gaps.push(path); return data; }
      yamlCache.set(path, { fingerprint, data });
      return data;
    } catch (error) {
      if (!optional || (error as NodeJS.ErrnoException).code !== 'ENOENT') gaps.push(path);
      return {};
    }
  };
  const policies = join(repo, 'graphs', 'policies');
  const liaison = yaml(join(policies, 'liaison-map.yaml'));
  const actors = record(liaison.actors);
  const federation = yaml(join(stateRoot, 'federation.yaml'), true);
  const org = record(federation.org);
  const seats = new Map(Object.entries(record(org.seats)).map(([id, seat]) => [id.toUpperCase(), seat]));
  const { org: organization, errors: orgErrors } = mergeOrg(org);
  gaps.push(...orgErrors);
  const cardsRoot = join(repo, 'graphs', 'loop-agents');
  const cards = new Map<string, { dir: string; yaml: Row }>();
  try {
    for (const dir of readdirSync(cardsRoot).sort()) {
      const doc = yaml(join(cardsRoot, dir, 'agent.yaml'), true);
      if (Object.keys(doc).length) cards.set((str(record(doc.identity).address) ?? dir).toUpperCase(), { dir, yaml: doc });
    }
  } catch { gaps.push(cardsRoot); }
  const beats = new Map<string, Beat>();
  for (const beat of readBeats(beatLedgerPath(stateRoot))) {
    const previous = beats.get(beat.name);
    if (Date.parse(beat.at) <= now.getTime() && (!previous || Date.parse(beat.at) >= Date.parse(previous.at))) beats.set(beat.name, beat);
  }

  const edges: DependencyEdge[] = [];
  const link = (from: string, to: string | null, kind: string, source: string): void => {
    if (to && from !== to.toUpperCase()) edges.push({ from, to: to.toUpperCase(), kind, source });
  };
  const channels = new Map<string, Set<string>>();
  const channel = (id: string | null, name: string | null): void => {
    if (!id || !name) return;
    const key = id.toUpperCase();
    if (!channels.has(key)) channels.set(key, new Set());
    channels.get(key)!.add(name);
  };
  const pipeline = record(yaml(join(repo, 'graphs', 'contracts', 'pipeline.yaml'), true).stages);
  for (const stage of Object.values(pipeline).map(record)) {
    const owner = str(stage.A)?.toUpperCase();
    if (!owner) continue;
    const input = record(stage.input);
    const output = record(stage.output);
    for (const upstream of strings(input.from)) link(owner, upstream, 'input', 'pipeline.yaml');
    for (const downstream of strings(output.to)) link(downstream.toUpperCase(), owner, 'handoff', 'pipeline.yaml');
    channel(owner, str(input.ledger));
    channel(owner, str(output.ledger));
  }
  const domains = record(record(liaison.rnr).domains);
  for (const domain of Object.values(domains).map(record)) {
    const owner = str(domain.A)?.toUpperCase();
    if (!owner) continue;
    for (const runner of strings(domain.R)) link(owner, runner, 'execution', 'liaison-map.yaml');
    for (const ledger of strings(record(domain.action_rights).ledgers)) channel(owner, ledger);
  }
  const nodes: OrganizationNode[] = [];
  const ids = new Set([...Object.keys(actors), ...seats.keys(), ...cards.keys()].map(id => id.toUpperCase()));
  for (const id of [...ids].sort()) {
    const actor = record(actors[id]);
    const card = cards.get(id);
    const spec = card?.yaml ?? {};
    const agentId = str(record(spec.identity).id) ?? card?.dir ?? id.toLowerCase();
    const home = agentHome(stateRoot, agentId);
    const supervisor = record(spec.supervisor);
    const duty = str(supervisor.duty);
    const owner = str(actor.up) ?? str(supervisor.seat) ?? (duty ? organization.duties[duty] ?? null : null);
    const deputy = str(actor.deputy) ?? str(record(spec.homeostasis).deputy);
    link(id, owner, 'reports-to', card && !actor.up ? 'agent.yaml' : 'liaison-map.yaml');
    for (const target of strings(spec.depends_on)) link(id, target, 'requires', 'agent.yaml');
    for (const target of strings(actor.depends_on)) link(id, target, 'requires', 'liaison-map.yaml');

    const state = readJson(join(home, 'state.json'));
    const tick = readJson(join(home, 'last-tick.json'));
    const files = new Map<string, Row>([['last-tick.json', tick]]);
    const goal = card ? yaml(join(cardsRoot, card.dir, 'goal.yaml'), true) : {};
    const primary = str(record(goal.kpi).name) ?? str(actor.primary_kpi);
    const kpis = new Map<string, OrganizationNode['kpis'][number]>();
    for (const kpi of [...rows(spec.kpis), record(goal.kpi), ...(primary ? [{ name: primary }] : []),
      ...Object.keys(record(actor.kpis)).map(name => ({ name }))]) {
      const name = str(kpi.name);
      if (!name || kpis.has(name)) continue;
      const from = record(kpi.from);
      const file = str(from.file) ?? 'last-tick.json';
      const path = str(kpi.from) ?? str(from.path);
      if (!files.has(file) && basename(file) === file) files.set(file, readJson(join(home, file)));
      const source = files.get(file);
      const value = path ? valueAt(source, path, from.where as Parameters<typeof valueAt>[2])
        : name === primary ? numeric(state.lastKpi) : null;
      kpis.set(name, { name, value, observedAt: path ? timestamp(source?.at) : name === primary ? timestamp(state.lastTickAt) : null });
    }
    const beat = beats.get(`loop:${agentId}`) ?? beats.get(id);
    const healthTick = record(record(spec.homeostasis).tick);
    const healthFile = str(healthTick.file);
    const healthAt = healthFile && basename(healthFile) === healthFile ? readJson(join(home, healthFile)).at : null;
    const firstKpiFile = [...files.values()][1];
    const receiptAt = timestamp(tick.at) ?? timestamp(healthAt) ?? timestamp(firstKpiFile?.at);
    const observedAt = [timestamp(state.lastTickAt), receiptAt, timestamp(beat?.at)]
      .filter((at): at is string => at !== null && Date.parse(at) <= now.getTime()).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
    const level = str(readJson(join(home, 'level.json')).level) ?? str(record(spec.levels).start);
    const retired = seats.get(id) === null || (card && Object.keys(yaml(join(cardsRoot, card.dir, 'RETIRED.yaml'), true)).length > 0);
    const wake = record(record(spec.wake).trigger);
    const cadence = numeric(record(wake.condition).max_wait_min) ?? numeric(actor.sla_min);
    const inferredBeat: Beat | null = observedAt && (!beat || Date.parse(observedAt) > Date.parse(beat.at)) && !beat?.endsAt
      ? { name: agentId, at: observedAt, saw: 0, everyMin: beat?.everyMin ?? cadence ?? 30 }
      : beat ?? null;
    const freshness = staleness(inferredBeat, now);
    const disabled = retired || level === 'off' || (beat?.err === 'level off' && observedAt === beat.at);
    const beatError = !!inferredBeat?.err;
    const status: Status = disabled || freshness.state === 'dead' ? 'dead'
      : freshness.state === 'late' || beatError ? 'zombie'
      : freshness.state === 'fresh' ? 'alive' : 'unknown';

    const body = record(spec.body);
    const bodies = [...new Set([...rows(body.nodes).map(node => str(node.kind)).filter((s): s is string => s !== null),
      ...rows(spec.supervises).map(node => str(node.graph)).filter((s): s is string => s !== null), ...strings(record(record(spec.task).organs).ladder)])];
    for (const action of [...rows(spec.actions), ...rows(spec.acts)]) channel(id, str(action.channel));
    for (const name of strings(spec.channels)) channel(id, name);
    nodes.push({ id, kind: str(actor.kind) ?? (card ? 'elan' : 'seat'), goal: str(spec.goal) ?? str(goal.goal) ?? str(actor.area),
      owner: owner?.toUpperCase() ?? null, deputy: deputy?.toUpperCase() ?? null, bodies, channels: [...(channels.get(id) ?? [])].sort(),
      kpis: [...kpis.values()].sort((a, b) => Number(b.name === primary) - Number(a.name === primary)),
      status, observedAt, ageMin: freshness.ageMin, basis: retired ? 'retired' : disabled ? 'off' : beatError && status === 'zombie' ? 'heartbeat error' : freshness.state });
  }
  // Retain external dependency endpoints so a path can name its producer.
  for (const id of [...new Set(edges.flatMap(e => [e.from, e.to]))].filter(id => !ids.has(id)).sort()) {
    nodes.push({ id, kind: 'external', goal: null, owner: null, deputy: null, bodies: [], channels: [], kpis: [], status: 'unknown', observedAt: null, ageMin: null, basis: 'no declaration' });
  }
  return { asOf: now.toISOString(), nodes, dependencies: edges, gaps };
}

/** Shortest directed dependency path, including each edge's source and type. */
export function dependencyPath(model: OrganizationModel, from: string, to: string): DependencyEdge[] | null {
  const start = from.toUpperCase();
  const target = to.toUpperCase();
  if (!model.nodes.some(n => n.id === start) || !model.nodes.some(n => n.id === target)) return null;
  const queue = [start];
  const visited = new Map<string, DependencyEdge | null>([[start, null]]);
  for (const id of queue) {
    if (id === target) {
      const path: DependencyEdge[] = [];
      for (let edge = visited.get(id); edge; edge = visited.get(edge.from)) path.unshift(edge);
      return path;
    }
    for (const edge of model.dependencies) {
      if (edge.from !== id || visited.has(edge.to)) continue;
      visited.set(edge.to, edge);
      queue.push(edge.to);
    }
  }
  return null;
}

export const ORGANIZATION_SUMMARY_BYTES = 4096;
export function organizationSummary(stateRoot: string, now: Date, repo?: string): string {
  const model = readOrganizationModel(stateRoot, now, repo);
  const priority: Record<Status, number> = { dead: 0, zombie: 1, alive: 2, unknown: 3 };
  const nodes = [...model.nodes].sort((a, b) => priority[a.status] - priority[b.status]);
  const lines = [
    `## Federation world model · ${model.asOf}`,
    `Source gaps: ${model.gaps.length} · full graph: eln world model --json · paths: eln world model query <from> <to>`,
    'Actor | status age | owner/deputy | primary reading',
  ];
  let omitted = 0;
  let bytes = Buffer.byteLength(lines.join('\n'));
  for (const n of nodes) {
    const kpi = n.kpis[0];
    const line = `${n.id} | ${n.status} ${n.ageMin === null ? '?' : `${Math.floor(n.ageMin)}m`} | ${n.owner ?? '-'}/${n.deputy ?? '-'}${kpi ? ` | ${kpi.name}=${kpi.value ?? '?'}` : ''}`;
    const lineBytes = Buffer.byteLength(line) + 1;
    if (bytes + lineBytes <= ORGANIZATION_SUMMARY_BYTES - 100) {
      lines.push(line);
      bytes += lineBytes;
    } else omitted += 1;
  }
  if (omitted) lines.push(`${omitted} more actors in the full graph`);
  return lines.join('\n');
}
