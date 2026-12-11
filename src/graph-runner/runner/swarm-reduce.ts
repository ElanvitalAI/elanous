// WEAVE-SWARM-MAP (0.4.13 P2 · 내부 문서 `WEAVE-DYNAMIC-ELAN`) — a swarm of Elan shards → one answer, minority kept.
//
// S: a weave can already map a node over N items (map: over · as · max_parallel · partial — GRAPH-MAP-CHILD-RUNS) and a node
//    can be one task Elan (`call: elan:<template>@^1` · WEAVE-ELAN-NODE).
// C: N Elans give N opinions; collapsing them by «first wins» or «concat» loses the disagreement a person needs to see, and a
//    re-run of the whole swarm because two shards failed wastes the other three.
// Q: how does a swarm end in one decision without losing the minority, and re-run only what failed?
// A: the map node re-entered by its own retry edge reuses the shards that ended well (map-child-runs.ts pickMapChildAttempt)
//    and the reduce unit `swarm-reduce@^1` (graphs/units/swarm-reduce.yaml) applies a preset from graphs/policies/swarm-reduce.yaml:
//    consensus = vote · majority decides · every other opinion stays as minority (value · count · shards) · no quorum → needs-human;
//    merge = join the shards' items (first copy per key wins) · a shard that brought nothing makes the merge partial → needs-human. No new node kind, no new execution path.
//
// 세 얼굴: 관측 = the reduce node's result ⊕ evidence (preset · answered · missing · opinions) in the run ledger ⊕ the map node's
//          children (attempt ids) / 판단 근거 = the preset (YAML) ⊕ each shard's own envelope / 수복과 인계 = no quorum is
//          needs-human with every opinion listed, never a silent pick.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { InProcessHandler } from '../in-process-registry.js';

export const SWARM_REDUCE_POLICY_PATH = join(import.meta.dir, '..', '..', '..', 'graphs', 'policies', 'swarm-reduce.yaml');

export type SwarmPreset =
  | { readonly kind: 'vote'; readonly opinion: readonly (string | number)[]; readonly quorum: number; readonly onNoQuorum: 'needs-human' | 'failed' }
  | { readonly kind: 'merge'; readonly opinion: readonly (string | number)[]; readonly uniqueBy: string };

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Parse graphs/policies/swarm-reduce.yaml (fail closed on anything malformed). */
export function parseSwarmReducePolicy(raw: unknown): Readonly<Record<string, SwarmPreset>> {
  if (!isMap(raw) || raw.version !== 1 || !isMap(raw.presets)) throw new Error('swarm-reduce.yaml: version 1 with presets is required');
  const out: Record<string, SwarmPreset> = {};
  for (const [name, value] of Object.entries(raw.presets)) {
    if (!isMap(value) || !Array.isArray(value.opinion) || !value.opinion.every((s) => typeof s === 'string' || Number.isInteger(s))) {
      throw new Error(`swarm-reduce.yaml: preset ${name} needs an opinion path`);
    }
    const opinion = value.opinion as (string | number)[];
    if (value.kind === 'vote') {
      if (typeof value.quorum !== 'number' || !(value.quorum >= 0 && value.quorum < 1)) throw new Error(`swarm-reduce.yaml: preset ${name} quorum must be in [0, 1)`);
      if (value.on_no_quorum !== 'needs-human' && value.on_no_quorum !== 'failed') throw new Error(`swarm-reduce.yaml: preset ${name} on_no_quorum must be needs-human or failed`);
      out[name] = { kind: 'vote', opinion, quorum: value.quorum, onNoQuorum: value.on_no_quorum };
    } else if (value.kind === 'merge') {
      if (typeof value.unique_by !== 'string' || !value.unique_by) throw new Error(`swarm-reduce.yaml: preset ${name} unique_by is required`);
      out[name] = { kind: 'merge', opinion, uniqueBy: value.unique_by };
    } else throw new Error(`swarm-reduce.yaml: preset ${name} kind must be vote or merge`);
  }
  return out;
}

export function loadSwarmReducePolicy(path = SWARM_REDUCE_POLICY_PATH): Readonly<Record<string, SwarmPreset>> {
  return parseSwarmReducePolicy(parseYaml(readFileSync(path, 'utf8')));
}

function at(value: unknown, path: readonly (string | number)[]): unknown {
  let cur: unknown = value;
  for (const key of path) {
    if (typeof key === 'number') { if (!Array.isArray(cur) || key >= cur.length) return undefined; cur = cur[key]; }
    else { if (!isMap(cur) || !Object.hasOwn(cur, key)) return undefined; cur = cur[key]; }
  }
  return cur;
}

export interface SwarmOpinion { readonly value: unknown; readonly count: number; readonly shards: readonly number[] }

export type SwarmReduceResult =
  | { readonly outcome: 'done' | 'needs-human' | 'failed'; readonly preset: string; readonly kind: 'vote';
      readonly decision: unknown; readonly majority: SwarmOpinion | null; readonly minority: readonly SwarmOpinion[];
      readonly answered: number; readonly missing: readonly number[]; readonly reason: string }
  | { readonly outcome: 'done' | 'needs-human' | 'failed'; readonly preset: string; readonly kind: 'merge';
      readonly merged: readonly unknown[]; readonly sources: readonly number[]; readonly missing: readonly number[]; readonly duplicates: number; readonly reason: string };

/** Apply one preset to the map's items (shard order). Pure. */
export function reduceSwarm(items: unknown, presetName: string, presets: Readonly<Record<string, SwarmPreset>>): SwarmReduceResult {
  const preset = presets[presetName];
  if (!preset) {
    return { outcome: 'failed', preset: presetName, kind: 'vote', decision: null, majority: null, minority: [], answered: 0, missing: [], reason: `no preset «${presetName}» in swarm-reduce.yaml` };
  }
  const shards = Array.isArray(items) ? items : [];
  if (preset.kind === 'merge') {
    const seen = new Set<string>();
    const merged: unknown[] = [];
    const sources: number[] = [];
    let duplicates = 0;
    const missing: number[] = [];
    shards.forEach((shard, index) => {
      const value = at(shard, preset.opinion);
      const entries = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
      if (entries.length === 0) { missing.push(index); return; }
      for (const entry of entries) {
        const key = isMap(entry) && Object.hasOwn(entry, preset.uniqueBy) ? JSON.stringify(entry[preset.uniqueBy]) : JSON.stringify(entry);
        if (seen.has(key)) { duplicates += 1; continue; }
        seen.add(key);
        merged.push(entry);
        sources.push(index);
      }
    });
    // A shard that brought nothing is named, never folded away: the merge is partial and a person decides.
    if (!merged.length) return { outcome: 'failed', preset: presetName, kind: 'merge', merged, sources, missing, duplicates, reason: 'no shard produced anything to merge' };
    if (missing.length) return { outcome: 'needs-human', preset: presetName, kind: 'merge', merged, sources, missing, duplicates, reason: `partial merge — shard(s) ${missing.join(', ')} produced nothing` };
    return { outcome: 'done', preset: presetName, kind: 'merge', merged, sources, missing, duplicates, reason: `${merged.length} item(s) from ${shards.length} shard(s)` };
  }
  const groups = new Map<string, { value: unknown; shards: number[] }>();
  const missing: number[] = [];
  shards.forEach((shard, index) => {
    const value = at(shard, preset.opinion);
    if (value === undefined || value === null || value === '') { missing.push(index); return; }
    const key = JSON.stringify(value);
    const group = groups.get(key) ?? { value, shards: [] };
    group.shards.push(index);
    groups.set(key, group);
  });
  const answered = shards.length - missing.length;
  const opinions: SwarmOpinion[] = [...groups.values()].map((g) => ({ value: g.value, count: g.shards.length, shards: g.shards }))
    .sort((a, b) => b.count - a.count || a.shards[0]! - b.shards[0]!);
  const top = opinions[0];
  const quorate = top !== undefined && answered > 0 && top.count / answered > preset.quorum && (opinions[1]?.count ?? 0) < top.count;
  if (!quorate) {
    return { outcome: answered === 0 ? 'failed' : preset.onNoQuorum, preset: presetName, kind: 'vote', decision: null, majority: null, minority: opinions,
      answered, missing, reason: answered === 0 ? 'no shard gave an opinion' : `no opinion holds more than ${preset.quorum} of ${answered} answering shard(s)` };
  }
  return { outcome: 'done', preset: presetName, kind: 'vote', decision: top.value, majority: top, minority: opinions.slice(1), answered, missing,
    reason: `${top.count}/${answered} shard(s) agree${opinions.length > 1 ? ` · ${opinions.length - 1} minority opinion(s) kept` : ''}` };
}

/** `handler:swarm-reduce` — input ask = the map's items · context.preset = the preset name. */
export function createSwarmReduceHandler(opts: { readonly presets?: Readonly<Record<string, SwarmPreset>> } = {}): InProcessHandler {
  return async (ctx) => {
    const input = isMap(ctx.input) ? ctx.input : {};
    const context = isMap(input.context) ? input.context : {};
    const presetName = typeof context.preset === 'string' ? context.preset : '';
    const reduced = reduceSwarm(input.ask, presetName, opts.presets ?? loadSwarmReducePolicy());
    const { outcome, reason, ...result } = reduced;
    return { ok: true, outcome, result, evidence: { preset: presetName, reason, shards: Array.isArray(input.ask) ? input.ask.length : 0 } };
  };
}

export const swarmReduceHandler: InProcessHandler = createSwarmReduceHandler();
