// HETERO-BODY-DOOR-GROK-SUBAGENT (0.4.21 P0 · CEO 12-20 04:5x «이종 연합»).
// S: hetero-body doors were codex · claude · agy · claude-acp · child-harness · elanous — copilot-goal.yaml's grok row had no door and
//    a subagent (a capsule inside the tab) had none at all, so `handler:body` refused both («has no door»).
// Q: through the shipped contract, body rows and the real handler, does a `body: grok` node and a `body: subagent` node each finish
//    with the same receipt fields and a ready handoff@1 — and does grok honour its usage cap (an exhausted weekly window is not opened:
//    rate-limit → the next body by fit)?
// REAL path: loadHeteroBodyContract (doors) · loadBodyHandlerPolicy (copilot-goal.yaml bodies) · createBodyHandler · capGuardedMissionDoor ·
//   verifyHandoffManifest. Fakes: the bodies' own processes (each writes one file ⊕ its envelope in the node's folder) and the grok quota.
// No ssh · no LLM · no shadow mode.
import { execFile as realExecFile } from 'node:child_process';
import { accessSync as realAccessSync, constants as fsConstants, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock } from 'bun:test';
import { UsageStore, _resetUsageStoreForTesting, _setUsageStoreForTesting } from '../../../budget/usage-store.js';
import type { UsageSnapshot } from '../../../budget/types.js';
import { capGuardedMissionDoor, createBodyHandler, mixBodyFallback, type BodyDoor } from '../../../graph-runner/body-handler.js';
import { defaultProductionInProcessHandlers, type InProcessHandlerResult } from '../../../graph-runner/in-process-registry.js';
import { loadHeteroBodyContract, parseHandoffReference, verifyHandoffManifest, type HeteroDoor } from '../../../kit/hetero-body/contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const maker = (doorsRan: string[]): BodyDoor => async (req) => {
  doorsRan.push(`${req.door}:${req.body}`);
  writeFileSync(join(req.workdir, `${req.body}.md`), `# made by ${req.body}\n`);
  writeFileSync(join(req.workdir, 'body.doc.artifact.json'), JSON.stringify({
    apiVersion: 'elanous/elan-artifact@1', id: 'body.doc', kind: 'doc', title: req.body, path: `${req.body}.md`,
    producedBy: { elan: 'sim', template: 'hetero-body-door', role: 'writer' }, version: 1, facts: {},
  }));
  return { ended: 'ok', text: `wrote ${req.body}.md` };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HETERO-BODY-DOOR-GROK-SUBAGENT',
  title: 'handler:body 에 grok(mission 문 · 사용량 상한 경유)·subagent 문 — 같은 영수 칸 · handoff@1 ready · 상한이면 다음 몸',
  async run(ctx) {
    const c = loadHeteroBodyContract();
    if (c.doors.grok !== 'mission' || c.doors.subagent !== 'subagent')
      return simWorldFailure(JSON.stringify({ grok: c.doors.grok ?? null, subagent: c.doors.subagent ?? null }), 'the contract gives grok the mission door and subagent its own door');
    const node = async (body: string, quota: 'usable' | 'exhausted') => {
      const doorsRan: string[] = [];
      const make = maker(doorsRan);
      const doors: Record<HeteroDoor, BodyDoor> = { mission: capGuardedMissionDoor(make, (b) => (b === 'grok' ? quota : 'unknown')),
        native: make, acp: make, 'fleet-child-harness': make, subagent: make };
      const handler = createBodyHandler({ doors, installed: () => true, fallbackWeights: () => mixBodyFallback({}) });
      const dir = mkdtempSync(join(ctx.universeRoot, `${body}-${quota}-`));
      const workdir = join(dir, 'work'); mkdirSync(workdir, { recursive: true });
      const r = await handler({ graphId: `sim-${body}`, runId: `sim-${body}-${quota}`, nodeId: `make-${body}`,
        input: { body, ask: 'Write a one-page brief', kind: 'doc', context: { workdir } }, outputs: {} } as never) as InProcessHandlerResult;
      const res = (r.result ?? {}) as Record<string, unknown>;
      const ref = parseHandoffReference(res.handoff_ref);
      const handoff = ref ? verifyHandoffManifest(c, ref.artifactsDir, ref.manifestPath, ref.manifestSha256) : null;
      rmSync(dir, { recursive: true, force: true });
      return { r, res, doorsRan, tried: ((r.evidence ?? {}) as { tried?: { body: string; ended: string }[] }).tried ?? [], ready: !!handoff?.ok && handoff.outcome === 'ready' };
    };
    const dispatched: string[] = [];
    const full = c.receiptFields.join(',');
    for (const [body, door] of [['grok', 'mission'], ['subagent', 'subagent']] as const) {
      const n = await node(body, 'usable');
      if (n.r.outcome !== 'done' || n.res.body !== body || n.res.door !== door || !n.ready)
        return simWorldFailure(JSON.stringify({ outcome: n.r.outcome, error: n.r.error, body: n.res.body, door: n.res.door, ready: n.ready }), `${body}: done through the ${door} door with a ready handoff`);
      if (n.doorsRan.length !== 1 || n.doorsRan[0] !== `${door}:${body}`)
        return simWorldFailure(JSON.stringify(n.doorsRan), `exactly one dispatch through ${door}:${body}`);
      dispatched.push(...n.doorsRan);
      if (c.receiptFields.filter((f) => f in n.res).join(',') !== full) return simWorldFailure(Object.keys(n.res).join(','), `${body}: the same receipt fields as every body`);
    }
    // grok's weekly window is exhausted → its door is not opened · the node goes to the next body by fit and still finishes
    const capped = await node('grok', 'exhausted');
    if (capped.tried[0]?.body !== 'grok' || capped.tried[0]?.ended !== 'rate-limit' || capped.doorsRan.includes('mission:grok')
      || !capped.ready || capped.r.outcome !== 'done' || capped.res.body === 'grok')
      return simWorldFailure(JSON.stringify({ tried: capped.tried, ran: capped.doorsRan, body: capped.res.body, outcome: capped.r.outcome }), 'an exhausted grok window is not opened — the next body runs the node');
    const shipped = await shippedDoorChecks(ctx.universeRoot, ctx.seed);
    ctx.recorder.event('hetero-body-door', { grok: 'mission', subagent: 'subagent', cappedNext: capped.res.body, dispatched, fallback: capped.doorsRan });
    if (!shipped.ok) return shipped;
    return { ok: true };
  },
}];

/** C1 · E1 · U1 — the registered handler:body, the shipped mission and subagent doors, and the grok weekly window.
 *  Synthetic only: the usage snapshot and the child process the mission door would spawn. No network, login, or key. */
async function shippedDoorChecks(universeRoot: string, seed: number): Promise<{ ok: true } | ReturnType<typeof simWorldFailure>> {
  const c = loadHeteroBodyContract();
  const handler = defaultProductionInProcessHandlers().body;
  if (!handler) return simWorldFailure('handler:body is not registered', 'the shipped entry is handler:body');
  const liveRunId = (body: string, quota: 'usable' | 'exhausted') => `live-${body}-${quota}-seed-${seed}`;
  const quotaOf = (remainingPercent: number): Promise<'usable' | 'exhausted'> => {
    const store = new UsageStore({ storageDir: join(universeRoot, `quota-${remainingPercent}-${seed}`), historyStore: { appendTurn: () => false, appendTurns: () => 0 } as never });
    store.registerFetcher('grok', { fetch: async () => grokSnapshot(remainingPercent) });
    return store.refresh('grok').then(() => {
      _setUsageStoreForTesting(store);
      return remainingPercent <= 20 ? 'exhausted' : 'usable';
    });
  };
  const runs: string[] = [];
  const bins = new Set(['grok', 'codex', 'claude', 'agy', 'eln']);
  mock.module('node:fs', () => ({
    accessSync(path: string, mode?: number) {
      const name = String(path).split(/[\\/]/).at(-1) ?? '';
      if (bins.has(name) && (mode === undefined || (mode & fsConstants.X_OK) !== 0)) return;
      return realAccessSync(path, mode);
    },
  }));
  mock.module('node:child_process', () => ({
    execFile: ((file: string, args: readonly string[] = [], opts: { cwd?: string } = {}, cb?: (err: Error | null, stdout: string, stderr: string) => void) => {
      const done = typeof opts === 'function' ? opts as (err: Error | null, stdout: string, stderr: string) => void : cb;
      const options = typeof opts === 'function' ? {} : opts;
      const argv = [file, ...args];
      const missionAt = argv.indexOf('mission');
      if (missionAt >= 0 && argv[missionAt + 1] === 'run' && argv.includes('--json')) {
        const body = argv[argv.indexOf('--agent') + 1] ?? '';
        const workdir = options.cwd ?? universeRoot;
        writeFileSync(join(workdir, `${body}.md`), `# made by ${body}\n`);
        writeFileSync(join(workdir, 'body.doc.artifact.json'), JSON.stringify({
          apiVersion: 'elanous/elan-artifact@1', id: 'body.doc', kind: 'doc', title: body, path: `${body}.md`,
          producedBy: { elan: 'sim', template: 'hetero-body-door', role: 'writer' }, version: 1, facts: {},
        }));
        runs.push(`mission:${body}`);
        done?.(null, `${JSON.stringify({ missionId: `sim-${body}-${runs.length}` })}\n`, '');
        return { stdout: null, kill() {} } as never;
      }
      if (missionAt >= 0 && argv[missionAt + 1] === 'status' && argv.includes('--json')) {
        done?.(null, `${JSON.stringify({ missionId: argv[missionAt + 2], status: 'done', workerState: { state: 'done' }, result: 'wrote the brief' })}\n`, '');
        return { stdout: null, kill() {} } as never;
      }
      return realExecFile(file, args as string[], options as never, done as never);
    }) as typeof realExecFile,
  }));
  mock.module('../../../skills/tools/agent.js', () => ({
    dispatchAgent: async (args: { prompt?: string }) => {
      const workdir = /Work in this folder: (.+?)\. Inputs from the previous step/.exec(String(args.prompt ?? ''))?.[1];
      if (!workdir) throw new Error('shipped subagent door gave no work folder');
      writeFileSync(join(workdir, 'subagent.md'), '# made by subagent\n');
      writeFileSync(join(workdir, 'body.doc.artifact.json'), JSON.stringify({
        apiVersion: 'elanous/elan-artifact@1', id: 'body.doc', kind: 'doc', title: 'subagent', path: 'subagent.md',
        producedBy: { elan: 'sim', template: 'hetero-body-door', role: 'writer' }, version: 1, facts: {},
      }));
      runs.push('subagent:subagent');
      return { output: 'wrote subagent.md' };
    },
  }));
  const opened: string[] = [];
  try {
    const usable = await quotaOf(100 - 79);
    if (usable !== 'usable') return simWorldFailure(usable, 'a weekly window under the configured cap stays usable');
    for (const [body, door] of [['grok', 'mission'], ['subagent', 'subagent']] as const) {
      const runId = liveRunId(body, 'usable');
      const row = await oneLive(handler, c, universeRoot, body, runId);
      opened.push(row.dir);
      const fields = c.receiptFields.filter((f) => f in row.result);
      if (row.r.outcome !== 'done' || row.result.body !== body || row.result.door !== door || row.result.runId !== runId
        || fields.length !== c.receiptFields.length || !row.ready || row.tried.length !== 1 || row.tried[0]?.body !== body || row.tried[0]?.ended !== 'ok') {
        return simWorldFailure(JSON.stringify({ outcome: row.r.outcome, error: row.r.error, body: row.result.body, door: row.result.door, runId: row.result.runId, fields, tried: row.tried, handoff: row.ready }),
          `${body}: the shipped ${door} door must complete one live run ${runId} with every receipt field and a verified handoff@1`);
      }
    }
    if (runs.join(',') !== 'mission:grok,subagent:subagent') return simWorldFailure(runs.join(','), 'usable grok and subagent each enter their shipped door once');
    const exhausted = await quotaOf(100 - 80);
    if (exhausted !== 'exhausted') return simWorldFailure(exhausted, 'a weekly window at the configured cap is exhausted');
    const cappedId = liveRunId('grok', 'exhausted');
    const capped = await oneLive(handler, c, universeRoot, 'grok', cappedId);
    opened.push(capped.dir);
    const grokTry = capped.tried.find((t) => t.body === 'grok');
    const grokOpens = runs.filter((row) => row === 'mission:grok').length;
    if (grokOpens !== 1 || capped.tried.some((t) => t.body === 'grok' && t.ended === 'ok')
      || grokTry?.ended !== 'rate-limit' || !String(grokTry.why ?? '').includes('usage cap reached')
      || capped.r.outcome !== 'done' || capped.result.body === 'grok' || capped.result.runId !== cappedId || !capped.ready) {
      return simWorldFailure(JSON.stringify({ tried: capped.tried, ran: runs, body: capped.result.body, runId: capped.result.runId, outcome: capped.r.outcome, ready: capped.ready }),
        'an exhausted weekly cap blocks grok with rate-limit and the next body completes the same live run');
    }
    return { ok: true };
  } finally {
    _resetUsageStoreForTesting();
    mock.restore();
    for (const dir of opened) rmSync(dir, { recursive: true, force: true });
  }
}

function grokSnapshot(remainingPercent: number): UsageSnapshot {
  return { provider: 'grok', windows: [{ kind: 'weekly', windowMinutes: 10080, limit: 100, used: 100 - remainingPercent, remainingPercent, resetsAt: 0 }], fetchedAt: 1, source: 'local-log' };
}

async function oneLive(handler: NonNullable<ReturnType<typeof defaultProductionInProcessHandlers>['body']>, c: ReturnType<typeof loadHeteroBodyContract>, universeRoot: string, body: string, runId: string) {
  const dir = mkdtempSync(join(universeRoot, `live-${body}-`));
  const workdir = join(dir, 'work');
  mkdirSync(workdir, { recursive: true });
  const r = await handler({ graphId: `sim-${body}`, runId, nodeId: `make-${body}`, input: { body, ask: 'Write a one-page brief', kind: 'doc', context: { workdir } }, outputs: {} } as never) as InProcessHandlerResult;
  const result = (r.result ?? {}) as Record<string, unknown>;
  const ref = parseHandoffReference(result.handoff_ref);
  const handoff = ref ? verifyHandoffManifest(c, ref.artifactsDir, ref.manifestPath, ref.manifestSha256) : null;
  const manifest = ref ? readFileSync(ref.manifestPath, 'utf8') : '';
  return { dir, r, result, tried: ((r.evidence ?? {}) as { tried?: { body: string; ended: string; why?: string }[] }).tried ?? [], ready: !!handoff?.ok && handoff.outcome === 'ready' && manifest.includes('handoff@1') };
}
