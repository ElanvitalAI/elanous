// PREGATE-TRAIN-RATCHET-PARITY scenes (OP 12-09 · HQ train.jsonl 09:40–10:40 KST: every multi-car train RED on the ratchet shard,
// 27 shard reds, all rules-contract NUMGUARD «numeric-bound» rows — #44387 `const POLICY = { widthPx: 800 … }` · #44153
// `parseUiScalePolicy({ ui_scale: { default: 1.12 … } })` · #44158 · #44147 · #44393 — while each car held a light GREEN).
// Two causes: the cars' GREEN receipts carried no ratchet step (made 04:18–05:02 by an installed eln without pregate-light.yaml) and
// the light pregate's ratchet list was a copy of the train's that had already drifted. Fix: one list — `tests_from: always-ratchets`.
//   ① parity: the shipped light pregate runs exactly graphs/policies/always-ratchets.yaml (the RES pregate ⊕ RATCHET_PREFLIGHT set)
//   ② one source: a list next to tests_from, or an unknown tests_from, is refused (never a quiet second copy)
//   ③ RED→GREEN: a car adding an unsourced numeric bound — before (no ratchet step): light GREEN, boards, red in the train ·
//      after (shipped policy · the checkout's numeric-bound ratchet): PREGATE-RED `ratchet` · the same car with a source line: GREEN
// No shadow mode.
import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadAlwaysRatchetPatterns } from '../../../scripts/ratchets/always-ratchets.js';
import { buildPregateLightScript, loadPregateRatchet, parsePregateLightPolicy, withSharedRatchetTests, type PregateRatchet } from './live.js';

const REPO = resolve(import.meta.dir, '../../..');
const SHIPPED = loadPregateRatchet();

/** a numeric-bound stand-in for rules-contract NUMGUARD: added lines (ELANOUS_GATE_BASE_SHA..HEAD) with a bare number bound and no source */
const NUMGUARD_RATCHET: [string, string] = ['scripts/ratchets/numeric-bound.test.ts', [
  "import { expect, test } from 'bun:test';",
  "import { execFileSync } from 'node:child_process';",
  "test('numeric-bound: an added bound names its source', () => {",
  "  const base = process.env.ELANOUS_GATE_BASE_SHA ?? 'HEAD~1';",
  "  const added = execFileSync('git', ['diff', '-U1', `${base}..HEAD`, '--', '*.ts'], { encoding: 'utf8' }).split('\\n');",
  "  const bad = added.filter((l, i) => l.startsWith('+') && !l.startsWith('+++') && /\\b\\w+(?:Px|Ms):\\s*\\d+/.test(l) && !/출처:/.test(added[i - 1] ?? ''))",
  "    .map((l) => `numeric-bound: ${l.slice(1).trim()}`);",
  '  expect(bad).toEqual([]);',
  '});', ''].join('\n')];

interface Payload { failure: string | null; steps: { name: string; exit: number }[] }

function pregate(prText: string, ratchet: PregateRatchet | null): Payload {
  const repo = mkdtempSync(join(tmpdir(), 'pregate-parity-'));
  try {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (rel: string, text: string) => { mkdirSync(join(repo, rel, '..'), { recursive: true }); writeFileSync(join(repo, rel), text); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    put('package.json', JSON.stringify({ name: 'sim', private: true, scripts: { 'test:deterministic': 'bun test' } }));
    put(NUMGUARD_RATCHET[0], NUMGUARD_RATCHET[1]);
    git('add', '-A'); git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    // under graphs/ = grade L0 (no focused / changed-tsc step in the throwaway checkout) · still a *.ts line the ratchet diff reads
    put('graphs/sim/widget-policy.ts', prText);
    git('add', '-A'); git('commit', '-qm', 'pr');
    let out = '';
    try { out = execFileSync(process.execPath, ['-e', buildPregateLightScript(ratchet)], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { out = String((e as { stdout?: string }).stdout ?? ''); }
    const m = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(out);
    if (!m?.[1]) throw new Error(`no pregate receipt: ${out.slice(-400)}`);
    return JSON.parse(m[1]) as Payload;
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

describe('PREGATE-TRAIN-RATCHET-PARITY (shipped pregate-light.yaml ⊕ always-ratchets.yaml · real pregate script)', () => {
  test('① the light pregate runs exactly the always-ratchets set (the RES pregate ⊕ train RATCHET_PREFLIGHT list)', () => {
    const shared = loadAlwaysRatchetPatterns(REPO);
    expect(SHIPPED?.tests).toEqual(shared);
    expect(SHIPPED?.tests).toContain('scripts/ci-isolation-hardcode-gate.test.ts'); // the row the old copy had lost
    expect(readFileSync(join(REPO, 'graphs/policies/pregate-light.yaml'), 'utf8')).not.toMatch(/^\s+- [\w./*-]+\.test\.tsx?\s*$/mu);
  });

  test('② one source: tests ⊕ tests_from, or an unknown tests_from, is refused · no tests_from = text unchanged', () => {
    const both = 'schema: 1\nratchet:\n  timeout_sec: 300\n  tests_from: always-ratchets\n  tests:\n    - scripts/ratchets/*.test.ts\n';
    expect(() => withSharedRatchetTests(both, REPO)).toThrow('one source only');
    expect(() => withSharedRatchetTests(both.replace('always-ratchets', 'my-list').replace(/  tests:\n.*\n/u, ''), REPO)).toThrow('must be always-ratchets');
    const own = 'schema: 1\nratchet:\n  timeout_sec: 300\n  tests:\n    - scripts/ratchets/*.test.ts\n';
    expect(withSharedRatchetTests(own, REPO)).toBe(own);
    expect(parsePregateLightPolicy(withSharedRatchetTests(own.replace(/  tests:\n.*\n/u, '  tests_from: always-ratchets\n'), REPO)).ratchet?.tests).toEqual(loadAlwaysRatchetPatterns(REPO));
  });

  test('③ RED→GREEN: an unsourced numeric bound (#44387 꼴) is PREGATE-RED, not a train red', () => {
    const car = "export const POLICY = { widthPx: 800, heightPx: 600, settleMs: 10 };\n";
    const onlyNumguard: PregateRatchet = { ...SHIPPED!, tests: [NUMGUARD_RATCHET[0]] };
    const before = pregate(car, null); // the 04:18–05:02 receipts: no ratchet step
    const after = pregate(car, onlyNumguard);
    const sourced = pregate(`// 출처: graphs/policies/desktop-layout.yaml (widget viewport)\n${car}`, onlyNumguard);
    console.log(`[parity ③] before: ${before.failure} · ${before.steps.map((s) => s.name)} | after: ${after.failure} | sourced: ${sourced.failure}`);
    expect([before.failure, before.steps.some((s) => s.name === 'ratchet')]).toEqual([null, false]);
    expect([after.failure, after.steps.find((s) => s.name === 'ratchet')?.exit !== 0]).toEqual(['ratchet', true]);
    expect([sourced.failure, sourced.steps.find((s) => s.name === 'ratchet')?.exit]).toEqual([null, 0]);
  });
});
