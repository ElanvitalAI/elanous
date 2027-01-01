// TRAIN-RATCHET-BEFORE-BOARD scenes (OP 12-08 · HQ train.jsonl 12h: 67 red train checks, all on the ratchet shard · the cars had a
// light GREEN that never ran a ratchet). The REAL light pregate script (buildPregateLightScript) run by node in a throwaway git
// checkout, with the SHIPPED graphs/policies/pregate-light.yaml («after») and without it («before» = diff-check · focused ·
// changed-tsc only). The checkout's ratchet = a scripts/ratchets/*.test.ts that refuses a new file under .rules/reviews/ — the
// 12-08 #44140/#44177 refactor-radius red («.rules/reviews/…md: .rules/50-engineering/refactor-radius.md»). No shadow mode.
//   ① RED→GREEN: a PR adding .rules/reviews/x.md — before: light GREEN (it would board and go red in the train) · after: PREGATE-RED
//      failure `ratchet` (never boards) · the step records its seconds (the cost line)
//   ② a PR the ratchet accepts stays GREEN with the ratchet step on record
//   ③ the policy is the switch: no file = no ratchet step · a test list with shell characters is refused
//   ④ fail closed: the policy is on but none of its tests is in the checkout → PREGATE-RED `ratchet-missing` · ④b one listed test missing → same (on_missing: fail)
//   ⑤ the detached checkout names the rules-contract work item from the PR's one .rules/reviews fragment (the train passes GITHUB_HEAD_REF)
import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPregateLightScript, loadPregateRatchet, parsePregateLightPolicy, type PregateRatchet } from './live.js';

import { checkLightPregate } from '../../ux-sim/sim-world/supervisors/GOAL-FLEET-E2E-PREGATE-GATE-PROOF.js';

const SHIPPED = loadPregateRatchet();
/** the shipped policy narrowed to the one glob the throwaway checkout carries (scripts/ratchets/*.test.ts) */
const ONLY_RATCHETS: PregateRatchet = { ...SHIPPED!, tests: ['scripts/ratchets/*.test.ts'] };

interface Payload { failure: string | null; grade: string; notMeasured?: string[]; steps: { name: string; exit: number; sec?: number; missing?: string[]; baseline?: string }[];
  ratchetBaseline?: { newRed?: string[]; preexisting?: string[]; grown?: Record<string, string[]>; differs?: string[]; error?: string } }

function pregate(prFile: string, ratchet: PregateRatchet | null, withRatchet = true, extraRatchet?: [string, string], siblingTest = false, mainThen?: Record<string, string>, more: { files: readonly string[]; branch: string } = { files: [], branch: '' }): Payload {
  const repo = mkdtempSync(join(tmpdir(), 'pregate-ratchet-'));
  try {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (rel: string, text: string) => { mkdirSync(join(repo, rel, '..'), { recursive: true }); writeFileSync(join(repo, rel), text); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    put('package.json', JSON.stringify({ name: 'sim', private: true, scripts: { 'test:deterministic': 'bun test' } }));
    if (withRatchet) put('scripts/ratchets/refactor-radius.test.ts', [
      "import { expect, test } from 'bun:test';",
      "import { existsSync, readdirSync } from 'node:fs';",
      "test('refactor-radius: no new review notes under .rules/reviews', () => {",
      "  const added = existsSync('.rules/reviews') ? readdirSync('.rules/reviews') : [];",
      "  expect(added.map((f) => `.rules/reviews/${f}: .rules/50-engineering/refactor-radius.md`)).toEqual([]);",
      '});', ''].join('\n'));
    if (extraRatchet) put(extraRatchet[0], extraRatchet[1]);
    git('add', '-A'); git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    for (const file of [prFile, ...more.files]) put(file, 'export const changed = 1;\n');
    if (siblingTest) put(prFile.replace(/\.[cm]?[jt]sx?$/u, '.test.ts'), "import { expect, test } from 'bun:test';\ntest('covers the change', () => { expect(1).toBe(1); });\n");
    git('add', '-A'); git('commit', '-qm', 'pr');
    if (mainThen) { // main moved on after the PR branched
      const pr = git('rev-parse', 'HEAD');
      git('checkout', '-q', '--detach', 'refs/remotes/origin/main');
      for (const [rel, text] of Object.entries(mainThen)) put(rel, text);
      git('add', '-A'); git('commit', '-qm', 'main moved'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
      git('checkout', '-q', '--detach', pr);
    }
    let out = '';
    try { out = execFileSync(process.execPath, ['-e', buildPregateLightScript(ratchet, null, [], [], {}, more.branch)], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ELANOUS_REVIEW_WORK_ITEM: undefined, GITHUB_HEAD_REF: undefined } }); } // the server that checks a PR names that PR's own record: it is not this story's
    catch (e) { out = String((e as { stdout?: string }).stdout ?? ''); }
    const m = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(out);
    if (!m?.[1]) throw new Error(`no pregate receipt: ${out.slice(-400)}`);
    return JSON.parse(m[1]) as Payload;
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

describe('TRAIN-RATCHET-BEFORE-BOARD (shipped pregate-light.yaml · real pregate script)', () => {
  test('the shipped policy names the train ratchet suite', () => {
    expect(SHIPPED?.timeoutSec).toBeGreaterThan(0);
    expect(SHIPPED?.perTestTimeoutSec).toBe(60);
    expect(SHIPPED?.tests).toContain('scripts/ratchets/*.test.ts');
    expect(SHIPPED?.tests).toContain('test/rules-contract.test.ts');
  });

  test('① RED→GREEN: a refactor-radius red is caught at pregate, not in the train', () => {
    const before = pregate('.rules/reviews/hand-agy-1%2Freview-fix.md', null);
    const after = pregate('.rules/reviews/hand-agy-1%2Freview-fix.md', ONLY_RATCHETS);
    const r = after.steps.find((s) => s.name === 'ratchet');
    console.log(`[pregate-ratchet ①] before: failure ${before.failure} · steps ${before.steps.map((s) => s.name).join(',')} | after: failure ${after.failure} · ratchet exit ${r?.exit} · ${r?.sec}s`);
    expect([before.failure, before.steps.map((s) => s.name)]).toEqual([null, ['diff-check', 'public-imports']]);
    expect([after.failure, r?.exit !== 0, typeof r?.sec]).toEqual(['ratchet', true, 'number']);
  });

  test('② a PR the ratchet accepts stays GREEN with the ratchet step on record', () => {
    const ok = pregate('docs/notes.md', ONLY_RATCHETS);
    expect([ok.failure, ok.steps.map((s) => [s.name, s.exit])]).toEqual([null, [['diff-check', 0], ['public-imports', 0], ['ratchet', 0]]]);
  });

  test('④b a listed ratchet test absent from the checkout (older base) → RED ratchet-missing (shipped on_missing: fail) · record runs the rest', () => {
    const partial = pregate('docs/notes.md', SHIPPED);
    const step = partial.steps.find((s) => s.name === 'ratchet');
    expect([SHIPPED?.onMissing, partial.failure, step?.exit, step?.sec, step?.missing?.includes('test/rules-contract.test.ts')]).toEqual(['fail', 'ratchet-missing', 1, 0, true]);
    const recorded = pregate('docs/notes.md', { ...SHIPPED!, onMissing: 'record' });
    expect([recorded.failure, recorded.steps.find((s) => s.name === 'ratchet')?.exit]).toEqual([null, 0]);
  });

  test('⑤ the detached checkout names the work item from the PR\'s one review fragment (rules-contract reads it like the train\'s GITHUB_HEAD_REF)', () => {
    const probe: [string, string] = ['scripts/ratchets/work-item.test.ts', [
      "import { expect, test } from 'bun:test';",
      "test('work item', () => { expect(process.env.ELANOUS_REVIEW_WORK_ITEM).toBe('OP/rules-touch'); });", ''].join('\n')];
    const named = pregate('.rules/reviews/OP%2Frules-touch.md', ONLY_RATCHETS, false, probe);
    expect([named.failure, named.steps.map((s) => [s.name, s.exit])]).toEqual([null, [['diff-check', 0], ['public-imports', 0], ['ratchet', 0]]]);
  });

  test('⑤b of several review records the one of the PR\'s own branch names the work item, and no other does', () => {
    // Each probe is red on main, where no name is given: a step that is green by itself and not for «red on main too» saw the right name.
    const named = (branch: string, want: string) => pregate('.rules/reviews/capsule%2Fother.md', ONLY_RATCHETS, false, ['scripts/ratchets/work-item.test.ts', [
      "import { expect, test } from 'bun:test';",
      `test('work item', () => { expect(process.env.ELANOUS_REVIEW_WORK_ITEM ?? '').toBe('${want}'); });`, ''].join('\n')], false, undefined,
    { files: ['.rules/reviews/OP%2Frules-touch.md', '.rules/reviews/fleet%2Ftaken-in.md'], branch }).steps.find((s) => s.name === 'ratchet');
    expect(named('OP/rules-touch', 'OP/rules-touch')).toMatchObject({ exit: 0 });
    expect(named('OP/rules-touch', 'OP/rules-touch')?.baseline).toBeUndefined();
    expect(named('OP/no-record', 'fleet/taken-in')?.baseline).toBe('preexisting-only');
  });

  test('④ fail closed: the policy asks for a ratchet and none of its tests is in the checkout → RED ratchet-missing (never a silent GREEN)', () => {
    const none = pregate('docs/notes.md', SHIPPED, false);
    expect([none.failure, none.steps.find((s) => s.name === 'ratchet')?.exit, none.steps.find((s) => s.name === 'ratchet')?.sec]).toEqual(['ratchet-missing', 1, 0]);
  });

  test('AUTOPSY-LAND-NO-FOCUSED-STAGE: code with no sibling test is RED no-focused-stage, not a green L2 that skipped focused', () => {
    const bare = pregate('src/land-graph/bare-module.ts', null);
    const covered = pregate('src/land-graph/covered.ts', null, true, undefined, true);
    const doc = pregate('docs/notes.md', null);
    console.log(`[no-focused-stage] bare ${bare.failure} ${bare.grade} ${bare.steps.map((s) => s.name).join(',')} | covered ${covered.failure} ${covered.grade} ${covered.steps.map((s) => s.name).join(',')} | doc ${doc.failure} ${doc.grade}`);
    expect([bare.failure, bare.grade, bare.steps.map((s) => [s.name, s.exit])]).toEqual(['no-focused-stage', 'L2', [['diff-check', 0], ['no-focused-stage', 1], ['public-imports', 0]]]);
    const focused = covered.steps.find((s) => s.name === 'focused');
    expect([focused?.exit === 0, covered.steps.some((s) => s.name === 'no-focused-stage')]).toEqual([true, false]);
    expect([doc.failure, doc.grade, doc.steps.map((s) => s.name)]).toEqual([null, 'L0', ['diff-check', 'public-imports']]);
  });

  test('③ the policy is the switch · shell characters in the test list are refused', () => {
    expect(loadPregateRatchet('/nonexistent/pregate-light.yaml')).toBeNull();
    expect(parsePregateLightPolicy('schema: 1\n').ratchet).toBeNull();
    for (const bad of ['a.test.ts; rm -rf /', 'a>file.test.ts', '$(x).test.ts', 'a b.test.ts', '../up.test.ts', 'a|b.test.ts'])
      expect(() => parsePregateLightPolicy("schema: 1\nratchet: { timeout_sec: 300, tests: ['" + bad + "'] }\n")).toThrow('ratchet.tests');
    expect(parsePregateLightPolicy("schema: 1\nratchet: { timeout_sec: 300, tests: ['src/instance/*ratchet*.test.ts', 'apps/pwa/src/a-b_c.test.ts'] }\n").ratchet?.tests.length).toBe(2);
    expect(parsePregateLightPolicy("schema: 1\nratchet: { timeout_sec: 300, tests: ['scripts/ratchets/*.test.ts'] }\n").ratchet?.perTestTimeoutSec).toBeUndefined();
    expect(parsePregateLightPolicy("schema: 1\nratchet: { timeout_sec: 300, per_test_timeout_sec: 60, tests: ['scripts/ratchets/*.test.ts'] }\n").ratchet?.perTestTimeoutSec).toBe(60);
    for (const bad of [0, -1, 1.5, "'60'"])
      expect(() => parsePregateLightPolicy("schema: 1\nratchet: { timeout_sec: 300, per_test_timeout_sec: " + bad + ", tests: ['scripts/ratchets/*.test.ts'] }\n")).toThrow('ratchet.per_test_timeout_sec');
  });

  test('⑥ PREGATE-RATCHET-PER-TEST-TIMEOUT: a slow (6s) ratchet fails without per_test_timeout_sec and is GREEN with shipped per_test_timeout_sec', () => {
    const slowMs = 6000; // 출처: C1 완료 조건 (6s slow ratchet exceeding Bun default 5s timeout)
    const slowProbe: [string, string] = ['scripts/ratchets/slow-ratchet.test.ts', [
      "import { expect, test } from 'bun:test';",
      `test('slow ratchet under host load', async () => { await Bun.sleep(${slowMs}); expect(true).toBe(true); });`,
      '',
    ].join('\n')];
    const withoutPerTest: PregateRatchet = { tests: ONLY_RATCHETS.tests, timeoutSec: ONLY_RATCHETS.timeoutSec, onMissing: ONLY_RATCHETS.onMissing };
    const withoutLimit = pregate('docs/notes.md', withoutPerTest, false, slowProbe);
    const withLimit = pregate('docs/notes.md', ONLY_RATCHETS, false, slowProbe);
    const rWithout = withoutLimit.steps.find((s) => s.name === 'ratchet');
    const rWith = withLimit.steps.find((s) => s.name === 'ratchet');
    console.log(`[pregate-ratchet ⑥] without per_test_timeout_sec: failure ${withoutLimit.failure} · exit ${rWithout?.exit} · ${rWithout?.sec}s | with ${ONLY_RATCHETS.perTestTimeoutSec}s: failure ${withLimit.failure} · exit ${rWith?.exit} · ${rWith?.sec}s`);
    // main times out on it as well, so it does not stop the PR
    expect([withoutLimit.ratchetBaseline?.preexisting?.length, rWithout?.baseline]).toEqual([1, 'preexisting-only']);
    expect([withLimit.failure, withLimit.steps.map((s) => [s.name, s.exit])]).toEqual([null, [['diff-check', 0], ['public-imports', 0], ['ratchet', 0]]]);
  }, 30_000);
});

describe('a ratchet main already fails', () => {
  const FILE = 'scripts/ratchets/refactor-radius.test.ts', NAME = `${FILE} > refactor-radius: no new review notes under .rules/reviews`;
  const redMain = { '.rules/reviews/old.md': 'x\n' };
  const step = (p: Payload) => p.steps.find((s) => s.name === 'ratchet');

  test('main fails the same test with the same list → the PR passes, and the receipt names it', () => {
    const p = pregate('docs/notes.md', ONLY_RATCHETS, true, undefined, false, redMain);
    expect([p.failure, step(p)?.exit, step(p)?.baseline]).toEqual([null, 0, 'preexisting-only']);
    expect([p.ratchetBaseline?.newRed, p.ratchetBaseline?.preexisting]).toEqual([[], [NAME]]);
  });

  test('the PR adds one more to the list main fails on → RED, and only the added one is named', () => {
    const p = pregate('.rules/reviews/mine.md', ONLY_RATCHETS, true, undefined, false, redMain);
    expect([p.failure, p.ratchetBaseline?.newRed]).toEqual(['ratchet', [NAME]]);
    expect(p.ratchetBaseline?.grown?.[NAME]).toEqual([expect.stringContaining('.rules/reviews/mine.md')]);
  });

  test('a test of the same name newly fails in another file → RED', () => {
    const twin: [string, string] = ['scripts/ratchets/twin.test.ts', [
      "import { expect, test } from 'bun:test';", "import { existsSync } from 'node:fs';",
      "test('refactor-radius: no new review notes under .rules/reviews', () => { expect(existsSync('docs/notes.md')).toBe(false); });", ''].join('\n')];
    const p = pregate('docs/notes.md', ONLY_RATCHETS, true, twin, false, redMain);
    expect([p.failure, p.ratchetBaseline?.newRed, p.ratchetBaseline?.preexisting]).toEqual(['ratchet', [NAME.replace(FILE, twin[0])], [NAME]]);
  });

  test('main repaired the ratchet after the PR branched → judged on the merged tree, not on the old one', () => {
    const broken: [string, string] = ['scripts/ratchets/fixed-on-main.test.ts', "import { expect, test } from 'bun:test';\ntest('gate', () => expect(1).toBe(2));\n"];
    const p = pregate('docs/notes.md', ONLY_RATCHETS, true, broken, false, { [broken[0]]: broken[1].replace('toBe(2)', 'toBe(1)') });
    expect([p.failure, step(p)?.exit]).toEqual([null, 0]);
  });

  test('main got a new required ratchet after the PR branched → the merged tree has it; a PR that conflicts with main is RED for the conflict and goes no further', () => {
    const added = 'scripts/ratchets/added-on-main.test.ts', ratchet = { ...ONLY_RATCHETS, tests: [...ONLY_RATCHETS.tests, added] };
    const onMain = { [added]: "import { expect, test } from 'bun:test';\ntest('new rule', () => expect(1).toBe(1));\n" };
    const clean = pregate('docs/notes.md', ratchet, true, undefined, false, onMain);
    expect([clean.failure, step(clean)?.exit, step(clean)?.missing]).toEqual([null, 0, undefined]);
    const conflict = pregate('docs/notes.md', ratchet, true, undefined, false, { ...onMain, 'docs/notes.md': 'written on main too\n' });
    expect([conflict.failure, step(conflict), conflict.notMeasured]).toEqual(['merge-main', undefined, ['public-imports', 'ratchet']]);
  });
});

describe('path-required scenes through the light job and persisted receipt', () => {
  for (const event of ['worker', 'policy', 'unrelated', 'missing', 'delta', 'mixed', 'rename'] as const) {
    test(event, () => { checkLightPregate(event); });
  }
});
