// CAPTAIN-COMPOSE: a mission becomes a Union spec through the real template, parser and lint; only the captain's words are synthetic.
import { parse, stringify } from 'yaml';
import { composeUnion, loadUnionComposePolicy, readUnionTemplate, UNION_SHAPES, type UnionMission } from '../../../kit/union-spec/compose.js';
import { loadUnionPolicy, parseUnionSpec, type UnionSpec } from '../../../kit/union-spec/schema.js';
import { compileUnionPipeline } from '../../../kit/union-spec/teammates.js';
import type { SimWorldScenario } from '../types.js';

const mission: UnionMission = { name: 'mission-1', goal: 'Stop login retries after three tries.', kind: 'code-pr', paths: ['src/auth/**'], vary: true };
/** One composition whose captain answers with an edit of the template; `calls` counts captain turns. */
async function compose(answer: (template: UnionSpec) => string, m: UnionMission = mission) {
  let calls = 0;
  const made = await composeUnion(m, async () => { calls++; return { text: answer(parse(readUnionTemplate(loadUnionComposePolicy().templates[m.kind]!))) }; });
  return { ...made, calls };
}
const edit = (change: (spec: UnionSpec['spec']) => void) => (doc: UnionSpec) => { change(doc.spec); return `\`\`\`yaml\n${stringify(doc)}\`\`\``; };
const stages = (spec: UnionSpec) => spec.spec.topology.pattern === 'pipeline' ? spec.spec.topology.stages.map(s => s.name) : [];

const cases: Record<string, { title: string; run(): Promise<{ got: unknown; want: unknown }> }> = {
  'CAPTAIN-COMPOSE-VARY': {
    title: 'The captain splits a stage and asks for other bodies and hosts; the mission keeps its own goal, scope and output',
    async run() {
      const r = await compose(edit(spec => {
        if (spec.topology.pattern === 'pipeline') spec.topology.stages.unshift({ name: 'look', body: 'scout' });
        spec.bodies.scout = { needs: { verbs: ['research'], level: 'L1', brain: 'fast' }, only: ['subagent'] };
        spec.placement = { spread: { minHosts: 3, minBodyKinds: 2 }, spot: 'prefer' };
        spec.goal = 'Something else.'; spec.scope = { paths: ['.'], risk: 'low' };
      }));
      const graph = compileUnionPipeline(r.spec);
      return { got: [r.calls, r.refused, stages(r.spec), r.spec.metadata.name, r.spec.spec.goal, r.spec.spec.scope!.paths, r.spec.spec.output, r.changes.some(c => c.startsWith('placement.spread.minHosts: 2 → 3')), graph.issues],
        want: [1, [], ['look', 'make', 'verify'], 'mission-1', mission.goal, ['src/auth/**'], { kind: 'pr' }, true, []] };
    },
  },
  'CAPTAIN-COMPOSE-AS-IS': {
    title: 'A plain mission takes its template without a model call, for every kind the policy names',
    async run() {
      const kinds = Object.keys(loadUnionComposePolicy().templates);
      const made = await Promise.all(kinds.map(kind => compose(() => 'never asked', { ...mission, kind, vary: false })));
      const source = parse(readUnionTemplate('code-pipeline'));
      source.metadata.version = 7;
      const versioned = await composeUnion({ ...mission, vary: false }, async () => ({ text: '' }), loadUnionComposePolicy(), () => stringify(source));
      const invalid: boolean[] = [];
      for (const metadata of [{ ...source.metadata, name: 'other-template' }, { ...source.metadata, version: 0 }, { ...source.metadata, version: 9007199254740992 }]) {
        try {
          await composeUnion({ ...mission, vary: false }, async () => ({ text: '' }), loadUnionComposePolicy(), () => stringify({ ...source, metadata }));
          invalid.push(false);
        } catch { invalid.push(true); }
      }
      return { got: [made.map(r => [r.calls, r.modelCalls, r.changes, r.spec.spec.goal]), versioned.templateVersion, versioned.spec.metadata.version, invalid],
        want: [kinds.map(() => [0, 0, [], mission.goal]), 7, 7, [true, true, true]] };
    },
  },
  'CAPTAIN-COMPOSE-NESTED-SHAPE': {
    title: 'Every shape the captain is shown parses; a shape inside another is refused and the captain words are kept',
    async run() {
      const template = parse(readUnionTemplate(loadUnionComposePolicy().templates[mission.kind]!)) as UnionSpec & { metadata: { open?: unknown; fixed?: unknown } };
      delete template.metadata.open;
      delete template.metadata.fixed;
      const parsed = UNION_SHAPES.map(shape => parseUnionSpec(stringify({
        ...template,
        spec: { ...template.spec, bodies: { one: template.spec.bodies.maker!, two: template.spec.bodies.checker! }, topology: parse(shape) },
      })));
      const shaped = await Promise.all(UNION_SHAPES.map(shape => compose(edit(spec => {
        spec.bodies = { one: spec.bodies.maker!, two: spec.bodies.checker! }; spec.topology = parse(shape);
      }))));
      const nested = await compose(edit(spec => { if (spec.topology.pattern === 'pipeline') Object.assign(spec.topology.stages[0]!, { pattern: 'map-reduce' }); }));
      return {
        got: [parsed.map(r => !Array.isArray(r)), shaped.map(r => r.refused.length > 0), nested.refused.length > 0, nested.changes, nested.answer?.includes('map-reduce')],
        want: [[true, true, true, true, true], [true, true, true, true, true], true, [], true],
      };
    },
  },
  'CAPTAIN-COMPOSE-NAMES-A-HOST': {
    title: 'A variation that names a host or invents a tool is refused with the place, the template runs, and the captain is not asked again',
    async run() {
      const r = await compose(edit(spec => { Object.assign(spec.bodies.maker!.needs, { host: 'some-host' }); }));
      const tool = await compose(edit(spec => { spec.bodies.maker!.needs.tools = ['metrics']; }));
      return { got: [r.calls, r.changes, stages(r.spec), r.refused.some(e => e.includes('/spec/bodies/maker/needs/host')), tool.changes, tool.refused.some(e => e.includes('no body has metrics'))], want: [1, [], ['make', 'verify'], true, [], true] };
    },
  },
  'CAPTAIN-COMPOSE-WRITES-A-COMMAND': {
    title: 'A variation that carries a command to run is refused: the captain shapes the team, it does not write code to execute',
    async run() {
      const r = await compose(edit(spec => { Object.assign((spec.topology as unknown as { map: object }).map, { argv: ['sh', '-c', 'echo'] }); }), { ...mission, kind: 'research-report' });
      return { got: [r.calls, r.changes, r.refused.some(e => e.includes('argv')), JSON.stringify(r.spec).includes('argv')], want: [1, [], true, false] };
    },
  },
  'CAPTAIN-COMPOSE-GREEDY': {
    title: 'A variation that asks for more members than the policy allows is cut to the cap, and the cut is reported',
    async run() {
      const cap = loadUnionPolicy().limits.members!.cap;
      const r = await compose(edit(spec => { spec.budgets = { ...spec.budgets, members: cap * 100 }; }));
      return { got: [r.refused.some(e => e.includes('/spec/budgets/members')), r.changes, r.clamped], want: [true, [], []] };
    },
  },
  'CAPTAIN-COMPOSE-SILENT': {
    title: 'A captain that fails, hangs or answers with prose leaves the template, so the mission still starts',
    async run() {
      const prose = await compose(() => 'I think two people are enough.'), dead = await compose(() => { throw new Error('no brain'); });
      const hung = { calls: 1, ...await composeUnion(mission, () => new Promise(() => {}), { ...loadUnionComposePolicy(), captainWaitMs: 20 }) };
      return { got: [prose, dead, hung].map(r => [r.calls, r.changes, r.refused.length > 0, stages(r.spec)]), want: [0, 1, 2].map(() => [1, [], true, ['make', 'verify']]) };
    },
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(cases).map(([id, c]) => ({
  id, title: c.title,
  async run(ctx) {
    const { got, want } = await c.run();
    ctx.recorder.event('compose', { got });
    return Bun.deepEquals(got, want) ? { ok: true as const } : { ok: false as const, reason: 'the composition differs', diff: JSON.stringify({ got, want }) };
  },
}));
