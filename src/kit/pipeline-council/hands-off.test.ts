import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { countSource } from '../../../scripts/ratchets/policy-constants.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handsOffPolicyPath, loadHandsOffPolicy, parseHandsOffPolicy, verifyHandsOffNoClaudeDay, type HandsOffEvidence } from './hands-off.js';

const START = Date.parse('2026-12-27T00:00:00.000Z');

function makeEvidence(opts: { hours?: number; landedPerHour?: number; systemCount?: number; commands?: string[] } = {}): HandsOffEvidence {
  const count = opts.hours ?? 24;
  const landed = opts.landedPerHour ?? 50;
  const sys = opts.systemCount ?? Math.ceil(landed * 0.9);
  return {
    hours: Array.from({ length: count }, (_, i) => ({
      at: new Date(START + i * 3_600_000).toISOString(),
      pullRequests: Array.from({ length: landed }, (_, j) => ({
        mergedAt: new Date(START + i * 3_600_000 + j * 1_000).toISOString(),
        mergedBy: j < sys ? 'system' : 'human',
      })),
    })),
    commands: (opts.commands ?? []).map((command, i) => ({
      at: new Date(START + i * 60_000).toISOString(),
      command,
    })),
    ownerResponses: [],
  };
}

describe('hands-off-no-claude-day policy and verifier', () => {
  test('keeps policy thresholds out of verifier source', () => {
    const source = readFileSync(new URL('./hands-off.ts', import.meta.url), 'utf8');
    expect(countSource('hands-off.ts', source)).toEqual({ threshold: {}, place: {} });
  });

  test('the ratchet catches each historical hardcoded threshold when reintroduced', () => {
    const source = readFileSync(new URL('./hands-off.ts', import.meta.url), 'utf8');
    for (const declaration of [
      'const MIN_HOURS = 24;',
      'const MIN_LANDED = 50;',
      'const MIN_SYSTEM_SHARE = 0.9;',
      'const RESPONSE_LIMIT_MS = 20 * 60_000;',
    ]) {
      expect(countSource('hands-off.ts', `${source}\n${declaration}\n`)).toEqual({ threshold: { 'hands-off.ts': 1 }, place: {} });
    }
  });

  test('loads the shipped YAML policy with expected thresholds', () => {
    const policy = loadHandsOffPolicy(handsOffPolicyPath());
    expect(policy.minHours).toBe(24);
    expect(policy.minLandedPerHour).toBe(50);
    expect(policy.minSystemShare).toBe(0.9);
    expect(policy.responseLimitMs).toBe(1_200_000);
  });

  test('throws loudly on missing or malformed YAML policy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hands-off-policy-'));
    try {
      expect(() => loadHandsOffPolicy(join(dir, 'missing.yaml'))).toThrow('hands-off policy missing');
      const badPath = join(dir, 'bad.yaml');
      writeFileSync(badPath, 'version: 2\nmin_hours: 24\n');
      expect(() => loadHandsOffPolicy(badPath)).toThrow('version must be 1');
      expect(() => parseHandsOffPolicy('version: 1\nmin_hours: 0\n')).toThrow('min_hours must be a positive number');
      expect(() => parseHandsOffPolicy('version: 1\nmin_hours: 24\nmin_landed_per_hour: 50\nmin_system_share: 1.5\nresponse_limit_min: 20\n')).toThrow('min_system_share must be <= 1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('uses the supplied policy rather than fixed verifier thresholds', () => {
    const policy = parseHandsOffPolicy('version: 1\nmin_hours: 1\nmin_landed_per_hour: 2\nmin_system_share: 0.5\nresponse_limit_min: 3\n');
    const evidence = makeEvidence({ hours: 1, landedPerHour: 2, systemCount: 1 });
    const result = verifyHandsOffNoClaudeDay(evidence, policy);
    expect(result.ok).toBe(true);
    expect(result.report.hours).toBe(1);
    expect(result.report.minimumLandedPerHour).toBe(2);
    expect(result.report.systemShare).toBe(0.5);
    expect(result.expected).toContain('within 3 minutes');
    expect(verifyHandsOffNoClaudeDay(makeEvidence({ hours: 1, landedPerHour: 2, systemCount: 0 }), policy).ok).toBe(false);
    expect(verifyHandsOffNoClaudeDay(makeEvidence({ hours: 1, landedPerHour: 1, systemCount: 1 }), policy).ok).toBe(false);
    expect(verifyHandsOffNoClaudeDay(makeEvidence({ hours: 2, landedPerHour: 2, systemCount: 1 }), policy).ok).toBe(false);
  });

  test('loaded policy controls the response deadline at and beyond its boundary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hands-off-deadline-'));
    try {
      const path = join(dir, 'policy.yaml');
      writeFileSync(path, 'version: 1\nmin_hours: 1\nmin_landed_per_hour: 2\nmin_system_share: 0.5\nresponse_limit_min: 3\n');
      const policy = loadHandsOffPolicy(path);
      const evidence = makeEvidence({ hours: 1, landedPerHour: 1, systemCount: 1 });
      const response = { shortfallAt: '2026-12-27T00:00:00.000Z', cause: 'queue', action: 'restore', actedAt: '2026-12-27T00:03:00.000Z' };
      const atDeadline = verifyHandsOffNoClaudeDay({ ...evidence, ownerResponses: [response] }, policy);
      expect(atDeadline.ok).toBe(false);
      expect(atDeadline.report.responseFailures).toEqual([]);
      const late = verifyHandsOffNoClaudeDay({ ...evidence, ownerResponses: [{ ...response, actedAt: '2026-12-27T00:03:01.000Z' }] }, policy);
      expect(late.report.responseFailures).toEqual(['2026-12-27T00:00:00.000Z: owner acted after 3 minutes']);
      const unknown = verifyHandsOffNoClaudeDay({ ...evidence, ownerResponses: [{ ...response, actedAt: 'unknown' }] }, policy);
      expect(unknown.report.responseFailures).toEqual(['2026-12-27T00:00:00.000Z: owner acted after unknown minutes']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('passes 24 contiguous Claude-free hours and fails on shortfall or Claude command', () => {
    const green = verifyHandsOffNoClaudeDay(makeEvidence());
    expect(green.ok).toBe(true);
    expect(green.report.hours).toBe(24);
    expect(green.report.minimumLandedPerHour).toBe(50);

    const claudeRed = verifyHandsOffNoClaudeDay(makeEvidence({ commands: ['claude -p hello'] }));
    expect(claudeRed.ok).toBe(false);
    expect(claudeRed.report.claudeCommands).toBe(1);

    const emptyRed = verifyHandsOffNoClaudeDay(makeEvidence({ hours: 0 }));
    expect(emptyRed.ok).toBe(false);
    expect(emptyRed.report.hours).toBe(0);
  });

  test('keeps custom policy values out of verifier constants', () => {
    const source = readFileSync(new URL('./hands-off.ts', import.meta.url), 'utf8');
    expect(countSource('hands-off.ts', source)).toEqual({ threshold: {}, place: {} });
  });
});
