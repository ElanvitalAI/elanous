// SUPER-ELAN-GRADE-GATE (B1 · crown 12-17 03:0x) — synthetic event: the conformity monkey deletes `v2:` from the shipped TC agent.yaml
// in a temp copy · the lint refuses it (G1) and the elan-sim scene TC-S12 sees «refused» · the untouched file passes as super.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { gradeOf } from '../../../kit/elan-grade/index.js';
import { elanSimBodyRuns, runElanSimFile } from '../../elan-sim/run.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPER-ELAN-GRADE-GATE',
  title: 'grade super is a gate: v2 deleted → the lint refuses · the shipped TC passes as super',
  async run(ctx) {
    const repo = join(import.meta.dir, '../../../..');
    const src = join(repo, 'graphs/loop-agents/tc-super-agent');
    const trig = join(repo, 'graphs/triggers');
    const shipped = lintAgentDir(src, { triggersDir: trig });
    const observer = lintAgentDir(join(repo, 'graphs/loop-agents/judge-butler'), { triggersDir: trig });
    if (observer.compiled?.grade !== 'observer') return { ok: false, diff: `undeclared grade: expected observer, got ${observer.compiled?.grade ?? 'uncompiled'}` };
    const dir = join(ctx.universeRoot, 'tc-super-agent');
    cpSync(src, dir, { recursive: true });
    const j = parse(readFileSync(join(dir, 'agent.yaml'), 'utf8')) as Record<string, unknown>; delete j.v2;
    writeFileSync(join(dir, 'agent.yaml'), stringify(j));
    const removed = lintAgentDir(dir, { triggersDir: trig });
    const got = { shipped: shipped.compiled?.grade ?? null, removed: removed.compiled === null, gap: removed.errors.find(e => e.startsWith('grade super refused')) ?? null };
    const want = { shipped: 'super', removed: true, gap: 'grade super refused: G1 v2: block missing (kit/elan-grade · B1)' };
    if (JSON.stringify(got) !== JSON.stringify(want)) return { ok: false, diff: `want ${JSON.stringify(want)} · got ${JSON.stringify(got)}` };

    // Each invalid value is isolated so a different gap cannot mask the one under test.
    const cases: [string, (j: Record<string, unknown>) => void, string][] = [
      ['nonexistent KPI node', j => { (j.v2 as any).kpi.target_ref = 'kpi-tree:landing.no_such_node'; }, 'G2'],
      ['nonexistent stage node', j => { (j.v2 as any).kpi.target_ref = 'kpi-tree:stage.no_such_stage'; }, 'G2'],
      ['malformed KPI ref', j => { (j.v2 as any).kpi.target_ref = 'not-a-kpi-tree-ref'; }, 'G2'],
      ['no doors', j => { (j.v2 as any).actors.doors = []; }, 'G3'],
      ['no succession', j => { (j.v2 as any).succession = []; }, 'G4'],
      ['no brain tier', j => { delete (j.v2 as any).brain.tier; }, 'G5'],
      ['age null', j => { ((j.v2 as any).perception.required_inputs[0]).max_age_min = null; }, 'G6'],
      ['age negative', j => { ((j.v2 as any).perception.required_inputs[0]).max_age_min = -1; }, 'G6'],
      ['age unresolved', j => { ((j.v2 as any).perception.required_inputs[0]).max_age_min = '$policies.no_such_policy'; }, 'G6'],
      ['at_most null', j => { (j.kpis as any[])[0].at_most = null; }, 'G7'],
      ['at_least null', j => { const k = (j.kpis as any[])[0]; delete k.at_most; k.at_least = null; }, 'G7'],
    ];
    for (const [name, mutate, gap] of cases) {
      const input = parse(readFileSync(join(src, 'agent.yaml'), 'utf8')) as Record<string, unknown>;
      mutate(input);
      writeFileSync(join(dir, 'agent.yaml'), stringify(input));
      const lint = lintAgentDir(dir, { triggersDir: trig });
      if (gradeOf(input) !== 'observer' || lint.compiled !== null || !lint.errors.some(e => e.startsWith(`grade super refused: ${gap}`)))
        return { ok: false, diff: `${name}: expected observer and ${gap} lint refusal; got ${gradeOf(input)}, ${JSON.stringify(lint.errors)}` };
    }

    const stageInput = parse(readFileSync(join(src, 'agent.yaml'), 'utf8')) as Record<string, unknown>;
    (stageInput.v2 as any).kpi.target_ref = 'kpi-tree:stage.pregate';
    writeFileSync(join(dir, 'agent.yaml'), stringify(stageInput));
    const stageLint = lintAgentDir(dir, { triggersDir: trig });
    if (stageLint.compiled?.grade !== 'super' || stageLint.errors.length || gradeOf(stageInput) !== 'super')
      return { ok: false, diff: `existing stage.pregate: expected super, got ${JSON.stringify(stageLint.errors)}` };

    const scene = join(ctx.universeRoot, 'grade-shell.yaml');
    writeFileSync(scene, stringify({ schema: 'elan-sim-scene@1', id: 'GRADE-SHELL', title: 'Refuse a shell without v2', agent: 'dsp',
      assumptions: { seed: 1, clock: '2026-12-17T04:00:00+09:00', llm: 'stub' }, tick_min: 10,
      overlay: { merge: { grade: 'super' } }, ticks: [{}, { wake: false }, {}],
      expect: [{ tick: 1, kind: 'refused' }, { tick: 2, kind: 'refused' }, { tick: 3, kind: 'refused' }, { kind: 'acted', none: true }] }));
    const before = elanSimBodyRuns.n;
    const receipt = (await runElanSimFile(scene, 'dsp')).receipt;
    if (!receipt || receipt.verdict !== 'pass' || receipt.ticks.some(t => t.actions.length) || elanSimBodyRuns.n !== before)
      return { ok: false, diff: `shell: expected refusal on every tick and no body; got ${JSON.stringify({ verdict: receipt?.verdict, expect: receipt?.expect, bodyRuns: elanSimBodyRuns.n - before })}` };
    const control = elanSimBodyRuns.n;
    await runElanSimFile(join(repo, 'src/ux-sim/elan-sim/scenes/tc-super-agent/TC-S01-MAIL-DRAIN.yaml'), 'tc-super-agent');
    if (elanSimBodyRuns.n - control !== 2) return { ok: false, diff: `body counter control: expected 2, got ${elanSimBodyRuns.n - control}` };
    return { ok: true };
  },
}];
