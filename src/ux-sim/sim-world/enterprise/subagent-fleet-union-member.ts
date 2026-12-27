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

// Only the remote server, its brain, and the clock are synthetic; the captain and receipt writer are real.
const shippedBase = 'a'.repeat(40);
const shippedWorker = `let s='';process.stdin.on('data',c=>{s+=c;if(!s.includes('\\n'))return;const g=JSON.parse(s.split('\\n')[0])[0],driver=process.argv[1],model=g.brain||'maker',provider=g.goal.includes('Union fixture-cell: review.')?'reviewer':'maker';const head=require('crypto').createHash('sha1').update(g.branch).digest('hex');console.log(JSON.stringify({envelopes:[{id:g.id,goal:g.goal,lane:'',workerId:'w',state:'done',summary:'done',left:[],pid:process.pid,measurement:{driver,rss_mb:1024,minutes:60,source:'synthetic'},answeredBy:[{provider,model}],selectedBrain:{name:model,model,provider,billing:'subscription'},code:{kind:'CODE',branch:g.branch,base:g.base,head,files:['change.ts'],tests:{head,command:'bun test change.test.ts',exitCode:0,receipt:'1 pass'}}}]}));process.exit(0)})`;
async function shippedUnionRequested(root: string, mode: 'hand' | 'child' | 'failure' | 'hand-failure' | 'promotion') {
  let head = shippedBase, now = 0;
  const slots = { alpha: 3, beta: 3, gamma: 2 };
  const launched: {kind: string; unit: string}[] = [];
  const exec = (argv: readonly string[]): ChildProcessWithoutNullStreams => {
    const script = argv.at(-1)!;
    if (!script.includes('fleet batch')) return spawn(process.execPath, ['-e', `console.log('${shippedBase}')`]);
    const kind = /--kind ([\w-]+)/.exec(script)?.[1] ?? 'child-harness';
    const row = {kind, unit: ''}; launched.push(row);
    const dies = (mode === 'failure' && kind === 'subagent' && launched.filter(x => x.kind === 'subagent').length === 1) || (mode === 'hand-failure' && kind === 'hand');
    const asksHigher = mode === 'promotion' && kind === 'subagent' && launched.filter(x => x.kind === 'subagent').length === 1;
    const worker = asksHigher ? shippedWorker.replace("state:'done',summary:'done'", "state:'failed',summary:'L3 required: service start'") : shippedWorker;
    const child = spawn(process.execPath, dies ? ['-e', "process.stdin.once('data',()=>process.exit(255))"] : ['-e', worker, kind], {stdio:['pipe','pipe','pipe']});
    const write = child.stdin.write.bind(child.stdin);
    child.stdin.write = ((data: string) => { if (data.startsWith('[')) row.unit = String(JSON.parse(data)[0].goal).split('\n')[0]; return write(data); }) as typeof child.stdin.write;
    return child;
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
    code: () => true, source: () => ({branch:'OP/union-sim',base:shippedBase}), localHost:'captain', git,
    sleep: async () => {}, room: () => ({slots,skipped:[]}),
    remote: liveBatchRemote('https://example.invalid/repo',60_000,{exec},{bodyKinds:await loadBatchBodyKinds()}),
  });
  const result = await runUnionImplementation(root, 'fixture-cell', 'Union change', {
    git, start, hosts: () => Object.keys(slots), body: (role,nth,attempt) => unionMemberBody(role,nth,attempt),
    clock: {now: () => now, wait: async ms => {now += ms; await Bun.sleep(2);}},
    decompose: async () => [
      ...['subagent', mode === 'hand' || mode === 'hand-failure' ? 'hand' : 'child-harness', 'mission', 'subagent'].map((body,i) => ({id:`m${i}`,role:'make',goal:`make-${i}`,body})),
      {id:'r',role:'research',goal:'research'}, {id:'v',role:'verify',goal:'verify'}, {id:'w',role:'review',goal:'review'},
    ],
    brain: (_role,i,level=0) => ({family:'fixture',model:`brain-${level}`,route:`route-${i}`}) as unknown as ElanBrain,
    door: {async open(_need,_brain,launch) {const handle=await launch(); return 'refused' in handle ? handle : {body:handle.elan,host:handle.host,handle};}, release() {}},
    pr: async () => 1, autopsy: async () => 'retry',
    accept: async (pr,pin) => ({pr,head:pin,url:`https://example.invalid/pull/${pr}`,checks:'unmeasured',landed:true,mergeSha:pin}),
  }, `shipped-${mode}`);
  const ledger = readFileSync(join(root,'union-receipts.jsonl'),'utf8').trim().split('\n').map(line => JSON.parse(line));
  const receipt = ledger.at(-1)!;
  assert.equal(result.acceptance?.landed, true);
  assert.equal(result.acceptance?.mergeSha, result.acceptance?.head);
  return {result,receipt,launched,ledger};
}

// Only the remote worker, clock and git service are synthetic. Admission uses the real lease door.
async function shippedUnion(root: string, mode: 'normal' | 'failure' | 'promotion' | 'unlanded') {
  const base = 'a'.repeat(40), slots = { alpha: 3, beta: 3, gamma: 2 };
  let head = base, now = Date.now(), subagents = 0;
  const exec = (argv: readonly string[]): ChildProcessWithoutNullStreams => {
    const script = argv.at(-1)!;
    if (!script.includes('fleet batch')) return spawn(process.execPath, ['-e', `console.log('${base}')`]);
    const kind = /--kind ([\w-]+)/.exec(script)?.[1] ?? 'child-harness';
    const asksHigher = kind === 'subagent' && ++subagents === 1 && (mode === 'failure' || mode === 'promotion');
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
    accept: async (pr, pin) => mode === 'unlanded'
      ? ({ pr, head: pin, url: `https://example.invalid/pull/${pr}`, checks: 'unmeasured', landed: false })
      : ({ pr, head: pin, url: `https://example.invalid/pull/${pr}`, checks: 'unmeasured', landed: true, mergeSha: pin }),
  }, `shipped-${mode}`);
  const ledger = readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  if (mode !== 'unlanded') {
    assert.equal(result.acceptance?.landed, true);
    assert.equal(result.acceptance?.mergeSha, result.acceptance?.head);
  }
  return { result, ledger, leases: [...foldLeases(store.read()).values()] };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-FLEET-UNION-MEMBER',
  title: 'Captain completes a mixed union with two subagents, retry and promotion',
  async run(ctx) {
    const hand = await shippedUnionRequested(join(ctx.universeRoot, 'pr-shipped-hand'), 'hand');
    const child = await shippedUnionRequested(join(ctx.universeRoot, 'pr-shipped-child'), 'child');
    const prFailed = await shippedUnionRequested(join(ctx.universeRoot, 'pr-shipped-failure'), 'failure');
    const fallback = await shippedUnionRequested(join(ctx.universeRoot, 'pr-shipped-hand-failure'), 'hand-failure');
    const promotion = await shippedUnionRequested(join(ctx.universeRoot, 'pr-shipped-promotion'), 'promotion');
    const promotionRows = promotion.ledger.filter((row: {kind?: string}) => row.kind === 'union.member.promotion');
    const promotionAttempts = promotion.receipt.verbs.filter((row: {unit: string}) => row.unit === 'm0').map((row: {member: string; ok: boolean; why?: string}) => [row.member, row.ok, row.why ?? null]);
    ctx.recorder.event('union.shipped-promotion-observed', { requested: 'L3 required: service start', promotionRows, attempts: promotionAttempts });
    if (!Bun.deepEquals(promotionAttempts.map((row: unknown[]) => row.slice(0, 2)), [['subagent', false], ['child-harness', true]])) {
      throw new Error(`E2.1 promotion outcomes are wrong: ${JSON.stringify(promotionAttempts)}`);
    }
    const successful = (run: typeof hand) => run.receipt.verbs.filter((r: {role: string; ok: boolean}) => r.role === 'make' && r.ok)
      .map((r: {unit: string; member: string}) => [r.unit, r.member]).sort();
    const handRows = successful(hand), childRows = successful(child);
    const retryRows = prFailed.receipt.verbs.filter((r: {unit: string}) => r.unit === 'm0')
      .map((r: {member: string; ok: boolean; ladderLevel: number}) => [r.member,r.ok,r.ladderLevel]);
    const casesShipped = [
      {part:'C1.1', event:'hand', expect:[['m0','subagent'],['m1','hand'],['m3','subagent']]},
      {part:'C1.2', event:'child', expect:[['m0','subagent'],['m1','child-harness'],['m3','subagent']]},
      {part:'C1.3', event:'child', expect:[['m0','subagent'],['m3','subagent']]},
      {part:'E1.1', event:'retry', expect:[['subagent',false,0],['child-harness',true,1]]},
      {part:'U1.1', event:'hand', expect:[['m0','subagent'],['m1','hand'],['m3','subagent']]},
      {part:'U1.2', event:'child', expect:[['m0','subagent'],['m1','child-harness'],['m3','subagent']]},
      {part:'U1.3', event:'child', expect:[['m0','subagent'],['m3','subagent']]},
    ];
    {
    const failures: string[] = [];
    const promotionObserved = { rows: promotionRows.length, attempts: promotionAttempts.map((row: unknown[]) => row[0]) };
    const promotionExpected = { rows: 1, attempts: ['subagent', 'child-harness'] };
    if (!Bun.deepEquals(promotionObserved, promotionExpected)) failures.push(`E2.1 promotion request is missing or retried: expected ${JSON.stringify(promotionExpected)}, observed ${JSON.stringify(promotionObserved)}`);
    for (const {part,event,expect} of casesShipped) {
      const run = event === 'hand' ? hand : child;
      const rows = event === 'retry' ? retryRows : (event === 'hand' ? handRows : childRows).filter((r: string[]) => expect.some(e => e[0] === r[0]));
      if (!Bun.deepEquals(rows,expect)) failures.push(`${part} shipped member receipts are wrong: expected ${JSON.stringify(expect)}, observed ${JSON.stringify(rows)}`);
      if (event !== 'retry') {
        const actual = run.launched.filter(l => expect.some(e => l.unit === `make-${String(e[0]).slice(1)}`))
          .map(l => [`m${l.unit.slice('make-'.length)}`,l.kind]).sort();
        if (!Bun.deepEquals(actual,expect)) failures.push(`${part} dispatched bodies are wrong: expected ${JSON.stringify(expect)}, observed ${JSON.stringify(actual)}`);
      }
    }
    if (failures.length) throw Error(`${[...new Set(failures.map(f => f.split(' ')[0]))].join(', ')}: ${failures[0]}\n${failures.join('\n')}`);
    }
    const prFailures: string[] = [];
    for (const {part,event,expect} of casesShipped) {
      const run = event === 'hand' ? hand : child;
      const rows = event === 'retry' ? retryRows : (event === 'hand' ? handRows : childRows).filter((r: string[]) => expect.some(e => e[0] === r[0]));
      if (!Bun.deepEquals(rows,expect)) prFailures.push(`${part} shipped member receipts are wrong: expected ${JSON.stringify(expect)}, observed ${JSON.stringify(rows)}`);
      if (event !== 'retry') {
        const actual = run.launched.filter(l => expect.some(e => l.unit === `make-${String(e[0]).slice(1)}`))
          .map(l => [`m${l.unit.slice('make-'.length)}`,l.kind]).sort();
        if (!Bun.deepEquals(actual,expect)) prFailures.push(`${part} dispatched bodies are wrong: expected ${JSON.stringify(expect)}, observed ${JSON.stringify(actual)}`);
      }
    }
    if (prFailures.length) throw Error(`${[...new Set(prFailures.map(f => f.split(' ')[0]))].join(', ')}: ${prFailures[0]}\n${prFailures.join('\n')}`);
    const handFallback = fallback.receipt.verbs.filter((r: {unit: string}) => r.unit === 'm1')
      .map((r: {member: string; ok: boolean; why?: string}) => [r.member,r.ok,r.why]);
    assert.deepEqual(handFallback, [['hand',false,'Error: pod-vanished'],['mission',true,'Error: pod-vanished']]);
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
    // Keep each sealed claim independently named, even where it shares the same run.
    // The existing complete-run assertions below remain the regression baseline.
    const cases = [
      { part: 'C1.1', event: ['interactive', 'part-a'], expect: [['interactive', 'hand-tab', 'hand-tab', true, 'isolation-admission'], ['part-a', 'subagent', 'in-process', true, undefined]] },
      { part: 'C1.2', event: ['isolated', 'part-a'], expect: [['isolated', 'child-harness', 'child-harness', true, 'isolation-admission'], ['part-a', 'subagent', 'in-process', true, undefined]] },
      { part: 'C1.3', event: ['part-a', 'part-b'], expect: [['part-a', 'subagent', 'in-process', true, undefined], ['part-b', 'subagent', 'in-process', true, undefined]] },
      { part: 'E1.1', event: ['retry'], expect: [['retry', 'subagent', 'in-process', false, undefined], ['retry', 'child-harness', 'child-harness', true, 'member-failed']] },
      { part: 'E2.1', event: ['isolated'], expect: [['isolated', 'child-harness', 'child-harness', true, 'isolation-admission', 1]] },
      { part: 'U1.1', event: ['interactive', 'part-a'], expect: [['interactive', 'hand-tab', 'hand-tab', true, 'isolation-admission'], ['part-a', 'subagent', 'in-process', true, undefined]] },
      { part: 'U1.2', event: ['isolated', 'part-a'], expect: [['isolated', 'child-harness', 'child-harness', true, 'isolation-admission'], ['part-a', 'subagent', 'in-process', true, undefined]] },
      { part: 'U1.3', event: ['part-a', 'part-b'], expect: [['part-a', 'subagent', 'in-process', true, undefined], ['part-b', 'subagent', 'in-process', true, undefined]] },
    ];
    for (const { part, event, expect } of cases) {
      const observed = outcomes.filter(row => event.includes(String(row[0])))
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
        .map(row => {
          if (part !== 'E2.1') return row.slice(0, 4);
          const placement = placements.find(p => p.units.join(',') === row[0]);
          const receipt = receipts.find(r => r.slot === placement?.slot);
          return [...row, rows.filter(r => r.kind === 'union.member.promotion' && r.taskId === receipt?.taskId).length];
        });
      const wanted = part === 'E2.1' ? expect : expect.map(row => row.slice(0, 4));
      if (!Bun.deepEquals(observed, wanted)) {
        throw new Error(`${part} member outcomes are wrong: expected ${JSON.stringify(wanted)}, observed ${JSON.stringify(observed)}`);
      }
    }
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
    const unlanded = await shippedUnion(join(ctx.universeRoot, 'shipped-unlanded'), 'unlanded');
    assert.deepEqual([unlanded.result.ok, unlanded.result.status, unlanded.result.failure, unlanded.result.acceptance?.landed],
      [false, 'FAIL', 'Error: Union PR opened without landing', false]);
    const made = normal.result.verbs.filter(row => row.role === 'make').map(row => [row.unit, row.member, row.ok]).sort();
    const retry = failed.result.verbs.filter(row => row.unit === 'm0').map(row => [row.member, row.ok, row.ladderLevel]);
    const shippedCases = [
      { part: 'C1.1', event: 'mixed policy', expect: [['m0', 'subagent', true], ['m1', 'child-harness', true], ['m2', 'mission', true], ['m3', 'subagent', true]], observed: made },
      { part: 'E1.1', event: 'subagent failure', expect: [['subagent', false, 0], ['child-harness', true, 1]], observed: retry },
      { part: 'E1.2', event: 'ordinary failure must not promote', expect: 0, observed: failed.ledger.filter((row: {kind?: string}) => row.kind === 'union.member.promotion').length },
      { part: 'E2.1', event: 'subagent promotion record', expect: [['m0', 'subagent', 'L3', 'child-harness', 'L3 required: write access']], observed: promoted.ledger.filter((row: {kind?: string}) => row.kind === 'union.member.promotion').map((row: {unit?: string; from?: string; level?: string; body?: string; reason?: string}) => [row.unit, row.from, row.level, row.body, row.reason]) },
      { part: 'E2.2', event: 'promoted member runs on its recorded body', expect: [['subagent', false, 0], ['child-harness', true, 1]], observed: promoted.result.verbs.filter(row => row.unit === 'm0').map(row => [row.member, row.ok, row.ladderLevel]) },
      { part: 'U1.1', event: 'real union receipt and released leases', expect: [1, 7, 0], observed: [normal.ledger.filter((row: {kind?: string}) => row.kind === 'union-impl').length, normal.leases.length, normal.leases.filter(row => !row.endedAt).length] },
      { part: 'U1.2', event: 'promotion through real union', expect: [1, 'child-harness', true], observed: [promoted.ledger.filter((row: {kind?: string}) => row.kind === 'union.member.promotion').length, promoted.result.verbs.find(row => row.unit === 'm0' && row.ok)?.member, promoted.result.ok] },
    ];
    const failures = shippedCases.filter(row => !Bun.deepEquals(row.observed, row.expect)).map(row => `${row.part} ${row.event} is wrong: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(row.observed)}`);
    if (failures.length) throw Error(failures.join('\u2028'));
    return { ok: true };
  },
}];
