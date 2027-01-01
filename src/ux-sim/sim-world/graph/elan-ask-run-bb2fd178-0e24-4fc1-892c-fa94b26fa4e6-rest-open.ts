// ELAN-ASK-RUN-BB2FD178-0E24-4FC1-892C-FA94B26FA4E6-REST-OPEN — Question and three papers template finds a likely cause, counter-evidence, or missing evidence
// Drives the shipped template catalog + workflow graph runner against scripted LLM bodies in ctx.universeRoot.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runWorkflowViaGraphToCompletion } from '../../../graph-unify/wf-graph-native.js';
import { listTemplateCatalog } from '../../../nexus/api/workflow-templates.js';
import { validateWorkflow } from '../../../workflow-runtime/schema.js';
import type { SimWorldScenario } from '../types.js';

const questionSupported = 'Question: Why did the battery cells degrade after 200 cycles?';
const paper1 = 'Paper 1 (§2.1): "Electrolyte oxidation at the cathode accelerated capacity fade after 200 cycles."';
const paper2 = 'Paper 2 (§4.3): "Cathode electrolyte oxidation products doubled by cycle 200 across all failed cells."';
const paper3 = 'Paper 3 (§3.2): "Two high-rate cells showed no measurable electrolyte oxidation despite capacity loss."';

const supportedReply = [
  'Likely cause: Electrolyte oxidation at the cathode.',
  'Supporting quotes:',
  '- Paper 1 (§2.1): "Electrolyte oxidation at the cathode accelerated capacity fade after 200 cycles."',
  '- Paper 2 (§4.3): "Cathode electrolyte oxidation products doubled by cycle 200 across all failed cells."',
  'Against the cause:',
  '- Paper 3 (§3.2): "Two high-rate cells showed no measurable electrolyte oxidation despite capacity loss."',
].join('\n');

const questionMissing = 'Question: Why did the telemetry link drop at 03:00 UTC?';
const unsupportedPapers = [
  'Paper A (§1): "The ground antenna was calibrated on Monday."',
  'Paper B (§2): "Solar panels delivered nominal voltage all week."',
  'Paper C (§3): "Firmware v4.2 passed checksum verification."',
];

const missingReply = [
  'Likely cause: none',
  'Missing evidence: None of the three papers contain telemetry logs, signal-to-noise measurements, or link-drop records from 03:00 UTC.',
].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-ASK-RUN-BB2FD178-0E24-4FC1-892C-FA94B26FA4E6-REST-OPEN',
    title: 'Question and three papers template finds a likely cause, counter-evidence, or missing evidence',
    async run(ctx) {
      const catalog = listTemplateCatalog();

      // E1: existing main template remains intact in the catalog and validates cleanly.
      const existing = catalog.find((x) => x.id === 'check-before-sending');
      assert.ok(existing, 'E1: expected check-before-sending template to remain in catalog');
      const existingValidated = validateWorkflow(parse(existing.yaml));
      assert.ok(
        existingValidated.ok && existingValidated.workflow,
        `E1: expected check-before-sending to remain valid; observed ${JSON.stringify(existingValidated.issues)}`,
      );

      // U1: find-the-cause template is shipped in catalog and validates cleanly.
      const entry = catalog.find((x) => x.id === 'find-the-cause');
      assert.ok(entry, 'U1: expected find-the-cause in the shipped template catalog; observed no entry');
      const validated = validateWorkflow(parse(entry.yaml));
      assert.ok(
        validated.ok && validated.workflow,
        `U1: expected find-the-cause to validate cleanly; observed ${JSON.stringify(validated.issues)}`,
      );

      let runNo = 0;
      async function executeCase(args: string, extracted: Record<string, string>, reply: string) {
        const prompts: string[] = [];
        const result = await runWorkflowViaGraphToCompletion(
          {
            workflow: validated.workflow!,
            arguments: args,
            artifactsDir: join(ctx.universeRoot, `cause-${runNo++}`),
          },
          {
            callLLM: async ({ prompt }) => {
              prompts.push(prompt);
              return prompts.length === 1 ? JSON.stringify(extracted) : reply;
            },
            runBash: async () => {
              throw new Error('expected no external command; observed bash request');
            },
          },
        );
        assert.equal(result.ok, true, `expected workflow run to succeed; observed ${JSON.stringify(result)}`);
        assert.equal(prompts.length, 2, `expected extract and analyze LLM calls; observed ${prompts.length}`);
        const output = result.outputs.analyze?.output;
        assert.equal(typeof output, 'string', `expected analyze string output; observed ${JSON.stringify(output)}`);
        return { analyzePrompt: prompts[1]!, output: output as string };
      }

      // C1 + C2: supported cause from >=2 papers with quoted passages and counter-evidence directly beneath it.
      const supportedArgs = [questionSupported, paper1, paper2, paper3].join('\n');
      const supported = await executeCase(
        supportedArgs,
        { question: questionSupported, paper1, paper2, paper3 },
        supportedReply,
      );
      for (const required of [
        questionSupported,
        paper1,
        paper2,
        paper3,
        'quoted passages from at least two of the three papers',
        'Against the cause:',
      ]) {
        assert.ok(
          supported.analyzePrompt.includes(required),
          `C1/C2: expected analyze prompt to include ${JSON.stringify(required)}`,
        );
      }
      assert.ok(
        supported.output.includes('Likely cause: Electrolyte oxidation at the cathode.'),
        `C1: expected one likely cause in output; observed ${JSON.stringify(supported.output)}`,
      );
      assert.ok(
        supported.output.includes('- Paper 1 (§2.1): "Electrolyte oxidation at the cathode accelerated capacity fade after 200 cycles."') &&
          supported.output.includes('- Paper 2 (§4.3): "Cathode electrolyte oxidation products doubled by cycle 200 across all failed cells."'),
        `C1: expected quoted passages from at least two papers; observed ${JSON.stringify(supported.output)}`,
      );
      const causeIdx = supported.output.indexOf('Likely cause:');
      const quotesIdx = supported.output.indexOf('Supporting quotes:');
      const againstIdx = supported.output.indexOf('Against the cause:');
      assert.ok(
        causeIdx >= 0 && quotesIdx > causeIdx && againstIdx > quotesIdx,
        `C2: expected counter-evidence directly beneath the cause and its support; observed ${JSON.stringify(supported.output)}`,
      );

      // C3: unsupported papers identify missing evidence instead of naming a cause.
      const unsupportedArgs = [questionMissing, ...unsupportedPapers].join('\n');
      const missing = await executeCase(
        unsupportedArgs,
        {
          question: questionMissing,
          paper1: unsupportedPapers[0]!,
          paper2: unsupportedPapers[1]!,
          paper3: unsupportedPapers[2]!,
        },
        missingReply,
      );
      assert.ok(
        missing.analyzePrompt.includes('do NOT name a cause') && missing.analyzePrompt.includes('Missing evidence:'),
        'C3: expected analyze prompt to forbid naming a cause when unsupported',
      );
      assert.ok(
        missing.output.includes('Likely cause: none') && missing.output.includes('Missing evidence:'),
        `C3: expected missing evidence instead of naming a cause; observed ${JSON.stringify(missing.output)}`,
      );

      ctx.recorder.event('question-and-papers', {
        templateId: entry.id,
        supportedCauseQuotes: 2,
        counterEvidenceBeneath: true,
        missingEvidenceReported: true,
      });
      return { ok: true };
    },
  },
];
