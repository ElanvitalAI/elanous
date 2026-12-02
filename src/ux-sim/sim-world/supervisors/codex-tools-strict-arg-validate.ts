// SIM-WORLD supervisors · CODEX-TOOLS-STRICT-ARG-VALIDATE:
// Verifies strict:true nullable-optional compilation, per-tool freeform fallback,
// fail-closed blocking of injected/invalid arguments, and coverage audit.
import {
  auditToolValidationCoverage,
  toStrictCodexToolSpec,
  validateAndNormalizeToolArgs,
  type ToolSchemaSpec,
} from '../../../tool-runtime/codex-strict-arg-validate.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const closedTool: ToolSchemaSpec = {
    name: `ScheduleWakeup_${ctx.seed}`,
    description: 'Schedule wakeup',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        delaySeconds: { type: 'integer' },
      },
      required: ['prompt'],
    },
  };
  const openTool: ToolSchemaSpec = {
    name: `OpenMeta_${ctx.seed}`,
    description: 'Freeform meta tool',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        extra: { type: 'object' },
      },
      required: ['id'],
    },
  };

  const compiledClosed = toStrictCodexToolSpec(closedTool);
  const compiledOpen = toStrictCodexToolSpec(openTool);

  const validDispatch = validateAndNormalizeToolArgs(closedTool, {
    prompt: `ping-${ctx.seed}`,
    delaySeconds: null,
  });
  const injectedDispatch = validateAndNormalizeToolArgs(closedTool, {
    prompt: `ping-${ctx.seed}`,
    injectedFlag: true,
  });
  const badTypeDispatch = validateAndNormalizeToolArgs(closedTool, {
    prompt: `ping-${ctx.seed}`,
    delaySeconds: 'not-a-number',
  });
  const coverage = auditToolValidationCoverage([closedTool, openTool]);

  const obs = {
    closedStrict: compiledClosed.strict,
    openStrict: compiledOpen.strict,
    validOk: validDispatch.ok,
    validNormalizedKeys: Object.keys(validDispatch.normalizedArgs ?? {}),
    injectedBlocked: !injectedDispatch.ok && injectedDispatch.errors[0]?.code === 'unknown_property',
    badTypeBlocked: !badTypeDispatch.ok && badTypeDispatch.errors[0]?.code === 'type_mismatch',
    allToolsGuarded: coverage.allToolsGuarded,
  };
  ctx.recorder.event('sup:codex-tools-strict-arg-validate', obs);

  const want = {
    closedStrict: true,
    openStrict: false,
    validOk: true,
    validNormalizedKeys: ['prompt'],
    injectedBlocked: true,
    badTypeBlocked: true,
    allToolsGuarded: true,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'codex-tools-strict-arg-validate-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-CODEX-TOOLS-STRICT-ARG-VALIDATE',
    title:
      'Codex function tools preserve strict:true with nullable optionals and dispatcher validator rejects injected or mistyped arguments fail-closed',
    run: runScene,
  },
];
