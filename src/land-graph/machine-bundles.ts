import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { acquireLock, landHome } from './land-graph.js';
import type { InProcessHandlerRegistry } from '../graph-runner/in-process-registry.js';

export const policy = parse(readFileSync(new URL('../../graphs/policies/machine-bundles.yaml', import.meta.url), 'utf8')) as {
  branch: string; owner: string; adapter: string; timeout_sec: number; busy_ms: number;
  topics: Record<string, { kind: string; match: string }>; requirements: Record<string,string>; paths: Record<string,string>;
};
type Source = { number: number; head: string; files: readonly string[]; title: string; crossRepo?: boolean };
type Result = 'pass' | 'fail' | 'core';
export type Item = Source & { topic: string; key: string; result?: Result };
export interface BundleDoors {
  publish(topic: string, items: Item[]): void;
  measure(topic: string, items: Item[]): Promise<Record<string,Result>>;
  followUp(topic: string, failures: Item[]): void;
}
const file = (root: string) => join(landHome(root), 'machine-bundles.sqlite');
function ledger(root: string) {
  mkdirSync(landHome(root), { recursive: true });
  const db = new Database(file(root), { create: true });
  db.exec('PRAGMA busy_timeout=' + Math.min(10000, Math.max(1, Number(policy.busy_ms) || 1)));
  db.exec('CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, topic TEXT, source TEXT, result TEXT, dirty INTEGER)');
  return db;
}
export function collectMachines(root: string, pr: Source, windows: boolean, requirement = '') {
  if (pr.crossRepo || !(pr.number ? /^[a-f0-9]{40}$/ : /^[A-Z0-9-]+$/).test(pr.head)) return;
  const kinds = new Set(windows ? ['windows'] : []);
  for (const [kind, re] of Object.entries(policy.paths))
    if (pr.files.some(f => new RegExp(re, 'i').test(f))) kinds.add(kind);
  for (const [kind, re] of Object.entries(policy.requirements))
    if (new RegExp(re, 'i').test(requirement) && !(kind === 'host-physical' && kinds.size && !/host-physical|desktop-terminal/i.test(requirement))) kinds.add(kind);
  if (!kinds.size) return;
  const db = ledger(root);
  try {
    for (const kind of kinds) {
      const topic = Object.keys(policy.topics).find(t => policy.topics[t]!.kind === kind &&
        new RegExp(policy.topics[t]!.match, 'i').test([requirement, pr.title, ...pr.files].join(' ')))!;
      if (!/^[a-z][a-z0-9-]*$/.test(topic) || !topic) throw Error('Invalid machine topic');
      const key = [topic, pr.number, pr.head].join('/');
      db.run('INSERT OR IGNORE INTO items VALUES (?,?,?,NULL,1)', [key, topic,
        JSON.stringify({ number: pr.number, head: pr.head, files: pr.files, title: pr.title })]);
    }
  } finally { db.close(); }
}
export function bundlesPending(root: string) {
  if (!existsSync(file(root))) return false;
  const db = ledger(root);
  try { return !!db.query('SELECT 1 FROM items WHERE dirty OR result IS NULL LIMIT 1').get(); }
  finally { db.close(); }
}

export async function runBundles(root: string, doors: BundleDoors) {
  const unlock = acquireLock(root, Date.now(), undefined, 'machine-bundles.lock');
  if (!unlock) return 'locked';
  try {
    using db = ledger(root);
    const groups = new Map<string, Item[]>(), dirty = new Set<string>();
    for (const row of db.query('SELECT * FROM items ORDER BY rowid').all() as {id:string; topic:string; source:string; result:Result|null; dirty:number}[]) {
      if (!groups.has(row.topic)) groups.set(row.topic, []);
      groups.get(row.topic)!.push({ ...JSON.parse(row.source), key: row.id, topic: row.topic, result: row.result });
      if (row.dirty) dirty.add(row.topic);
    }
    const publish = (topic: string, items: Item[]) => {
      doors.publish(topic, items);
      for (const item of items) db.run('UPDATE items SET dirty=0 WHERE id=?', [item.key]);
    };
    const handlers: InProcessHandlerRegistry = {
      'bundle-publish': async () => {
        for (const topic of dirty) {
          const items = groups.get(topic)!;
          if (!items.some(i => i.result && i.result !== 'pass')) { publish(topic, items); dirty.delete(topic); }
        }
        return { ok: true, outcome: 'ok', result: { topics: groups.size } };
      },
      'bundle-measure': async () => {
        for (const [topic, items] of groups) {
          const pending = items.filter(i => !i.result);
          if (!pending.length) continue;
          const measured = await doors.measure(topic, pending);
          for (const item of pending) {
            const result = measured[item.key];
            if (result !== 'pass' && result !== 'fail' && result !== 'core') continue;
            db.run('UPDATE items SET result=?, dirty=1 WHERE id=?', [result, item.key]);
            item.result = result;
            dirty.add(topic);
          }
        }
        return { ok: true, outcome: 'ok', result: { changed: [...dirty] } };
      },
      'bundle-settle': async () => {
        for (const topic of dirty) {
          const items = groups.get(topic)!;
          const failures = items.filter(i => i.result && i.result !== 'pass');
          if (failures.length) doors.followUp(topic, failures);
          publish(topic, items);
        }
        return { ok: true, outcome: 'ok', result: { published: [...dirty] } };
      },
    };
    const { runGraph } = await import('../graph-runner/runner.js');
    return (await runGraph(join(import.meta.dir, '../../graphs/land/machine-bundles.yaml'), {
      quiet: true, input: { ask: 'Measure pending machine topics' }, deps: { root: join(landHome(root), 'bundle-runs'), inProcessHandlers: handlers },
    })).status;
  } finally { unlock(); }
}
