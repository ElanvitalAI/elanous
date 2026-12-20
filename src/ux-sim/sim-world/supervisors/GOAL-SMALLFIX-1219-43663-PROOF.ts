import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideFence } from '../../../hq/lease.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hqHosts } from '../../../kit/resource-facts/route.js';
import { decomposeBatchGoals } from '../../../worker/fleet-decompose-batch.js';
import { runGoalDecompose, type FleetDecomposePorts } from '../../../worker/fleet-decompose-graph.js';
import { liveFleetDecomposePorts } from '../../../worker/fleet-decompose-live.js';
import { loadFleetDecomposePolicy, type DecomposeGoal, type SubCell } from '../../../worker/fleet-decompose.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

type Outcome = SimWorldScenarioOutcome;

const REPO = new Set([
  'src/ent/orgs.ts', 'src/ent/members.ts', 'src/ent/billing.ts', 'src/ent/invites.ts', 'src/ent/audit.ts',
]);
const IMPORTERS: Readonly<Record<string, readonly string[]>> = {
  'src/ent/orgs.ts': ['src/ent/members.ts', 'src/ent/billing.ts'],
};

const sub = (id: string, files: string[], dependsOn: string[] = []): Record<string, unknown> => ({
  id,
  title: `${id} step`,
  files,
  done_when: `bun test ${files[0]!.replace(/\.ts$/, '.test.ts')} passes`,
  depends_on: dependsOn,
  sim: `eln sim new enterprise/${id} --cell ${id} --title "${id} proves its step"`,
});

const TWO = {
  subcells: [
    sub('ENT-LEDGER-UNIFY-1', ['src/ent/orgs.ts']),
    sub('ENT-LEDGER-UNIFY-2', ['src/ent/members.ts'], ['ENT-LEDGER-UNIFY-1']),
  ],
};

const BIG_GOAL: DecomposeGoal = {
  id: 'g1',
  cellId: 'ENT-LEDGER-UNIFY',
  goal: [
    'ENT-LEDGER-UNIFY — one orgs table — five modules (src/ent/members.ts · src/ent/billing.ts · src/ent/invites.ts · src/ent/audit.ts) · migration',
    '',
    'Done-when (cell): five modules read and write one member DB',
    '',
    'Rules (read AGENTS.md):',
    '- Last line: `CHILD_RESULT ENT-LEDGER-UNIFY pr=<number>`',
  ].join('\n'),
};

const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  );

const same = (name: string, got: unknown, want: unknown): Outcome | null =>
  canon(got) === canon(want) ? null : { ok: false, reason: `${name} mismatch`, diff: `got ${canon(got)} · want ${canon(want)}` };

const first = (...checks: (Outcome | null)[]): Outcome => checks.find((x) => x !== null) ?? { ok: true };

function makeWorld(random: () => number) {
  const root = mkdtempSync(join(tmpdir(), 'sim-smallfix-43663-'));
  const launches: string[] = [];
  let pr = 43660 + Math.floor(random() * 100) * 10;
  const ports: FleetDecomposePorts = {
    policy: loadFleetDecomposePolicy(),
    fileExists: (p) => REPO.has(p),
    pathState: (p) => (REPO.has(p) ? 'file' : [...REPO].some((f) => f.startsWith(`${p}/`)) ? 'dir' : 'missing'),
    listFiles: () => [...REPO],
    radiusOf: (files) => files.flatMap((f) => IMPORTERS[f] ?? []),
    pastFailures: (cell) => (cell === 'ENT-LEDGER-UNIFY' ? 4 : 0),
    llm: async () => JSON.stringify(TWO),
    register: async () => ({ ok: true, detail: 'unused' }),
    runSubCell: async (s: SubCell, attempt: number) => {
      launches.push(`${s.id}#${attempt}`);
      pr += 1;
      return { ok: true, pr, summary: `CHILD_RESULT ${s.id} pr=${pr} head=abcdefabcdef tests=3/0 done` };
    },
    verifyParent: async () => ({ verdict: 'pass', detail: 'ok' }),
    raiseCard: async () => ({ ok: true, id: 'D-1', detail: 'raised' }),
    markBlocked: async () => ({ ok: true, detail: 'blocked' }),
  };
  return { root, launches, ports };
}

async function runNoLeaseScene(
  random: () => number,
  hosts: Record<string, { hq: boolean }>,
  expectedHq: string | null,
): Promise<Outcome> {
  const w = makeWorld(random);
  const facts = resolveFacts({ actors: [], policy: { hosts }, hqHost: null });
  const writes: string[] = [];
  const localCalls: string[][] = [];
  const sshCalls: string[][] = [];
  const fenceDecision = decideFence({ me: 'synthetic-worker', now: 1, local: {}, record: null });
  try {
    if (fenceDecision.run !== false || fenceDecision.reason !== 'no-lease' || fenceDecision.holder !== undefined) {
      return { ok: false, reason: 'unexpected no-lease fence decision', diff: canon(fenceDecision) };
    }
    const { register } = await liveFleetDecomposePorts({
      policy: w.ports.policy,
      repo: w.root,
      eln: ['fake-local-eln'],
      ledgerPorts: {
        fence: () => fenceDecision,
        hqHosts: () => hqHosts(facts),
        run: async (argv, stdin) => {
          if (argv[0] !== 'ssh') {
            localCalls.push([...argv]);
            return { ok: false, out: 'Local ledger CLI must not run when fence decision.run is false' };
          }
          sshCalls.push([...argv]);
          const command = argv[4] ?? '';
          const cell = /^'eln' 'release' 'checklist' 'add' '([^']+)'/.exec(command)?.[1];
          if (argv[3] !== expectedHq || !cell || !command.endsWith("'--contract' '-'") ||
              !stdin || JSON.parse(stdin).core[0].proof.ref !== `enterprise/${cell}`) {
            return { ok: false, out: 'Unexpected remote ledger relay invocation' };
          }
          writes.push(cell);
          return { ok: true, out: 'Added to HQ ledger' };
        },
      },
    });
    const batch = decomposeBatchGoals(
      [{ goal: BIG_GOAL.goal, id: BIG_GOAL.id, ...(BIG_GOAL.cellId ? { cellId: BIG_GOAL.cellId } : {}) }],
      (goal, onRouted) => runGoalDecompose(goal, { ...w.ports, register }, { root: w.root, onRouted }),
    );
    const result = await batch.done;
    if (expectedHq !== null) {
      return first(
        same('single-hq local calls', localCalls.length, 0),
        same('single-hq ssh calls', sshCalls.length, 2),
        same('single-hq ledger rows', writes, ['ENT-LEDGER-UNIFY-1', 'ENT-LEDGER-UNIFY-2']),
        same('single-hq fan-out nodes', result.outcomes.filter((o) => o.path.includes('fan-out')).length, 1),
        same('single-hq needs-human outcomes', result.outcomes.filter((o) => o.terminal === 'needs-human').length, 0),
        same('single-hq capsule launches', w.launches, ['ENT-LEDGER-UNIFY-1#1', 'ENT-LEDGER-UNIFY-2#1']),
        same('single-hq batch state', result.handled.map((e) => e.state), ['done']),
      );
    }
    return first(
      same('ambiguous-hq local calls', localCalls.length, 0),
      same('ambiguous-hq ssh calls', sshCalls.length, 0),
      same('ambiguous-hq ledger rows', writes, []),
      same('ambiguous-hq fan-out nodes', result.outcomes.filter((o) => o.path.includes('fan-out')).length, 0),
      same('ambiguous-hq terminals', result.outcomes.map((o) => o.terminal), ['needs-human']),
      same('ambiguous-hq capsule launches', w.launches, []),
    );
  } finally {
    rmSync(w.root, { recursive: true, force: true });
  }
}

async function runPreservationScene(random: () => number): Promise<Outcome> {
  const w = makeWorld(random);
  const calls: string[][] = [];
  try {
    const localPorts = await liveFleetDecomposePorts({
      policy: w.ports.policy,
      repo: w.root,
      eln: ['fake-local-eln'],
      ledgerPorts: {
        fence: () => ({ run: true, reason: 'holder', holder: 'synthetic-hq', generation: 1 }),
        hqHosts: () => [],
        run: async (argv) => { calls.push([...argv]); return { ok: true, out: 'Added locally' }; },
      },
    });
    const subCell: SubCell = {
      id: 'ENT-LEDGER-UNIFY-1',
      title: 'ENT-LEDGER-UNIFY-1 step',
      files: ['src/ent/orgs.ts'],
      doneWhen: 'bun test src/ent/orgs.test.ts passes',
      dependsOn: [],
      sim: 'eln sim new enterprise/ENT-LEDGER-UNIFY-1 --cell ENT-LEDGER-UNIFY-1 --title "step"',
    };
    const rLocal = await localPorts.register(subCell, BIG_GOAL, { subcells: [subCell] });

    const remotePorts = await liveFleetDecomposePorts({
      policy: w.ports.policy,
      repo: w.root,
      eln: ['fake-local-eln'],
      ledgerPorts: {
        fence: () => ({ run: false, reason: 'not-holder', holder: 'lease-hq', generation: 1 }),
        hqHosts: () => [],
        run: async (argv) => { calls.push([...argv]); return { ok: true, out: 'Added on lease holder' }; },
      },
    });
    const rRemote = await remotePorts.register(subCell, BIG_GOAL, { subcells: [subCell] });
    return first(
      same('local holder register ok', rLocal.ok, true),
      same('local holder argv[0]', calls[0]?.[0], 'fake-local-eln'),
      same('explicit holder register ok', rRemote.ok, true),
      same('explicit holder ssh target', [calls[1]?.[0], calls[1]?.[3]], ['ssh', 'lease-hq']),
    );
  } finally {
    rmSync(w.root, { recursive: true, force: true });
  }
}

export async function runSmallfix43663Proof(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const singleHq = await runNoLeaseScene(ctx.random, { 'synthetic-hq': { hq: true } }, 'synthetic-hq');
  if (!singleHq.ok) return { ok: false, reason: `single-hq: ${singleHq.reason ?? ''}`, diff: singleHq.diff };

  const zeroHq = await runNoLeaseScene(ctx.random, { 'worker-only': { hq: false } }, null);
  if (!zeroHq.ok) return { ok: false, reason: `zero-hq: ${zeroHq.reason ?? ''}`, diff: zeroHq.diff };

  const multiHq = await runNoLeaseScene(ctx.random, { 'hq-a': { hq: true }, 'hq-b': { hq: true } }, null);
  if (!multiHq.ok) return { ok: false, reason: `multi-hq: ${multiHq.reason ?? ''}`, diff: multiHq.diff };

  const preserved = await runPreservationScene(ctx.random);
  if (!preserved.ok) return { ok: false, reason: `preservation: ${preserved.reason ?? ''}`, diff: preserved.diff };

  ctx.recorder.event('pr-43663-no-lease-routing', { singleHq: 'ok', zeroHq: 'aborted', multiHq: 'aborted', preserved: 'ok' });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SMALLFIX-1219-43663-PROOF',
  title: 'PR #43663 no-lease without holder relays to unique HQ and aborts launch on 0 or multiple HQs',
  run: runSmallfix43663Proof,
}];
