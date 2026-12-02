import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import type { KnowhowFragment, KnowhowPackRequest } from '../../../knowhow/pack.js';
import { runArgSupervisorTick, type ArgMutationState, type ArgSupervisorPorts } from '../../../graph-runner/arg-supervisor.js';

const REPO = resolve(import.meta.dir, '../../../..');
const LOOP_PATH = join(REPO, 'graphs/release/rla/loop.yaml');
const NOW_MS = Date.UTC(2026, 11, 1, 12, 0, 0);
const VERIFIED_AT = new Date(Date.UTC(2026, 10, 28, 0, 0, 0)).toISOString();
const EXPIRES_AT = new Date(Date.UTC(2027, 1, 28, 0, 0, 0)).toISOString();

const TARGET = { surface: 'arg-supervisor', scope: 'release-loop', tool: 'gate-triage' };
const SIGNATURE = { kind: 'gate-failure', stableCode: 'CACHE_CORRUPT', normalizedArgsHash: 'sha256:cache-corrupt' };

function makePorts(): ArgSupervisorPorts {
  return {
    observe: () => ({ outcome: 'ok', evidence: 'observed' }),
    propose: ({ knowhowPack }) => {
      const shifted = knowhowPack?.snippets.some((s) => s.text.includes('route-to:clean-cache-gate')) ?? false;
      return {
        outcome: 'ok',
        evidence: shifted ? 'clause-prescribed' : 'default',
        effect: {
          kind: 'retry-edge',
          from: 'gate-triage',
          to: shifted ? 'clean-cache-gate' : 'gate',
          triggerEvent: 'release.gate.failed',
          rationale: shifted ? 'knowhow clause prescription' : 'default retry',
        },
      };
    },
    validate: () => ({ outcome: 'ok', evidence: 'ok' }),
    verify: () => ({ outcome: 'ok', evidence: 'ok' }),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-ARG-KNOWHOW-PACK-WIRE',
    title: 'ARG supervisor queries knowhow pack, changes prescription on matched clause, and logs clause ids in ledger',
    async run(ctx) {
      const rootA = mkdtempSync(join(tmpdir(), `sim-arg-kh-a-s${ctx.seed}-`));
      const rootB = mkdtempSync(join(tmpdir(), `sim-arg-kh-b-s${ctx.seed}-`));
      try {
        const req: KnowhowPackRequest = { target: TARGET, signature: SIGNATURE, now: NOW_MS };
        const stateA: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [] }; // Source: RLA-SUPERVISOR-ARG-GRAPH initial revision contract.
        await runArgSupervisorTick({
          loopPath: LOOP_PATH,
          root: rootA,
          targetGraphId: 'release-loop',
          targetRunId: `sim-base-${ctx.seed}`,
          gateEventId: `ev-base-${ctx.seed}`,
          graphRevision: 1, // Source: RLA-SUPERVISOR-ARG-GRAPH initial revision contract.
          operation: 'reroute',
          mutableState: stateA,
          knowhow: { fragments: [], request: req },
          ports: makePorts(),
        });

        const clauseId = `kh-cache-reset-s${ctx.seed}`;
        const frag: KnowhowFragment = {
          id: clauseId,
          target: TARGET,
          signature: SIGNATURE,
          text: 'route-to:clean-cache-gate on CACHE_CORRUPT',
          kind: 'heuristic',
          source: { kind: 'PLAYBOOK', path: 'knowhow/release-cache.md', ref: clauseId },
          status: 'verified',
          confidence: 0.9,
          verifiedAt: VERIFIED_AT,
          expiresAt: EXPIRES_AT,
        };
        const stateB: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [] }; // Source: RLA-SUPERVISOR-ARG-GRAPH initial revision contract.
        const resB = await runArgSupervisorTick({
          loopPath: LOOP_PATH,
          root: rootB,
          targetGraphId: 'release-loop',
          targetRunId: `sim-wired-${ctx.seed}`,
          gateEventId: `ev-wired-${ctx.seed}`,
          graphRevision: 1, // Source: RLA-SUPERVISOR-ARG-GRAPH initial revision contract.
          operation: 'reroute',
          mutableState: stateB,
          knowhow: { fragments: [frag], request: req },
          ports: makePorts(),
        });

        const ledgerRows = readFileSync(join(rootB, 'graph-supervisors/actions.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        const proposeRow = ledgerRows.find((r) => r.verb === 'propose');
        const loggedIds = Array.isArray(proposeRow?.knowhowClauseIds) ? proposeRow.knowhowClauseIds : [];

        ctx.recorder.event('arg.knowhow.wire', {
          baseTarget: stateA.adaptiveGraphEdges?.[0]?.to ?? null,
          wiredTarget: stateB.adaptiveGraphEdges?.[0]?.to ?? null,
          loggedIds,
        });

        const ok = stateA.adaptiveGraphEdges?.[0]?.to === 'gate'
          && stateB.adaptiveGraphEdges?.[0]?.to === 'clean-cache-gate'
          && resB.knowhowClauseIds?.includes(clauseId) === true
          && loggedIds.includes(clauseId);

        return ok
          ? { ok: true }
          : {
              ok: false,
              reason: 'knowhow pack clause did not alter prescription or was missing from ledger',
              diff: JSON.stringify({
                baseTarget: stateA.adaptiveGraphEdges?.[0]?.to,
                wiredTarget: stateB.adaptiveGraphEdges?.[0]?.to,
                loggedIds,
              }),
            };
      } finally {
        rmSync(rootA, { recursive: true, force: true });
        rmSync(rootB, { recursive: true, force: true });
      }
    },
  },
];
