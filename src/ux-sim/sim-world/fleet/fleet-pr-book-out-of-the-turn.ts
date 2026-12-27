// FLEET-PR-BOOK-OUT-OF-THE-TURN — pr-book asks GitHub/git/servers outside the ledger turn and writes from kept answers.
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import {
  ledgerPath, loadFleetConductorPolicy, readLedger, runConductorNode, UNREAD_PR,
  type ConductorPorts, type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { proposalComment } from '../../../kit/fleet-conductor/foreign-pr.js';
import { pregateLaneDir, writePregateReceipt } from '../../../kit/receipt/index.js';
import { turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { goal, world } from './fleet-place-in-two-minutes.js';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const T0 = '2026-12-22T07:00:00Z';
const base = 'a'.repeat(40);
const head = 'b'.repeat(40);

export async function runPrBookProof(root: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const fail = (why: string, x?: unknown) => ({ ok: false as const, reason: x === undefined ? why : `${why} · ${JSON.stringify(x).slice(0, 400)}` });
  const policy = loadFleetConductorPolicy();

  // A separate process owns fresh liveDeps activity state; only outside services are faked there.
  const liveRoot = join(root, 'live-activity');
  mkdirSync(liveRoot, { recursive: true });
  const live = spawnSync(process.execPath, ['run', join(import.meta.dir, '../../../kit/fleet-conductor/pr-book-live-activity.fixture.ts')], {
    env: { ...process.env, HOME: liveRoot, ELANOUS_STATE_DIR: liveRoot, ELANOUS_STATE_DIR_SOURCE: 'derived', ELANOUS_CONFIG_DIR: liveRoot },
    encoding: 'utf8',
  });
  if (live.status !== 0) return fail('fresh live pr-book process did not adopt and queue verification', live.stderr || live.error?.message);

  // C1: 30 pull requests, each answer takes 8s; during all of it the turn is free and a refill places a goal.
  const c1 = world(root, 'c1', { hosts: ['h1'], goals: [goal('G-REFILL', 'verified')], batches: [] });
  const c1Ports = c1.d('x').ports as { -readonly [K in keyof ConductorPorts]: ConductorPorts[K] };
  let turnHeldWhileAsking = 0;
  const prs30 = Array.from({ length: 30 }, (_, i) => ({
    number: 201 + i, state: 'OPEN', headRefName: `fleet/work-${201 + i}`, title: `[UX] work ${201 + i}`,
    headRefOid: head, baseRefName: policy.ship.base, isDraft: false, isCrossRepository: false, createdAt: T0, changedFiles: 1,
  }));
  c1Ports.proposalSnapshot = () => prs30;
  c1Ports.prView = (async (pr: number) => {
    if (turnHolder(c1)) turnHeldWhileAsking++;
    await sleep(8_000);
    if (turnHolder(c1)) turnHeldWhileAsking++;
    return { state: 'OPEN', head, base: policy.ship.base, branch: `fleet/work-${pr}`, isCrossRepository: false, isDraft: false, changedFiles: 1 };
  }) as unknown as ConductorPorts['prView'];
  c1Ports.deltaReview = () => true;
  c1Ports.prReady = () => true;
  c1Ports.held = () => null;

  const c1Run = runConductorNode('pr-book', c1.d('main'));
  await sleep(500);
  const mid = await c1.refill(1);
  if (mid.outcome !== 'placed') return fail('C1: refill could not place a goal while pr-book asked GitHub', mid);
  const c1Out = await c1Run;
  if (c1Out.outcome === 'error') return fail('C1: pr-book failed', c1Out);
  if (turnHeldWhileAsking > 0) return fail('C1: ledger turn was held while asking GitHub', { turnHeldWhileAsking });
  const c1Event = c1.events('pr-book').at(-1) as { turnMs?: number; questionsMs?: number } | undefined;
  if (!c1Event || (c1Event.turnMs ?? 99_999) >= 10_000 || (c1Event.questionsMs ?? 0) < 8_000) {
    return fail('C1: pr-book timing event missing or turn held too long', c1Event);
  }
  const c1Ledger = readLedger(c1);
  for (const p of prs30.slice(0, policy.foreignPr.registerPerTick)) {
    if (c1Ledger.pregates[p.number]?.state !== 'queued') return fail('C1: PR was not registered', { pr: p.number });
  }

  // C2: registered, adopted, closed, and unread PRs produce the exact expected ledger state.
  const c2 = world(root, 'c2', { hosts: ['h1'], goals: [], batches: [] });
  const c2Root = join(root, 'c2');
  const receipt = { pr: 302, head, host: 'host-a', status: 'LIGHT_PASS_NOT_FULL_GATE' };
  writePregateReceipt(join(pregateLaneDir('PREGATE-GREEN', c2Root), '302-bbbbbbbbbbbb-host-a'), receipt, receipt);
  const c2Seed: Ledger = {
    goals: {
      'G-UNREAD': {
        id: 'G-UNREAD', version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: 'G-UNREAD',
        done: 'd', route: 'goal', why: '', status: 'failed', attempts: 1, at: T0, triedHosts: [],
        summary: `${UNREAD_PR}not found\nCHILD_RESULT G-UNREAD pr=304 head=${head}`,
      },
    },
    batches: {},
    pregates: {},
  };
  writeFileSync(ledgerPath(c2), JSON.stringify(c2Seed));
  const c2Closed: number[] = [];
  const c2Ports = c2.d('x').ports as { -readonly [K in keyof ConductorPorts]: ConductorPorts[K] };
  c2Ports.proposalSnapshot = () => [
    { number: 301, state: 'OPEN', headRefName: 'fleet/work-301', title: '[UX] reg', headRefOid: head, baseRefName: policy.ship.base, isDraft: false, isCrossRepository: false, createdAt: T0, changedFiles: 1 },
    { number: 300, state: 'OPEN', headRefName: 'UX/work-300', title: '[UX] owner', headRefOid: base, baseRefName: policy.ship.base, isDraft: false, isCrossRepository: false, createdAt: T0, updatedAt: '2026-12-22T00:00:00Z' },
    { number: 302, state: 'OPEN', headRefName: `fleet/proposal-300-${base.slice(0, 12)}`, headRefOid: head, baseRefName: 'UX/work-300', isDraft: true, isCrossRepository: false, createdAt: T0 },
    { number: 303, state: 'OPEN', headRefName: `fleet/proposal-299-${base.slice(0, 12)}`, headRefOid: head, baseRefName: 'UX/work-299', isDraft: true, isCrossRepository: false, createdAt: T0 },
  ];
  c2Ports.endedParents = ns => new Map(ns.filter(n => n === 299).map(n => [n, { number: n, state: 'CLOSED', headRefName: 'UX/work-299', isCrossRepository: false }]));
  c2Ports.prView = (pr: number) => pr === 301 ? { state: 'OPEN', head, base: policy.ship.base, branch: 'fleet/work-301', isCrossRepository: false, isDraft: false, changedFiles: 1 } : null;
  c2Ports.held = () => null;
  c2Ports.ownerBusy = () => false;
  c2Ports.sealedGreen = (pr: number, h: string) => pr === 302 && h === head;
  c2Ports.hqLaneText = () => '';
  c2Ports.deltaReview = () => true;
  c2Ports.closeProposal = (pr: number) => { c2Closed.push(pr); return true; };
  c2Ports.proposalGit = (args: string[]) => {
    const [cmd] = args;
    if (cmd === 'ls-remote') return { status: 0, stdout: `${base}\t${args[3]}\n${head}\t${args[4]}`, stderr: '' };
    if (cmd === 'push') return { status: 0, stdout: '', stderr: `   aaaaaaa..bbbbbbb  ${head} -> UX/work-300\n` };
    return { status: 0, stdout: '', stderr: '' };
  };
  await runConductorNode('pr-book', c2.d('main'));
  const c2Ledger = readLedger(c2);
  if (c2Ledger.pregates[301]?.state !== 'queued') return fail('C2: registered PR missing', c2Ledger.pregates[301]);
  if (!c2Ledger.proposalSweep?.rows[302]?.adopted || c2Ledger.pregates[300]?.verifyOnly !== true) return fail('C2: adopted proposal wrong', { row: c2Ledger.proposalSweep?.rows[302], pregate: c2Ledger.pregates[300] });
  if (!c2Ledger.proposalSweep?.rows[303]?.stale || !c2Closed.includes(303)) return fail('C2: closed stale proposal wrong', { row: c2Ledger.proposalSweep?.rows[303], c2Closed });
  if (c2Ledger.goals['G-UNREAD']?.pr !== undefined) return fail('C2: unread PR was claimed', c2Ledger.goals['G-UNREAD']);

  // E1: GitHub does not answer for one PR: it stays unread, the others are written.
  const e1 = world(root, 'e1', { hosts: ['h1'], goals: [], batches: [] });
  const e1Ports = e1.d('x').ports as { -readonly [K in keyof ConductorPorts]: ConductorPorts[K] };
  e1Ports.proposalSnapshot = () => [
    { number: 401, state: 'OPEN', headRefName: 'fleet/work-401', title: '[UX] fail', headRefOid: head, baseRefName: policy.ship.base, isDraft: false, isCrossRepository: false, createdAt: T0, changedFiles: 1 },
    { number: 402, state: 'OPEN', headRefName: 'fleet/work-402', title: '[UX] ok', headRefOid: head, baseRefName: policy.ship.base, isDraft: false, isCrossRepository: false, createdAt: T0, changedFiles: 1 },
  ];
  e1Ports.prView = (pr: number) => {
    if (pr === 401) throw new Error('github timeout');
    return { state: 'OPEN', head, base: policy.ship.base, branch: `fleet/work-${pr}`, isCrossRepository: false, isDraft: false, changedFiles: 1 };
  };
  e1Ports.deltaReview = () => true;
  e1Ports.held = () => null;
  await runConductorNode('pr-book', e1.d('main'));
  const e1Ledger = readLedger(e1);
  if (e1Ledger.pregates[401] !== undefined || e1Ledger.pregates[402]?.state !== 'queued') {
    return fail('E1: unread PR leaked or other PR not written', e1Ledger.pregates);
  }

  // E2: node is killed after a comment and before the note: the next run does not comment again.
  const e2 = world(root, 'e2', { hosts: ['h1'], goals: [], batches: [] });
  const e2Seed: Ledger = {
    goals: {},
    batches: {
      B1: {
        id: 'B1', host: 'h1', goals: ['G1'], at: T0, state: 'harvested', account: null,
        repairHeads: { G1: head },
        proposals: { G1: { pr: 501, branch: 'UX/work-501', head, proposalPr: 502, proposal: `fleet/proposal-501-${base.slice(0, 12)}`, owner: 'UX', commented: false } },
      },
    },
    pregates: {},
  };
  writeFileSync(ledgerPath(e2), JSON.stringify(e2Seed));
  const posted: string[] = [];
  let commentCalls = 0;
  const e2Ports = e2.d('x').ports as { -readonly [K in keyof ConductorPorts]: ConductorPorts[K] };
  e2Ports.proposalSnapshot = () => [];
  e2Ports.prComments = (pr: number) => pr === 501 ? [...posted] : [];
  e2Ports.prComment = (pr: number, body: string) => {
    if (pr === 501) { commentCalls++; posted.push(body); }
    return false; // simulates kill/failure before the follow-up turn writes `commented: true`
  };
  await runConductorNode('pr-book', e2.d('main'));
  if (commentCalls !== 1 || posted.length !== 1) return fail('E2: first run did not post comment', { commentCalls, posted });
  e2Ports.prComment = () => { commentCalls++; return true; };
  await runConductorNode('pr-book', e2.d('main'));
  const expectedBody = proposalComment(policy.foreignPr, { pr: 501, proposalPr: 502, proposal: `fleet/proposal-501-${base.slice(0, 12)}`, owner: 'UX', head });
  if (commentCalls !== 1 || posted[0] !== expectedBody || readLedger(e2).batches.B1?.proposals?.G1?.commented !== true) {
    return fail('E2: second run commented again or did not record commented=true', { commentCalls, prop: readLedger(e2).batches.B1?.proposals?.G1 });
  }

  // E3: a refill changes a row between the questions and the turn: the change stays.
  const e3 = world(root, 'e3', { hosts: ['h1'], goals: [goal('G-E3', 'verified')], batches: [] });
  const e3Ports = e3.d('x').ports as { -readonly [K in keyof ConductorPorts]: ConductorPorts[K] };
  e3Ports.proposalSnapshot = (async () => { await sleep(300); return []; }) as unknown as ConductorPorts['proposalSnapshot'];
  const e3Run = runConductorNode('pr-book', e3.d('main'));
  await sleep(100);
  const e3Mid = await e3.refill(1);
  await e3Run;
  if (e3Mid.outcome !== 'placed' || readLedger(e3).goals['G-E3']?.status !== 'placed') {
    return fail('E3: refill change between questions and turn was lost', { e3Mid, goal: readLedger(e3).goals['G-E3'] });
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-PR-BOOK-OUT-OF-THE-TURN',
  title: 'pr-book asks GitHub outside the ledger turn so a refill places a goal without waiting',
  async run(ctx) {
    ctx.recorder.step('fleet-pr-book-out-of-the-turn');
    const res = await runPrBookProof(ctx.universeRoot);
    ctx.recorder.event('fleet.pr-book', res);
    return res.ok ? { ok: true } : simWorldFailure(res.reason);
  },
}];
