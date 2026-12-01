// #126458 P0 SIM-WORLD-REGISTRY-NO-SHARED-EDIT — 발견식 조각 로더 시험.
// 실패 먼저: 로더가 없는 pre-fix 트리에서는 이 파일의 import 자체가 죽는다(RED).
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
