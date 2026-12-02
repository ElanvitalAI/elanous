// MEMBER-API-PROBE-ONE (0.4.17):
// Verifies consolidation of 4 member API monitors (member-api-watch, handle-obs, webchat-smoke, demo-smoke)
// into 1 probe graph + verdict kit, webchat-smoke 401/503 authenticity triage,
// and 24h synthetic window achieving 0 false REDs while catching true outages.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGraphTemplateYaml } from '../../self-implement/graph-yaml.js';
import {
  classifyMemberProbeObservation,
  evaluateProbeWindow,
  evaluateUnifiedMemberApiProbe,
  type MemberProbeObservation,
} from './index.js';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');

describe('MEMBER-API-PROBE-ONE (0.4.17): unified member API probe graph & zero-false-RED kit', () => {
  test('declarative probe graph parses cleanly as a single monitoring unit', () => {
    const graphPath = join(REPO_ROOT, 'graphs', 'probes', 'member-api-probe.yaml');
    const parsed = parseGraphTemplateYaml(readFileSync(graphPath, 'utf8'), graphPath);
    expect(parsed.errors).toEqual([]);
    const loaded = parsed.template!;
    expect(loaded.graphId).toBe('member-api-probe-one');
    expect(loaded.entryNode).toBe('collect-probes');
    expect(loaded.nodes.map((n) => n.nodeId)).toEqual([
      'collect-probes',
      'classify-verdict',
      'emit-report',
      'done',
      'failed',
    ]);
  });

  test('authenticates webchat-smoke 401 and transient 503 vs persistent outages accurately', () => {
    // Unauthenticated webchat-smoke 401 -> expected auth boundary (NOT false RED)
    const unauth401 = classifyMemberProbeObservation({
      source: 'webchat-smoke',
      endpoint: '/app/chat',
      httpStatus: 401,
      authenticated: false,
      latencyMs: 35,
      observedAtIso: '2026-12-01T12:00:00Z',
    });
    expect(unauth401.disposition).toBe('expected-auth-boundary');
    expect(unauth401.isRed).toBe(false);
    expect(unauth401.suppressedFalseRed).toBe(true);

    // Authenticated webchat-smoke 401 -> confirmed RED (broken member auth)
    const auth401 = classifyMemberProbeObservation({
      source: 'webchat-smoke',
      endpoint: '/app/chat',
      httpStatus: 401,
      authenticated: true,
      latencyMs: 40,
      observedAtIso: '2026-12-01T12:00:00Z',
    });
    expect(auth401.disposition).toBe('confirmed-red');
    expect(auth401.isRed).toBe(true);

    // Transient single-blip 503 recovered on retry -> degraded, NOT RED
    const transient503 = classifyMemberProbeObservation({
      source: 'webchat-smoke',
      endpoint: '/api/member/health',
      httpStatus: 503,
      retryHttpStatus: 200,
      authenticated: true,
      latencyMs: 120,
      observedAtIso: '2026-12-01T12:30:00Z',
    });
    expect(transient503.disposition).toBe('transient-recovered');
    expect(transient503.isRed).toBe(false);

    // Persistent 503 failing retry -> confirmed RED
    const persistent503 = classifyMemberProbeObservation({
      source: 'webchat-smoke',
      endpoint: '/api/member/health',
      httpStatus: 503,
      retryHttpStatus: 503,
      authenticated: true,
      latencyMs: 500,
      observedAtIso: '2026-12-01T13:00:00Z',
    });
    expect(persistent503.disposition).toBe('confirmed-red');
    expect(persistent503.isRed).toBe(true);
  });

  test('24h (48 x 30-min) synthetic window consolidates all 4 sources into unitCount=1 with 0 false REDs and detects real outage', () => {
    const startMs = Date.parse('2026-12-01T00:00:00Z');
    const ticks: Array<{ observations: MemberProbeObservation[]; expectedTrueOutage: boolean }> = [];

    for (let i = 0; i < 48; i++) {
      const ts = new Date(startMs + i * 1_800_000).toISOString();
      const isTransientBlip = i === 10 || i === 25;
      const isRealOutage = i === 36;
      const webchatStatus = isRealOutage ? 503 : isTransientBlip ? 503 : i % 2 === 0 ? 401 : 200;

      ticks.push({
        expectedTrueOutage: isRealOutage,
        observations: [
          { source: 'member-api-watch', endpoint: '/api/health', httpStatus: 200, authenticated: false, latencyMs: 18, observedAtIso: ts },
          { source: 'handle-obs', endpoint: '/handle/health', httpStatus: 200, authenticated: false, latencyMs: 22, observedAtIso: ts },
          {
            source: 'webchat-smoke',
            endpoint: '/app/chat',
            httpStatus: webchatStatus,
            authenticated: isRealOutage || isTransientBlip || i % 2 !== 0,
            retryHttpStatus: isRealOutage ? 503 : isTransientBlip ? 200 : undefined,
            latencyMs: 45,
            observedAtIso: ts,
          },
          { source: 'demo-smoke', endpoint: '/demo/status', httpStatus: 200, authenticated: false, latencyMs: 25, observedAtIso: ts },
        ],
      });
    }

    const firstReport = evaluateUnifiedMemberApiProbe(ticks[0]!.observations);
    expect(firstReport.unitCount).toBe(1);
    expect(firstReport.coveredSources).toEqual(['member-api-watch', 'handle-obs', 'webchat-smoke', 'demo-smoke']);
    expect(firstReport.missingSources).toEqual([]);
    expect(firstReport.overall).toBe('green');

    const summary = evaluateProbeWindow(ticks);
    expect(summary.totalTicks).toBe(48);
    expect(summary.falseRedCount).toBe(0);
    expect(summary.trueRedTicks).toBe(1);
    expect(summary.degradedTicks).toBe(2);
    expect(summary.suppressedFalseRedEvents).toBe(24);
  });
});
