// CORE-FINDINGS-NEXUS-API — one case per finding, each through the shipped entry.
// C1 weave Play door: continue a paused Play without edges, then GET must not return the old report.
// C2 finisherDeps.launchPregate: the --host it launches is one of the current ledger's eligible hosts.
// C3 snapshot-test door: a failed first status query cannot pass, a failed rollback is named first,
//    and the default text shows the run reference.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { Command } from 'commander';
import { finisherDeps } from '../../../cli/land-graph-cli.js';
import { registerParallelsSnapshotDoor } from '../../../cli/parallels-snapshot-door.js';
import { decideGraphApproval } from '../../../graph-runner/runner.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { WEAVE_PLAY_ROUTES, type PlayResponse } from '../../../nexus/api/weave-play-wire.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FIX = join(import.meta.dir, '../../../graph-v2/play/fixtures');
const GRAPH = 'weave-play-demo';
const YAML = readFileSync(join(FIX, 'weave-play-demo.yaml'), 'utf8');
const ASSUMPTIONS = parseYaml(readFileSync(join(FIX, 'weave-play-demo.play.yaml'), 'utf8'));
const STALE_LABEL = 'stale-previous-run';
const STALE_REPAIR = 'repair the previous run, not this one';

async function play(root: string, body: Record<string, unknown>, method = 'POST', path = WEAVE_PLAY_ROUTES.play(GRAPH)): Promise<PlayResponse> {
  const res = await handleWeavePlay(method, path, new Request('http://daemon/x', { method, body: JSON.stringify(body) }), { root });
  return await res.json() as PlayResponse;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-NEXUS-API',
  title: 'Continued Play drops a stale edge report; pregate retry stays on the current ledger; snapshot failures cannot pass',
  async run(ctx) {
    const root = join(ctx.universeRoot, `core-findings-${ctx.engine}-${ctx.seed}`);
    const gate = `fixture-gate-${ctx.engine}-${ctx.seed}`;
    const hand = `fixture-hand-${ctx.engine}-${ctx.seed}`;
    const retired = `fixture-retired-${ctx.engine}-${ctx.seed}`;

    // C1 — the shipped Play door. Pause, attach a previous report, continue with no edges, then GET.
    const waiting = await play(root, { yaml: YAML, assumptions: ASSUMPTIONS, set: '기본', edges: { count: 1, seed: ctx.seed } });
    if (!waiting.ok || waiting.play.status !== 'needs-human') return simWorldFailure(JSON.stringify(waiting), 'C1 the first Play must wait for approval');
    const playId = waiting.play.playId;
    const record = JSON.parse(readFileSync(join(root, 'weave-play', playId, 'play.json'), 'utf8')) as { runGraphId: string };
    const approvalNode = 'approve-post';
    const decision = decideGraphApproval(record.runGraphId, waiting.play.runId, 'approved', 'person', join(root, 'weave-play', playId, 'state'), { nodeId: approvalNode, visit: 1 });
    if (decision.pending?.decision !== 'approved') return simWorldFailure(String(decision.pending?.decision), 'C1 the approval must be recorded');
    const paused = await play(root, { yaml: YAML, assumptions: ASSUMPTIONS, set: '기본', continuePlayId: playId, stopBefore: 'notify' });
    if (!paused.ok || paused.play.status !== 'paused' || paused.play.pausedAt !== 'notify' || paused.play.playId !== playId) {
      return simWorldFailure(JSON.stringify(paused), 'C1 the approved Play must pause before notify');
    }
    writeFileSync(join(root, 'weave-play', playId, 'edges.json'), JSON.stringify({
      robustness: { completed: 1, total: 9, label: STALE_LABEL },
      repairs: [{ scenario: 'node-fail', target: 'notify', playId, suggestion: STALE_REPAIR }],
      count: 1, seed: 0, passed: 0, rate: 0, rows: [],
    }));
    const continued = await play(root, { yaml: YAML, assumptions: ASSUMPTIONS, set: '기본', continuePlayId: playId });
    if (!continued.ok || continued.play.status !== 'done' || continued.play.playId !== playId) return simWorldFailure(JSON.stringify(continued), 'C1 continue must finish the same Play');
    const got = await play(root, {}, 'GET', WEAVE_PLAY_ROUTES.get(GRAPH, playId));
    ctx.recorder.event('weave.continue.edges', { playId, status: got.ok ? got.play.status : 'error', edges: got.ok ? got.edges ?? null : null });
    if (!got.ok || got.play.playId !== playId || got.play.status !== 'done' || got.play.pausedAt !== undefined || got.edges !== undefined
      || JSON.stringify(got).includes(STALE_LABEL) || JSON.stringify(got).includes(STALE_REPAIR)) {
      return simWorldFailure(JSON.stringify(got), 'C1 GET must return the updated Play without the previous robustness or repair');
    }

    // C2 — the shipped launcher. The ledger it reads is the one this scene writes; route and guardian both name outsiders.
    const ledger = resourceLedgerPath(join(root, 'ledger'));
    const admit = (host: string, tags: string[]) => writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'synthetic', kind: 'host', addTags: tags }, { ledgerPath: ledger });
    const admitted = [admit(gate, ['role:gate']), admit(hand, ['role:hand']), admit(retired, ['role:gate'])];
    const retiredRow = writeHost({ op: 'retire', host: retired, by: 'GUARDIAN', reason: 'synthetic retirement' }, { ledgerPath: ledger });
    if (admitted.some(row => row.result !== 'applied') || retiredRow.result !== 'applied') {
      return simWorldFailure(JSON.stringify([...admitted, retiredRow].map(row => [row.result, row.why])), 'C2 the synthetic ledger must admit its hosts');
    }
    const stateRoot = join(root, 'state');
    mkdirSync(join(stateRoot, 'res'), { recursive: true });
    writeFileSync(join(stateRoot, 'res', 'route.json'), JSON.stringify({ host: retired, at: new Date().toISOString() }));
    const seats = join(root, 'seats');
    const tool = join(seats, 'RES', 'tools', 'pregate');
    mkdirSync(join(seats, 'RES', 'tools'), { recursive: true });
    writeFileSync(tool, "#!/bin/sh\nif [ \"$3\" = --host ]; then printf '%s\\n' \"SCENE_HOST=$4\"; else printf '%s\\n' SCENE_HOST=; fi\nexit 0\n");
    chmodSync(tool, 0o755);
    const saved = { seat: process.env.ELANOUS_SEAT_STATE, ledger: process.env.RESOURCE_FACTS_LEDGER, state: process.env.ELANOUS_STATE_DIR };
    process.env.ELANOUS_SEAT_STATE = seats;
    process.env.RESOURCE_FACTS_LEDGER = ledger;
    process.env.ELANOUS_STATE_DIR = stateRoot;
    resetResourceFactsCache();
    let launchedHost = 'not-launched';
    try {
      const deps = finisherDeps({ slug: '' } as Parameters<typeof finisherDeps>[0], root);
      const pr = 70000 + ctx.seed * 10 + (ctx.engine === 'graph' ? 1 : 0);
      const launched = deps.launchPregate({ number: pr, head: (ctx.engine === 'graph' ? 'b' : 'a').repeat(40) } as Parameters<NonNullable<ReturnType<typeof finisherDeps>>['launchPregate']>[0], { avoidHost: hand });
      if (!launched.ok || !launched.log) return simWorldFailure(launched.ok ? 'no log' : (launched.why ?? 'launch failed'), 'C2 launchPregate must start and record its log');
      const until = Date.now() + 5_000;
      let text = '';
      while (Date.now() < until && !text.includes('SCENE_HOST=')) { text = readFileSync(launched.log, 'utf8'); await new Promise(r => setTimeout(r, 20)); }
      launchedHost = text.split('SCENE_HOST=').at(-1)?.trim() || 'missing';
    } finally {
      if (saved.seat === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = saved.seat;
      if (saved.ledger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = saved.ledger;
      if (saved.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved.state;
      resetResourceFactsCache();
    }
    ctx.recorder.event('pregate.retry.host', { launchedHost, gate, retired });
    if (launchedHost !== gate) return simWorldFailure(launchedHost, 'C2 the launched host must be the one eligible host, not the route or the guardian pick');

    // An unreadable ledger and an empty eligible set must refuse instead of launching an outsider.
    for (const blocked of ['unreadable', 'empty'] as const) {
      process.env.ELANOUS_SEAT_STATE = seats;
      process.env.RESOURCE_FACTS_LEDGER = blocked === 'unreadable' ? join(root, 'missing-ledger.jsonl') : ledger;
      process.env.ELANOUS_STATE_DIR = stateRoot;
      if (blocked === 'empty' && writeHost({ op: 'retire', host: gate, by: 'GUARDIAN', reason: 'synthetic retirement' }, { ledgerPath: ledger }).result !== 'applied') {
        return simWorldFailure('retire refused', 'C2 the only eligible host must be retired for the empty case');
      }
      resetResourceFactsCache();
      try {
        const deps = finisherDeps({ slug: '' } as Parameters<typeof finisherDeps>[0], root);
        const launched = deps.launchPregate({ number: prBlocked(ctx.seed, ctx.engine, blocked), head: 'c'.repeat(40) } as Parameters<NonNullable<ReturnType<typeof finisherDeps>>['launchPregate']>[0], { avoidHost: hand });
        ctx.recorder.event('pregate.retry.refused', { blocked, ok: launched.ok, why: launched.ok ? '' : launched.why });
        if (launched.ok) return simWorldFailure(blocked, 'C2 an unreadable ledger or an empty eligible set must not launch');
      } finally {
        if (saved.seat === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = saved.seat;
        if (saved.ledger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = saved.ledger;
        if (saved.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved.state;
        resetResourceFactsCache();
      }
    }

    // C3 — the shipped snapshot-test door, with a fake prlctl and a ledger-selected carrier.
    const snapLedger = resourceLedgerPath(join(root, 'snapshot'));
    const carrier = `sim-carrier-${ctx.engine}-${ctx.seed}`;
    const tags = runnerPolicy().prl;
    if (writeHost({ op: 'add', host: carrier, health: 'ready', by: 'GUARDIAN', reason: 'synthetic carrier', kind: 'host',
      addTags: ['experiment:allowed', `${tags.vm_tag}:guest`, `${tags.snapshot_tag}:clean`] }, { ledgerPath: snapLedger }).result !== 'applied') {
      return simWorldFailure('carrier refused', 'C3 the synthetic carrier must be admitted');
    }
    for (const mode of ['status-unknown', 'rollback-failed', 'ref-text'] as const) {
      let state = 'suspended', switches = 0, statusReads = 0;
      const run: PrlRun = args => {
        const verb = args[0];
        if (verb === 'list') return { status: 0, stdout: 'ID: 00000000-0000-0000-0000-000000000001' };
        if (verb === 'snapshot-list') return { status: 0, stdout: '{"{base}":{"name":"clean"}}' };
        if (verb === 'status') { statusReads += 1; if (mode === 'status-unknown' && statusReads === 1) return { status: 1, stdout: '' }; return { status: 0, stdout: `VM x exist ${state}\n` }; }
        if (verb === 'snapshot-switch') { switches += 1; if (mode === 'rollback-failed' && switches === 2) return { status: 1, stdout: '' }; state = 'suspended'; return { status: 0, stdout: '' }; }
        if (verb === 'resume') { if (mode === 'rollback-failed') return { status: 1, stdout: '' }; state = 'running'; return { status: 0, stdout: '' }; }
        if (verb === 'exec') { const marker = /'([\da-f-]+):ok'/u.exec(String(args.at(-1)))?.[1]; if (String(args.at(-1)).includes('Test-Path')) return { status: 0, stdout: 'isolated' }; if (marker) return { status: 0, stdout: `${marker}:ok` }; }
        return { status: 0, stdout: '' };
      };
      let output = ''; let exitCode = -1;
      const cli = new Command().exitOverride();
      registerParallelsSnapshotDoor(cli.command('win-receipt'), {
        readScript: async () => "Write-Output 'synthetic-script-private'",
        runnerOptions: { ledgerPath: snapLedger, connect: () => ({ run, sh: () => ({ status: 0, stdout: 'got' }) }) },
        emit: text => { output = text; }, exit: code => { exitCode = code; },
      });
      await cli.parseAsync(['win-receipt', 'snapshot-test', 'config-change', ...(mode === 'ref-text' ? [] : ['--json'])], { from: 'user' });
      ctx.recorder.event('rtcu.snapshot-door.finding', { mode, exitCode });
      if (output.includes('synthetic-script-private')) return simWorldFailure(output, 'C3 guest script text must not leak');
      if (mode === 'status-unknown') {
        const card = JSON.parse(output) as { status?: string; rows?: { step: string; status: string }[] };
        if (card.status === 'done' || exitCode === 0 || card.rows?.find(row => row.step === 'snapshot')?.status !== 'fail') return simWorldFailure(JSON.stringify({ status: card.status, exitCode, rows: card.rows }), 'C3 a failed initial status query must not pass');
      } else if (mode === 'rollback-failed') {
        const card = JSON.parse(output) as { status?: string; blocked?: { humanAction?: string }; rows?: { step: string; status: string }[] };
        const action = card.blocked?.humanAction ?? '';
        if (card.status === 'done' || exitCode === 0 || card.rows?.find(row => row.step === 'restore')?.status !== 'fail' || !action.includes('clean snapshot')) return simWorldFailure(JSON.stringify({ status: card.status, exitCode, action }), 'C3 a failed rollback must be reported with clean-snapshot guidance');
      } else if (!output.startsWith('ref: rtcu-reversible/') || !output.includes('/reversible\n') || !output.includes('snapshot: pass') || exitCode !== 0) {
        return simWorldFailure(JSON.stringify({ exitCode, output }), 'C3 default text must show the run reference');
      }
    }
    return { ok: true };
  },
}];

function prBlocked(seed: number, engine: string, blocked: string): number {
  return 80000 + seed * 10 + (engine === 'graph' ? 2 : 0) + (blocked === 'empty' ? 1 : 0);
}
