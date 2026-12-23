// HOSTS-FROM-REGISTRY-TAGS guard — new host literals in src/ and graphs/ fail unless seed / test / sim / comment.
import { expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(60_000);
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { recordWorldEvents } from '../../src/resource-ledger/resource-ledger.js';
import { resetResourceFactsCache } from '../../src/kit/resource-facts/facts.js';
import { join } from 'node:path';
import { DEFAULT_HOSTS } from '../../src/kit/resource-facts/defaults.js';
import { exempt, hostPattern, newHostLiterals, registeredHostNames, runHostLiteralsGate } from './host-literals-new.js';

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
  expect(exempt('graphs/policies/seat-assign.yaml')).toBe(true);
});
test('the vocabulary includes the registry seed names', () => {
  expect(hostPattern(['customhost7']).test("x = 'customhost7'")).toBe(true);
  expect(hostPattern([]).test('mbps throughput')).toBe(false);
});
test('HOST-NAME-LITERALS-TO-LEDGER: names come from the registry (seed ∪ ledger), shapes stay · no machine name in the ratchet', () => {
  // with no registered names only the shapes remain: cloud numbering · spot names · tailnet FQDNs
  const shapes = hostPattern([]);
  expect(shapes.test("ssh('aws7')")).toBe(true);
  expect(shapes.test("url = 'https://box.tail42c899.ts.net/x'")).toBe(true);
  expect(shapes.test("const h = 'some-machine';")).toBe(false);
  // the default vocabulary still carries every seed host (the old hard-coded list is now the seed's job)
  for (const h of DEFAULT_HOSTS.map(x => x.host).filter(n => n.length >= 3)) expect(hostPattern().test(`x = '${h}'`)).toBe(true);
  expect(registeredHostNames()).toEqual(expect.arrayContaining(DEFAULT_HOSTS.map(x => x.host).filter(n => n.length >= 3)));
  // scripts/ is in scope now
  expect(newHostLiterals(diff('scripts/ops/x.sh', ['ssh msb1 uptime']), hostPattern(['msb1']))).toHaveLength(1);
  // the ratchet itself spells no machine name outside comments
  const own = readFileSync(join(import.meta.dir, 'host-literals-new.ts'), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/u.test(l)).join('\n');
  for (const h of DEFAULT_HOSTS.map(x => x.host)) expect(own.includes(`'${h}'`) || new RegExp(`\\b${h}\\b`, 'u').test(own.replace(/HOST_SHAPES[^\n]*/u, ''))).toBe(false);
});
test('this tree adds no host literal against its merge base', () => {
  const log: string[] = [];
  expect(runHostLiteralsGate({ log: m => log.push(m) })).toBe(0);
});

test('HOST-NAME-LITERALS-TO-LEDGER: a name that exists only in an isolated world ledger is refused by the default gate path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hostlit-ledger-'));
  const prev = process.env.RESOURCE_FACTS_LEDGER;
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
    git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'pr');
    writeFileSync(join(dir, 'src', 'a.ts'), "export const a = 1;\nexport const target = 'newbox9';\n");
    git('commit', '-qam', 'pin a host');
    const runGate = (): { rc: number; log: string } => { const log: string[] = []; resetResourceFactsCache(); const rc = runHostLiteralsGate({ cwd: dir, base: 'main', log: m => log.push(m) }); return { rc, log: log.join('\n') }; };
    // no ledger row for it → not a registered host name → passes
    process.env.RESOURCE_FACTS_LEDGER = join(dir, 'empty-ledger.jsonl');
    expect(runGate().rc).toBe(0);
    // the same new line once the isolated world ledger registers the host → refused, naming the file
    const ledger = join(dir, 'world-ledger.jsonl');
    recordWorldEvents([{ event: 'world-actor', at: '2026-12-18T11:00:00.000Z', by: 'loop:guardian', actor: { id: 'host:newbox9', kind: 'host', mode: 'owner', registered: true, host: 'newbox9', owner: 'RES', meta: { registryHealth: 'ready' } } }], ledger);
    process.env.RESOURCE_FACTS_LEDGER = ledger;
    const got = runGate();
    expect(got.rc).toBe(1);
    expect(got.log).toContain("src/a.ts:2  export const target = 'newbox9';");
  } finally {
    if (prev === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = prev;
    resetResourceFactsCache();
    rmSync(dir, { recursive: true, force: true });
  }
});
