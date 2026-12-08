import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runAggregate } from '../../../kit/elan-organ/aggregate-package.js';
import type { ArtifactEnvelope } from '../../../kit/elan-organ/artifact.js';
import { driveLiveOrgan, type LiveElanEnd, type LiveElanRequest } from '../../../kit/elan-organ/live.js';
import { parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const pack = join(repo, 'plugins/research-brief');
const organPath = 'graphs/loop-agents/_organs/research-brief/organ.yaml';
const insightDependency = 'role: insight, after: [research]';
const declaration = () => readFileSync(join(pack, organPath), 'utf8')
  .replaceAll(/(?<!-)\bwriter\b/gu, 'insight')
  .replace('role: insight, kind:', `${insightDependency}, kind:`)
  .replace('owner: insight', 'owner: research')
  .replace('max_reassign: $policies.max_reassign }', 'max_reassign: $policies.max_reassign, repair_owner: true }')
  .replace('max_reassign: 2', 'max_reassign: 1');

const units = [
  { id: 'notes', role: 'research', goal: 'Collect source notes' },
  { id: 'brief', role: 'insight', goal: 'Write the brief' },
];

function artifact(role: string, headline: number): ArtifactEnvelope {
  const id = role === 'research' ? 'research.notes' : 'report.brief';
  return { apiVersion: 'elanous/elan-artifact@1', id, kind: 'doc', title: id, path: `/tmp/${id}.md`,
    producedBy: { elan: role, template: 'sim', role }, version: 1, facts: { headline_value: headline } };
}

async function stagedRun(root: string, mode: 'match' | 'mismatch' | 'repair', ownerAnswers: string[] = []) {
  const parsed = parseOrganSpec(declaration());
  if (!parsed.spec) throw new Error(parsed.errors.join('\n'));
  const spec = parsed.spec;
  let state: OrganState | null = null;
  let board = emptyBoard();
  let elapsed = 0;
  let finishResearch: (() => void) | undefined;
  const starts: LiveElanRequest[] = [];
  const choices: { node: string; keys: string[] }[] = [];
  const result = await driveLiveOrgan({ spec, units, maxTicks: 40, tickEveryMs: 1 }, {
    door: {
      async open(_need, _brain, start) {
        const handle = await start();
        return 'refused' in handle ? handle : { body: `elan:${handle.elan}`, handle };
      },
      release() {},
    },
    async start(req) {
      starts.push(req);
      const firstResearch = req.role === 'research' && starts.filter(start => start.role === 'research').length === 1;
      const refreshedInsight = mode === 'repair' && req.role === 'insight' && starts.filter(start => start.role === 'insight').length > 1;
      const headline = refreshedInsight ? Number(req.upstream?.[0]?.facts.headline_value) : req.role === 'insight' || mode === 'match' || (mode === 'repair' && !firstResearch) ? 3 : 2;
      const end: LiveElanEnd = { verdict: 'done', reason: 'Artifact ready', artifacts: [artifact(req.role, headline)] };
      const done = firstResearch ? new Promise<LiveElanEnd>(resolve => { finishResearch = () => resolve(end); }) : Promise.resolve(end);
      return { elan: `elan-${req.lease}`, done };
    },
    brainOf: () => ({ declared: null, grade: null, route: 'sim-brain', family: 'sim', channel: 'native', model: 'sim:model', skipped: [] }),
    async tick(facts, now, deps) {
      const next = await organTick(spec, state, facts, board, now, deps);
      state = next.state;
      board = next.board;
      return next;
    },
    emit() {},
    now: () => new Date(Date.UTC(2026, 11, 7) + elapsed * 1000),
    async sleep() {
      elapsed++;
      if (elapsed >= 3) finishResearch?.();
    },
    aggregate: input => runAggregate({ ...input, root }),
    human: {
      ask(question) {
        choices.push({ node: question.node, keys: question.choices.map(option => option.key) });
        return { id: question.node, options: question.choices };
      },
      answer(id) { return { choice: id === 'sign-off' ? 'approve' : ownerAnswers[choices.length - 1] ?? 'stop', by: 'sim-owner' }; },
    },
  });
  return { result, starts, choices };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ORGAN-STAGED-UNITS-FILE-ZERO-ROLE',
    title: 'The units-file CLI refuses a staged organ with a missing predecessor unit',
    async run(ctx) {
      const source = join(ctx.universeRoot, 'pack');
      const state = join(ctx.universeRoot, 'state');
      mkdirSync(state, { recursive: true });
      cpSync(pack, source, { recursive: true });
      writeFileSync(join(source, organPath), declaration());
      await installPlugin(source, { root: state, yes: true, cwd: repo });
      const unitsFile = join(ctx.universeRoot, 'units.json');
      writeFileSync(unitsFile, JSON.stringify([units[1]]));
      const command = [
        "import { Command } from 'commander';",
        "import { registerElanCommands } from './src/loop-agent/v5/elan-cli.ts';",
        "const program = new Command(); registerElanCommands(program);",
        "await program.parseAsync(process.argv.slice(1), { from: 'user' });",
      ].join('\n');
      const run = Bun.spawnSync([process.execPath, '-e', command, '--', 'elan', 'organs', '--run', 'research-brief',
        '--units', unitsFile, '--max-ticks', '0', '--json'], { cwd: repo, env: { ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
        stdout: 'pipe', stderr: 'pipe', timeout: 10_000 });
      const observed = { exitCode: run.exitCode, report: run.stdout.toString(), error: run.stderr.toString() };
      ctx.recorder.event('organ.units-file', observed);
      return observed.exitCode === 2 && observed.report.includes('exactly one unit per task role: research has 0')
        ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    },
  },
  {
    id: 'ORGAN-STAGED-AFTER-HANDOFF',
    title: 'A staged organ waits for research and passes the artifact to insight',
    async run(ctx) {
      const { result, starts } = await stagedRun(ctx.universeRoot, 'match');
      const done = result.events.findIndex(event => event.type === 'node.done' && event.node === 'notes');
      const split = result.events.findIndex(event => event.type === 'assign' && Array.isArray(event.tasks) && event.tasks.includes('brief'));
      const upstream = starts.find(start => start.role === 'insight')?.goal.split('\n').find(line => line.startsWith('Upstream artifacts:'));
      const { id, path, facts } = artifact('research', 3);
      const later = parseOrganSpec(declaration().replace('role: research, kind:', 'role: research, after: [insight], kind:'));
      const self = parseOrganSpec(declaration().replace(insightDependency, 'role: insight, after: [insight]'));
      const rejects = !later.spec && later.errors.includes('members: research.after must reference an earlier task role (insight)')
        && !self.spec && self.errors.includes('members: insight.after must reference an earlier task role (insight)');
      const observed = { done, split, upstream, later: later.errors, self: self.errors, delivered: result.delivered };
      ctx.recorder.event('organ.staged-handoff', observed);
      return done >= 0 && split > done && upstream === `Upstream artifacts: ${JSON.stringify([{ id, path, facts }])}` && rejects && result.delivered
        ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    },
  },
  {
    id: 'ORGAN-REPAIR-OWNER-FAILCLOSED',
    title: 'An unresolved mismatch exhausts one automatic repair and cannot be approved',
    async run(ctx) {
      const { result, starts, choices } = await stagedRun(ctx.universeRoot, 'mismatch');
      const aggregates = result.aggregates.map(a => [a.outcome, a.reassignCount, a.checks.length, a.checks[0]?.ok]);
      const roles = starts.map(start => start.role);
      const observed = { aggregates, roles, choices, delivered: result.delivered };
      ctx.recorder.event('organ.repair-limit', observed);
      return !result.delivered && roles.join(',') === 'research,insight,research,insight'
        && JSON.stringify(aggregates) === JSON.stringify([['reassign', 1, 1, false], ['ask-owner', 1, 1, false]])
        && JSON.stringify(choices) === JSON.stringify([{ node: 'ask-owner', keys: ['rework-research', 'stop'] }])
        ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    },
  },
  ...(['stop', 'accept-with-note'] as const).map((last): SimWorldScenario => ({
    id: last === 'stop' ? 'ORGAN-REWORK-SPENT-STOP' : 'ORGAN-REWORK-SPENT-ACCEPT',
    title: last === 'stop'
      ? 'A spent rework budget still offers two choices · «stop» dissolves as not delivered, never «goal met»'
      : 'A spent rework budget offers «accept as is, with a note» · the owner accepts and the package is delivered',
    async run(ctx) {
      const { result, choices } = await stagedRun(ctx.universeRoot, 'mismatch', ['rework-research', last]);
      const lesson = result.note?.lesson ?? '';
      const observed = { choices, delivered: result.delivered, lesson, aggregates: result.aggregates.map(a => a.outcome) };
      ctx.recorder.event('organ.rework-spent', observed);
      const cards = JSON.stringify(choices) === JSON.stringify([
        { node: 'ask-owner', keys: ['rework-research', 'stop'] },
        { node: 'ask-owner', keys: ['accept-with-note', 'stop'] },
      ]);
      const banner = last === 'stop'
        ? !result.delivered && lesson.includes('package not delivered — the owner stopped at ask-owner') && !lesson.includes('goal met')
        : result.delivered && lesson.includes('goal met');
      return cards && choices.every(card => card.keys.length >= 2) && banner ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    },
  })),
  {
    id: 'ORGAN-STAGED-REWORK-STALE-DOWNSTREAM',
    title: 'Upstream rework refreshes the completed downstream artifact',
    async run(ctx) {
      const { result, starts } = await stagedRun(ctx.universeRoot, 'repair');
      const roles = starts.map(start => start.role);
      const aggregates = result.aggregates.map(a => a.outcome);
      const insights = starts.filter(start => start.role === 'insight');
      const [insight, rerun] = insights;
      const finalValue = result.aggregates.at(-1)?.package.parts.find(part => part.id === 'report.brief')?.facts.headline_value;
      const observed = { roles, aggregates, originalGoal: insight?.goal, refreshedGoal: rerun?.goal, finalValue, delivered: result.delivered };
      ctx.recorder.event('organ.stale-downstream', observed);
      return roles.join(',') === 'research,insight,research,insight' && aggregates.join(',') === 'reassign,package-ok'
        && insight?.goal.includes('"headline_value":2') && rerun?.goal.includes('"headline_value":3')
        && finalValue === 3 && result.delivered
        ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    },
  },
];
