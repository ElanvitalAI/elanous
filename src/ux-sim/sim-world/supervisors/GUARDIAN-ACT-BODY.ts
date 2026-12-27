// GUARDIAN-ACT-BODY — 수호자 행동 몸 장면 (SCENE-AUTHOR-54CEFB6AEC90374624D0878A · 0.4.23 P0 · landed by #47535 · 대표 12-17 20:4x
// «수호자 왜 응답 안 하죠? 근본 결함 아닌가»). No shadow mode: the shipped doors (agent.yaml `doors:` · doors/guardian-levers.yaml) ⊕ the
// shipped coordinator-authority.yaml organs.guardian ⊕ the shipped guardian-levers.yaml ranges, driven with SYNTHETIC mail at the real
// entry point (liveOwnInboxPass → agentDoors/matchDoor/unmappedRef) on a temp universe. Fakes: the lever ports (rail ledger, pool probes and config, reviewer state) · the clock ·
// the voice (counted). Literal expectations (OPS-RULES 11).
//   REPLAY   the 12-17 orders carried no ref → no door, the voice owns them (act 0 · no acts row) — the same order with a `lever:` ref maps
//            to the guardian's lever intent (structured field, never the prose)
//   MAPPED   each request → real guardian lever CLI → snapshot before effect → one act row and one receipt in this pass
//   UNKNOWN  `lever:k3s-crashloop-heal` at the real inbox entry: an ORDER (intent request) is rejected «no-act-door» at the order door (#48459 ·
//            receipt · voice 0 · act 0) · both the order and plain mail → ONE reply «No action door» naming the levers there are · voice 0 ·
//            the reply refs carry `door:guardian-levers:unmapped`
//   LEVER    the shipped authority door runs a real pull on the temp universe: undo snapshot BEFORE the act · one act row · the 3rd pull in
//            the hour capped (2/h) · after a refusal the same lever is not retried the same hour
//   E1       `disableDoors` (the acts switch of the real entry) → the rejection lacks its explanation → this scene FAILS
import { Command } from 'commander';
import { registerGuardianCommands } from '../../../cli/guardian-cli.js';
import type { DoorPorts } from '../../../kit/mail-act-door/index.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { agentDoors, matchDoor, unmappedRef } from '../../../kit/mail-act-door/index.js';
import { actsPath, loadActDoors, type ActRow } from '../../../kit/elan-organ/act-doors.js';
import { GUARDIAN_LEVERS, liveReviewMixPorts, loadGuardianLeverPolicy, parseBackpressure, podPoolPlan, pullGuardianLever, railDowngradeLever, readAppliedRecord, reviewBinLever, undoGuardianPull, type GuardianLeverId, type ReviewBinApplied, type ReviewMixPorts } from '../../../kit/elan-organ/guardian-levers.js';
import { podPoolGateLever } from '../../../kit/elan-organ/guardian-pod-pool-gate.js';
import type { ReviewSwapState } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { emptyReviewLoopState, reviewLoopStatePath, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MIN_MS = 60_000; // not-policy: unit conversion
const T0 = new Date('2026-12-17T11:45:00.000Z'); // 20:45 KST
const at = (min: number) => new Date(T0.getTime() + min * MIN_MS);
const fail = (name: string, expected: unknown, observed: unknown): SimWorldScenarioOutcome => {
  const line = `${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`;
  return { ok: false, reason: line, diff: line };
};

export interface GuardianActBodyOpts {
  /** E1 mutation: switch the act doors off at the real entry (the shipped `acts:false`) — the scene must then fail. */
  readonly disableDoors?: boolean;
}

/** One synthetic mail to GUARDIAN through the real inbox entry · returns the replies GUARDIAN wrote ⊕ the voice calls. */
async function mailToGuardian(universeRoot: string, name: string, refs: string[], opts: GuardianActBodyOpts, order = true, doorPorts?: DoorPorts): Promise<{ id: number; replies: { body: string; refs: string }[]; voiced: number[]; receipts: { state: string; reason: string | null }[] }> {
  const dbPath = join(universeRoot, name, 'msg', 'messages.db');
  const seed = new MsgStore(dbPath);
  // an order = intent request (needsAck) → the order-door registry (msg/order-doors) rules it · a plain mail (info) carries the same ref to the act door
  const id = seed.post({ from: 'OP', to: 'GUARDIAN', kind: order ? 'request' : 'info', intent: order ? 'request' : 'info', body: 'Check the latest failure', refs }).id;
  seed.close();
  const voiced: number[] = [];
  await liveOwnInboxPass('guardian', {
    stateRoot: join(universeRoot, name), now: new Date(), fallback: { address: 'GUARDIAN', l0: 'OP' }, answerOnly: true,
    doorPorts,
    ...(opts.disableDoors ? { acts: false } : {}),
    voice: async m => { voiced.push(Number(m.id)); return { reply: '실행한다', refs: [], folded: false }; },
    openStore: () => { const store = new MsgStore(dbPath); return { store, close: () => store.close() }; },
  });
  const check = new MsgStore(dbPath);
  try {
    const rows = check.db.query('SELECT body, refs_json FROM msg_messages WHERE reply_to = ? AND sender = ?').all(id, 'GUARDIAN') as Array<{ body: string; refs_json: string | null }>;
    const receipts = check.db.query('SELECT state, reason FROM msg_receipts WHERE message_id = ?').all(id) as { state: string; reason: string | null }[];
    return { id, replies: rows.map(r => ({ body: r.body, refs: r.refs_json ?? '' })), voiced, receipts };
  } finally { check.close(); }
}

function replay(): SimWorldScenarioOutcome | null {
  const doors = agentDoors('guardian');
  if (doors.map(d => d.id).join(',') !== 'resource,guardian-levers') return fail('C1 configured door IDs in order', ['resource', 'guardian-levers'], doors.map(d => d.id));
  const authority = loadActDoors('guardian').map(d => d.id);
  for (const l of GUARDIAN_LEVERS) if (!authority.includes(l)) return fail(`C1 configured authority IDs for ${l}`, `contains ${l}`, authority);
  if (matchDoor(doors, { refs: [] }) !== null || unmappedRef(doors, { refs: [] }) !== null) return fail('C1 door matches for mail without refs', [null, null], [matchDoor(doors, { refs: [] }), unmappedRef(doors, { refs: [] })]);
  const rail = matchDoor(doors, { refs: ['lever:rail-downgrade-guard'] });
  if (rail?.intent.id !== 'rail-downgrade-guard' || rail.intent.run[0]?.argv.slice(0, 4).join(' ') !== 'eln guardian lever rail-downgrade-guard') return fail('C1 intent ID and command prefix for the rail ref', ['rail-downgrade-guard', 'eln guardian lever rail-downgrade-guard'], [rail?.intent.id, rail?.intent.run[0]?.argv.slice(0, 4).join(' ')]);
  const rev = matchDoor(doors, { refs: ['msg:419782', 'lever:review-bin-supply:reviewer-test'] });
  if (rev?.intent.id !== 'review-bin-supply' || rev.arg !== 'reviewer-test') return fail('C1 intent ID and argument for the reviewer ref', ['review-bin-supply', 'reviewer-test'], [rev?.intent.id, rev?.arg]);
  return null;
}

async function unknownRef(ctx: SimWorldScenarioContext, opts: GuardianActBodyOpts): Promise<SimWorldScenarioOutcome | null> {
  // an ORDER naming a lever the guardian does not own: rejected at the door (no-act-door receipt) · no voice · no act
  let attempted = false;
  const order = await mailToGuardian(ctx.universeRoot, 'unknown-order', ['lever:rail-downgrade-guard', 'lever:k3s-crashloop-heal'], opts, true, {
    run: async () => { attempted = true; throw new Error('Rejected orders must never execute'); },
    card: () => null,
  });
  if (order.replies.length === 1 && !order.replies[0]?.body.includes('No action door'))
    return fail('C1 E1 reply text for an unknown lever in an order', 'contains No action door', order.replies[0]?.body);
  if (attempted || order.voiced.length !== 0 || order.replies.length !== 1 ||
      !order.replies[0]?.body.includes('No action door') || !order.replies[0].body.includes('lever:k3s-crashloop-heal') ||
      !order.replies[0].refs.includes('door:guardian-levers:unmapped') ||
      existsSync(actsPath(join(ctx.universeRoot, 'unknown-order'), 'guardian')) || !order.receipts.some(x => x.state === 'rejected' && x.reason === 'no-act-door:k3s-crashloop-heal'))
    return fail('C1 E1 command attempts, voice calls, replies, act file and receipt for an unknown lever in an order', { attempted: false, voiced: 0, replies: 1, body: 'contains No action door and lever:k3s-crashloop-heal', refs: 'contains door:guardian-levers:unmapped', actFile: false, receipt: 'rejected/no-act-door:k3s-crashloop-heal' }, { attempted, voiced: order.voiced.length, replies: order.replies.length, body: order.replies[0]?.body, refs: order.replies[0]?.refs, actFile: existsSync(actsPath(join(ctx.universeRoot, 'unknown-order'), 'guardian')), receipts: order.receipts });
  // the same ref on a plain mail reaches the guardian's act door: «No action door» with the levers there are
  const r = await mailToGuardian(ctx.universeRoot, 'unknown', ['lever:k3s-crashloop-heal'], opts, false);
  const body = r.replies[0]?.body ?? '';
  if (r.voiced.length !== 0 || r.replies.length !== 1 || !body.includes('No action door') || !body.includes('lever:k3s-crashloop-heal') || !body.includes('lever:harness-pod-pool-resize'))
    return fail('C1 E1 voice calls, reply count and reply text for an unknown lever in plain mail', [0, 1, 'contains No action door, lever:k3s-crashloop-heal and lever:harness-pod-pool-resize'], [r.voiced.length, r.replies.length, body]);
  if (!r.replies[0]!.refs.includes('door:guardian-levers:unmapped')) return fail('C1 E1 reply refs for an unknown lever in plain mail', 'contains door:guardian-levers:unmapped', r.replies[0]?.refs);
  const noRef = await mailToGuardian(ctx.universeRoot, 'noref', [], opts);
  if (noRef.voiced.length !== 1 || noRef.replies.some(x => x.body.includes('No action door'))) return fail('C1 voice count and reply text for mail without refs', [1, 'no reply contains No action door'], [noRef.voiced.length, noRef.replies.map(x => x.body)]);
  return null;
}

// Run the door's actual argv through Commander in process. Only external I/O, clock and command transport are synthetic.
async function mappedRef(ctx: SimWorldScenarioContext, opts: GuardianActBodyOpts, door: GuardianLeverId): Promise<SimWorldScenarioOutcome | null> {
  const root = join(ctx.universeRoot, door);
  const reviewer = 'reviewer-test';
  const ref = door === 'review-bin-supply' ? `lever:${door}:${reviewer}` : `lever:${door}`;
  let mix: ReviewSwapState = { overload: {}, picks: [] };
  const before = 'pool-a:2,pool-b@synthetic:3';
  let pool = before;
  const undoDir = join(root, 'elan', 'organs', 'guardian', 'undo');
  const refused = { rc: 3, detail: 'old target refused: stale release', endedAt: at(-1).toISOString(), requestedAt: null };
  const calls: string[][] = [];
  const emitted: string[] = [];
  let snapshot = '';
  let snapshotPath = '';
  function captureSnapshot() {
    const file = existsSync(undoDir) ? readdirSync(undoDir).find(f => f.endsWith('-snapshot.json')) : undefined;
    if (!file) return;
    snapshotPath = join(undoDir, file);
    snapshot = readFileSync(snapshotPath, 'utf8');
  }
  const mail = await mailToGuardian(ctx.universeRoot, door, [ref], opts, true, {
    card: () => { throw new Error('Unexpected decision card'); },
    async run(argv) {
      calls.push([...argv]);
      if (argv.slice(0, 4).join(' ') !== `eln guardian lever ${door}`) throw new Error('Unexpected command');
      const program = new Command().exitOverride();
      let out = '';
      let success = false;
      registerGuardianCommands(program, {
        stateRoot: root, now: T0,
        resolve(id, arg, why, now) {
          if (id === 'review-bin-supply') return reviewBinLever({
            reviewers: [reviewer, 'alternate-test'],
            policy: () => ({ streakMax: 2, coolMin: 5 }),
            binaryMissing: who => ({ missing: who === reviewer, why: 'synthetic probe' }),
            read: () => mix,
            update(fn) {
              const { next, out } = fn(mix);
              if (next) { captureSnapshot(); mix = next; }
              return { out };
            },
          }, arg, now);
          if (id === 'harness-pod-pool-gate') return podPoolGateLever({
            readSpec: () => pool, credCacheMin: 0,
            readState: () => ({ memory: {}, cred: {} }), writeState: () => true,
            probe: (host, spec) => ({ name: host ?? 'local', spec, registryOk: !host, imageTagPresent: true, credCall: 'ok' }),
            evaluate: probes => ({ green: Object.fromEntries(probes.map(p => [p.name, p.registryOk])), cred: {} }),
            card: () => { throw new Error('Unexpected recovery card'); },
            casSpec(expected, next) {
              captureSnapshot();
              const wrote = pool === expected;
              if (wrote) pool = next;
              return { wrote, readbackMatch: pool === next, line: 'synthetic config' };
            },
          }, now);
          return id === 'rail-downgrade-guard' ? railDowngradeLever({
            lastRail: () => refused,
            railNow(reason) {
              captureSnapshot();
              emitted.push(reason);
              return { ok: true, line: 'accepted synthetic trigger' };
            },
          }, loadGuardianLeverPolicy().rail, now, why) : null;
        },
        output(line, ok) { out = line; success = ok; },
      });
      await program.parseAsync(argv.slice(1), { from: 'user' });
      return { status: success ? 'done' : 'refused', rc: success ? 0 : 1, out, line: out };
    },
  });
  const receipt = mail.replies[0];
  const origin = `msg:${mail.id} OP:`;
  const path = actsPath(root, 'guardian');
  const rows = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line) as ActRow) : [];
  if (calls.length === 1 && (!existsSync(undoDir) || !readdirSync(undoDir).some(f => f.endsWith('-snapshot.json'))))
    return fail(`C1 U1 snapshot file names after one ${door} command`, 'at least one -snapshot.json', existsSync(undoDir) ? readdirSync(undoDir) : []);
  if (door === 'rail-downgrade-guard' && emitted.length !== 1)
    return fail('C1 U1 rail callback count for the rail ref', 1, emitted.length);
  if (door === 'harness-pod-pool-gate' && pool !== 'pool-a:2,pool-b@synthetic:0')
    return fail('C1 U1 pool configuration after the pool ref', 'pool-a:2,pool-b@synthetic:0', pool);
  if (door === 'review-bin-supply' && (mix.overload[reviewer]?.lastAt !== T0.toISOString() || Object.keys(mix.overload).length !== 1))
    return fail('C1 U1 reviewer timestamp and overload count after the reviewer ref', [T0.toISOString(), 1], [mix.overload[reviewer]?.lastAt, Object.keys(mix.overload).length]);
  if (!rows.length) return fail(`C1 U1 act row count for ${door}`, 'at least 1', rows.length);
  if (!mail.receipts.some(x => x.state === 'accepted' && x.reason === `act:${door}`) || calls.length !== 1 || mail.voiced.length || mail.replies.length !== 1 ||
      !receipt?.refs.includes(`door:guardian-levers:${door}`) ||
      !snapshot || !receipt.body.includes(door) || !receipt.body.includes(`undo ${snapshotPath}`))
    return fail(`C1 U1 receipt, command count, voice count, reply count, refs, snapshot and reply text for ${door}`, { receipt: `accepted/act:${door}`, calls: 1, voiced: 0, replies: 1, refs: `contains door:guardian-levers:${door}`, snapshot: 'nonempty', body: `contains ${door} and undo ${snapshotPath}` }, { receipts: mail.receipts, calls: calls.length, voiced: mail.voiced.length, replies: mail.replies.length, refs: receipt?.refs, snapshot, body: receipt?.body });
  const prior = JSON.parse(snapshot).snapshot;
  if (door === 'rail-downgrade-guard' && (emitted.length !== 1 || !emitted[0]!.includes(origin) ||
      prior?.lastRail?.detail !== refused.detail || !receipt.body.includes('accepted synthetic trigger')))
    return fail('C1 U1 callback count and text, saved rail detail and reply text for the rail ref', [1, `contains ${origin}`, refused.detail, 'contains accepted synthetic trigger'], [emitted.length, emitted[0], prior?.lastRail?.detail, receipt.body]);
  if (door === 'harness-pod-pool-gate' && (prior?.['harness.podPool'] !== before || pool !== 'pool-a:2,pool-b@synthetic:0'))
    return fail('C1 U1 saved and current pool configurations after the pool ref', [before, 'pool-a:2,pool-b@synthetic:0'], [prior?.['harness.podPool'], pool]);
  if (door === 'review-bin-supply' && (prior?.reviewer !== reviewer || prior.overload !== null ||
      mix.overload[reviewer]?.lastAt !== T0.toISOString() || Object.keys(mix.overload).length !== 1))
    return fail('C1 U1 saved reviewer and overload, timestamp and overload count after the reviewer ref', [reviewer, null, T0.toISOString(), 1], [prior?.reviewer, prior?.overload, mix.overload[reviewer]?.lastAt, Object.keys(mix.overload).length]);
  const row = rows[0];
  if (rows.length !== 1 || !row?.ok || row.organ !== 'guardian' || row.door !== door || !row.why.startsWith(origin))
    return fail(`C1 U1 act row count, result, organ, door and origin for ${door}`, [1, true, 'guardian', door, `starts with ${origin}`], [rows.length, row?.ok, row?.organ, row?.door, row?.why]);
  return null;
}

function lever(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const pol = loadGuardianLeverPolicy();
  const root = join(ctx.universeRoot, 'lever');
  const undoDir = join(root, 'elan', 'organs', 'guardian', 'undo');
  const seen: boolean[] = [];
  const refused = () => ({ rc: 3, detail: 'old target refused: main a775 behind installed 2706', endedAt: at(-1).toISOString(), requestedAt: null });
  const mk = () => railDowngradeLever({ lastRail: refused, railNow: () => { seen.push(existsSync(undoDir) && readdirSync(undoDir).some(f => f.startsWith('rail-downgrade-guard-'))); return { ok: true, line: 'ok' }; } }, pol.rail, T0, 'x');
  const p1 = pullGuardianLever({ stateRoot: root, id: 'rail-downgrade-guard', lever: mk(), now: T0, why: 'msg:420088' });
  if (!p1.ok || seen.join() !== 'true') return fail('C1 pull result and callback snapshot observations on the first rail request', [true, 'true'], [p1.ok, seen.join()]);
  const acts = readFileSync(actsPath(root, 'guardian'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { organ?: string; door?: string; ok?: boolean; version?: string });
  if (acts.length !== 1 || acts[0]!.organ !== 'guardian' || acts[0]!.door !== 'rail-downgrade-guard' || acts[0]!.ok !== true || acts[0]!.version !== 'rail.now') return fail('C1 act row count and fields after the first rail request', [1, 'guardian', 'rail-downgrade-guard', true, 'rail.now'], [acts.length, acts[0]?.organ, acts[0]?.door, acts[0]?.ok, acts[0]?.version]);
  const second = pullGuardianLever({ stateRoot: root, id: 'rail-downgrade-guard', lever: mk(), now: at(5), why: 'x' });
  if (!second.ok) return fail('C1 second rail pull result after five minutes', true, second);
  const third = pullGuardianLever({ stateRoot: root, id: 'rail-downgrade-guard', lever: mk(), now: at(10), why: 'x' });
  if (third.ok || third.why !== 'cap 2/h reached — act 0' || seen.length !== 2) return fail('C1 third rail pull result, reason and callback count', [false, 'cap 2/h reached — act 0', 2], [third.ok, third.why, seen.length]);
  const root2 = join(ctx.universeRoot, 'lever-refused');
  const noop = () => railDowngradeLever({ lastRail: () => ({ rc: 0, detail: 'world-host install 4/4', endedAt: at(-1).toISOString(), requestedAt: null }), railNow: () => { throw new Error('must not emit'); } }, pol.rail, T0, 'x');
  const r1 = pullGuardianLever({ stateRoot: root2, id: 'rail-downgrade-guard', lever: noop(), now: T0, why: 'x' });
  if (r1.ok || !r1.why.includes('not an old-target refusal')) return fail('C1 first rail pull result and reason after a successful prior rail', [false, 'contains not an old-target refusal'], [r1.ok, r1.why]);
  const r2 = pullGuardianLever({ stateRoot: root2, id: 'rail-downgrade-guard', lever: noop(), now: at(1), why: 'x' });
  if (!r2.why.includes('was refused this hour')) return fail('C1 second rail pull reason after a refusal', 'contains was refused this hour', r2.why);
  return null;
}

function repairProofs(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const pol = loadGuardianLeverPolicy();

  // #47535 #3 & #4: durableWrite fsyncs snapshot file, applied file, and every newly created directory's parent chain BEFORE state write
  const root3 = join(ctx.universeRoot, 'durable-chain');
  mkdirSync(root3, { recursive: true });
  const fsMod = require('node:fs') as typeof import('node:fs');
  const origOpen = fsMod.openSync;
  const origFsync = fsMod.fsyncSync;
  const fdPath = new Map<number, string>();
  const fsyncedPaths: string[] = [];
  const fsyncedBeforePull: string[] = [];
  let stateMutated = false;
  (fsMod as { openSync: typeof origOpen }).openSync = ((p: Parameters<typeof origOpen>[0], ...rest: unknown[]) => {
    const fd = (origOpen as (...a: unknown[]) => number)(p, ...rest);
    if (typeof p === 'string') fdPath.set(fd, p);
    return fd;
  }) as typeof origOpen;
  (fsMod as { fsyncSync: typeof origFsync }).fsyncSync = ((fd: number) => {
    const p = fdPath.get(fd);
    if (p) {
      fsyncedPaths.push(p);
      if (!stateMutated) fsyncedBeforePull.push(p);
    }
    return origFsync(fd);
  }) as typeof origFsync;
  let undoFile3: string | null = null;
  try {
    let mix3: ReviewSwapState = { overload: {}, picks: [] };
    const ports3: ReviewMixPorts = {
      reviewers: ['terra', 'grok'], read: () => mix3, policy: () => ({ streakMax: 2, coolMin: 30 }),
      binaryMissing: () => ({ missing: true, why: 'grok binary-missing' }),
      update: fn => { const r = fn(mix3); if (r.next) { stateMutated = true; mix3 = r.next; } return { out: r.out }; },
    };
    const r3 = pullGuardianLever({ stateRoot: root3, id: 'review-bin-supply', lever: reviewBinLever(ports3, 'grok', T0), now: T0, why: 'msg:3' });
    if (!r3.ok || !r3.undo) return fail('C1 pull result and undo path for the durability probe', [true, 'nonempty undo path'], [r3.ok, r3.undo]);
    undoFile3 = r3.undo;
  } finally {
    (fsMod as { openSync: typeof origOpen }).openSync = origOpen;
    (fsMod as { fsyncSync: typeof origFsync }).fsyncSync = origFsync;
  }
  if (!fsyncedBeforePull.includes(undoFile3)) return fail('C1 fsynced paths before reviewer state changed', `contains ${undoFile3}`, fsyncedBeforePull);
  const undoDir3 = join(root3, 'elan', 'organs', 'guardian', 'undo');
  const expectedAncestors = [undoDir3, join(root3, 'elan', 'organs', 'guardian'), join(root3, 'elan', 'organs'), join(root3, 'elan'), root3];
  for (const anc of expectedAncestors) {
    if (!fsyncedPaths.includes(anc)) return fail('C1 fsynced paths after the reviewer pull', `contains ${anc}`, fsyncedPaths);
  }

  // #47535 #5: applied record write failure must abort pull (act 0, state unchanged)
  let mix5: ReviewSwapState = { overload: {}, picks: [] };
  const ports5: ReviewMixPorts = {
    reviewers: ['terra', 'grok'], read: () => mix5, policy: () => ({ streakMax: 2, coolMin: 30 }),
    binaryMissing: () => ({ missing: true, why: 'grok binary-missing' }),
    update: fn => { const r = fn(mix5); if (r.next) mix5 = r.next; return { out: r.out }; },
  };
  const r5 = pullGuardianLever({ stateRoot: join(ctx.universeRoot, 'record-fail'), id: 'review-bin-supply', lever: reviewBinLever(ports5, 'grok', T0), now: T0, why: 'msg:5', record: () => false });
  if (r5.ok || Object.keys(mix5.overload).length !== 0) return fail('C1 pull result and overload count after record write failure', [false, 0], [r5.ok, Object.keys(mix5.overload).length]);

  // #47535 #6: coordinator-authority.yaml undo is executable `eln guardian lever-undo` and restores via applied record (even if snapshot is gone)
  const revDoor = loadActDoors('guardian').find(d => d.id === 'review-bin-supply');
  if (!revDoor || !revDoor.undo.startsWith('eln guardian lever-undo ')) return fail('C1 undo command for the reviewer authority entry', 'starts with eln guardian lever-undo ', revDoor?.undo);
  const cliProg = new Command().exitOverride();
  registerGuardianCommands(cliProg);
  const guardianCmd = cliProg.commands.find(c => c.name() === 'guardian');
  if (!guardianCmd?.commands.some(c => c.name() === 'lever-undo')) return fail('C1 registered guardian subcommand names', 'contains lever-undo', guardianCmd?.commands.map(c => c.name()));

  // #47535 #7: in-lock before/wrote recorded; later writer's overload entry is not overwritten by undo; matching wrote restores in-lock before
  const mid = { streak: 1, lastAt: at(-3).toISOString() };
  let mix7: ReviewSwapState = { overload: {}, picks: [] };
  const ports7: ReviewMixPorts = {
    reviewers: ['terra', 'grok'], read: () => mix7, policy: () => ({ streakMax: 2, coolMin: 30 }),
    binaryMissing: () => ({ missing: true, why: 'grok binary-missing' }),
    update: fn => {
      if (!mix7.overload.grok) mix7 = { ...mix7, overload: { ...mix7.overload, grok: mid } };
      const r = fn(mix7);
      if (r.next) mix7 = r.next;
      return { out: r.out };
    },
  };
  const r7 = pullGuardianLever({ stateRoot: join(ctx.universeRoot, 'inlock-undo'), id: 'review-bin-supply', lever: reviewBinLever(ports7, 'grok', T0), now: T0, why: 'msg:7' });
  if (!r7.ok || !r7.undo) return fail('C1 pull result and undo path for the reviewer state probe', [true, 'nonempty undo path'], [r7.ok, r7.undo]);
  const rec7 = readAppliedRecord(r7.undo);
  if (!rec7.ok || (rec7.applied as ReviewBinApplied).before?.streak !== 1) return fail('C1 applied record result and previous reviewer streak', [true, 1], [rec7.ok, rec7.ok ? (rec7.applied as ReviewBinApplied).before?.streak : undefined]);
  const later = { streak: 3, lastAt: at(2).toISOString() };
  mix7 = { ...mix7, overload: { ...mix7.overload, grok: later } };
  const u7a = undoGuardianPull(r7.undo, { mix: () => ports7 });
  if (u7a.ok || mix7.overload.grok?.streak !== 3) return fail('C1 undo result and reviewer streak after a later write', [false, 3], [u7a.ok, mix7.overload.grok?.streak]);
  mix7 = { ...mix7, overload: { ...mix7.overload, grok: (rec7.applied as ReviewBinApplied).wrote } };
  rmSync(r7.undo);
  const u7b = undoGuardianPull(r7.undo, { mix: () => ports7 });
  if (!u7b.ok || mix7.overload.grok?.streak !== 1 || mix7.overload.grok?.lastAt !== mid.lastAt) return fail('C1 undo result, reviewer streak and timestamp after snapshot removal', [true, 1, mid.lastAt], [u7b.ok, mix7.overload.grok?.streak, mix7.overload.grok?.lastAt]);

  // #47535 #8: reviewBinLever reads, checks last-reviewer, and writes under the shared review-loop state lock
  const cool = at(-1).toISOString();
  let mix8: ReviewSwapState = { overload: {}, picks: [] };
  const ports8: ReviewMixPorts = {
    reviewers: ['terra', 'claude-acp', 'grok'], read: () => mix8, policy: () => ({ streakMax: 2, coolMin: 30 }),
    binaryMissing: () => ({ missing: true, why: 'grok binary-missing' }),
    update: fn => {
      mix8 = { ...mix8, overload: { terra: { streak: 2, lastAt: cool }, 'claude-acp': { streak: 2, lastAt: cool } } };
      const r = fn(mix8);
      if (r.next) mix8 = r.next;
      return { out: r.out };
    },
  };
  const r8 = pullGuardianLever({ stateRoot: join(ctx.universeRoot, 'last-rev-race'), id: 'review-bin-supply', lever: reviewBinLever(ports8, 'grok', T0), now: T0, why: 'msg:8' });
  if (r8.ok || !r8.why.includes('last reviewer standing') || mix8.overload.grok !== undefined || mix8.overload.terra?.streak !== 2)
    return fail('C1 pull result, reason and reviewer state during concurrent exclusions', [false, 'contains last reviewer standing', null, 2], [r8.ok, r8.why, mix8.overload.grok ?? null, mix8.overload.terra?.streak]);
  const root8 = join(ctx.universeRoot, 'live-mix-lock');
  const home8 = join(root8, 'loop-agents', 'review-loop');
  writeReviewLoopState(home8, emptyReviewLoopState());
  let heldSharedLock = false;
  liveReviewMixPorts(root8).update(() => { heldSharedLock = existsSync(`${reviewLoopStatePath(home8)}.lock.d`); return { next: null, out: true }; });
  if (!heldSharedLock) return fail('C1 lock directory during the live reviewer update', 'present', heldSharedLock ? 'present' : 'absent');

  // #47535 #9: parseBackpressure rejects missing/invalid reasons and podPoolPlan rejects partial measurement with act 0
  const noReasons = parseBackpressure(JSON.stringify({ launchBudget: 1, signals: { queueDepth: 5 } }));
  if (noReasons !== null) return fail('C1 backpressure parse result without reasons', null, noReasons);
  const invalidReasons = parseBackpressure(JSON.stringify({ launchBudget: 1, reasons: [123], signals: { queueDepth: 5 } }));
  if (invalidReasons !== null) return fail('C1 backpressure parse result with a numeric reason', null, invalidReasons);
  const partialBp = parseBackpressure(JSON.stringify({ launchBudget: 1, reasons: ['pod-pool:msb1-unreachable'], signals: { queueDepth: 5 } }));
  if (!partialBp || podPoolPlan('pool-a:2', partialBp, pol.podPool).ok || podPoolPlan('pool-a:2', null, pol.podPool).ok)
    return fail('C1 parsed backpressure and plan results with incomplete pool measurements', ['parsed', false, false], [partialBp, partialBp ? podPoolPlan('pool-a:2', partialBp, pol.podPool).ok : null, podPoolPlan('pool-a:2', null, pol.podPool).ok]);

  return null;
}

export async function runGuardianActBody(ctx: SimWorldScenarioContext, opts: GuardianActBodyOpts = {}): Promise<SimWorldScenarioOutcome> {
  const a = replay(); if (a) return a;
  const b = await unknownRef(ctx, opts); if (b) return b;
  for (const door of ['rail-downgrade-guard', 'harness-pod-pool-gate', 'review-bin-supply'] as const) {
    const mapped = await mappedRef(ctx, opts, door); if (mapped) return mapped;
  }
  const c = lever(ctx); if (c) return c;
  const d = repairProofs(ctx); if (d) return d;
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GUARDIAN-ACT-BODY', title: 'Guardian lever orders execute with undo snapshots and receipts. Unknown levers receive a deterministic rejection.', run: ctx => runGuardianActBody(ctx) },
];
