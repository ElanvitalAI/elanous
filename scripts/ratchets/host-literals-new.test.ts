// HOSTS-FROM-REGISTRY-TAGS guard — new host literals in src/ and graphs/ fail unless seed / test / sim / comment.
import { expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(60_000);
import { exempt, hostPattern, newHostLiterals, runHostLiteralsGate } from './host-literals-new.js';

const diff = (file: string, lines: string[]) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,0 +10,${lines.length} @@\n${lines.map(l => `+${l}`).join('\n')}\n`;

test('an added code line naming a host fails with file:line', () => {
  const bad = newHostLiterals(diff('src/x/y.ts', ['const ok = 1;', "const hosts = ['aws2', 'gcp3'];"]));
  expect(bad).toEqual([{ file: 'src/x/y.ts', line: 11, text: "const hosts = ['aws2', 'gcp3'];" }]);
  expect(newHostLiterals(diff('graphs/triggers/z.yaml', ['  - { fact: res.lease.aws9.live, equals: false }']))).toHaveLength(1);
  expect(newHostLiterals(diff('src/x/y.ts', ["const h = 'spot-aws-12050958-228a';"]))).toHaveLength(1);
});
test('comments, tests, sims, the registry seed and paths outside src/graphs pass', () => {
  expect(newHostLiterals(diff('src/x/y.ts', ['// 12-04 aws1 incident: history, not routing', '  # yaml comment gcp3']))).toEqual([]);
  expect(newHostLiterals(diff('src/x/y.test.ts', ["const h = 'aws1';"]))).toEqual([]);
  expect(newHostLiterals(diff('src/ux-sim/sim-world/a/b.ts', ["const h = 'aws1';"]))).toEqual([]);
  expect(newHostLiterals(diff('src/kit/resource-facts/defaults.ts', ["{ host: 'aws9' }"]))).toEqual([]);
  expect(newHostLiterals(diff('docs/conductor/X.md', ['aws1 was deleted']))).toEqual([]);
  expect(exempt('graphs/policies/host-registry.yaml')).toBe(true);
  expect(exempt('graphs/policies/host-device-protect.yaml')).toBe(true);
});
test('the vocabulary includes the registry seed names', () => {
  expect(hostPattern(['customhost7']).test("x = 'customhost7'")).toBe(true);
  expect(hostPattern([]).test('mbps throughput')).toBe(false);
});
test('this tree adds no host literal against its merge base', () => {
  const log: string[] = [];
  expect(runHostLiteralsGate({ log: m => log.push(m) })).toBe(0);
});
