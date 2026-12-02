import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { KnowhowFragment, KnowhowPackRequest } from '../knowhow/pack.js';
import {
  runArgSupervisorTick,
  type ArgMutationState,
  type ArgSupervisorPorts,
} from './arg-supervisor.js';

const LOOP_PATH = resolve(import.meta.dir, '../../graphs/release/rla/loop.yaml');
const NOW_MS = Date.UTC(2026, 11, 1, 12, 0, 0);
const VERIFIED_AT = new Date(Date.UTC(2026, 10, 28, 0, 0, 0)).toISOString();
const EXPIRES_AT = new Date(Date.UTC(2027, 1, 28, 0, 0, 0)).toISOString();
const EXPIRED_AT = new Date(Date.UTC(2026, 10, 29, 0, 0, 0)).toISOString();

const TARGET = { surface: 'arg-supervisor', scope: 'release-loop', tool: 'gate-triage' };
const SIGNATURE = { kind: 'gate-failure', stableCode: 'CACHE_CORRUPT', normalizedArgsHash: 'sha256:cache-corrupt' };

function makeState(): ArgMutationState {
  // Source: RLA-SUPERVISOR-ARG-GRAPH initial revision contract.
  return { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [] };
}

function makePorts(): ArgSupervisorPorts {
  return {
    observe: () => ({ outcome: 'ok', evidence: 'observed gate failure' }),
    propose: ({ knowhowPack }) => {
      const hasCacheResetClause = knowhowPack?.snippets.some((s) => s.text.includes('route-to:clean-cache-gate')) ?? false;
      return {
        outcome: 'ok',
        evidence: hasCacheResetClause ? 'knowhow clause shifted prescription to clean-cache-gate' : 'default retry to gate',
        effect: {
          kind: 'retry-edge',
          from: 'gate-triage',
          to: hasCacheResetClause ? 'clean-cache-gate' : 'gate',
          triggerEvent: 'release.gate.failed',
          rationale: hasCacheResetClause ? 'applied knowhow clause kh-cache-reset-01' : 'default retry',
        },
      };
    },
    validate: () => ({ outcome: 'ok', evidence: 'validated' }),
    verify: () => ({ outcome: 'ok', evidence: 'verified' }),
  };
}

describe('ARG-KNOWHOW-PACK-WIRE — inject knowhow pack clauses into RLA supervisor & record clause ids in ledger', () => {
  test('knowhow pack clause changes supervisor prescription and records knowhowClauseIds in actions.jsonl', async () => {
    const rootBaseline = mkdtempSync(join(tmpdir(), 'arg-kh-baseline-'));
    const rootWired = mkdtempSync(join(tmpdir(), 'arg-kh-wired-'));
    try {
      const requestSpec: KnowhowPackRequest = { target: TARGET, signature: SIGNATURE, now: NOW_MS };

      // 1. Baseline without matching clause -> default prescription (`to: 'gate'`), 0 knowhowClauseIds.
      const baseState = makeState();
      const baseRes = await runArgSupervisorTick({
        loopPath: LOOP_PATH,
        root: rootBaseline,
        targetGraphId: 'release-loop',
        targetRunId: 'run-baseline',
        gateEventId: 'ev-cache-1',
        graphRevision: 1, // Source: RLA-SUPERVISOR-ARG-GRAPH initial revision contract.
        operation: 'reroute',
        mutableState: baseState,
        knowhow: { fragments: [], request: requestSpec },
        ports: makePorts(),
      });
      expect(baseRes.resultType).toBe('complete');
      expect(baseRes.knowhowClauseIds).toBeUndefined();
      expect(baseState.adaptiveGraphEdges?.[0]?.to).toBe('gate');

      // 2. With verified matching clause -> prescription changes (`to: 'clean-cache-gate'`) + ledger records clause id.
      const verifiedFragment: KnowhowFragment = {
        id: 'kh-cache-reset-01',
        target: TARGET,
        signature: SIGNATURE,
        text: 'When CACHE_CORRUPT occurs in gate-triage, route-to:clean-cache-gate before retrying.',
        kind: 'heuristic',
        source: { kind: 'PLAYBOOK', path: 'knowhow/release-cache.md', ref: 'kh-cache-reset-01' },
        status: 'verified',
        confidence: 0.92,
        verifiedAt: VERIFIED_AT,
        expiresAt: EXPIRES_AT,
      };
      const expiredFragment: KnowhowFragment = {
        ...verifiedFragment,
        id: 'kh-expired-ignored',
        expiresAt: EXPIRED_AT,
      };

      const wiredState = makeState();
      const wiredRes = await runArgSupervisorTick({
        loopPath: LOOP_PATH,
        root: rootWired,
        targetGraphId: 'release-loop',
        targetRunId: 'run-wired',
        gateEventId: 'ev-cache-2',
        graphRevision: 1, // Source: RLA-SUPERVISOR-ARG-GRAPH initial revision contract.
        operation: 'reroute',
        mutableState: wiredState,
        knowhow: { fragments: [verifiedFragment, expiredFragment], request: requestSpec },
        ports: makePorts(),
      });
      expect(wiredRes.resultType).toBe('complete');
      expect(wiredRes.knowhowClauseIds).toEqual(['kh-cache-reset-01']);
      expect(wiredState.adaptiveGraphEdges?.[0]?.to).toBe('clean-cache-gate');

      const rows = readFileSync(join(rootWired, 'graph-supervisors/actions.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const proposeRow = rows.find((r) => r.verb === 'propose');
      const applyRow = rows.find((r) => r.verb === 'apply');
      expect(proposeRow?.knowhowClauseIds).toEqual(['kh-cache-reset-01']);
      expect(applyRow?.knowhowClauseIds).toEqual(['kh-cache-reset-01']);
    } finally {
      rmSync(rootBaseline, { recursive: true, force: true });
      rmSync(rootWired, { recursive: true, force: true });
    }
  });
});
