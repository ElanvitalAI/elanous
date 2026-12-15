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

function light(files: ReadonlyArray<readonly [string, string]>): Payload {
  const repo = mkdtempSync(join(tmpdir(), 'no-focused-stage-'));
  try {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (rel: string, text: string) => { mkdirSync(join(repo, rel, '..'), { recursive: true }); writeFileSync(join(repo, rel), text); };
    git('init', '-qb', 'main');
    git('config', 'user.name', 'SimKit');
    git('config', 'user.email', 'simkit@example.invalid');
    put('package.json', JSON.stringify({ name: 'sim', private: true }));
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
}];
