// LOOP-AGENT-V5-TASK-MODE — agent.yaml `mode: task` lint/compile · resident agents unchanged · unknown top-level keys warn (ELAN-V5 S8.e).
// Expected values are independent literals (rule 11).
import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { lintAgentDir, lintAgentYaml } from '../v3/agent-yaml.js';
import { weaveFromOldForm } from '../../graph-v2/from-old-form.js';

const REPO = resolve(import.meta.dir, '../../..');
const TRIGGERS = join(REPO, 'graphs', 'triggers');
const TEMPLATE = join(REPO, 'graphs', 'loop-agents', '_templates', 'land-repair-task');
const FLEET = ['subagent', 'hand', 'child-harness', 'ta', 'elan'];

test('the land-repair-task template lints clean and compiles as an Elan (mode task · numbers from $policies · its pack and workflow)', () => {
  const r = lintAgentDir(TEMPLATE, { triggersDir: TRIGGERS, fleetDrivers: FLEET });
  expect([r.present, r.ok, r.errors, r.warnings]).toEqual([true, true, [], []]);
  const c = r.compiled!;
  expect([c.mode, c.task!.organs.ladder, c.task!.organs.start, c.task!.cap, c.task!.secretScope]).toEqual(['task', ['subagent', 'hand', 'child-harness', 'ta'], 'subagent', 2, ['github-token']]);
  expect([c.task!.budget.ticks, c.task!.budget.organs, c.task!.selfDestruct.maxFailures, c.task!.pool.maxActive, c.task!.memory.areaKey]).toEqual([40, 8, 4, 3, ['repo', 'host']]);
  expect([c.task!.weight.classes.feather.organMax, c.task!.weight.classes.normal.organMax, c.task!.weight.classes.heavy.organMax]).toEqual(['subagent', 'child-harness', 'ta']);
  expect(c.domainPackText).toContain('domain: land-repair');
  expect(c.workflowText).toContain('handler:elan-work');
});

test('every resident loop agent still lints exactly as before — no mode, no task, no unknown-key warning', () => {
  const dirs = readdirSync(join(REPO, 'graphs', 'loop-agents'), { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('_')).map(d => d.name);
  expect(dirs).toContain('guardian');
  for (const d of dirs) {
    let text: string; try { text = readFileSync(join(REPO, 'graphs', 'loop-agents', d, 'agent.yaml'), 'utf8'); } catch { continue; }
    const r = lintAgentYaml(text, join(REPO, 'graphs', 'loop-agents', d), { triggersDir: TRIGGERS, fleetDrivers: FLEET });
    expect([d, r.warnings.filter(w => w.includes('unknown top-level key')), r.compiled?.mode]).toEqual([d, [], undefined]);
  }
});

const soulDir = (): string => { const d = mkdtempSync(join(tmpdir(), 'la5-')); writeFileSync(join(d, 'soul.md'), '# e1 soul\n'); return d; };
const resident = (extra: string): string => `apiVersion: elanous/loop-agent@3
manifest: { name: e1, version: 0.1.0, requires: { executor: loop-agent@3, kits: [kpi], node_kinds: [gate], facts: [] }, provides: { agent: e1, kpis: [k1] } }
identity: { id: e1, soul: soul.md }
soul: { purpose: keep k1 up, values: [facts first], do_not: [never guess], voice: short, serves: [TC] }
supervisor: { duty: landing }
policies: { k1_min: 3 }
kpis: [{ name: k1, at_least: $policies.k1_min }]
wake: { trigger: { condition: { predicate: { kind: state-changed, parts: [{ file: '{stateRoot}/sim/wake' }] } } } }
body: { entry_node: s, terminal_nodes: [done], nodes: [{ node_id: s, kind: gate }, { node_id: done, kind: gate }], edges: [{ from: s, map: { ok: done } }] }
${extra}`;

test('an unknown top-level key warns by name (a typo no longer passes silently) · the lint stays ok', () => {
  const r = lintAgentYaml(resident('done_whn: [pr-ready]\ncapsule: { ladder: [subagent] }'), soulDir(), { fleetDrivers: FLEET });
  expect(r.ok).toBe(true);
  expect(r.warnings.filter(w => w.includes('unknown top-level key'))).toEqual([
    'done_whn: unknown top-level key — nothing reads it (typo, or a field that is not built)',
    'capsule: unknown top-level key — nothing reads it (typo, or a field that is not built)',
  ]);
});

test('mode refusals name their cause: unknown mode · task block on a resident · task mode without its block', () => {
  const dir = soulDir();
  expect(lintAgentYaml(resident('mode: cell'), dir, { fleetDrivers: FLEET }).errors).toContain('mode must be resident | task (got "cell")');
  expect(lintAgentYaml(resident('task: { done_when: [x] }'), dir, { fleetDrivers: FLEET }).errors).toContain('task: is only read with mode: task');
  expect(lintAgentYaml(resident('mode: task'), dir, { fleetDrivers: FLEET }).errors)
    .toContain('task: block is required when mode is task (done_when · budget · organs · memory_scope · pool · self_destruct · tick · weight)');
});

test('task template refusals: an Elan organ on the ladder · a receiver named in the template · a secret value instead of a name', () => {
  const text = readFileSync(join(TEMPLATE, 'agent.yaml'), 'utf8')
    .replace('ladder: [subagent, hand, child-harness, ta]', 'ladder: [subagent, hand, child-harness, ta, elan]')
    .replace('secret_scope: [github-token]', 'secret_scope: [github-token, "ghp_0123456789abcdef0123456789abcdef0123"]');
  const r = lintAgentYaml(text.replace(/(\ntask:\n)/u, '$1  owner: OP\n'), TEMPLATE, { triggersDir: TRIGGERS, fleetDrivers: FLEET });
  expect(r.ok).toBe(false);
  expect(r.errors).toContain("task.organs.ladder: an Elan does not grow another Elan as an organ (an Elan's parent spawns Elans)");
  expect(r.errors).toContain('task.owner: a task template never names a receiver — the receiver of a signal is resolved from the world at wake (RFC §0b)');
  expect(r.errors.some(e => e.startsWith('task.secret_scope: «ghp_01234567…» is not a lease name'))).toBe(true);
});

test('task-spec and resident wake lint pass for both old and Weave graph files', () => {
  const root = mkdtempSync(join(tmpdir(), 'la5-weave-'));
  try {
    const triggers = join(root, 'triggers');
    cpSync(TRIGGERS, triggers, { recursive: true });
    const oldTrig = [
      'graph_id: e1-wake',
      'version: 1',
      'entry_node: s',
      'terminal_nodes: [done]',
      'loop: { title: e1 wake, description: cron wake, owner: TC, managed_by: trigger-registry, trigger: { cron: "*/5 * * * *" }, goal: { kind: file-mtime, path: "{stateRoot}/e1" }, failure: { goal_deadline_min: 10, max_attempts: 1, backoff_sec: [60] } }',
      'nodes: [{ node_id: s, kind: gate }, { node_id: done, kind: gate }]',
      'edges: [{ from: s, on: outcome, map: { ok: done } }]',
    ].join('\n');
    const agentDir = join(root, 'e1');
    cpSync(soulDir(), agentDir, { recursive: true });
    const agentText = resident('').replace(/wake:\s*\{[^\n]*\}/u, 'wake: { registered_as: e1-wake, trigger: { cron: "*/5 * * * *" } }');

    writeFileSync(join(triggers, 'e1-wake.yaml'), oldTrig);
    const rOld = lintAgentYaml(agentText, agentDir, { triggersDir: triggers, fleetDrivers: FLEET });
    expect([rOld.ok, rOld.errors, rOld.warnings]).toEqual([true, [], []]);

    const weaveTrig = weaveFromOldForm(oldTrig).text;
    expect(weaveTrig).toContain('apiVersion: elanous.dev/graph/v2');
    writeFileSync(join(triggers, 'e1-wake.yaml'), weaveTrig);
    const rWeave = lintAgentYaml(agentText, agentDir, { triggersDir: triggers, fleetDrivers: FLEET });
    expect([rWeave.ok, rWeave.errors, rWeave.warnings]).toEqual([true, [], []]);

    const driftWeave = weaveTrig.replace('*/5 * * * *', '*/10 * * * *');
    writeFileSync(join(triggers, 'e1-wake.yaml'), driftWeave);
    const rDrift = lintAgentYaml(agentText, agentDir, { triggersDir: triggers, fleetDrivers: FLEET });
    expect(rDrift.ok).toBe(false);
    expect(rDrift.errors).toContain('wake drift: agent.yaml wake cron ≠ e1-wake.yaml trigger cron');

    const tplDir = join(root, 'tpl');
    cpSync(TEMPLATE, tplDir, { recursive: true });
    const weaveWf = [
      'apiVersion: elanous.dev/graph/v2',
      'graph: { id: elan-weave-test, version: 1.0.0, layer: flow, purpose: task-spec weave test }',
      'cap: L2',
      'entry: work',
      'terminal: [done, failed]',
      'nodes:',
      '  - { id: work, type: gate, max_visits: 1 }',
      '  - { id: done, type: gate, max_visits: 1 }',
      '  - { id: failed, type: gate, max_visits: 1 }',
      'edges:',
      '  - { from: work, on: outcome, map: { ok: done, fail: failed } }',
    ].join('\n');
    writeFileSync(join(tplDir, 'workflow.yaml'), weaveWf);
    const rTpl = lintAgentDir(tplDir, { triggersDir: triggers, fleetDrivers: FLEET });
    expect([rTpl.present, rTpl.ok, rTpl.errors, rTpl.warnings]).toEqual([true, true, [], []]);
    expect(rTpl.compiled?.workflowText).toContain('graph_id: elan-weave-test');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
