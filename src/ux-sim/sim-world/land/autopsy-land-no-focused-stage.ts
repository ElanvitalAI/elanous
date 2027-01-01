// AUTOPSY-LAND-NO-FOCUSED-STAGE — the light pregate used to grade a code diff L2 and skip focused when no sibling
// test existed, so land later refused the same head «no-focused-stage» (7 repeats). The stage is now the pregate's
// own failed step, and decide keeps that class. Docs and a covered sibling stay on the old path.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import { decide, type Facts, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

interface Payload {
  failure: string | null;
  grade: string;
  focused: string[];
  steps: { name: string; exit: number }[];
}

function light(files: ReadonlyArray<readonly [string, string]>, onMain: readonly string[] = []): Payload {
  const repo = mkdtempSync(join(tmpdir(), 'no-focused-stage-'));
  try {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (rel: string, text: string) => { mkdirSync(join(repo, rel, '..'), { recursive: true }); writeFileSync(join(repo, rel), text); };
    git('init', '-qb', 'main');
    git('config', 'user.name', 'SimKit');
    git('config', 'user.email', 'simkit@example.invalid');
    put('package.json', JSON.stringify({ name: 'sim', private: true }));
    for (const [rel, text] of files) if (onMain.includes(rel)) put(rel, text);
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    for (const [rel, text] of files) put(rel, text);
    git('add', '-A');
    git('commit', '-qm', 'pr');
    let out = '';
    try { out = execFileSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { out = String((e as { stdout?: string }).stdout ?? ''); }
    const m = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(out);
    if (!m?.[1]) throw new Error(`no pregate receipt: ${out.slice(-400)}`);
    return JSON.parse(m[1]) as Payload;
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

function asFacts(pr: number, files: string[], payload: Payload, universeRoot: string): Facts {
  const head = pr.toString(16).padStart(40, 'a');
  const failed = payload.steps.filter((s) => s.exit !== 0);
  const receipt: Receipt = {
    dir: universeRoot, head, host: 'fixture', focused: payload.focused, rawDir: universeRoot, grade: payload.grade,
    focusedExit: payload.steps.find((s) => s.name === 'focused')?.exit ?? null,
    ...(failed.length ? { red: { failed, ...(payload.failure ? { failure: payload.failure } : {}) } } : {}),
  };
  return {
    pr: { number: pr, head, title: 'Synthetic PR', author: 'fixture', base: 'main', state: 'OPEN', draft: false, files },
    receipt, olderReceiptHead: null, focused: null, hold: null, security: [], landedBefore: false,
  };
}

/** The runner of scenes, as far as the pregate reads it: a pack that is there passes, and any other name is an error. */
const RUNNER = "import { existsSync, readFileSync } from 'node:fs';\nconst ref = process.argv[4], file = `src/ux-sim/worlds/packs/${ref}.yaml`;\nif (!existsSync(file)) process.exit(2);\nconst red = /RED/.test(readFileSync(file, 'utf8'));\nconsole.log(JSON.stringify({ schema: 'simkit-receipt@1', verdict: red ? 'red' : 'green', totals: { pass: red ? 0 : 1, failures: red ? 1 : 0 } }));\nprocess.exit(red ? 1 : 0);\n";
const scenePr = (module: string, pack: string, id = 'A', more: ReadonlyArray<readonly [string, string]> = []) => light([['bin/elanous.mjs', RUNNER], [`src/ux-sim/sim-world/land/${module}.ts`, 'export {};\n'],
  [`src/ux-sim/worlds/packs/land/${pack}.yaml`, `world: land\nscenarios:\n  - { id: ${id}, module: src/ux-sim/sim-world/land/${module}.ts }\n`], ...more], ['bin/elanous.mjs']);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AUTOPSY-LAND-NO-FOCUSED-STAGE',
  title: 'A code diff with no focused test is refused at pregate, not after a skipped stage',
  async run(ctx) {
    const bare = light([['src/land-graph/bare-module.ts', 'export const changed = 1;\n']]);
    const covered = light([
      ['src/land-graph/covered.ts', 'export const changed = 1;\n'],
      ['src/land-graph/covered.test.ts', "import { expect, test } from 'bun:test';\ntest('covers', () => { expect(1).toBe(1); });\n"],
    ]);
    const doc = light([['docs/notes.md', 'notes\n']]);
    const bareDecision = decide(asFacts(39667, ['src/land-graph/bare-module.ts'], bare, ctx.universeRoot));
    const coveredDecision = decide(asFacts(38941, ['src/land-graph/covered.ts', 'src/land-graph/covered.test.ts'], covered, ctx.universeRoot));
    const docDecision = decide(asFacts(40517, ['docs/notes.md'], doc, ctx.universeRoot));
    ctx.recorder.event('land.no-focused-stage', {
      bare: { failure: bare.failure, grade: bare.grade, steps: bare.steps, cls: bareDecision.cls },
      covered: { failure: covered.failure, steps: covered.steps.map((s) => s.name), action: coveredDecision.action, cls: coveredDecision.cls },
      doc: { failure: doc.failure, grade: doc.grade, lane: docDecision.lane },
    });
    const coveredFocused = covered.steps.find((s) => s.name === 'focused');
    if (bare.failure !== 'no-focused-stage' || bareDecision.cls !== 'no-focused-stage'
      || !coveredFocused || coveredFocused.exit !== 0 || covered.steps.some((s) => s.name === 'no-focused-stage')
      || coveredDecision.cls === 'no-focused-stage'
      || doc.failure !== null || doc.grade !== 'L0' || docDecision.lane !== 'L0-doc-only') {
      return { ok: false, reason: 'focused-stage structure drifted', diff: JSON.stringify({ bare, covered, doc, bareDecision, coveredDecision, docDecision }) };
    }
    return { ok: true };
  },
}, {
  id: 'SCENE-PR-FINDS-ITS-PACK',
  title: 'A PR of scenes runs them, whatever the file and its pack are called; a red scene, a scene no pack names and a change beside the scenes are refused',
  async run() {
    const said = (p: Payload) => `${p.steps.find(s => /focused/u.test(s.name))?.exit}:${p.focused.join()}`;   // this folder has no type checker, so later stages are red
    const got = [scenePr('plain-name', 'plain-name'), scenePr('S58-008-SCENES', 'S58-008-SCENES'), scenePr('s58-009-scenes', 'S58-009-SCENES'), scenePr('S1', 'S1', 'RED'),
      light([['src/ux-sim/sim-world/land/ALONE.ts', 'export {};\n']]), scenePr('S2', 'S2', 'A', [['src/land-graph/product.ts', 'export const changed = 1;\n']])].map(said);
    const want = ['0:land/plain-name', '0:land/S58-008-SCENES', '0:land/S58-009-SCENES', '1:land/S1', '1:', '1:'];
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'the focused stage of a PR of scenes differs', diff: JSON.stringify({ got, want }) };
  },
}, {
  id: 'EMPTY-TEST-IS-NO-TEST',
  title: 'A change whose tests are all empty has no test; one that compares, asserts, judges through a scene or is skipped here has one',
  async run() {
    const product = ['src/land-graph/product.ts', 'export const changed = 1;\n'] as const, neighbour = ['src/land-graph/other.test.ts', "import { expect, test } from 'bun:test';\ntest('other', () => { expect(1).toBe(1); });\n"] as const;
    const refused = (text: string, ...more: ReadonlyArray<readonly [string, string]>) => {
      const p = light([product, ['src/land-graph/product.test.ts', text], ...more]);
      return p.steps.find(s => s.name === 'focused')?.exit === 0 ? p.failure === 'no-focused-stage' : `the tests did not run: ${JSON.stringify(p.steps)}`;
    };
    const got = {
      empty: refused('\n'), comparesNothing: refused("import { test } from 'bun:test';\ntest('works', () => {});\n"),
      compares: refused("import { expect, test } from 'bun:test';\nimport { changed } from './product.js';\ntest('works', () => { expect(changed).toBe(1); });\n"),
      asserts: refused("import { test } from 'bun:test';\nimport assert from 'node:assert';\ntest('works', () => { assert.equal(1, 1); });\n"),
      throughAScene: refused("import { test } from 'bun:test';\nimport { judge } from './judge.js';\ntest('works', () => judge());\n", ['src/land-graph/judge.ts', 'export const judge = () => {};\n']),
      skippedHere: refused("import { test } from 'bun:test';\ntest.skip('only on a Mac', () => {});\n"),
      besideARealOne: refused('\n', neighbour),
    };
    const want = { empty: true, comparesNothing: true, compares: false, asserts: false, throughAScene: false, skippedHere: false, besideARealOne: false };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'an empty test stands for the test of the change, or a real one does not', diff: JSON.stringify({ got, want }) };
  },
}];
