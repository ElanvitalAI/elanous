/**
 * CANVAS-HIRE-ELAN proof (0.4.12 · ops-synthetic).
 * C1 — the hire wizard writes an agent.yaml v3 diff (identity · mode task · ports body/brain Auto by default · browser session
 *      machine/human · allow.skills) that passes the same five checks; no host literal and no model id literal.
 * E1 — the person picks a fixed brain → kept as written, Auto never overrides it.
 * U1 — synthetic wizard inputs (many seeds) → every diff lints.
 * ⊕ WEAVE-DYNAMIC-ELAN §6 merge: «hire as node / as supervisor» → agent.yaml diff ⊕ weave diff in one bundle.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { hirePreview, hireWizardDefaults, HIRE_STEPS, nextStep, stepIssues, wizardDraftInput, type HireWizardState } from './hire-elan';
import { draftElanBundle } from '../../../../../src/loop-agent/v3/agent-draft';
import { hostRoleValues, parseAgentPorts } from '../../../../../src/loop-agent/v3/agent-ports';
import { checkElanDraft, checkHireGraph, readElanTemplate } from '../../../../../src/loop-agent/v3/hire-checks';

const template = readElanTemplate('mission');
const roles = hostRoleValues()!;
const ticksMax = (parse(template.agentYaml) as { policies: { ticks_max: number } }).policies.ticks_max;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const filled = (patch: Partial<HireWizardState> = {}): HireWizardState => ({
  ...hireWizardDefaults(), id: 'researcher', title: 'Researcher', soul: 'finds the three best sources and cites them', goal: 'one cited summary per ask', ...patch,
});
const agentOf = (state: HireWizardState) => parse(hirePreview(state, template).bundle.files['agent.yaml']!) as Record<string, any>;

describe('C1 — wizard → agent.yaml v3 diff through the five checks', () => {
  test('all-Auto hire: task mode · identity · no ports/allow keys · five checks pass · no host or model literal', () => {
    const { bundle } = hirePreview(filled(), template);
    expect(bundle.dir).toBe('graphs/loop-agents/_templates/researcher');
    expect(Object.keys(bundle.files)).toEqual(['agent.yaml', 'soul.md', ...Object.keys(template.files).filter((f) => f !== 'soul.md')]);
    const agent = parse(bundle.files['agent.yaml']!) as Record<string, any>;
    expect(agent.mode).toBe('task');
    expect(agent.identity).toMatchObject({ id: 'researcher', address: 'RESEARCHER', title: 'Researcher', soul: 'soul.md' });
    expect(agent.manifest).toMatchObject({ name: 'researcher', provides: { agent: 'researcher' } });
    expect(agent.ports).toBeUndefined();
    expect(agent.allow).toBeUndefined();
    expect(agent.brain).toBeUndefined();
    expect(bundle.files['agent.yaml']).not.toMatch(/\bhost\s*:/u);
    expect(bundle.patch.startsWith('--- /dev/null\n+++ b/graphs/loop-agents/_templates/researcher/agent.yaml')).toBe(true);
    const report = checkElanDraft(bundle, template);
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
  });

  test('picked body role · browser machine/human · skills land under ports/allow and lint', () => {
    for (const session of ['machine', 'human'] as const) {
      const state = filled({ body: { role: roles[0]! }, browser: session, skills: ['omni-crawl', 'research'] });
      const agent = agentOf(state);
      expect(agent.ports).toEqual({ body: { role: roles[0] }, browser: { session } });
      expect(agent.allow).toEqual({ skills: ['omni-crawl', 'research'] });
      expect(checkElanDraft(hirePreview(state, template).bundle, template).issues).toEqual([]);
    }
  });

  test('the checks refuse a host name, a bad session, a raised cap and a foreign file', () => {
    const hostName = draftElanBundle({ ...wizardDraftInput(filled()), body: { role: 'some-machine-name' } }, template);
    expect(checkElanDraft(hostName, template).issues.map((i) => i.check)).toContain('lint');
    const robot = parse(hostName.files['agent.yaml']!) as Record<string, unknown>;
    robot.ports = { browser: { session: 'robot' } };
    const badSession = { ...hostName, files: { ...hostName.files, 'agent.yaml': stringify(robot) } };
    expect(checkElanDraft(badSession, template).issues.some((i) => /ports\.browser/u.test(i.message))).toBe(true);
    const ok = hirePreview(filled(), template).bundle;
    const raised = { ...ok, files: { ...ok.files, 'agent.yaml': ok.files['agent.yaml']!.replace(/cap: L2/u, 'cap: L3') } };
    expect(checkElanDraft(raised, template).issues.map((i) => i.check)).toContain('cap');
    const foreign = { ...ok, files: { ...ok.files, 'run.sh': 'echo hi\n' } };
    expect(checkElanDraft(foreign, template).issues.map((i) => i.check)).toContain('scope');
  });

  test('a missing, unparsable or empty host registry fails a body role (never «any word goes»); Auto still passes', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'host-registry-'));
    const broken = join(scratch, 'host-registry.yaml');
    writeFileSync(broken, 'axes: { role: { values: [hand, \n');
    const emptyAxis = join(scratch, 'empty.yaml');
    writeFileSync(emptyAxis, 'axes: { role: { values: [] } }\n');
    expect(hostRoleValues(broken)).toBeNull();
    expect(hostRoleValues(emptyAxis)).toBeNull();
    const sources = [() => null, () => hostRoleValues('/nonexistent/host-registry.yaml'), () => hostRoleValues(broken), () => hostRoleValues(emptyAxis)];
    for (const roleSource of sources) {
      const errors: string[] = [];
      parseAgentPorts({ body: { role: roles[0] } }, errors, roleSource);
      expect(errors.some((e) => /unreadable/u.test(e))).toBe(true);
      const auto: string[] = [];
      parseAgentPorts({ browser: { session: 'machine' } }, auto, roleSource);
      expect(auto).toEqual([]);
    }
    rmSync(scratch, { recursive: true, force: true });
  });

  test('the drafted version is major 1 — what elan:<id>@^1 and loop:<id>@1 refer to; a placement without a weave fails loudly', () => {
    expect(agentOf(filled()).manifest.version).toBe('1.0.0');
    expect(() => hirePreview(filled({ placement: { as: 'supervisor' } }), template)).toThrow('위브');
  });

  test('wizard steps gate on their own fields and keep every pick', () => {
    let state = hireWizardDefaults();
    expect(stepIssues(state)).not.toEqual([]);
    expect(nextStep(state).step).toBe('identity');
    state = { ...state, id: 'writer', title: 'Writer', soul: 'writes the brief' };
    for (let i = 1; i < HIRE_STEPS.length; i++) state = nextStep(state);
    expect(state.step).toBe('preview');
  });
});

describe('E1 — a fixed brain is kept as written', () => {
  test('the person\'s model ⊕ effort survive the walk, the preview and a re-draft; Auto never fills it', () => {
    const picked = { model: 'person-picked-catalog-id', effort: 'high' as const };
    let state = filled({ brain: picked });
    for (let i = 0; i < HIRE_STEPS.length; i++) state = nextStep(state);
    expect(state.brain).toEqual(picked);
    const bundle = hirePreview(state, template).bundle;
    expect((parse(bundle.files['agent.yaml']!) as Record<string, any>).ports.brain).toEqual(picked);
    expect(checkElanDraft(bundle, template).issues).toEqual([]);
    // Re-drafting from the drafted file keeps it (the writer never rewrites a person's pick).
    const again = draftElanBundle(wizardDraftInput(state), { ...template, agentYaml: bundle.files['agent.yaml']! });
    expect((parse(again.files['agent.yaml']!) as Record<string, any>).ports.brain).toEqual(picked);
    // Effort only = still Auto model (pace routing picks it).
    expect(agentOf(filled({ brain: { effort: 'low' } })).ports.brain).toEqual({ effort: 'low' });
  });
});

describe('U1 — synthetic wizard inputs → diffs that lint', () => {
  test('seeds × random wizard choices → five checks pass for every draft', () => {
    const SEEDS = 40;
    let passed = 0;
    const failures: string[] = [];
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = rng(seed);
      const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
      const state = filled({
        id: `elan-${seed}`, title: `Elan ${seed}`, soul: `synthetic hire ${seed}`,
        body: r() < 0.5 ? 'auto' : { role: pick(roles) },
        brain: r() < 0.5 ? 'auto' : r() < 0.5 ? { effort: pick(['low', 'medium', 'high'] as const) } : { model: `synthetic-pick-${seed}`, effort: pick(['low', 'medium', 'high'] as const) },
        browser: pick(['none', 'machine', 'human'] as const),
        skills: r() < 0.3 ? [] : [`skill-${seed}`, ...(r() < 0.5 ? ['research'] : [])],
        kpi: r() < 0.5 ? null : { name: `kpi_${seed}`, direction: pick(['at_least', 'at_most'] as const), target: Math.round(r() * 100) / 10, unit: '개' },
      });
      const report = checkElanDraft(hirePreview(state, template).bundle, template);
      if (report.ok) passed++; else failures.push(`seed ${seed}: ${report.issues.map((i) => i.message).join(' | ')}`);
    }
    console.log(`[CANVAS-HIRE-ELAN U1] seeds=${SEEDS} passed=${passed}`);
    expect(failures).toEqual([]);
    expect(passed).toBe(SEEDS);
  }, 60_000);
});

describe('hire as node / as supervisor (WEAVE-DYNAMIC-ELAN §6 merge) — agent diff ⊕ weave diff, one bundle', () => {
  const weave = `# a weave the canvas opened
apiVersion: elanous.dev/graph/v2
graph: { id: digest, version: 1.0.0, layer: flow, purpose: digest }
entry: fetch
nodes:
  - { id: fetch, type: gate }
  - { id: publish, type: gate }
edges:
  - { from: fetch, to: publish }
  - { from: publish, to: done }
terminal: [done, failed]
`;
  test('supervisor: one supervisors row (first = primary · hitl only = structural authority 0) · the apply gate passes · comments kept', () => {
    const preview = hirePreview(filled({ placement: { as: 'supervisor' } }), template, weave);
    expect(preview.graph?.nextYaml.startsWith('# a weave the canvas opened')).toBe(true);
    expect((parse(preview.graph!.nextYaml) as Record<string, any>).supervisors).toEqual([{ ref: 'loop:researcher@1', role: 'primary', scope: 'run', authority: ['hitl'] }]);
    const report = checkHireGraph('digest', preview.graph!.baseYaml, preview.graph!.nextYaml);
    expect(report.issues).toEqual([]);
    expect(report.diff.ops.every((op) => op.path[0] === 'supervisors')).toBe(true);
    expect(checkElanDraft(preview.bundle, template).ok).toBe(true);
    // A second hire joins as an observer (the loader keeps exactly one primary) and still passes the gate.
    const second = hirePreview(filled({ id: 'critic', placement: { as: 'supervisor' } }), template, preview.graph!.nextYaml);
    expect((parse(second.graph!.nextYaml) as Record<string, any>).supervisors[1]).toEqual({ ref: 'loop:critic@1', role: 'observer', scope: 'run', authority: ['hitl'] });
    expect(checkHireGraph('digest', second.graph!.baseYaml, second.graph!.nextYaml).issues).toEqual([]);
  });

  test('node: elan cell inserted after a node, edge rewired by outcome; the apply gate passes (WEAVE-ELAN-NODE elan: branch)', () => {
    const preview = hirePreview(filled({ placement: { as: 'node', nodeId: 'research', after: 'fetch', goal: 'find sources', innerSteps: ticksMax } }), template, weave);
    const next = parse(preview.graph!.nextYaml) as Record<string, any>;
    expect(next.nodes.map((n: { id: string }) => n.id)).toEqual(['fetch', 'research', 'publish']);
    expect(next.nodes[1]).toEqual({ id: 'research', type: 'subgraph', call: 'elan:researcher@^1', with: { goal: 'find sources' }, budget: { inner_steps: ticksMax } });
    expect(next.edges).toEqual([{ from: 'fetch', to: 'research' }, { from: 'research', on: 'outcome', map: { done: 'publish', failed: 'failed' } }, { from: 'publish', to: 'done' }]);
    const report = checkHireGraph('digest', preview.graph!.baseYaml, preview.graph!.nextYaml);
    expect(report.diff.ops.every((op) => op.path[0] === 'nodes' || op.path[0] === 'edges')).toBe(true);
    // WEAVE-ELAN-NODE: the `elan:` branch is in the grammar — the gate passes; the run proof is src/graph-runner/runner/elan-unit.test.ts
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
  });
});
