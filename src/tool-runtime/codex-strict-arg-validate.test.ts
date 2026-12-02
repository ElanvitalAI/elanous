import { describe, expect, test } from 'bun:test';
import {
  auditToolValidationCoverage,
  loadCodexStrictValidatePolicy,
  toStrictCodexToolSpec,
  validateAndNormalizeToolArgs,
  type ToolSchemaSpec,
} from './codex-strict-arg-validate.js';

const SCHEDULE_WAKEUP_TOOL: ToolSchemaSpec = {
  name: 'ScheduleWakeup',
  description: 'Schedule a wakeup reminder',
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string' },
      delaySeconds: { type: 'integer' },
      at: { type: 'string' },
      mode: { type: 'string', enum: ['once', 'repeat'] },
    },
    required: ['prompt'],
  },
};

const FREEFORM_TOOL: ToolSchemaSpec = {
  name: 'DigEvidence',
  description: 'Record arbitrary evidence payload',
  parameters: {
    type: 'object',
    properties: {
      tag: { type: 'string' },
      metadata: { type: 'object' },
    },
    required: ['tag'],
  },
};

describe('CODEX-TOOLS-STRICT-ARG-VALIDATE', () => {
  test('loads policy YAML with strict:true nullable-optional defaults', () => {
    const policy = loadCodexStrictValidatePolicy();
    expect(policy.cellId).toBe('CODEX-TOOLS-STRICT-ARG-VALIDATE');
    expect(policy.preferStrictTrueWithNullableOptionals).toBe(true);
    expect(policy.forbidUnknownProperties).toBe(true);
    expect(policy.forbidPrototypePollutionKeys).toBe(true);
  });

  test('converts optional properties to nullable so Codex Responses keeps strict:true', () => {
    const compiled = toStrictCodexToolSpec(SCHEDULE_WAKEUP_TOOL);
    expect(compiled.strict).toBe(true);
    expect(compiled.parameters.additionalProperties).toBe(false);
    expect((compiled.parameters.required as string[]).sort()).toEqual([
      'at',
      'delaySeconds',
      'mode',
      'prompt',
    ]);
    const props = compiled.parameters.properties as Record<string, Record<string, unknown>>;
    expect(props.prompt?.type).toBe('string');
    expect(props.delaySeconds?.type).toEqual(['integer', 'null']);
    expect(props.at?.type).toEqual(['string', 'null']);
    expect(props.mode?.enum).toEqual(['once', 'repeat', null]);
  });

  test('falls back to strict:false per-tool only when a free-form object schema is present', () => {
    const compiled = toStrictCodexToolSpec(FREEFORM_TOOL);
    expect(compiled.strict).toBe(false);
    expect(compiled.strictFallbackReason).toBe('freeform_object_schema');
  });

  test('normalizes null optionals on dispatch and blocks injected extras, bad types, missing required, and prototype pollution', () => {
    // Valid strict:true payload with nulls for optional fields -> normalized cleanly.
    const ok = validateAndNormalizeToolArgs(SCHEDULE_WAKEUP_TOOL, {
      prompt: 'Check status',
      delaySeconds: 60,
      at: null,
      mode: null,
    });
    expect(ok.ok).toBe(true);
    expect(ok.normalizedArgs).toEqual({ prompt: 'Check status', delaySeconds: 60 });

    // Injected unknown property -> rejected fail-closed.
    const injected = validateAndNormalizeToolArgs(SCHEDULE_WAKEUP_TOOL, {
      prompt: 'Check status',
      shellEscape: 'rm -rf /',
    });
    expect(injected.ok).toBe(false);
    expect(injected.errors.map((e) => e.code)).toContain('unknown_property');

    // Type mismatch & constraint violation -> rejected fail-closed.
    const badType = validateAndNormalizeToolArgs(SCHEDULE_WAKEUP_TOOL, {
      prompt: 'Check status',
      delaySeconds: '60',
    });
    expect(badType.ok).toBe(false);
    expect(badType.errors.map((e) => e.code)).toContain('type_mismatch');

    // Missing required field -> rejected fail-closed.
    const missingReq = validateAndNormalizeToolArgs(SCHEDULE_WAKEUP_TOOL, {
      delaySeconds: 10,
    });
    expect(missingReq.ok).toBe(false);
    expect(missingReq.errors.map((e) => e.code)).toContain('missing_required');

    // Prototype pollution key -> rejected fail-closed.
    const poisonPayload = JSON.parse('{"prompt":"ok","__proto__":{"admin":true}}') as unknown;
    const poison = validateAndNormalizeToolArgs(SCHEDULE_WAKEUP_TOOL, poisonPayload);
    expect(poison.ok).toBe(false);
    expect(poison.errors.map((e) => e.code)).toContain('prototype_pollution_key');
  });

  test('audits tool coverage across strict:true, strict:false+dispatcher, and missing schema tools', () => {
    const noSchema: ToolSchemaSpec = { name: 'LegacyUnchecked', description: 'missing schema' };
    const report = auditToolValidationCoverage([SCHEDULE_WAKEUP_TOOL, FREEFORM_TOOL, noSchema]);
    expect(report.strictTrueTools).toEqual(['ScheduleWakeup']);
    expect(report.strictFalseWithDispatcherGuard).toEqual(['DigEvidence']);
    expect(report.missingSchemaTools).toEqual(['LegacyUnchecked']);
    expect(report.allToolsGuarded).toBe(false);
  });
});
