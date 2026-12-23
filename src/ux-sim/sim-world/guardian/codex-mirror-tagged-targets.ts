// CODEX-MIRROR-TARGETS-DROP-TAGGED-HOST-2 — Drive the real mirror target entry point (`mirrorTargets` + `runNode`)
// in a synthetic tagged-host world: both active non-HQ tagged hosts become targets while retired/unhealthy/HQ hosts do not.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { mirrorTargets, runNode, type NodeDeps } from '../../../../graphs/loop-agents/guardian/nodes/codex-mirror.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export type CodexMirrorTaggedTargetsObservation = {
  readonly selector: string;
  readonly targets: readonly string[];
  readonly targetsOutcome: unknown;
  readonly pushed: readonly string[];
  readonly pushOutcome: unknown;
  readonly verifyOutcome: unknown;
  readonly ledgerTargets: readonly string[];
};

/**
 * Drives the real `mirrorTargets` and `runNode` entry points against a temporary synthetic registry
 * containing two active non-HQ tagged hosts, an active tagged HQ host, an unhealthy host, and a retired host.
 */
export function runCodexMirrorTaggedTargetsScene(
  universeRoot: string,
  seed: number,
): CodexMirrorTaggedTargetsObservation {
  const liveSchema = loadHostTagSchema();
  const schema = { ...liveSchema, topics: { ...liveSchema.topics, 'codex-mirror': { ...liveSchema.topics['codex-mirror']!, select: 'role:codex-mirror' } } };
  const stateRoot = mkdtempSync(join(universeRoot, `codex-mirror-s${seed}-`));
  const pushed: string[] = [];
  const hosts = {
    'mirror-a': { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'] },
    'mirror-b': { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'] },
    'mirror-hq': { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'] },
    'mirror-sick': { roles: ['gate'], health: 'unhealthy', tags: ['role:codex-mirror'] },
    'mirror-retired': { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'], state: 'retired' },
  };
  // d3a33061d9 added fail-closed spot checks; this synthetic fleet consists of fixed hosts.
  const spotHost = (host: string): boolean => {
    if (!Object.hasOwn(hosts, host)) throw new Error(`Unknown synthetic host: ${host}`);
    return false;
  };
  const facts = resolveFacts({
    actors: null,
    ledger: null,
    policy: { hosts } as never,
    tagSchema: schema,
    hqHost: 'mirror-hq',
  });

  try {
    const direct = mirrorTargets(facts, schema, spotHost);
    const deps: NodeDeps = {
      stateRoot,
      now: () => new Date('2026-12-09T08:00:00Z'),
      facts: () => facts,
      schema: () => schema,
      spotHost,
      push: (host) => {
        pushed.push(host);
        return { rc: 0, line: 'codex=3 · ok' };
      },
      renewRelay: () => [],
    };
    const targetsRes = runNode('targets', deps);
    const pushRes = runNode('push', deps);
    const verifyRes = runNode('verify', deps);
    const ledgerRaw = readFileSync(join(stateRoot, 'loops', 'codex-mirror.jsonl'), 'utf8').trim();
    const ledgerRow = JSON.parse(ledgerRaw) as { targets?: string[] };

    return {
      selector: direct.selector,
      targets: direct.targets,
      targetsOutcome: targetsRes.outcome,
      pushed,
      pushOutcome: pushRes.outcome,
      verifyOutcome: verifyRes.outcome,
      ledgerTargets: ledgerRow.targets ?? [],
    };
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

export async function executeCodexMirrorTaggedTargets(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const obs = runCodexMirrorTaggedTargetsScene(ctx.universeRoot, ctx.seed);
  const expected: CodexMirrorTaggedTargetsObservation = {
    selector: 'role:codex-mirror',
    targets: ['mirror-a', 'mirror-b'],
    targetsOutcome: 'ok',
    pushed: ['mirror-a', 'mirror-b'],
    pushOutcome: 'ok',
    verifyOutcome: 'ok',
    ledgerTargets: ['mirror-a', 'mirror-b'],
  };

  ctx.recorder.event('guardian.codex-mirror.tagged-targets', { ...obs });
  ctx.recorder.event(SIMKIT_METRIC_EVENT, {
    tasks: 3,
    completed: 3,
    hints: 0,
    calls: 4,
    timeMs: 15,
  });

  return isDeepStrictEqual(obs, expected)
    ? { ok: true }
    : {
        ok: false,
        reason: 'codex-mirror-tagged-targets-mismatch',
        diff: `expected=${JSON.stringify(expected)} actual=${JSON.stringify(obs)}`,
      };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CODEX-MIRROR-TAGGED-ALL',
    title: 'Real mirror target entry point includes both tagged hosts',
    run: executeCodexMirrorTaggedTargets,
  },
];
