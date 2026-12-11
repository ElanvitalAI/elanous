// GUARDIAN-LOAD-REBALANCE (CEO 12-09 14:2x «조력자가 너무 많으면 KPI 가 흐려진다 · 다 수호자 담당인지 체크»):
// the guardian's R&R is declared, not implied — every sub sits in one organ (liaison-map GUARDIAN.organs, at most six) or is
// handed over to the actor that owns its KPI (GUARDIAN.handover) · every sub KPI has exactly one sub · every top-level KPI row
// names one organ and one consumer, and a KPI the guardian itself consumes is moved by an action, a contract organ, a supervised
// graph, or names the cell that builds its organ (gap) — a KPI nobody acts on is the «blurred KPI» this lint refuses.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

const repo = resolve(import.meta.dir, '../../..');
const agent = parse(readFileSync(resolve(import.meta.dir, 'agent.yaml'), 'utf8')) as Record<string, any>;
const liaison = parse(readFileSync(resolve(repo, 'graphs/policies/liaison-map.yaml'), 'utf8')) as Record<string, any>;
const actors = liaison.actors as Record<string, Record<string, any>>;
const g = actors.GUARDIAN!;
const organs: string[] = g.organs ?? [];
const handover: Record<string, string> = g.handover ?? {};
const subs: Record<string, any>[] = agent.subs ?? [];
const kpis: Record<string, any>[] = agent.kpis ?? [];
const ORGAN_BODY = 'body';   // the guardian's own roll-up / contract KPIs — the body, not a sub

test('the guardian declares at most six organs and every handover names a real actor', () => {
  expect(organs.length).toBeGreaterThan(0);
  expect(organs.length).toBeLessThanOrEqual(6);
  expect(new Set(organs).size).toBe(organs.length);
  for (const [organ, to] of Object.entries(handover)) {
    expect(organs).not.toContain(organ);
    expect(actors[to], `handover ${organ} → ${to}`).toBeDefined();
  }
});

test('every sub sits in exactly one organ or is handed over to the owner of its KPI', () => {
  for (const s of subs) {
    const organ = String(s.organ ?? '');
    if (organ in handover) expect(s.handover_to, `sub ${s.id}`).toBe(handover[organ]);
    else {
      expect(organs, `sub ${s.id} organ ${organ}`).toContain(organ);
      expect(s.handover_to, `sub ${s.id}`).toBeUndefined();
    }
  }
  // a handover group no sub uses is a stale line in the map
  for (const organ of Object.keys(handover)) expect(subs.some(s => s.organ === organ), `handover ${organ}`).toBe(true);
});

test('every sub KPI has exactly one owner sub', () => {
  const names = subs.map(s => String(s.kpi?.name ?? ''));
  expect(names.every(Boolean)).toBe(true);
  const dup = names.filter((n, i) => names.indexOf(n) !== i);
  expect(dup).toEqual([]);
  // a sub KPI that is also a top-level row is owned by that sub's organ, never another
  for (const s of subs) {
    const row = kpis.find(k => k.name === s.kpi.name);
    if (row) expect(row.organ, `kpi ${row.name}`).toBe(s.organ);
  }
});

test('every top-level KPI names one organ and one consumer, and a guardian-consumed KPI is acted on', () => {
  const served = new Set((agent.actions ?? []).flatMap((a: any) => a.serves ?? []));
  const contract = (agent.elan?.contract?.organs ?? {}) as Record<string, string[]>;
  const graphs = new Set((agent.supervises ?? []).map((r: any) => r.graph));
  const blurred: string[] = [];
  for (const k of kpis) {
    expect([...organs, ORGAN_BODY], `kpi ${k.name} organ`).toContain(k.organ);
    expect(actors[k.consumer], `kpi ${k.name} consumer ${k.consumer}`).toBeDefined();
    if (k.consumer !== 'GUARDIAN') continue;
    const acted = served.has(k.name) || (contract[k.name]?.length ?? 0) > 0 || (k.by_graph && graphs.has(k.by_graph)) || /^[A-Z0-9][A-Z0-9-]+$/u.test(String(k.gap ?? ''));
    if (!acted) blurred.push(k.name);
    if (k.by_graph) expect(graphs.has(k.by_graph), `kpi ${k.name} by_graph ${k.by_graph}`).toBe(true);
  }
  expect(blurred).toEqual([]);
});

// THREE-ELAN-RNR (CEO 12-09 14:3x «DSP · BRD · 런 닥터 역할과 소통 분담»): BRD = «무엇» · DSP = «누가·언제» · RUN-DOCTOR = «막혔을 때» ·
// the same «one owner · a consumer» rule as the guardian — a KPI name lives in exactly one of the four agent.yaml files, every row names a
// consumer that is a liaison actor, and the liaison actor's own kpis are rows of its agent.yaml.
const ELANS = { BRD: 'brd', DSP: 'dsp', 'RUN-DOCTOR': 'run-doctor', GUARDIAN: 'guardian' } as const;
const elanKpis = (dir: string) => ((parse(readFileSync(resolve(repo, 'graphs/loop-agents', dir, 'agent.yaml'), 'utf8')) as Record<string, any>).kpis ?? []) as Record<string, any>[];

test('BRD · DSP · RUN-DOCTOR · GUARDIAN — each KPI one owner, a consumer, and the liaison kpis are agent rows', () => {
  const owner = new Map<string, string[]>();
  for (const [addr, dir] of Object.entries(ELANS)) {
    for (const k of elanKpis(dir)) {
      if (k.name === 'elan_contract_defects') continue;   // the shared contract row every resident Elan carries (consumer FED-AUDITOR)
      owner.set(k.name, [...(owner.get(k.name) ?? []), addr]);
      expect(actors[k.consumer], `${addr} kpi ${k.name} consumer ${k.consumer}`).toBeDefined();
    }
    for (const n of Object.keys(actors[addr]?.kpis ?? {})) expect(elanKpis(dir).some(k => k.name === n), `${addr} liaison kpi ${n}`).toBe(true);
  }
  expect([...owner].filter(([, a]) => a.length > 1)).toEqual([]);
});
