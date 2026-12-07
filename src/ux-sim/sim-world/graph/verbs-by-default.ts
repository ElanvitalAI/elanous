import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { defaultVerbCatalogPath, loadVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { runGraph, validateUnitCalls, type GraphRunState } from '../../../graph-runner/runner.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { COMPOSITION_ROOT, handTask, selectTaskComposition, type CompletionKind } from '../../../task-agent/task-hand.js';
import type { SimWorldScenario } from '../types.js';

export interface VerbExecutionEvidence {
  completion: CompletionKind;
  launched: boolean;
  call?: NonNullable<GraphRunState['unitCalls']>[number];
}

interface CompositionRow {
  file: string;
  verbs: string[];
}

export function readVerbCompositions(): Record<CompletionKind, CompositionRow> {
  return parseYaml(readFileSync(defaultVerbCatalogPath(), 'utf8')).compositions;
}

export function resolvedComposition(kind: CompletionKind, row: CompositionRow) {
  const selected = selectTaskComposition(kind);
  if (selected.composition?.file !== row.file || selected.launcher !== 'graph-run' || !selected.unitsResolved || selected.error) {
    throw new Error(`${kind}: ${JSON.stringify(selected)}`);
  }
  const path = join(COMPOSITION_ROOT, selected.composition.file);
  const parsed = parseGraphTemplateYaml(readFileSync(path, 'utf8'), path);
  if (!parsed.template || parsed.errors.length) throw new Error(JSON.stringify(parsed.errors));
  return { path, units: validateUnitCalls(parsed.template, path) };
}

const loaded = loadVerbCatalog();
if (!loaded.catalog) throw new Error(loaded.errors.join('\n'));
const compositions = readVerbCompositions();

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...loaded.catalog.verbs.map((verb): SimWorldScenario => ({
    id: `VERBS-DEFAULT-${verb.verb.toUpperCase()}`,
    title: `Task Hand launches a default work graph and executes ${verb.verb}`,
    async run(ctx) {
      const entry = Object.entries(compositions).find(([, row]) => row.verbs.includes(verb.verb));
      if (!entry) return { ok: false, reason: `No default calls ${verb.verb}`, diff: verb.verb };
      const [key, row] = entry;
      const completion = key as CompletionKind;
      const { path, units } = resolvedComposition(completion, row);
      const calls = [verb, ...verb.variants].map(unit => unit.call);
      const node = [...units].find(([, unit]) => calls.includes(`${unit.template.graphId}@${unit.template.version}`))?.[0];
      const result = { outcome: 'done', result: { findings: [], summary: 'Synthetic work result' }, evidence: {}, undo: {} };
      const handler = () => ({ ok: true, ...result });
      const commandOutcomes: Readonly<Record<string, string>> = {
        'verb-verify:prepare': 'gate',
        'verb-verify:gate': 'pass',
        'verb-verify:review': 'pass',
      };
      let run: GraphRunState | undefined;
      const handed = await handTask({
        text: 'Complete the simulated work.',
        completion,
        live: true,
        statePath: join(ctx.universeRoot, 'tasks.json'),
        graphRunner: async (selectedPath, options) => {
          if (selectedPath !== path) throw new Error(`Unexpected default graph: ${selectedPath}`);
          run = await runGraph(selectedPath, {
            ...options,
            routeGraphEvents: false,
            deps: {
              ...options.deps,
              root: ctx.universeRoot,
              nodeLifecycle: ctx.recorder.nodeLifecycle,
              inProcessHandlers: { 'ta-decide': handler, 'ta-execute': handler, 'ta-remember': handler },
              runBash: async (_body, opts) => {
                const context = opts?.env?.ELANOUS_GRAPH_CONTEXT;
                if (!context) throw new Error('Missing graph command context');
                const { graphId, nodeId } = JSON.parse(readFileSync(context, 'utf8'));
                const outcome = commandOutcomes[`${graphId}:${nodeId}`] ?? result.outcome;
                ctx.recorder.event('verbs-default.inject-outcome', { graphId, nodeId, outcome });
                return { stdout: JSON.stringify({ ...result, outcome }), stderr: '', exitCode: 0 };
              },
            },
          });
          return run;
        },
      });
      const call = run?.unitCalls?.find(executed =>
        executed.node === node && calls.includes(`${executed.unit}@${executed.version}`));
      const evidence: VerbExecutionEvidence = { completion, launched: handed.launched, call };
      ctx.recorder.event('verbs-default.execution', { ...evidence, status: run?.status, path: run?.path });
      return handed.launched && run?.status === 'done' && call?.exit === 'done' && call.steps > 0
        ? { ok: true } : { ok: false, reason: 'The expected verb did not execute successfully',
          diff: JSON.stringify({ ...evidence, status: run?.status, path: run?.path, reason: run?.reason }) };
    },
  })),
  {
    id: 'VERBS-DEFAULT-UNKNOWN-UNIT',
    title: 'An unknown unit blocks task launch',
    async run(ctx) {
      const completion = 'watch-brief';
      const row = compositions[completion];
      const path = join(ctx.universeRoot, row.file);
      const source = readFileSync(resolvedComposition(completion, row).path, 'utf8');
      const unknown = 'verb-unregistered@1';
      mkdirSync(dirname(path), { recursive: true });
      ctx.recorder.event('verbs-default.inject-unit', { completion, call: unknown });
      writeFileSync(path, source.replace('call: verb-watch@1', `call: ${unknown}`));
      const selected = selectTaskComposition(completion, ctx.universeRoot);
      let launches = 0;
      try {
        await handTask({
          text: 'Collect a watch brief.',
          completion,
          live: true,
          compositionRoot: ctx.universeRoot,
          statePath: join(ctx.universeRoot, 'tasks.json'),
          graphRunner: async () => { launches++; throw new Error('Unexpected launch'); },
        });
      } catch (error) {
        const reason = String(error);
        ctx.recorder.event('verbs-default.refusal', { launches, reason });
        if (launches === 0 && selected.missingUnits.includes(unknown)
          && reason.includes('조합 단위 미해석') && reason.includes(unknown)) return { ok: true };
        return { ok: false, reason: 'Unexpected task refusal', diff: reason };
      }
      return { ok: false, reason: 'Task did not report a launch refusal', diff: `launches: ${launches}` };
    },
  },
  {
    id: 'VERBS-DEFAULT-FAILED-VERB',
    title: 'A failed decision runs the autopsy and ends the task',
    async run(ctx) {
      const completion = 'decision-support';
      const { path } = resolvedComposition(completion, compositions[completion]);
      const run = await runGraph(path, {
        quiet: true,
        routeGraphEvents: false,
        input: { ask: 'Review the research.', context: {}, prior: {} },
        deps: {
          root: ctx.universeRoot,
          runBash: async () => ({
            stdout: JSON.stringify({ outcome: 'done', result: { findings: [] }, evidence: {} }),
            stderr: '',
            exitCode: 0,
          }),
          inProcessHandlers: {
            'ta-decide': () => {
              ctx.recorder.event('verbs-default.inject-outcome', { verb: 'decide', outcome: 'failed' });
              return { ok: false, outcome: 'failed', result: {}, evidence: {}, error: 'Injected decision failure' };
            },
            'classify-failure': () => ({ ok: true, outcome: 'recover', result: {}, evidence: {} }),
          },
        },
      });
      const exits = run.unitCalls?.map(call => [call.node, call.exit]);
      ctx.recorder.event('verbs-default.failure-path', { path: run.path, exits, status: run.status });
      return run.status === 'failed' && run.path.join(',') === 'research,decide,autopsy,failed'
        && exits?.some(([node, exit]) => node === 'decide' && exit === 'failed')
        && exits.some(([node, exit]) => node === 'autopsy' && exit === 'recover')
        ? { ok: true } : { ok: false, reason: 'Unexpected failure route', diff: JSON.stringify({ path: run.path, exits, status: run.status, reason: run.reason }) };
    },
  },
];
