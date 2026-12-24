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
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: `${reason} — ${typeof diff === 'string' ? diff : JSON.stringify(diff)}` });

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
  if (doors.map(d => d.id).join(',') !== 'resource,guardian-levers') return fail('REPLAY: the shipped guardian declares the lever door after resource', doors.map(d => d.id));
  const authority = loadActDoors('guardian').map(d => d.id);
  for (const l of GUARDIAN_LEVERS) if (!authority.includes(l)) return fail(`REPLAY: organs.guardian holds the act door ${l}`, authority);
  if (matchDoor(doors, { refs: [] }) !== null || unmappedRef(doors, { refs: [] }) !== null) return fail('REPLAY: a mail with no ref has no door (the voice owns it)', null);
  const rail = matchDoor(doors, { refs: ['lever:rail-downgrade-guard'] });
  if (rail?.intent.id !== 'rail-downgrade-guard' || rail.intent.run[0]?.argv.slice(0, 4).join(' ') !== 'eln guardian lever rail-downgrade-guard') return fail('REPLAY: lever:rail-downgrade-guard maps to its lever intent', rail?.intent);
  const rev = matchDoor(doors, { refs: ['msg:419782', 'lever:review-bin-supply:reviewer-test'] });
  if (rev?.intent.id !== 'review-bin-supply' || rev.arg !== 'reviewer-test') return fail('REPLAY: lever:review-bin-supply:<reviewer> carries its argument', rev);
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
    return fail('UNKNOWN: the answer to an unknown lever does not say «No action door»', order);
  if (attempted || order.voiced.length !== 0 || order.replies.length !== 1 ||
      !order.replies[0]?.body.includes('No action door') || !order.replies[0].body.includes('lever:k3s-crashloop-heal') ||
      !order.replies[0].refs.includes('door:guardian-levers:unmapped') ||
      existsSync(actsPath(join(ctx.universeRoot, 'unknown-order'), 'guardian')) || !order.receipts.some(x => x.state === 'rejected' && x.reason === 'no-act-door:k3s-crashloop-heal'))
    return fail('UNKNOWN: No action door reply and rejection for an unknown lever — voice 0 · act 0', order);
  // the same ref on a plain mail reaches the guardian's act door: «No action door» with the levers there are
  const r = await mailToGuardian(ctx.universeRoot, 'unknown', ['lever:k3s-crashloop-heal'], opts, false);
  const body = r.replies[0]?.body ?? '';
  if (r.voiced.length !== 0 || r.replies.length !== 1 || !body.includes('No action door') || !body.includes('lever:k3s-crashloop-heal') || !body.includes('lever:harness-pod-pool-resize'))
    return fail('UNKNOWN: an unknown lever ref must be answered «No action door» with the levers there are — voice 0', { voiced: r.voiced, replies: r.replies });
  if (!r.replies[0]!.refs.includes('door:guardian-levers:unmapped')) return fail('UNKNOWN: the reply refs carry door:guardian-levers:unmapped', r.replies[0]);
  const noRef = await mailToGuardian(ctx.universeRoot, 'noref', [], opts);
  if (noRef.voiced.length !== 1 || noRef.replies.some(x => x.body.includes('No action door'))) return fail('REPLAY: a mail with no ref is the voice\'s (act 0 · never a «No action door»)', noRef);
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
    return fail('MAPPED: no undo snapshot was written before the act', { calls, mail });
  if (door === 'rail-downgrade-guard' && emitted.length !== 1)
    return fail(`MAPPED: the rail was not asked again (expected one rail.now call, observed ${emitted.length})`, { emitted, snapshot });
  if (door === 'harness-pod-pool-gate' && pool !== 'pool-a:2,pool-b@synthetic:0')
    return fail('MAPPED: the pool that is out is still used', { pool, snapshot });
  if (door === 'review-bin-supply' && (mix.overload[reviewer]?.lastAt !== T0.toISOString() || Object.keys(mix.overload).length !== 1))
    return fail('MAPPED: the reviewer that is out is still in the mix', { mix, snapshot });
  if (!rows.length) return fail('MAPPED: no row in acts.jsonl for this mail', rows);
  if (!mail.receipts.some(x => x.state === 'accepted' && x.reason === `act:${door}`) || calls.length !== 1 || mail.voiced.length || mail.replies.length !== 1 ||
      !receipt?.refs.includes(`door:guardian-levers:${door}`) ||
      !snapshot || !receipt.body.includes(door) || !receipt.body.includes(`undo ${snapshotPath}`))
    return fail('MAPPED: no receipt in the same tick, or invocation, voice, refs, or undo do not match', { calls, mail });
  const prior = JSON.parse(snapshot).snapshot;
  if (door === 'rail-downgrade-guard' && (emitted.length !== 1 || !emitted[0]!.includes(origin) ||
      prior?.lastRail?.detail !== refused.detail || !receipt.body.includes('accepted synthetic trigger')))
    return fail('MAPPED: snapshot of the refusal before one rail.now event for this mail', { emitted, snapshot });
  if (door === 'harness-pod-pool-gate' && (prior?.['harness.podPool'] !== before || pool !== 'pool-a:2,pool-b@synthetic:0'))
    return fail('MAPPED: only the unhealthy member loses capacity', { pool, snapshot });
  if (door === 'review-bin-supply' && (prior?.reviewer !== reviewer || prior.overload !== null ||
      mix.overload[reviewer]?.lastAt !== T0.toISOString() || Object.keys(mix.overload).length !== 1))
    return fail('MAPPED: only the requested reviewer is excluded', { mix, snapshot });
  const row = rows[0];
  if (rows.length !== 1 || !row?.ok || row.organ !== 'guardian' || row.door !== door || !row.why.startsWith(origin))
    return fail('MAPPED: exactly one successful act linked to the incoming mail', rows);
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
  if (!p1.ok || seen.join() !== 'true') return fail('LEVER: the pull runs and the undo snapshot exists BEFORE the act', { p1, seen });
  const acts = readFileSync(actsPath(root, 'guardian'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { organ?: string; door?: string; ok?: boolean; version?: string });
  if (acts.length !== 1 || acts[0]!.organ !== 'guardian' || acts[0]!.door !== 'rail-downgrade-guard' || acts[0]!.ok !== true || acts[0]!.version !== 'rail.now') return fail('LEVER: one act row per pull', acts);
  if (!pullGuardianLever({ stateRoot: root, id: 'rail-downgrade-guard', lever: mk(), now: at(5), why: 'x' }).ok) return fail('LEVER: the 2nd pull in the hour is allowed (2/h)', null);
  const third = pullGuardianLever({ stateRoot: root, id: 'rail-downgrade-guard', lever: mk(), now: at(10), why: 'x' });
  if (third.ok || third.why !== 'cap 2/h reached — act 0' || seen.length !== 2) return fail('LEVER: the 3rd pull in the hour is capped (2/h)', { third, seen });
  const root2 = join(ctx.universeRoot, 'lever-refused');
  const noop = () => railDowngradeLever({ lastRail: () => ({ rc: 0, detail: 'world-host install 4/4', endedAt: at(-1).toISOString(), requestedAt: null }), railNow: () => { throw new Error('must not emit'); } }, pol.rail, T0, 'x');
  const r1 = pullGuardianLever({ stateRoot: root2, id: 'rail-downgrade-guard', lever: noop(), now: T0, why: 'x' });
  if (r1.ok || !r1.why.includes('not an old-target refusal')) return fail('LEVER: a rail that was not an old-target refusal → act 0 with the reason', r1);
  const r2 = pullGuardianLever({ stateRoot: root2, id: 'rail-downgrade-guard', lever: noop(), now: at(1), why: 'x' });
  if (!r2.why.includes('was refused this hour')) return fail('LEVER: a refused pull is not retried the same hour', r2);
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
    if (!r3.ok || !r3.undo) return fail('REPAIR #3/#4: pullGuardianLever must succeed', r3);
    undoFile3 = r3.undo;
  } finally {
    (fsMod as { openSync: typeof origOpen }).openSync = origOpen;
    (fsMod as { fsyncSync: typeof origFsync }).fsyncSync = origFsync;
  }
  if (!fsyncedBeforePull.includes(undoFile3)) return fail('REPAIR #4: snapshot file must be fsynced before state mutation', { undoFile3, fsyncedBeforePull });
  const undoDir3 = join(root3, 'elan', 'organs', 'guardian', 'undo');
  const expectedAncestors = [undoDir3, join(root3, 'elan', 'organs', 'guardian'), join(root3, 'elan', 'organs'), join(root3, 'elan'), root3];
  for (const anc of expectedAncestors) {
    if (!fsyncedPaths.includes(anc)) return fail(`REPAIR #3: missing parent directory fsync for ${anc}`, fsyncedPaths);
  }

  // #47535 #5: applied record write failure must abort pull (act 0, state unchanged)
  let mix5: ReviewSwapState = { overload: {}, picks: [] };
  const ports5: ReviewMixPorts = {
    reviewers: ['terra', 'grok'], read: () => mix5, policy: () => ({ streakMax: 2, coolMin: 30 }),
    binaryMissing: () => ({ missing: true, why: 'grok binary-missing' }),
    update: fn => { const r = fn(mix5); if (r.next) mix5 = r.next; return { out: r.out }; },
  };
  const r5 = pullGuardianLever({ stateRoot: join(ctx.universeRoot, 'record-fail'), id: 'review-bin-supply', lever: reviewBinLever(ports5, 'grok', T0), now: T0, why: 'msg:5', record: () => false });
  if (r5.ok || Object.keys(mix5.overload).length !== 0) return fail('REPAIR #5: applied record failure must leave state unchanged (act 0)', { r5, mix5 });

  // #47535 #6: coordinator-authority.yaml undo is executable `eln guardian lever-undo` and restores via applied record (even if snapshot is gone)
  const revDoor = loadActDoors('guardian').find(d => d.id === 'review-bin-supply');
  if (!revDoor || !revDoor.undo.startsWith('eln guardian lever-undo ')) return fail('REPAIR #6: review-bin-supply undo must be executable eln guardian lever-undo', revDoor);
  const cliProg = new Command().exitOverride();
  registerGuardianCommands(cliProg);
  const guardianCmd = cliProg.commands.find(c => c.name() === 'guardian');
  if (!guardianCmd?.commands.some(c => c.name() === 'lever-undo')) return fail('REPAIR #6: eln guardian lever-undo command must be registered', null);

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
  if (!r7.ok || !r7.undo) return fail('REPAIR #7: pull must succeed', r7);
  const rec7 = readAppliedRecord(r7.undo);
  if (!rec7.ok || (rec7.applied as ReviewBinApplied).before?.streak !== 1) return fail('REPAIR #7: applied record must capture in-lock before', rec7);
  const later = { streak: 3, lastAt: at(2).toISOString() };
  mix7 = { ...mix7, overload: { ...mix7.overload, grok: later } };
  const u7a = undoGuardianPull(r7.undo, { mix: () => ports7 });
  if (u7a.ok || mix7.overload.grok?.streak !== 3) return fail('REPAIR #7: undo must not overwrite a later writer entry', { u7a, mix7 });
  mix7 = { ...mix7, overload: { ...mix7.overload, grok: (rec7.applied as ReviewBinApplied).wrote } };
  rmSync(r7.undo);
  const u7b = undoGuardianPull(r7.undo, { mix: () => ports7 });
  if (!u7b.ok || mix7.overload.grok?.streak !== 1 || mix7.overload.grok?.lastAt !== mid.lastAt) return fail('REPAIR #7: undo must restore in-lock before even without snapshot', { u7b, mix7 });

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
    return fail('REPAIR #8: concurrent exclusion of other reviewers must be caught in-lock and protect last reviewer', { r8, mix8 });
  const root8 = join(ctx.universeRoot, 'live-mix-lock');
  const home8 = join(root8, 'loop-agents', 'review-loop');
  writeReviewLoopState(home8, emptyReviewLoopState());
  let heldSharedLock = false;
  liveReviewMixPorts(root8).update(() => { heldSharedLock = existsSync(`${reviewLoopStatePath(home8)}.lock.d`); return { next: null, out: true }; });
  if (!heldSharedLock) return fail('REPAIR #8: liveReviewMixPorts must hold withReviewLoopStateLock', null);

  // #47535 #9: parseBackpressure rejects missing/invalid reasons and podPoolPlan rejects partial measurement with act 0
  if (parseBackpressure(JSON.stringify({ launchBudget: 1, signals: { queueDepth: 5 } })) !== null) return fail('REPAIR #9: missing reasons must return null', null);
  if (parseBackpressure(JSON.stringify({ launchBudget: 1, reasons: [123], signals: { queueDepth: 5 } })) !== null) return fail('REPAIR #9: non-string reasons must return null', null);
  const partialBp = parseBackpressure(JSON.stringify({ launchBudget: 1, reasons: ['pod-pool:msb1-unreachable'], signals: { queueDepth: 5 } }));
  if (!partialBp || podPoolPlan('pool-a:2', partialBp, pol.podPool).ok || podPoolPlan('pool-a:2', null, pol.podPool).ok)
    return fail('REPAIR #9: incomplete pool measurement must refuse (act 0)', partialBp);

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
