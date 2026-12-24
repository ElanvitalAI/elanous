import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { runUnionImplementation, unionMemberBody } from '../../../kit/elan-organ/union-impl.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { loadBatchBodyKinds } from '../../../worker/fleet-batch.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { elanBrain, liveRouteLookup, loadBrainFamilies } from '../../../kit/elan-organ/brain.js';
import { driveLiveOrgan, type CaptainPlacement } from '../../../kit/elan-organ/live.js';
import { captainFleetOpen } from '../../../kit/elan-organ/live-wiring.js';
import { unionMemberStart } from '../../../kit/elan-organ/union-members.js';
import { parseOrganSpec, withVerbCalls } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { loopVoicePolicy } from '../../../loop-agent/role-llm.js';
import { fileLeaseStore, foldLeases, releaseLease, writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import { goalCell, loadAssignPolicy } from '../../../worker/assign.js';
import type { BodyFact, BodyKind } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

// Only the remote worker, clock and git service are synthetic. Admission uses the real lease door.
async function shippedUnion(root: string, mode: 'normal' | 'failure' | 'promotion') {
  const base = 'a'.repeat(40), slots = { alpha: 3, beta: 3, gamma: 2 };
  let head = base, now = Date.now(), subagents = 0;
  const exec = (argv: readonly string[]): ChildProcessWithoutNullStreams => {
    const script = argv.at(-1)!;
    if (!script.includes('fleet batch')) return spawn(process.execPath, ['-e', `console.log('${base}')`]);
    const kind = /--kind ([\w-]+)/.exec(script)?.[1] ?? 'child-harness';
    const asksHigher = kind === 'subagent' && ++subagents === 1 && mode !== 'normal';
    const worker = `let s='';process.stdin.on('data',c=>{s+=c;if(!s.includes('\\n'))return;const g=JSON.parse(s.split('\\n')[0])[0],driver=process.argv[1],model=g.brain||'maker',provider=g.goal.includes('Union fixture-cell: review.')?'reviewer':'maker';const head=require('crypto').createHash('sha1').update(g.branch).digest('hex');console.log(JSON.stringify({envelopes:[{id:g.id,goal:g.goal,lane:'',workerId:'w',state:${JSON.stringify(asksHigher ? 'failed' : 'done')},summary:${JSON.stringify(asksHigher ? (mode === 'promotion' ? 'L3 required: write access' : 'synthetic worker failure') : 'done')},left:[],pid:process.pid,measurement:{driver,rss_mb:1024,minutes:60,source:'synthetic'},answeredBy:[{provider,model}],selectedBrain:{name:model,model,provider,billing:'subscription'},code:{kind:'CODE',branch:g.branch,base:g.base,head,files:['change.ts'],tests:{head,command:'bun test change.test.ts',exitCode:0,receipt:'1 pass'}}}]}));process.exit(0)})`;
    return spawn(process.execPath, ['-e', worker, kind], { stdio: ['pipe', 'pipe', 'pipe'] });
  };
  const git = (args: readonly string[]) => {
    if (args[0] === 'rev-parse') return head;
    if (args[0] === 'ls-remote') return `${createHash('sha1').update(args.at(-1)!.replace('refs/heads/', '')).digest('hex')}\t${args.at(-1)}`;
    if (args[0] === 'rev-list') return '1';
    if (args[0] === 'diff') return 'change.ts\0';
    if (args[0] === 'merge') head = args.at(-1)!;
    return '';
  };
  const start = captainCodeStart(async () => { throw Error('Unexpected local body'); }, {
    code: () => true, source: () => ({ branch: 'OP/union-sim', base }), localHost: 'captain', git,
    sleep: async () => {}, room: () => ({ slots, skipped: [] }),
    remote: liveBatchRemote('https://example.invalid/repo', 60_000, { exec }, { bodyKinds: await loadBatchBodyKinds() }),
  });
  const store = fileLeaseStore(join(root, 'leases.jsonl'));
  const result = await runUnionImplementation(root, 'fixture-cell', 'Union change', {
    git, start, hosts: () => Object.keys(slots), body: (role, nth, attempt) => unionMemberBody(role, nth, attempt),
    clock: { now: () => now, wait: async ms => { now += ms; await Bun.sleep(2); } },
    decompose: async () => [
      ...[0, 1, 2, 3].map(i => ({ id: `m${i}`, role: 'make', goal: `make-${i}` })),
      { id: 'r', role: 'research', goal: 'research' }, { id: 'v', role: 'verify', goal: 'verify' }, { id: 'w', role: 'review', goal: 'review' },
    ],
    brain: (_role, i, level = 0): ElanBrain => ({ family: loadAssignPolicy()!.spawnBrains[0]!.family, model: `brain-${level}`, route: `route-${i}`, declared: null, grade: null, channel: 'native', skipped: [] }),
    door: { open: captainFleetOpen({ policy: loadAssignPolicy()!, store, now: () => now, silenceMin: writerLeaseSilenceMin() }, 'fixture-cell', slot => slot, 'captain'),
      release(_organ, slot) { const cell = goalCell(slot); releaseLease(store, { version: cell.version, cell: cell.id, seat: 'fixture-cell', nowMs: now }); } },
    pr: async () => 1, autopsy: async () => 'retry',
    accept: async (pr, pin) => ({ pr, head: pin, url: `https://example.invalid/pull/${pr}`, checks: 'unmeasured', landed: false }),
  }, `shipped-${mode}`);
  const ledger = readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { result, ledger, leases: [...foldLeases(store.read()).values()] };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-FLEET-UNION-MEMBER',
  title: 'Captain completes a mixed union with two subagents, retry and promotion',
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, '../elan-organ/elan-organ-cross-host.facts.yaml'), 'utf8'));
    let clock = Date.parse(world.startedAt);
    const base = parseOrganSpec(readFileSync(join(import.meta.dir,
      '../../../../graphs/loop-agents/_organs/land-repair/organ.yaml'), 'utf8')).spec!;
    const units = ['part-a', 'part-b', 'retry', 'isolated', 'interactive'].map(id => ({ id, goal: `Verify ${id}` }));
    const spec = withVerbCalls({ ...base, members: base.members.map(m => m.kind === 'task' ? { ...m, max: units.length } : m) }, shippedVerbCatalog().catalog);
    const store = fileLeaseStore(join(ctx.universeRoot, 'leases.jsonl'));
    const rows: Record<string, unknown>[] = [];
    const launches: { unit: string; kind: BodyKind }[] = [];
    const outputs = new Map<string, string>();
    const kinds: BodyKind[] = ['in-process', 'child-harness', 'hand-tab'];
    const bodies: BodyFact[] = kinds.map((kind, i) => ({ id: `fixture-${kind}`, kind,
      host: world.hosts[i % world.hosts.length], universe: 'test', online: true,
      ramTotalMb: 64000, ramFreeMb: 60000, cpus: 16, load1: 0 }));
    const start = unionMemberStart({
      world: { bodies: () => bodies, account: () => ({ concurrency: null, factor: 1 }), now: () => clock,
        store: (key, value) => { outputs.set(key, value); return key; } },
      admit(req) {
        const unit = req.units[0]!.id;
        const isolated = unit === 'isolated';
        return { universe: 'test', payer: null,
          isolationLevel: isolated ? 'L3' : 'L1',
          shape: unit === 'interactive' ? 'interactive' : 'light',
          bodies: unit === 'interactive' ? ['hand-tab'] : isolated
            ? ['child-harness'] : ['in-process', 'child-harness'] };
      },
      async open(req, body) {
        const unit = req.units[0]!.id;
        launches.push({ unit, kind: body.kind });
        return { elan: `fixture-member-${launches.length}`, done: Promise.resolve({
          verdict: unit === 'retry' && body.kind === 'in-process' ? 'failed' : 'done',
          reason: 'Synthetic member outcome', artifacts: [],
        }) };
      },
      record: row => { rows.push(row); ctx.recorder.event(String(row.kind), row); },
    });
    let state: OrganState | null = null;
    let board = emptyBoard();
    const result = await driveLiveOrgan({ spec, units, maxTicks: 16, tickEveryMs: 1 }, {
      start, now: () => new Date(clock), sleep: async () => { await new Promise(r => setTimeout(r, 0)); }, emit: () => {},
      door: { open: captainFleetOpen({ policy: loadAssignPolicy()!, store, now: () => clock,
        silenceMin: writerLeaseSilenceMin() }, spec.id, slot => slot, world.hosts[0]),
        release(_, slot) { const cell = goalCell(slot); releaseLease(store, { version: cell.version, cell: cell.id, seat: spec.id, nowMs: clock }); } },
      brainOf: need => elanBrain({ agent: need.template! }, loopVoicePolicy(), liveRouteLookup(), loadBrainFamilies()),
      autopsy: async () => 'recover',
      async tick(facts, now, deps) {
        const next = await organTick(spec, state, facts, board, now, deps);
        state = next.state; board = next.board; clock += 60_000; return next;
      },
    });
    assert.equal(result.dissolved, true);
    assert.equal(result.delivered, true);
    assert.ok([...foldLeases(store.read()).values()].every(row => row.endedAt));
    const saved = result.events.filter(e => e.type === 'memory.saved');
    assert.equal(saved.length, 1);
    const placements = saved[0]!.placements as CaptainPlacement[];
    const receipts = rows.filter(r => r.kind === 'union.member.receipt');
    assert.equal(receipts.length, 6);
    assert.equal(outputs.size, 6);
    const outcomes = placements.map(({ units, slot, body }) => {
      const receipt = receipts.find(r => r.slot === slot);
      assert.ok(receipt && typeof receipt.ref === 'string' && outputs.has(receipt.ref));
      const promotion = rows.find(r => r.kind === 'union.member.promotion' && r.taskId === receipt.taskId);
      return [units.join(','), body.split(':')[0], receipt.body, receipt.ok, promotion?.reason];
    });
    assert.deepEqual(outcomes.sort((a, b) => String(a[0]).localeCompare(String(b[0]))), [
      ['interactive', 'hand-tab', 'hand-tab', true, 'isolation-admission'],
      ['isolated', 'child-harness', 'child-harness', true, 'isolation-admission'],
      ['part-a', 'subagent', 'in-process', true, undefined],
      ['part-b', 'subagent', 'in-process', true, undefined],
      ['retry', 'subagent', 'in-process', false, undefined],
      ['retry', 'child-harness', 'child-harness', true, 'member-failed'],
    ]);
    ctx.recorder.event('union.completed', { outcomes });
    const normal = await shippedUnion(join(ctx.universeRoot, 'shipped-normal'), 'normal');
    const failed = await shippedUnion(join(ctx.universeRoot, 'shipped-failure'), 'failure');
    const promoted = await shippedUnion(join(ctx.universeRoot, 'shipped-promotion'), 'promotion');
    const made = normal.result.verbs.filter(row => row.role === 'make').map(row => [row.unit, row.member, row.ok]).sort();
    const retry = failed.result.verbs.filter(row => row.unit === 'm0').map(row => [row.member, row.ok, row.ladderLevel]);
    const cases = [
      { part: 'C1.1', event: 'mixed policy', expect: [['m0', 'subagent', true], ['m1', 'child-harness', true], ['m2', 'mission', true], ['m3', 'subagent', true]], observed: made },
      { part: 'E1.1', event: 'subagent failure', expect: [['subagent', false, 0], ['child-harness', true, 1]], observed: retry },
      { part: 'E1.2', event: 'ordinary failure must not promote', expect: 0, observed: failed.ledger.filter((row: {kind?: string}) => row.kind === 'union.member.promotion').length },
      { part: 'E2.1', event: 'subagent promotion record', expect: [['m0', 'subagent', 'L3', 'child-harness', 'L3 required: write access']], observed: promoted.ledger.filter((row: {kind?: string}) => row.kind === 'union.member.promotion').map((row: {unit?: string; from?: string; level?: string; body?: string; reason?: string}) => [row.unit, row.from, row.level, row.body, row.reason]) },
      { part: 'E2.2', event: 'promoted member runs on its recorded body', expect: [['subagent', false, 0], ['child-harness', true, 1]], observed: promoted.result.verbs.filter(row => row.unit === 'm0').map(row => [row.member, row.ok, row.ladderLevel]) },
      { part: 'U1.1', event: 'real union receipt and released leases', expect: [1, 7, 0], observed: [normal.ledger.filter((row: {kind?: string}) => row.kind === 'union-impl').length, normal.leases.length, normal.leases.filter(row => !row.endedAt).length] },
      { part: 'U1.2', event: 'promotion through real union', expect: [1, 'child-harness', true], observed: [promoted.ledger.filter((row: {kind?: string}) => row.kind === 'union.member.promotion').length, promoted.result.verbs.find(row => row.unit === 'm0' && row.ok)?.member, promoted.result.ok] },
    ];
    const failures = cases.filter(row => !Bun.deepEquals(row.observed, row.expect)).map(row => `${row.part} ${row.event} is wrong: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(row.observed)}`);
    if (failures.length) throw Error(failures.join('\u2028'));
    return { ok: true };
  },
}];
