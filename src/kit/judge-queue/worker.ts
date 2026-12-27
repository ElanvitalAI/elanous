import { parentPort, workerData, type Worker } from 'node:worker_threads';
import { defaultHqRoot } from '../../op-world/op-world.js';
import { seatStateRoot } from '../../loops/trigger-cli.js';
import { setElanousConfigDir } from '../../elanous-config-dir.js';
import { enabled, startWorker } from './resident.js';
import { subscribe } from './events.js';
import { decisionFlow, decideReady, type Request } from './flow.js';
import { opsNumber } from '../ops-values/reader.js';
import { liveGreenDir } from '../../commitment/pregate-receipt-dir.js';
import { snapshotPath } from '../gh-governor/open-pr-snapshot.js';
import { liveDeskPrHeads, liveDeskStore } from '../gate-desk/live.js';
import { capsuleRepoContext } from '../../loop-agent/v3/scale-dispatch-capsules.js';
import { listChecklist } from '../../release-loop/checklist.js';
import { evidencePrRefs } from '../../release-loop/green-triage.js';
import { butlerTarget, liveContext } from '../../judge-butler/live.js';
import { liveJudgeButlerIo } from '../../loop-agent/v3/kind-runners.js';
import { withPolicies } from '../../loop-agent/policy-context.js';
import { debug } from '../../debug/log.js';
import { proofsFile } from '../cell-proof/index.js';
import { undoStoreRoot } from '../undo-records/store.js';
import { readLedgerIndex } from '../../land-graph/land-graph.js';
import { registerStandaloneLogSink } from '../../domains/standalone-log-sink.js';
import { hqConfigured } from '../../hq/tick-gate.js';
import { hqFenceDecision } from '../../hq/hq.js';
import { getUserConfig } from '../../user-config/reader.js';
import { loadTriggerPulsePolicy } from '../../loops/trigger-pulse.js';
import { whileHeadquarters } from './presence.js';

if (workerData.config) setElanousConfigDir(workerData.config, 'flag');
const root: string = workerData.root;
// A worker has its own log: without this sink its answers reach no store that `eln logs` reads.
await registerStandaloneLogSink('judge-flow');
// The question a write to the ledger asks: closed when the lease cannot be read.
const headquarters = () => hqConfigured(getUserConfig().hq) ? hqFenceDecision('ledger-cli') : { run: true, reason: 'hq-unconfigured' };
const warn = (e: unknown) => debug.log('judge-flow', 'failed', { error: String(e) }, { level: 'warn' });

function listen(): () => void {
  const pool = new Map<number, Worker>();
  // Resolve all rows of one notification burst against one board snapshot.
  let index: Map<number, string[]> | undefined;
  const flow = decisionFlow(event => {
    if (event.cell) return [event.cell];
    if (!event.pr) return [];
    if (!index) {
      const target = butlerTarget({ hqRoot: defaultHqRoot() });
      if (!target.actable || !enabled(root)) return [];
      const rows = listChecklist(target.version).items;
      index = new Map();
      queueMicrotask(() => { index = undefined; });
      for (const row of rows) if (row.status === 'yellow') {
        for (const pr of evidencePrRefs(row.evidence ?? '')) {
          const ids = index.get(pr) ?? [];
          ids.push(row.id);
          index.set(pr, ids);
        }
      }
    }
    return index.get(event.pr) ?? [];
  }, async (request, slot) => {
    const w = pool.get(slot) ?? startWorker(root, 'decide');
    if (!pool.has(slot)) {
      pool.set(slot, w);
      w.once('exit', () => { if (pool.get(slot) === w) pool.delete(slot); });
    }
    await new Promise<void>((resolve, reject) => {
      const exit = () => { pool.delete(slot); reject(new Error('Decision worker exited')); };
      w.once('exit', exit);
      w.once('message', () => { w.off('exit', exit); resolve(); });
      w.postMessage(request);
    });
  }, warn);
  const seat = seatStateRoot();
  const target = { slug: capsuleRepoContext().env?.GH_REPO ?? null };
  const stop = subscribe({ root, green: liveGreenDir(seat), proofs: proofsFile(undoStoreRoot()), snapshot: snapshotPath(root, target),
    heads: () => liveDeskPrHeads(root, Date.now(), target)?.heads ?? null,
    job: liveDeskStore(root).read, interval: opsNumber('judge-butler-shards.yaml#event_watch_ms', root),
  }, flow.push, warn);
  return () => { stop(); for (const w of pool.values()) void w.terminate(); };
}

async function decide(request: Request) {
  const started = Date.now();
  if (!enabled(root)) return;
  const io = await liveJudgeButlerIo();
  const base = io.compiled()?.policies;
  if (!base) throw new Error('Judge policy unavailable');
  const phase = io.phaseBegin(base as Record<string, number>, root);
  const ctx = liveContext(new Date(), { eventCell: request.cell });
  try {
    if (ctx.stateRoot !== root) throw new Error('Judge instance mismatch');
    const view = { ...ctx.view, recovery: io.recovery(root) };
    const generation = () => {
      const ledger = readLedgerIndex(root);
      return JSON.stringify([...view.prFacts].map(([pr]) => ledger.generation(pr)));
    };
    const before = generation();
    const result = await withPolicies(phase?.sub ? phase.policies : base, () =>
      decideReady(request, view, { ...ctx.ports, sign(...args) {
        const target = butlerTarget({ hqRoot: defaultHqRoot() });
        if (!target.actable || target.version !== view.version || !enabled(root) || !headquarters().run || generation() !== before)
          throw new Error('Judge inputs changed');
        ctx.ports.sign(...args);
      } }));
    // The resident worker has no console anyone reads: `eln logs --category judge-flow` shows its answers.
    debug.log('judge-flow', result?.signed.length ? 'signed' : 'deferred', { cell: request.cell, event: request.event.kind, why: [...result?.signRefused ?? [], ...result?.notSigned ?? []][0]?.why, ms: Date.now() - started });
  } finally { ctx.close(); }
}

if (workerData.role === 'listen') {
  const here = whileHeadquarters({ gate: headquarters, start: listen, say: (state, why) => debug.log('judge-flow', state, { why }) });
  await here.check();
  setInterval(() => { void here.check(); }, loadTriggerPulsePolicy().everySec * 1000);
} else parentPort!.on('message', (r: Request) => {
  void decide(r).catch(warn).finally(() => parentPort!.postMessage('ready'));
});
