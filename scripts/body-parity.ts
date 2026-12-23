// Run one body on its execution host, then collect graph-runs/body-parity ledgers
// under one instance root and check their ids on the coordinator.
import { hostname, tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { contractDocumentBlock } from '../src/kit/goal-contract/index.js';
import { createBodyHandler, liveDoors } from '../src/graph-runner/body-handler.js';
import type { InProcessHandler } from '../src/graph-runner/in-process-registry.js';
import { runGraph, readGraphRun } from '../src/graph-runner/runner.js';
import { loadHeteroBodyContract, writeHandoffManifest } from '../src/kit/hetero-body/contract.js';
import { effectiveInstanceRoot } from '../src/instance/resolve.js';
import { testFakeLlmDefaultSelected, testFakeLlmEnabled } from '../src/ux-sim/fake-llm.js';

const graphs = join(import.meta.dir, '../graphs');
const contract = loadHeteroBodyContract();
export const bodies: string[] = parse(readFileSync(join(graphs, 'policies/body-parity.yaml'), 'utf8')).bodies;
if (!Array.isArray(bodies) || new Set(bodies).size !== 6 || bodies.length !== 6 ||
    bodies.some(b => !Object.hasOwn(contract.doors, b))) throw new Error('Expected six distinct registered bodies');
const file = 'parity.test.ts';

const proof = { kind: 'sim', ref: 'worker/GOAL-HETERO-M2-BODY-PARITY-LIVE-PROOF', status: 'exists' } as const;
const block = contractDocumentBlock({
  contract: 'goal-contract@1', sim: { device: 'worker', status: 'exists' },
  core: [{ id: 'C1', claim: 'Return the verdict for the focused test in the handoff', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'A missing body cannot contribute a verdict', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Inject a missing verifier and repeat a ledger ID', proof }],
});
const bodyHandler = createBodyHandler({ doors: {
  mission: req => liveDoors.mission({ ...req, goal: req.goal + '\n\n' + block }),
} });

function machineId(): string | null {
  try {
    const id = readFileSync('/etc/machine-id', 'utf8').trim().toLowerCase();
    return validMachineId(id) ? id : null;
  } catch { return null; }
}

const validMachineId = (id: unknown): id is string =>
  typeof id === 'string' && /^[0-9a-f]{32}$/.test(id) && !/^0+$/.test(id);

export async function verifyBody(root: string, body: string, simulation?: { handler: InProcessHandler; host: string; machineId?: string | null }) {
  if (!bodies.includes(body)) throw new Error('Select a body from ' + bodies.join(', '));
  if (!simulation && (testFakeLlmDefaultSelected() || testFakeLlmEnabled())) throw new Error('Live verification requires real providers');
  const workdir = mkdtempSync(join(simulation ? root : tmpdir(), 'verify-body-'));
  const artifactsDir = join(workdir, 'artifacts');
  mkdirSync(artifactsDir);
  const fixture: InProcessHandler = async ({ runId }) => {
    writeFileSync(join(workdir, file), "import { test, expect } from 'bun:test';\ntest('path', () => expect(new URL('/a/../b', 'file:///').pathname).toBe('/b'));\n");
    const envelope = 'verify.fixture.artifact.json';
    writeFileSync(join(workdir, envelope), JSON.stringify({
      apiVersion: 'elanous/elan-artifact@1', id: 'verify.fixture', kind: 'doc', title: 'Parity fixture', path: file,
      producedBy: { elan: runId, template: 'body-parity', role: 'fixture' }, version: 1, facts: {},
    }));
    const ref = writeHandoffManifest(contract, { artifactsDir, node: 'fixture', body, sourceDir: workdir, files: [file, envelope] });
    if (!ref.ok) throw new Error(ref.refusals.join(', '));
    return { ok: true, outcome: 'done', result: { runId, handoff: ref.manifestPath,
      handoff_ref: { artifactsDir, manifestPath: ref.manifestPath, manifestSha256: ref.manifestSha256 } } };
  };
  const run = await runGraph(join(graphs, 'work/body-parity.yaml'), {
    quiet: true, input: { body, ask: 'Verify the handoff', context: { workdir, focused_test: file } },
    deps: { root, inProcessHandlers: { 'parity-fixture': fixture, body: async ctx => {
      const result = await (simulation?.handler ?? bodyHandler)(ctx);
      return { ...result, evidence: { ...result.evidence, host: simulation?.host ?? hostname(), machineId: simulation ? simulation.machineId : machineId(), live: !simulation } };
    } } },
  });
  return readGraphRun('body-parity', run.runId, root);
}

// One machine is one host name: case, trailing dot and the .local/.lan suffix are spelling, not identity.
export const hostKey = (host: string) => host.trim().toLowerCase().replace(/\.+$/, '').replace(/\.(local|lan|home)$/, '');

// The coordinator only accepts live evidence. SimKit uses the same checks in its own universe.
export function parity(root: string, ids: string[], simulation?: { coordinator: string; machineId?: string | null }) {
  const coordinatorId = simulation ? simulation.machineId : machineId();
  const rows: { body: string; runId: string; host: string; machineId: string | null }[] = [];
  for (const id of new Set(ids)) {
    const run = readGraphRun('body-parity', id, root);
    const node = run.nodes.find(n => n.nodeId === 'verify');
    const input = run.input as { body?: string; context?: { focused_test?: string } };
    if (run.graphId !== 'body-parity' || run.runId !== id || run.status !== 'done' ||
        run.path.join('/') !== 'fixture/verify/done' || !node?.executed || !node.ok || node.waiver ||
        typeof node.output !== 'string' || input?.context?.focused_test !== file) continue;
    const { evidence, result, outcome } = JSON.parse(node.output);
    if (outcome !== 'PASS' || result?.verdict !== 'PASS' || !result.handoff ||
        result.body !== input.body || !bodies.includes(result.body) || evidence?.handler !== 'body' ||
        evidence.live !== !simulation || typeof evidence.host !== 'string' || !evidence.host.trim() ||
        evidence.tried?.length !== 1 || evidence.tried[0]?.body !== result.body || evidence.tried[0]?.ended !== 'ok') continue;
    rows.push({ body: String(result.body), runId: run.runId, host: evidence.host.trim() as string,
      machineId: validMachineId(evidence.machineId) ? evidence.machineId : null });
  }
  const missing = bodies.filter(b => !rows.some(row => row.body === b));
  const remote = rows.filter(row => validMachineId(coordinatorId) && row.machineId !== null && row.machineId !== coordinatorId);
  const hosts = [...new Map(remote.map(row => [row.machineId, row.host])).values()];
  const remoteChild = remote.some(row => contract.doors[row.body] === 'fleet-child-harness');
  const ok = validMachineId(coordinatorId) && rows.every(row => row.machineId !== null) && !missing.length && remoteChild && hosts.length >= 2;
  return { ok, missing, hosts, remoteChild, rows, close: `${bodies.length - missing.length}/${bodies.length} · hosts ${hosts.length}` };
}

if (import.meta.main) {
  const root = effectiveInstanceRoot();
  const [command, ...ids] = process.argv.slice(2);
  if (command === 'check') {
    const report = parity(root, ids);
    console.log(JSON.stringify(report));
    if (!report.ok) process.exitCode = 1;
  } else {
    // selfEln() re-enters argv[1] for mission run/status. This standalone launcher is not the CLI.
    process.argv[1] = join(import.meta.dir, '../bin/elanous.mjs');
    const run = await verifyBody(root, command!);
    console.log(JSON.stringify({ runId: run.runId, status: run.status, verify: run.nodes.find(n => n.nodeId === 'verify')?.output }));
    if (run.status !== 'done') process.exitCode = 1;
  }
}
