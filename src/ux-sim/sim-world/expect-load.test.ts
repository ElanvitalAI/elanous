// #126458 P0 SIM-WORLD-REGISTRY-NO-SHARED-EDIT — 발견식 조각 로더 시험.
// 실패 먼저: 로더가 없는 pre-fix 트리에서는 이 파일의 import 자체가 죽는다(RED).
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from './expect-load.js';

const realWorlds = join(import.meta.dir, '../worlds');
const redRow = { expect: 'red', reason: 'r', redReason: 'x' } as const;

const roots: string[] = [];
function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'expect-load-'));
  roots.push(root);
  return root;
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('#126458 실제 worlds 조각 발견 · 전 접두사 커버(행 수 고정 없음 — 11-27 충돌 원천 제거)(els-remote·member-journey·machine-infra·fed-org·supervisors·llm-route 포함)', () => {
  const table = readSimWorldExpectTable(join(realWorlds, 'sim-world-expect.json'));
  for (const prefix of ['alloc-budget', 'capsule-events', 'els', 'els-remote', 'fed-org', 'graph', 'guardian', 'judging', 'llm-route', 'machine-infra', 'member-journey', 'memory', 'op-channel', 'router-cost', 'seat-mail-roundtrip', 'smart-merge', 'supervisors', 'toolbatch', 'worker']) {
    expect(Object.keys(table.entries).some((key) => key.startsWith(`${prefix}/`))).toBe(true);
  }
});


test('#126458 로더 표 == 실제 worlds/expect 조각의 합집합(구조 비교 — 하드코딩 카운트는 main 이동마다 만료되어 폐기 · OP #136102 NUMGUARD: 출처=디스크 조각, 불변식=파일명 접두사·무중복)', () => {
  const table = readSimWorldExpectTable(join(realWorlds, 'sim-world-expect.json'));
  const loaded = Object.keys(table.entries).sort();
  expect(loaded.length).toBeGreaterThan(0); // 출처: #126458 스코프-0 방지 — 로드 표가 비면 아래 toEqual 이 빈==빈으로 공허하게 통과한다
  const fragmentDir = join(realWorlds, 'expect');
  const fragments = readdirSync(fragmentDir).filter((name) => name.endsWith('.json')).sort();
  expect(fragments.length).toBeGreaterThan(0); // 출처: #126458 스코프-0 방지 — 조각 디렉터리가 비면 owner 합집합도 비어 비교가 공허해진다
  const owner = new Map<string, string>();
  for (const name of fragments) {
    const world = name.replace(/\.json$/u, '');
    const fragment = JSON.parse(readFileSync(join(fragmentDir, name), 'utf8')) as { entries?: Record<string, unknown> };
    const keys = Object.keys(fragment.entries ?? {});
    if (keys.length === 0) throw new Error(`sim-world expect fragment is empty: ${name}`);
    for (const key of keys) {
      if (!key.startsWith(`${world}/`)) throw new Error(`sim-world expect fragment ${name} holds a foreign key: ${key}`);
      const prior = owner.get(key);
      if (prior) throw new Error(`sim-world expect key duplicated across fragments: ${key} (${prior} vs ${name})`);
      owner.set(key, name);
    }
  }
  expect(loaded.filter((key) => owner.has(key))).toEqual([...owner.keys()].sort()); // 로더 출력 == 조각 합집합(생성 목록 비교)
});

test('worker responsibility shards resolve unchanged rows through the real loader', () => {
  const table = readSimWorldExpectTable(join(realWorlds, 'sim-world-expect.json'));
  const cases = [
    ['audit', 'worker/KIT-AUDIT-APPEND'],
    ['subagents', 'worker/SUBAGENT-FANOUT-30'],
    ['map-reduce', 'worker/MAP-REDUCE-30-SHARDS'],
    ['remote', 'worker/RTU-SAME-SHA'],
    ['decompose', 'worker/DECOMPOSE-BIG-FIVE'],
    ['fleet', 'worker/FLEET-POOL-60-MIXED'],
  ];
  for (const [shard, key] of cases) {
    const fragment = JSON.parse(readFileSync(join(realWorlds, 'expect', 'worker', `${shard}.json`), 'utf8'));
    expect(fragment.entries[key]).toBeDefined();
    expect(table.entries[key]).toEqual(fragment.entries[key]);
  }
});

test('#126458 두 조각이 같은 키를 주장 → 로드 실패(공용 키 중복이 러드로 잡힌다)', () => {
  const root = scratch();
  mkdirSync(join(root, 'expect'));
  writeFileSync(join(root, 'expect', 'memory.json'), JSON.stringify({ schema: 1, entries: { 'memory/D01': redRow } }));
  writeFileSync(join(root, 'expect', 'worker.json'), JSON.stringify({ schema: 1, entries: { 'memory/D01': redRow } }));
  expect(() => readSimWorldExpectTable(join(root, 'sim-world-expect.json'))).toThrow(/duplicated/u);
});

test('#126458 조각 파일명 ≠ 내부 접두사 → 로드 실패(월드별 조각 규약)', () => {
  const root = scratch();
  mkdirSync(join(root, 'expect'));
  writeFileSync(join(root, 'expect', 'a.json'), JSON.stringify({ schema: 1, entries: { 'graph/SB1': redRow } }));
  expect(() => readSimWorldExpectTable(join(root, 'sim-world-expect.json'))).toThrow(/foreign/u);
});

test('#126458 레거시 단일 파일 잔존 시 그 파일이 원천(kernel.test fixture 호환)', () => {
  const root = scratch();
  writeFileSync(join(root, 'sim-world-expect.json'), JSON.stringify({ schema: 1, entries: { 'memory/K01': redRow } }));
  expect(readSimWorldExpectTable(join(root, 'sim-world-expect.json')).entries['memory/K01']).toEqual(redRow);
});

test('invalid expectation fragments report their file', () => {
  const root = scratch();
  mkdirSync(join(root, 'expect'));
  const file = join(root, 'expect', 'memory.json');
  writeFileSync(file, '{\n  "schema": 1,\n  "entries": !\n}');
  expect(() => readSimWorldExpectTable(join(root, 'sim-world-expect.json'))).toThrow(`${file}:3`);
});

test('truncated expectation JSON reports its final line', () => {
  const root = scratch();
  const file = join(root, 'sim-world-expect.json');
  writeFileSync(file, '{\n  "schema": 1,\n  "entries": {');
  expect(() => readSimWorldExpectTable(file)).toThrow(`${file}:3`);
});

test('#126458 테이블 부재(파일도 조각도 없음) → 러드 실패, 조용한 빈표 아님', () => {
  const root = scratch();
  expect(() => readSimWorldExpectTable(join(root, 'sim-world-expect.json'))).toThrow(/not found/u);
});

test('SIM-SUPERVISORS-SHARD: nested expect/<world>/*.json shards merge deterministically and reject empty, duplicate, and foreign keys', () => {
  const root = scratch();
  mkdirSync(join(root, 'expect', 'supervisors'), { recursive: true });
  writeFileSync(join(root, 'expect', 'supervisors', 'alpha.json'), JSON.stringify({ schema: 1, entries: { 'supervisors/ALPHA-1': redRow } }));
  writeFileSync(join(root, 'expect', 'supervisors', 'beta.json'), JSON.stringify({ schema: 1, entries: { 'supervisors/BETA-1': redRow } }));
  const merged = readSimWorldExpectTable(join(root, 'sim-world-expect.json'));
  expect(Object.keys(merged.entries).sort()).toEqual(['supervisors/ALPHA-1', 'supervisors/BETA-1']);

  // Duplicate across shards throws loud error
  const dupRoot = scratch();
  mkdirSync(join(dupRoot, 'expect', 'supervisors'), { recursive: true });
  writeFileSync(join(dupRoot, 'expect', 'supervisors', 'a.json'), JSON.stringify({ schema: 1, entries: { 'supervisors/DUP': redRow } }));
  writeFileSync(join(dupRoot, 'expect', 'supervisors', 'b.json'), JSON.stringify({ schema: 1, entries: { 'supervisors/DUP': redRow } }));
  expect(() => readSimWorldExpectTable(join(dupRoot, 'sim-world-expect.json'))).toThrow(/duplicated/u);

  // Case-only aliases from a main/PR merge keep the lowercase filename as the canonical row.
  const aliasRoot = scratch();
  mkdirSync(join(aliasRoot, 'expect', 'supervisors'), { recursive: true });
  writeFileSync(join(aliasRoot, 'expect', 'supervisors', 'TEST-BACK.json'), JSON.stringify({ schema: 1, entries: { 'supervisors/ALIAS': { ...redRow, reason: 'uppercase' } } }));
  writeFileSync(join(aliasRoot, 'expect', 'supervisors', 'test-back.json'), JSON.stringify({ schema: 1, entries: { 'supervisors/ALIAS': { ...redRow, reason: 'lowercase' } } }));
  const aliased = readSimWorldExpectTable(join(aliasRoot, 'sim-world-expect.json'));
  expect(aliased.entries['supervisors/ALIAS']?.reason).toBe('lowercase');

  // Foreign key inside nested shard throws loud error
  const foreignRoot = scratch();
  mkdirSync(join(foreignRoot, 'expect', 'supervisors'), { recursive: true });
  writeFileSync(join(foreignRoot, 'expect', 'supervisors', 'bad.json'), JSON.stringify({ schema: 1, entries: { 'memory/M1': redRow } }));
  expect(() => readSimWorldExpectTable(join(foreignRoot, 'sim-world-expect.json'))).toThrow(/foreign/u);

  // Empty shard directory or empty shard file throws loud error
  const emptyDirRoot = scratch();
  mkdirSync(join(emptyDirRoot, 'expect', 'supervisors'), { recursive: true });
  expect(() => readSimWorldExpectTable(join(emptyDirRoot, 'sim-world-expect.json'))).toThrow(/empty/u);

  const emptyShardRoot = scratch();
  mkdirSync(join(emptyShardRoot, 'expect', 'supervisors'), { recursive: true });
  writeFileSync(join(emptyShardRoot, 'expect', 'supervisors', 'empty.json'), JSON.stringify({ schema: 1, entries: {} }));
  expect(() => readSimWorldExpectTable(join(emptyShardRoot, 'sim-world-expect.json'))).toThrow(/empty/u);
});
