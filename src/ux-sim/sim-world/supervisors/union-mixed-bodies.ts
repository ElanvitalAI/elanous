// UNION-MIXED-BODIES: one union, several kinds of body. The union, the captain, the fleet's remote door and the policies are real; the ssh
// child, git and the brains are synthetic. The synthetic worker reports the body its launch line names, so a lost --kind shows as a wrong body.
import assert from 'node:assert/strict';
import { spyOn } from 'bun:test';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { runUnionImplementation, unionImplPolicy, unionMemberBody } from '../../../kit/elan-organ/union-impl.js';
import * as heteroContract from '../../../kit/hetero-body/contract.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { contractFromGoal } from '../../../kit/goal-contract/index.js';
import { principlesDoor } from '../../../kit/principles-lint/live.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import type { SimWorldScenario } from '../types.js';

const modes = ['MIXED', 'SUBAGENT-DIES', 'WRONG-BODY', 'REVIEW-ROUTE-HOST', 'CHECK-HOST-KEPT', 'QUOTA-STOPS', 'UNREGISTERED-BODY', 'REGISTERED-NOT-ON'] as const;
const base = 'a'.repeat(40);
const headOf = (branch: string) => createHash('sha1').update(branch).digest('hex');
const worker = `let s='';process.stdin.on('data',c=>{s+=c;if(!s.includes('\\n'))return;setTimeout(()=>{const g=JSON.parse(s.split('\\n')[0])[0],[driver,provider,,mode]=process.argv.slice(1),quota=mode==='QUOTA-STOPS',model=g.brain||provider;
const head=require('crypto').createHash('sha1').update(g.branch).digest('hex');
console.log(JSON.stringify({envelopes:[{id:g.id,goal:g.goal,lane:'',workerId:'w',state:quota?'failed':'done',summary:quota?'usage limit reached':'done',reply:'report',left:mode==='WRONG-BODY'?['kept']:[],pid:process.pid,
measurement:{driver,rss_mb:1024,minutes:60,source:'synthetic'},answeredBy: [{ provider: provider, model }], selectedBrain:{name:model,model,provider,billing:'subscription'},
code:{kind:'CODE',branch:g.branch,base:g.base,head,files:['change.ts'],tests:{head,command:'bun test change.test.ts',exitCode:0,receipt:'1 pass'}}}]}));process.exit(0)},+process.argv[3])})`;

/** What the worker's batch door asks of a goal before it starts a body. */
const lint = (goal: { id: string; goal: string; contract?: unknown; files?: string[] }): string[] => {
  const contract = contractFromGoal(goal);
  try { principlesDoor('launch', { subject: 'goal', id: goal.id, evidenceTags: [], contract, goalText: goal.goal, targetPaths: goal.files }); return 'error' in contract ? [contract.error] : []; }
  catch (error) { return [String(error)]; }
};

export const simWorldScenarios: readonly SimWorldScenario[] = modes.map(mode => ({
  id: `GOAL-UNION-MIXED-BODIES-${mode}`, title: `One union, several kinds of body: ${mode}`,
  async run(ctx) {
    let head = base, prs = 0, reviewHost: string | undefined;
    const launched: { unit: string; role: string; kind: string; host: string }[] = [], running = new Map<string, number>(), over: string[] = [];
    const minutes: number[] = [], refusals: string[] = [], slots: Record<string, number> = mode === 'CHECK-HOST-KEPT' ? { alpha: 2, beta: 1, gamma: 1 } : { alpha: 3, beta: 3, gamma: 2 };
    const room = () => slots;
    // Once makers sit on two hosts, the third is full whenever the union looks and free again when it places a member.
    const makersOn = () => new Set(launched.filter(l => l.role === 'make').map(l => l.host));
    const hosts = () => Object.keys(slots).filter(h => mode !== 'CHECK-HOST-KEPT' || makersOn().size < 2 || makersOn().has(h));
    const exec = (argv: readonly string[]): ChildProcessWithoutNullStreams => {
      const script = argv.at(-1)!, host = argv.at(-2)!;
      if (!script.includes('fleet batch')) return spawn(process.execPath, ['-e', `console.log('${base}')`]);
      const kind = /--kind ([\w-]+)/.exec(script)?.[1] ?? 'child-harness', n = (running.get(host) ?? 0) + 1;
      running.set(host, n); if (n > slots[host]!) over.push(host);
      const row = { unit: '', role: '', kind, host }; launched.push(row);
      const dies = mode === 'SUBAGENT-DIES' && kind === 'subagent' && launched.filter(l => l.kind === 'subagent').length === 1;
      const child = spawn(process.execPath, dies ? ['-e', "process.stdin.once('data',()=>process.exit(255))"]
        : ['-e', worker, mode === 'WRONG-BODY' ? 'child-harness' : kind, 'maker',
          // Members of the busy world are still working when the last one looks for a host.
          mode === 'CHECK-HOST-KEPT' ? '1000' : '0', mode], { stdio: ['pipe', 'pipe', 'pipe'] });
      const write = child.stdin.write.bind(child.stdin);
      child.stdin.write = ((data: string) => { if (data.startsWith('[')) { const goal = JSON.parse(data)[0]; minutes.push(goal.timeoutMin); refusals.push(...lint(goal)); [, row.unit, row.role] = /"goal":"([\w-]+)\\nUnion fixture-cell: (\w+)/.exec(data)!; } return write(data); }) as typeof child.stdin.write;
      child.on('exit', () => running.set(host, running.get(host)! - 1));
      return child;
    };
    const git = (args: readonly string[]) => {
      if (args[0] === 'rev-parse') return head;
      if (args[0] === 'ls-remote') return `${headOf(args.at(-1)!.replace('refs/heads/', ''))}\t${args.at(-1)}`;
      if (args[0] === 'rev-list') return '1';
      if (args[0] === 'diff') return 'change.ts\0';
      if (args[0] === 'merge') head = args.at(-1)!;
      return '';
    };
    const start = captainCodeStart(async () => { throw Error('Unexpected local body'); }, {
      code: () => true, source: () => ({ branch: 'OP/union-sim', base }), localHost: 'captain', git, sleep: async () => {},
      room: () => ({ slots: room(), skipped: [] }), remote: liveBatchRemote('https://example.invalid/repo', 60_000, { exec }, {}),
    });
    const leases = new Set<string>(), root = join(ctx.universeRoot, mode); let now = 0;
    const realContract = heteroContract.loadHeteroBodyContract();
    const registeredMember = realContract.members.find(m => m.state === 'registered');
    const registeredBody = registeredMember?.body ?? 'ta';
    const contractSpy = mode === 'REGISTERED-NOT-ON' && !registeredMember
      ? spyOn(heteroContract, 'loadHeteroBodyContract').mockReturnValue({
          ...realContract,
          codeSlice: realContract.codeSlice.filter(b => b !== registeredBody),
          members: realContract.members.map(m => m.body === registeredBody
            ? { ...m, state: 'registered', why: 'its slice hand-back is not proven', proof: 'UNION-MEMBER-TA-POD' }
            : m),
        })
      : null;
    let result: Awaited<ReturnType<typeof runUnionImplementation>>;
    try {
      result = await runUnionImplementation(root, 'fixture-cell', 'Union change', {
        git, start, hosts, body: (role, nth, attempt) => unionMemberBody(role, nth, attempt, mode === 'UNREGISTERED-BODY' ? 'elanous' : mode === 'REGISTERED-NOT-ON' ? registeredBody : undefined),
        clock: { now: () => now, wait: async ms => { now += ms; await Bun.sleep(mode === 'CHECK-HOST-KEPT' ? 20 : 2); } },
        decompose: async () => [...[0, 1, 2, 3].map(i => ({ id: `m${i}`, role: 'make', goal: `make-${i}` })), { id: 'r', role: 'research', goal: 'research' },
          { id: 'v', role: 'verify', goal: 'verify' }, { id: 'w', role: 'review', goal: 'review' }],
        brain: (role, i, level = 0, _makers, avoid = []) => {
          // The route answers on the smallest host only, which the placement by free room would not pick.
          if (role === 'review' && mode === 'REVIEW-ROUTE-HOST') reviewHost = Object.keys(slots).reverse().find(h => !avoid.includes(h));
          return { family: 'fixture', model: `brain-${level}`, route: `route-${i}`, ...(role === 'review' && reviewHost ? { host: reviewHost } : {}) } as unknown as ElanBrain;
        },
        door: { async open(need, _brain, launch) { leases.add(need.lease); const handle = await launch(); return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle }; },
          release(_organ, lease) { leases.delete(lease); } },
        pr: async () => ++prs, autopsy: async () => 'retry',
        accept: async (pr, pin) => ({ pr, head: pin, url: `https://example.invalid/pull/${pr}`, checks: 'unmeasured', landed: false }),
      }, `mixed-${mode}`);
    } finally {
      contractSpy?.mockRestore();
    }
    const receipt = JSON.parse(readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim().split('\n').at(-1)!);
    ctx.recorder.event('union.mixed', { mode, launched, memberBodies: receipt.memberBodies, foldersLeft: receipt.foldersLeft, failure: result.failure });
    assert.equal(leases.size, 0); assert.deepEqual(over, [], 'no host runs more members than it has slots');
    assert.deepEqual(refusals, [], 'the worker would refuse this member at launch');
    assert.ok(minutes.length === launched.length && minutes.every(m => m === unionImplPolicy().member_minutes), 'each host is told how long its member may work');
    const good = receipt.verbs.filter((v: { ok: boolean }) => v.ok), bad = receipt.verbs.filter((v: { ok: boolean }) => !v.ok);
    if (mode === 'UNREGISTERED-BODY') {
      assert.equal(launched.length, 0); assert.match(result.failure ?? '', /body elanous hands back no CODE slice/);
      return { ok: true };
    }
    if (mode === 'REGISTERED-NOT-ON') {
      // Known and refused by its own reason. Nothing else is started in its place.
      assert.equal(launched.length, 0); assert.match(result.failure ?? '', new RegExp(`body ${registeredBody} is registered and not launched yet:`));
      return { ok: true };
    }
    if (mode === 'QUOTA-STOPS') {
      assert.ok(launched.length > 0 && bad.length === launched.length, JSON.stringify(bad));
      for (const v of bad) assert.ok(v.host && v.brain && v.member && v.startedAt && v.endedAt && v.why.includes('usage limit reached'), JSON.stringify(v));
      assert.equal(receipt.next, 'needs-human'); assert.match(result.failure ?? '', /quota cannot resume/);
      return { ok: true };
    }
    if (mode === 'WRONG-BODY') {
      // Folders of a refused member count too.
      assert.equal(receipt.foldersLeft, launched.length);
      assert.equal(receipt.memberBodies.subagent, undefined); assert.ok(bad.some((v: { why: string }) => v.why.includes('Asked for a subagent body')), JSON.stringify(bad));
      return { ok: true };
    }
    if (mode === 'REVIEW-ROUTE-HOST') {
      assert.deepEqual(launched.filter(l => l.role === 'review').map(l => l.host), [reviewHost]);
      return { ok: true };
    }
    if (mode === 'CHECK-HOST-KEPT') {
      const makers = makersOn();
      assert.ok(makers.size < 3, 'one host stays free for the check'); assert.ok(launched.some(l => l.role === 'verify' && !makers.has(l.host)), JSON.stringify(result.failure));
      return { ok: true };
    }
    // The review of this world comes from the makers' provider, so the union keeps its work as an ordinary PR.
    assert.equal(prs, 1); assert.equal(receipt.foldersLeft, 0);
    const makes = good.filter((v: { role: string }) => v.role === 'make');
    assert.equal(makes.length, 4);
    const want = [0, 1, 2, 3].map(i => unionMemberBody('make', i));
    if (mode === 'MIXED') {
      assert.deepEqual(makes.map((v: { unit: string; member: string }) => `${v.unit} ${v.member}`).sort(), want.map((b, i) => `m${i} ${b}`));
      assert.ok(new Set(want).size > 1); assert.ok(receipt.memberBodies.subagent >= 2); assert.ok(receipt.memberBodies['child-harness'] >= 1);
      for (const v of good) assert.equal(launched.find(l => l.unit === (v.role === 'make' ? v.unit.replace('m', 'make-') : v.role))!.kind, v.member);
    } else {
      const dead = bad.find((v: { member: string }) => v.member === 'subagent');
      assert.ok(dead?.host && dead.brain && dead.startedAt && dead.endedAt && dead.why, JSON.stringify(bad));
      const next = makes.find((v: { unit: string }) => v.unit === dead.unit);
      assert.notEqual(next.member, dead.member); assert.notEqual(next.host, dead.host); assert.equal(launched.filter(l => l.role === 'make').length, 5);
    }
    return { ok: true };
  },
}));
