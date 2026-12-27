// CHAT-HOW-FULL-REST-U1 — the shipped context panel exposes room usage and its breakdown.
import { equal, ok } from 'node:assert/strict';
import { BUILTIN_CATALOG } from '../../../intelligence-map/model-catalog.js';
import { buildContextSlashCommand } from '../../../context-display/context-slash.js';
import { formatContextSummary } from '../../../context-display/format.js';
import { clearTelemetryForTest, recordLlmUsage } from '../../../context-display/telemetry.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

export async function runContextRoomUsageScenario(
  ctx: Parameters<SimWorldScenario['run']>[0],
): Promise<SimWorldScenarioOutcome> {
    clearTelemetryForTest();
    try {
      const model = BUILTIN_CATALOG.models.find((entry) =>
        entry.contextWindow > 0 && (entry.reservedOutputTokens ?? 0) > 0,
      ) ?? BUILTIN_CATALOG.models[0];
      if (!model) throw new Error('model catalog is empty');

      recordLlmUsage({
        provider: 'alpha',
        model: model.id,
        role: 'main',
        usage: {
          inputTokens: 1_200,
          outputTokens: 300,
          cacheReadInputTokens: 100,
          cacheCreationInputTokens: 0,
        },
        ts: 1,
      });
      recordLlmUsage({
        provider: 'beta',
        model: model.id,
        role: 'summarizer',
        usage: {
          inputTokens: 400,
          outputTokens: 120,
          cacheReadInputTokens: 50,
          cacheCreationInputTokens: 0,
        },
        ts: 2,
      });

      const output = buildContextSlashCommand().render({ activeModelId: model.id });
      const summary = formatContextSummary({ activeModelId: model.id });
      const unknownBrain = buildContextSlashCommand().render({ activeModelId: 'model-that-does-not-report-size' });
      const alpha = summary.payload.session.perProvider.alpha;
      const beta = summary.payload.session.perProvider.beta;
      ok(output.includes('ctx '), 'panel must show context-room usage');
      ok(output.includes('% of') && output.includes('in-budget'), 'panel must show used room and input budget');
      ok(output.includes('per provider:') && output.includes('alpha') && output.includes('beta'),
        'panel must show what consumes the room by provider');
      ok(output.includes('total in:') && output.includes('cache hit rate:'),
        'panel must show the aggregate token breakdown');
      equal(summary.payload.ctxPct !== undefined, true);
      equal(summary.payload.inputBudget !== undefined, true);
      equal(summary.payload.session.totalInput, 1_600);
      equal(alpha?.totalInput, 1_200);
      equal(beta?.totalInput, 400);
      equal(summary.payload.session.totalOutput, 420);
      equal(output.includes('undefined'), false);
      ok(unknownBrain.includes('모름'), 'a brain without a reported size must show 모름');

      ctx.recorder.event('chat-how-full.room-usage-breakdown', {
        model: model.id,
        room: {
          usedPercent: summary.payload.ctxPct,
          inputBudget: summary.payload.inputBudget,
          panelText: output.match(/ctx .*in-budget/)?.[0] ?? null,
        },
        consumesRoom: {
          perProviderInput: { alpha: alpha?.totalInput ?? 0, beta: beta?.totalInput ?? 0 },
          panelText: output.match(/per provider:[\s\S]*?(?=\n\n|\nBuffer:)/)?.[0] ?? null,
        },
        aggregate: {
          totalInput: summary.payload.session.totalInput,
          totalOutput: summary.payload.session.totalOutput,
          cacheRead: summary.payload.session.totalCacheRead,
          panelText: output.match(/total in:[\s\S]*?cache hit rate:.*$/m)?.[0] ?? null,
        },
      });
      return { ok: true };
    } finally {
      clearTelemetryForTest();
    }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-HOW-FULL-REST-U1',
  title: 'Context panel shows room usage and what consumes it',
  run: runContextRoomUsageScenario,
}];
