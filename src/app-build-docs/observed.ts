import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** A complete, app-scoped runtime inventory; unavailable observations must reject instead. */
export interface RuntimeInventory {
  readonly state: 'running' | 'asleep';
  readonly nodes: readonly {
    readonly id: string;
    readonly location: string;
    readonly startedAt: string;
    readonly version: string;
  }[];
  readonly requests: readonly { readonly from: string; readonly to: string; readonly count: number }[];
}

const identifier = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(value);
const obj = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const timestamp = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === (value.includes('.') ? value : value.replace('Z', '.000Z'));
};

/** Refresh an app-scoped inventory. The observer is responsible for ownership and completeness. */
export async function writeObservedArchitecture(root: string, observe: () => Promise<RuntimeInventory>): Promise<void> {
  const docs = join(realpathSync(root), 'docs');
  const docsStat = lstatSync(docs);
  if (!docsStat.isDirectory() || docsStat.isSymbolicLink()) throw new Error('Invalid architecture directory');
  const planPath = join(docs, 'architecture.json');
  const planStat = lstatSync(planPath);
  if (!planStat.isFile() || planStat.isSymbolicLink() || planStat.nlink !== 1) throw new Error('Invalid architecture file');
  const planText = readFileSync(planPath, 'utf8');
  const plan: unknown = JSON.parse(planText);
  if (!obj(plan) || !Array.isArray(plan.nodes) || !Array.isArray(plan.edges)) throw new Error('Invalid architecture');
  const planned = new Set<string>();
  for (const node of plan.nodes) {
    if (!obj(node) || !identifier(node.id) || planned.has(node.id)) throw new Error('Invalid architecture node');
    planned.add(node.id);
  }
  const inventory = await observe();
  if (!inventory || !['running', 'asleep'].includes(inventory.state) || !Array.isArray(inventory.nodes) || !Array.isArray(inventory.requests))
    throw new Error('Incomplete runtime inventory');
  if (inventory.state === 'asleep' && (inventory.nodes.length || inventory.requests.length)) throw new Error('Invalid asleep inventory');
  const running = new Map<string, RuntimeInventory['nodes'][number]>();
  for (const node of inventory.nodes) {
    if (!obj(node) || !identifier(node.id) || !identifier(node.location) || !identifier(node.version)
      || !timestamp(node.startedAt) || running.has(node.id))
      throw new Error('Invalid runtime node');
    running.set(node.id, { id: node.id, location: node.location, startedAt: node.startedAt, version: node.version });
  }
  const nodes = [...planned].map(id => {
    const node = running.get(id);
    return node ? { ...node, seen: 'yes' } : { id, seen: 'no', state: inventory.state === 'asleep' ? 'asleep' : 'missing' };
  });
  const extra = [...running.values()].filter(node => !planned.has(node.id)).map(node => ({ ...node, seen: 'extra' }));
  const edges: { from: string; to: string; count: number }[] = [];
  for (const edge of inventory.requests) {
    if (!obj(edge) || !identifier(edge.from) || !identifier(edge.to) || !running.has(edge.from) || !running.has(edge.to)
      || !Number.isSafeInteger(edge.count) || (edge.count as number) < 0) throw new Error('Invalid request metric');
    if ((edge.count as number) > 0) edges.push({ from: edge.from, to: edge.to, count: edge.count as number });
  }
  const dir = docs;
  const currentDocsStat = lstatSync(dir);
  if (!currentDocsStat.isDirectory() || currentDocsStat.isSymbolicLink()
    || currentDocsStat.dev !== docsStat.dev || currentDocsStat.ino !== docsStat.ino) throw new Error('Architecture directory changed');
  const currentPlanStat = lstatSync(planPath);
  if (!currentPlanStat.isFile() || currentPlanStat.isSymbolicLink() || currentPlanStat.nlink !== 1
    || currentPlanStat.dev !== planStat.dev || currentPlanStat.ino !== planStat.ino
    || readFileSync(planPath, 'utf8') !== planText) throw new Error('Architecture changed during observation');
  const temp = join(dir, `.architecture.observed-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, JSON.stringify({ nodes: [...nodes, ...extra], edges }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temp, join(dir, 'architecture.observed.json'));
  } finally { rmSync(temp, { force: true }); }
}
