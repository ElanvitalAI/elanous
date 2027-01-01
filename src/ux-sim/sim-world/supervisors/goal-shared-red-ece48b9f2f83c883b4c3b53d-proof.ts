import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildCliAgentTools } from '../../../index.js';
import { setAstGrepProbeForTesting } from '../../../agent/search-toolkit.js';
import { applyToolProfile, parseToolProfile } from '../../../agent/tool-profile.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-ECE48B9F2F83C883B4C3B53D-PROOF',
  title: 'Coding profile retains the real CLI tool set with Plan',
  async run(ctx) {
    const sentinel = join(ctx.universeRoot, 'unrelated-change.txt');
    writeFileSync(sentinel, 'unrelated change\n');
    setAstGrepProbeForTesting(() => true);
    let names: string[];
    try {
      const all = buildCliAgentTools(undefined, { sessionId: 'sim-probe', emitFeedback: () => {} }, ctx.universeRoot).specs;
      names = applyToolProfile(all, parseToolProfile('coding')).tools!.map(tool => tool.name).sort();
    } finally {
      setAstGrepProbeForTesting(null);
    }
    const expected = ['AstGrep', 'Bash', 'DirectiveSearch', 'DocsSearch', 'Edit', 'Glob', 'Grep', 'ListDir', 'MarkStepDone', 'Plan', 'Read', 'Write', 'app_build', 'app_build_plan', 'browser', 'creative_account', 'creative_cost', 'creative_generate', 'creative_jobs', 'creative_soul_id', 'creative_upload', 'creative_workflow', 'firecrawl', 'propose_schedule'];
    if (JSON.stringify(names) !== JSON.stringify(expected)) return { ok: false, diff: `coding tool list differs: ${JSON.stringify(names)}` };
    const test = spawnSync(process.execPath, ['test', 'src/agent/coding-core-tools.test.ts', '-t', 'coding on the real CLI list'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    if (test.status !== 0 || !output.includes('(pass) tool profile invariants on the real CLI tool list > coding on the real CLI list (Plan on) leaves exactly the coding tools plus the search toolkit') || !output.includes('1 pass') || !output.includes('0 fail')) return { ok: false, diff: `named check failed: ${output}` };
    if (readFileSync(sentinel, 'utf8') !== 'unrelated change\n') return { ok: false, diff: 'unrelated change was modified' };
    ctx.recorder.event('coding-profile-checked', { names });
    return { ok: true };
  },
}];
