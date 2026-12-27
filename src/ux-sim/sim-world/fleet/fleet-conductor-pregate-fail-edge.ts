import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import {
  fleetConductorGraphPath, liveDeps, loadFleetConductorPolicy, readLedger, runConductorNode,
  type ConductorDeps,
  type ConductorPorts, type PregateRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'FLEET-CONDUCTOR-PREGATE-FAIL-EDGE';
const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
const TIMEOUT = 'Command failed: timed out after 540000 ms';

export async function runPregateTicks(root: string, recover: boolean) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-14T00:03:00Z');
  const row = (pr: number, state: PregateRow['state']): PregateRow => ({
    pr, state, head: HEAD, cell: null, world: null, version: null, tried: [],
    requeues: 0, at: now.toISOString(), startedAt: now.toISOString(),
  });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
    goals: {}, batches: {}, pregates: { 81: row(81, 'pass'), 82: row(82, 'running') },
  }));
  const ready: number[] = [];
  const notices: string[] = [];
  const missingEdges: string[] = [];
  const policy = loadFleetConductorPolicy();
  const { pregateFailureNodeId } = policy;
  if (!pregateFailureNodeId) throw new Error('Fleet conductor policy must declare pregate_failure_node_id');
  const ports: ConductorPorts = {
    boards: () => [], boardList: () => [], boardSet: () => false,
    throughput: () => ({ lands: null, target: null }), brain: async () => null,
    hosts: () => [], accountPin: () => ({ account: null, why: 'No placement hosts' }),
    launch: () => { throw new Error('Unexpected placement'); }, readBatch: () => null,
    pregateStart: () => { throw new Error('Unexpected pregate launch'); },
    pregatePoll: () => ({ rc: 0, lastLine: JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: HEAD }) }),
    prView: () => ({ state: 'OPEN', isDraft: true, head: HEAD }),
    prReady: pr => { ready.push(pr); return true; },
    mail: key => { notices.push(key); return true; },
  };
  const tick = async (runId: string, timeout: boolean, at: Date) => {
    const state = await runGraph(fleetConductorGraphPath(), {
      runId, quiet: true, input: { vars: { stateRoot: root, seatState: root } },
      deps: {
        root,
        log: (event, data) => {
          if (event === 'node-lifecycle' && data.phase === 'leave' && data.reason === 'no-outgoing-edge') {
            missingEdges.push(String(data.nodeId));
          }
        },
        runBash: async (_command, options) => {
          const { nodeId } = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { nodeId: string };
          if (nodeId === pregateFailureNodeId && timeout) throw new Error(`Command failed: timed out after ${options.timeoutMs} ms`);
          const out = await runConductorNode(nodeId, { dir, now: at, runId, policy, ports });
          return { stdout: JSON.stringify(out), stderr: '', exitCode: 0 };
        },
      },
    });
    const reportPath = join(dir, 'last.json');
    return {
      status: state.status, tail: state.path.slice(state.path.indexOf(pregateFailureNodeId)),
      reason: state.nodes.find(node => node.nodeId === pregateFailureNodeId)?.reason,
      report: existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : null,
      lockReleased: !existsSync(join(dir, 'conductor.lock')), ready: [...ready], notices: [...notices],
    };
  };
  const timeout = await tick('timeout-tick', true, now);
  const recovery = recover ? await tick('recovery-tick', false, new Date('2026-12-14T00:13:00Z')) : null;
  return { timeout, recovery, missingEdges };
}

const healthyTail = ['pregate', 'pass', 'notify', 'report', 'done'];
const timeoutPassed = (result: Awaited<ReturnType<typeof runPregateTicks>>) =>
  result.timeout.status === 'done' && JSON.stringify(result.timeout.tail) === JSON.stringify(healthyTail)
  && result.timeout.reason?.includes(TIMEOUT) && result.timeout.report?.run === 'timeout-tick'
  && result.timeout.report?.pregateFailure === TIMEOUT && result.timeout.lockReleased && JSON.stringify(result.timeout.ready) === '[81]'
  && result.timeout.notices.length === 1 && result.missingEdges.length === 0;

const timeoutScenes: SimWorldScenario[] = [true, false].map(recover => ({
  id: recover ? ID : `${ID}-EVENT`,
  title: recover ? 'A timed-out pregate reports and the next tick recovers' : 'Synthetic recipe timeout enters the fleet graph runner',
  async run(ctx) {
    const result = await runPregateTicks(ctx.universeRoot, recover);
    ctx.recorder.event('conductor.pregate-timeout', result);
    const next = result.recovery;
    const recovered = next?.status === 'done' && next.report?.run === 'recovery-tick' && next.report?.pregateFailure === undefined
      && next.lockReleased && JSON.stringify(next.ready) === '[81,82]' && next.notices.length === 2;
    return timeoutPassed(result) && (!recover || recovered)
      ? { ok: true } : { ok: false, diff: JSON.stringify(result) };
  },
}));

export async function runPregateBoardEdge(root: string) {
  const previous = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  try {
    const versions = ['0.4.9', '0.4.11', '0.4.15'];
    for (const version of versions) {
      addItem(version, { id: 'LAND-REPAIR-81', title: 'Existing repair' }, { allowDuplicateId: true });
    }
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const pregates = Object.fromEntries([81, 82].map(pr => [pr, {
      pr, state: 'red', version: '0.4.8', head: HEAD, host: 'host-a', tried: [], requeues: 0,
      at: '2026-12-14T00:00:00Z', cell: null, world: null,
    } satisfies PregateRow]));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates }));
    const focused = 'error: expect(received).toBe(expected)\n(fail) fast invariant [0.12ms]\n\n 0 pass\n 1 fail\n';
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const receipt = (pr: number) => JSON.stringify({
      pr, head: HEAD, status: 'RED', failure: 'FOCUSED_NEW_FAILURE',
      steps: [{ name: 'frozen-install', exit: 0 }, { name: 'focused', exit: 1 }, { name: 'baseline-focused', exit: 0 }],
      rawSha256: { 'focused.raw': hash(focused) },
    });
    let clock = 0;
    const repairCalls: number[][] = [[], []];
    const views: number[][] = [[], []];
    const tick = async (index: number) => {
      const runId = index === 0 ? 'board-first' : 'board-next';
      const live = liveDeps({ runId, input: { vars: { stateRoot: root, seatState: root } } });
      const deps: ConductorDeps = {
        ...live, pregateClock: () => clock,
        ports: {
          ...live.ports,
          mergedOnMain: () => false,
          openPrs: () => [], openPrsStrict: () => null, boardDedup: () => ({ unread: 'synthetic' }),
          hosts: () => [],
          pregatePoll: pr => ({ rc: 1, lastLine: JSON.stringify({
            status: 'RED', head: HEAD, receipt: '/receipt.json', receiptSha256: hash(receipt(pr)),
          }) }),
          pregateRedEvidence: pr => ({ receipt: receipt(pr), focused }),
          prView: pr => { views[index]!.push(pr); return { state: 'OPEN', isDraft: true, head: HEAD }; },
          addPregateRepair: (...args) => {
            repairCalls[index]!.push(Number(args[1].id.split('-').at(-1)));
            try { return live.ports.addPregateRepair!(...args); }
            finally { if (index === 0) clock += 120000; }
          },
        },
      };
      const out = await runConductorNode('pregate', deps);
      return { out, repairs: Object.values(readLedger(deps).pregates).map(row => row.repairCell ?? null) };
    };
    const first = await tick(0);
    const second = await tick(1);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    return {
      first, second, repairCalls, views,
      registered: events.filter(event => event.kind === 'pregate-red-repair').map(event => [event.pr, event.version]),
      rejected: events.filter(event => event.kind === 'pregate-red-repair-failed').length,
      target: listChecklist('0.4.8').items.map(item => item.id),
      duplicates: versions.map(version => listChecklist(version).items.filter(item => item.id === 'LAND-REPAIR-81').length),
    };
  } finally {
    if (previous) setElanousConfigDir(previous, source);
    else resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [...timeoutScenes, {
  id: `${ID}-EDGES`,
  title: 'Use the latest duplicate repair cell and defer the remaining PR when the tick budget runs out',
  async run(ctx) {
    const result = await runPregateBoardEdge(ctx.universeRoot);
    ctx.recorder.event('conductor.pregate-board', result);
    const ok = result.first.out.outcome === 'ok' && result.first.out.deferred === 1
      && JSON.stringify(result.first.repairs) === '["LAND-REPAIR-81",null]'
      && JSON.stringify(result.second.repairs) === '["LAND-REPAIR-81","LAND-REPAIR-82"]'
      && JSON.stringify(result.registered) === '[[81,"0.4.15"],[82,"0.4.8"]]'
      && JSON.stringify(result.repairCalls) === '[[81],[82]]'
      && JSON.stringify(result.target) === '["LAND-REPAIR-82"]' && result.rejected === 0;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(result) };
  },
}];
