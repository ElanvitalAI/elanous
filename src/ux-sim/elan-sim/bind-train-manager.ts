import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentCard } from '../../loop-agent/card.js';
import { createBody as createTrainBody, liveDeps as trainDevices } from '../../loop-agent/bodies/train-manager.js';
import { appendLedger, landHome, type PrInfo } from '../../land-graph/land-graph.js';
import { isObj, onlyKeys, posInt, WorldSpecError } from './worlds/index.js';
import type { Binder, Recorder } from './binder.js';

export function bindTrainManager(card: AgentCard, stateRoot: string, facts: Readonly<Record<string, unknown>>, rec: Recorder): Binder {
  onlyKeys(facts, ['ledger', 'open_prs'], 'world');
  const prs: PrInfo[] = [];
  if (!Array.isArray(facts.open_prs)) throw new WorldSpecError('world.open_prs must be a list');
  for (const pr of facts.open_prs) {
    if (!isObj(pr) || !Array.isArray(pr.files) || pr.files.some(f => typeof f !== 'string')) throw new WorldSpecError('Expected PR number and files');
    const number = posInt(pr.number, 'PR number');
    prs.push({ number, files: pr.files, head: `h${number}`, base: 'main', draft: false, state: 'OPEN', title: '', author: 'fixture' });
  }
  // A missing ledger means an empty queue. A directory forces the live reader's error path instead.
  if (facts.ledger === 'unreadable') mkdirSync(join(landHome(stateRoot), 'ledger.jsonl'), { recursive: true });
  else {
    if (!Array.isArray(facts.ledger)) throw new WorldSpecError('world.ledger must be a list or unreadable');
    if (facts.ledger.length === 0) {
      mkdirSync(landHome(stateRoot), { recursive: true });
      writeFileSync(join(landHome(stateRoot), 'ledger.jsonl'), '', { flag: 'wx' });
    }
    for (const row of facts.ledger) {
      if (!isObj(row) || typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at)) ||
          !(row.event === 'landed' || (row.event === 'refused' && row.cls === 'merge-conflict'))) throw new WorldSpecError('Invalid landing or conflict row');
      const pr = posInt(row.pr, 'ledger PR');
      appendLedger(stateRoot, { at: row.at, pr, head: `h${pr}`, mode: 'live', event: row.event,
        ...(row.event === 'refused' ? { cls: 'merge-conflict' } : {}) });
    }
  }
  const body = createTrainBody({ stateRoot, card }, {
    readLedger: trainDevices(stateRoot).readLedger,
    listPrs: async () => prs,
    policy: () => null,
    post: (_key, to, detail) => rec.events.push({ tick: rec.tick, kind: 'mail', to, detail }),
  });
  return {
    body,
    worldKpi: () => null,
    primaryKpi(now: Date) {
      if (facts.ledger === 'unreadable') return { name: 'lands_per_hour', value: null };
      const rows = trainDevices(stateRoot).readLedger();
      if (!rows) return { name: 'lands_per_hour', value: null };
      const endMs = now.getTime();
      const startMs = endMs - 60 * 60_000;
      const count = rows.filter(r => r.event === 'landed' && !r.synthetic && (() => {
        const t = Date.parse(r.at);
        return Number.isFinite(t) && t >= startMs && t <= endMs;
      })()).length;
      return { name: 'lands_per_hour', value: count };
    },
  };
}
