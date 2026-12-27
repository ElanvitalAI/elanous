// WEAVE-GRAPH-TEMPLATES-TEST-BOTH-FORMS — graph-templates.test.ts passes on both old-form and Weave graphs
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { graphDocument } from '../../../graph-v2/graph-document.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { buildStageNodeContext, resolveStageUnits, stageNodeContextObservation } from '../../../self-implement/graph-stage-units.js';
import {
  compileGraphTemplate,
  defaultGraphsDir,
  IMPLEMENT_STAGE_UNITS,
} from '../../../self-implement/graph-templates.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MAIN_LOOPS = [
  'default-loop.yaml',
  'document-loop.yaml',
  'implement-loop.yaml',
  'operate-loop.yaml',
  'plan-loop.yaml',
  'research-loop.yaml',
] as const;

const STAGE_UNITS = ['implement', 'gate', 'review', 'git', 'landing'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEAVE-GRAPH-TEMPLATES-TEST-BOTH-FORMS',
    title: 'graph-templates.test.ts passes on both old-form and Weave graphs',
    async run(ctx) {
      const graphsDir = defaultGraphsDir();
      const loopResults: Record<string, { compiledEqual: boolean; warningsEqual: boolean; errors: number; notCarried: number }> = {};

      for (const file of MAIN_LOOPS) {
        const srcPath = join(graphsDir, file);
        const raw = readFileSync(srcPath, 'utf8');
        const oldParsed = parseGraphTemplateYaml(raw, file, srcPath);
        const weave = weaveFromOldForm(raw);
        const weaveParsed = lowerGraphV2(weave.text, {
          label: file,
          trustedRecipes: true,
          warnUnknownWords: false,
          withoutUnits: true,
        });
        if (!oldParsed.template || !weaveParsed.template) {
          return simWorldFailure('template-parse-failed', `Failed to parse ${file} in old or Weave form`);
        }
        const oldCompiled = compileGraphTemplate(oldParsed.template).template;
        const weaveCompiled = compileGraphTemplate(weaveParsed.template).template;
        loopResults[file] = {
          compiledEqual: JSON.stringify(oldCompiled) === JSON.stringify(weaveCompiled),
          warningsEqual:
            JSON.stringify(oldParsed.warnings.map((w) => w.path)) ===
            JSON.stringify(weaveParsed.warnings.map((w) => w.path)),
          errors: oldParsed.errors.length + weaveParsed.errors.length,
          notCarried: weave.notCarried.length,
        };
      }

      const unitFormResults: Record<'original' | 'weave', { unitCount: number; hasMismatchReason: boolean; flattenedMissing: boolean }> = {
        original: { unitCount: 0, hasMismatchReason: false, flattenedMissing: false },
        weave: { unitCount: 0, hasMismatchReason: false, flattenedMissing: false },
      };

      for (const form of ['original', 'weave'] as const) {
        const root = mkdtempSync(join(ctx.universeRoot, `units-${form}-`));
        const unitsDir = join(root, 'units');
        try {
          for (const unit of STAGE_UNITS) {
            const targetDir = join(unitsDir, unit);
            mkdirSync(targetDir, { recursive: true });
            const srcPath = join(graphsDir, 'units', unit, `${unit}.yaml`);
            let source = readFileSync(srcPath, 'utf8');
            if (form === 'weave') {
              source = weaveFromOldForm(source).text;
            }
            if (unit === 'gate') {
              const doc = graphDocument(source, srcPath, { justToShow: true }) as {
                unit: { exits: string[] };
                terminal_nodes: string[];
                nodes: Record<string, unknown>[];
              };
              const extraId = 'extra';
              doc.unit.exits.push(extraId);
              doc.terminal_nodes.push(extraId);
              doc.nodes.push({ ['node_id']: extraId, kind: 'observe', recipe: 'none', max_visits: 1 });
              source = stringify(doc, { lineWidth: 0 });
            }
            writeFileSync(join(targetDir, `${unit}.yaml`), source);
          }
          const resolution = resolveStageUnits(IMPLEMENT_STAGE_UNITS, root);
          const targetGraph = `sim-${form}`;
          const context = buildStageNodeContext({
            resolution,
            graphId: targetGraph,
            graphVersion: 'test-version',
            runId: `run-${form}`,
            attempts: 1,
          });
          const observation = stageNodeContextObservation(context);
          unitFormResults[form] = {
            unitCount: resolution.units.length,
            hasMismatchReason:
              typeof resolution.reason === 'string' &&
              resolution.reason.includes('unit contract mismatch') &&
              typeof observation.resolutionReason === 'string' &&
              observation.resolutionReason.includes('unit contract mismatch'),
            flattenedMissing:
              resolution.flattened === undefined &&
              observation.kindMismatches === null &&
              observation.missingEdges === null &&
              observation.extraEdges === null,
          };
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }

      ctx.recorder.event('self-implement.weave-graph-templates-both-forms', {
        loopResults,
        unitFormResults,
      });

      const badLoops = Object.entries(loopResults).filter(
        ([, r]) => !r.compiledEqual || !r.warningsEqual || r.errors !== 0 || r.notCarried !== 0,
      );
      if (badLoops.length > 0) {
        return simWorldFailure('loop-equivalence-failed', `Mismatched loops: ${badLoops.map(([k]) => k).join(', ')}`);
      }

      for (const form of ['original', 'weave'] as const) {
        const r = unitFormResults[form];
        if (r.unitCount !== 5 || !r.hasMismatchReason || !r.flattenedMissing) {
          return simWorldFailure('unit-mutation-failed', `Unit mutation check failed for ${form}: ${JSON.stringify(r)}`);
        }
      }

      return { ok: true };
    },
  },
];
