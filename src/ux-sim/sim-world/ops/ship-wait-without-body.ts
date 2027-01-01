import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import {
  defaultShipQueueDir, drainWaitingShipments, loadHqRelayMissionPolicy, prepareHqRelayMission, runShipmentSender,
  type PendingShipment,
} from '../../../agent-mission/hq-relay-mission.js';
import { createMissionOutStore, registerMissionOutCommand, runMissionOutWorker, settleDeadMission } from '../../../agent-mission/mission-out.js';
import { liveShipToHq, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const relayPolicy: RelayPolicy = {
  ...RELAY_OFF,
  enabled: true,
  order: ['sim-backend'],
  backends: { 'sim-backend': { id: 'sim-backend', enabled: true, route: 'sim-backend', payer: 'sim-backend', maxSessions: 2 } },
};

function setupSpot() {
  const root = mkdtempSync(join(tmpdir(), 'sim-ship-wait-spot-'));
  const cwd = join(root, 'work');
  mkdirSync(cwd, { recursive: true });
  const env = { PATH: '/usr/bin:/bin', HOME: root, ELANOUS_LLM_MODEL: 'hq:sim-backend', ELANOUS_MISSION_RELAY_HOST: 'sim-spot' };
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(['git', ...args], { cwd, env, stderr: 'pipe' });
    if (!r.success) throw new Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  git('init', '-q');
  git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base', '--allow-empty');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const store = createMissionOutStore(root);
  const outputPath = join(root, 'internal');
  const targetOutputPath = join(root, 'result');
  const record = store.create({ agent: 'acp-hq-relay', cwd, prompt: 'Ship greeting.', outputPath, targetOutputPath });
  const slotsDir = join(root, 'slots');
  const queueDir = defaultShipQueueDir(root, outputPath);
  return { root, cwd, env, git, store, record, slotsDir, queueDir, targetOutputPath };
}

function makeRelayFetch(opts: {
  isConfirmed: () => boolean;
  /** HQ's own step failed (502) with this reason · null = it works. */
  hqFails?: () => string | null;
  onShip?: (req: { expectedHead: string; branch: string }) => void;
}): typeof fetch {
  let turns = 0;
  return (async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/close')) return Response.json({ parkedEnded: 0 });
    const req = JSON.parse(String(init?.body)) as { expectedHead?: string; branch?: string };
    if (path.endsWith('/ship-mission')) {
      if (!opts.isConfirmed()) {
        return Response.json({ error: { code: 'shipment-peer-mismatch' } }, { status: 403 });
      }
      const why = opts.hqFails?.();
      if (why) return Response.json({ error: { code: 'shipment-worker-failed', detail: why } }, { status: 502 });
      opts.onShip?.({ expectedHead: req.expectedHead!, branch: req.branch! });
      return Response.json({ head: req.expectedHead, url: 'https://hq.invalid/pull/501' });
    }
    turns++;
    const event = turns === 1
      ? { type: 'tool_call', id: 'write', name: 'WriteFile', args: { path: 'greeting.txt', content: 'Hello\n' } }
      : { type: 'text', delta: 'Edited and verified.' };
    return new Response([
      { admitted: { ref: 'sim-backend:sim' } }, { event }, { done: true },
    ].map(r => JSON.stringify(r)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
  }) as typeof fetch;
}

/** HQ's side for real: its own git, its ship door, a forge that is a bare repo and a PR list. The ssh hop runs git here. */
function realHq(s: ReturnType<typeof setupSpot>) {
  const forge = join(s.root, 'forge.git'), hq = join(s.root, 'hq'), ssh = join(s.root, 'ssh');
  const shipped = loadFleetConductorPolicy();
  const policy = { ...shipped, ship: { ...shipped.ship, gitSsh: ssh, labels: [] } };
  s.git('init', '-q', '--bare', '-b', policy.ship.base, forge);
  s.git('push', '-q', forge, `refs/remotes/origin/main:refs/heads/${policy.ship.base}`);
  s.git('clone', '-q', '-o', policy.ship.remote, forge, hq);
  writeFileSync(ssh, '#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\neval "$1"\n');
  chmodSync(ssh, 0o755);
  const prs: Array<{ number: number; url: string; state: string; headRefOid: string; branch: string }> = [];
  const gh = ((args: string[]) => {
    const branch = args[args.indexOf('--head') + 1]!;
    if (args[1] === 'create') {
      const number = 600 + prs.length;
      prs.push({ number, url: `https://hq.invalid/pull/${number}`, state: 'OPEN', headRefOid: s.git('--git-dir', forge, 'rev-parse', `refs/heads/${branch}`), branch });
      return { ok: true, stdout: Buffer.from(prs.at(-1)!.url), stderr: Buffer.from('') };
    }
    return { ok: true, stdout: Buffer.from(JSON.stringify(prs.filter(p => p.branch === branch && (args.includes('all') || p.state === 'OPEN')))), stderr: Buffer.from('') };
  }) as unknown as NonNullable<Parameters<typeof liveShipToHq>[3]>;
  return {
    prs,
    ship: (req: Parameters<typeof liveShipToHq>[0]) => liveShipToHq({ ...req, host: 'sim-spot' }, policy, hq, gh),
    /** The PR ends: merged as the landing train does it (a merge commit, the branch deleted), or closed by hand. */
    end: (state: 'MERGED' | 'CLOSED') => {
      const pr = prs.at(-1)!;
      if (state === 'MERGED') {
        s.git('-C', hq, 'fetch', '-q', forge, `refs/heads/${pr.branch}`);
        s.git('-C', hq, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'merge', '-q', '--no-ff', '-m', 'land', 'FETCH_HEAD');
        s.git('-C', hq, 'push', '-q', forge, `HEAD:refs/heads/${policy.ship.base}`, `:refs/heads/${pr.branch}`);
      }
      pr.state = state;
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SHIP-WAIT-WITHOUT-BODY-PROOF',
    title: 'Finished mission waits for shipment without holding host seat or worker body, then ships once confirmed',
    async run() {
      const s = setupSpot();
      try {
      const policy = loadHqRelayMissionPolicy();
      let confirmed = false;
      let shipCalls: number = 0;
      const spawnedQueues: string[] = [];
      const fetchRelay = makeRelayFetch({ isConfirmed: () => confirmed, onShip: () => { shipCalls++; } });
      const relay = { url: () => 'http://hq.invalid', token: () => 'sim', fetch: fetchRelay };

      await runMissionOutWorker(s.root, s.record.missionId, undefined, {
        relay: { env: s.env, relayPolicy, slotsDir: s.slotsDir, shipQueueDir: s.queueDir, relay, spawnSender: q => spawnedQueues.push(q) },
      });

      const waiting = s.store.read(s.record.missionId);
      if (!waiting || waiting.status !== 'running' || !waiting.shipmentWaiting || waiting.workerPid !== undefined) {
        return fail('worker-still-held', JSON.stringify(waiting));
      }
      if (shipCalls !== 0) return fail('shipped-before-confirm', `shipCalls=${shipCalls}`);
      if (spawnedQueues.length !== 1 || !existsSync(join(s.queueDir, `${s.record.missionId}.json`))) {
        return fail('queue-missing', `spawned=${spawnedQueues.length}`);
      }
      // Prove all policy.slots seats are free while shipment waits
      const held = [];
      try {
        for (let i = 0; i < policy.slots; i++) {
          held.push(await prepareHqRelayMission(s.record, { env: s.env, relayPolicy, slotsDir: s.slotsDir, relay }));
        }
      } finally {
        for (const h of held) await h.release();
      }
      const settled = await settleDeadMission(s.store, waiting);
      if (settled.status !== 'running') return fail('settled-as-dead', `status=${settled.status}`);

      // HQ confirms host -> small sender ships once and completes mission
      confirmed = true;
      const res = await runShipmentSender({ queueDir: s.queueDir, relay, env: s.env, sleep: async () => {} });
      if (res.shipped !== 1 || res.waiting !== 0 || res.failed !== 0 || Number(shipCalls) !== 1) {
        return fail('sender-did-not-ship-once', JSON.stringify({ res, shipCalls }));
      }
      const done = s.store.read(s.record.missionId);
      if (!done || done.status !== 'completed' || done.shipmentWaiting || done.shipping) {
        return fail('mission-not-completed', JSON.stringify(done));
      }
      const outText = readFileSync(s.targetOutputPath, 'utf8');
      if (!outText.includes('https://hq.invalid/pull/501')) return fail('receipt-missing', outText);
      return { ok: true };
      } finally { rmSync(s.root, { recursive: true, force: true }); }
    },
  },
  {
    id: 'SHIP-WAIT-WITHOUT-BODY-PROOF-NEVER-CONFIRMED',
    title: 'HQ never confirms host: work is not shipped and the reason is kept',
    async run() {
      const s = setupSpot();
      try {
      const policy = loadHqRelayMissionPolicy();
      let nowMs = 1_700_000_000_000;
      let shipCalls = 0;
      const fetchRelay = makeRelayFetch({ isConfirmed: () => false, onShip: () => { shipCalls++; } });
      const relay = { url: () => 'http://hq.invalid', token: () => 'sim', fetch: fetchRelay };

      await runMissionOutWorker(s.root, s.record.missionId, undefined, {
        relay: { env: s.env, relayPolicy, slotsDir: s.slotsDir, shipQueueDir: s.queueDir, relay, now: () => nowMs, spawnSender: () => {} },
      });
      nowMs += policy.shipWaitMaxMs + 1000;
      const res = await runShipmentSender({ queueDir: s.queueDir, relay, env: s.env, now: () => nowMs, sleep: async () => {} });
      if (res.shipped !== 0 || res.failed !== 1 || shipCalls !== 0) {
        return fail('unexpected-ship-result', JSON.stringify({ res, shipCalls }));
      }
      const failed = s.store.read(s.record.missionId);
      if (!failed || failed.status !== 'failed' || !failed.error?.includes('shipment-peer-mismatch')) {
        return fail('reason-not-kept', JSON.stringify(failed));
      }
      return { ok: true };
      } finally { rmSync(s.root, { recursive: true, force: true }); }
    },
  },
  {
    id: 'SHIP-WAIT-WITHOUT-BODY-PROOF-SENDER-RESTART',
    title: 'Sender restarts while waiting or after recording shipped: nothing lost and nothing shipped twice',
    async run() {
      const s = setupSpot();
      try {
      let confirmed = false;
      let shipCalls: number = 0;
      const fetchRelay = makeRelayFetch({ isConfirmed: () => confirmed, onShip: () => { shipCalls++; } });
      const relay = { url: () => 'http://hq.invalid', token: () => 'sim', fetch: fetchRelay };

      await runMissionOutWorker(s.root, s.record.missionId, undefined, {
        relay: { env: s.env, relayPolicy, slotsDir: s.slotsDir, shipQueueDir: s.queueDir, relay, spawnSender: () => {} },
      });
      // First sender runs one pass while unconfirmed, then stops
      const first = await runShipmentSender({ queueDir: s.queueDir, relay, env: s.env, sleep: async () => {}, maxPasses: 1 });
      if (first.waiting !== 1 || shipCalls !== 0) return fail('first-pass-unexpected', JSON.stringify({ first, shipCalls }));

      // Second sender restarts after HQ confirms, racing with a concurrent drain
      confirmed = true;
      const [a, b] = await Promise.all([
        drainWaitingShipments({ queueDir: s.queueDir, relay, env: s.env }),
        drainWaitingShipments({ queueDir: s.queueDir, relay, env: s.env }),
      ]);
      if (a.shipped + b.shipped !== 1 || Number(shipCalls) !== 1) {
        return fail('concurrent-ship-count', JSON.stringify({ a, b, shipCalls }));
      }

      // Also verify crash after recording 'shipped' receipt does not re-ship on restart
      const q2 = join(s.root, 'ship-queue-2');
      mkdirSync(q2, { recursive: true });
      const shippedItem: PendingShipment = {
        missionId: 'crash-after-ship', host: 'sim-spot', branch: 'capsule/crash', expectedHead: 'a'.repeat(40),
        repo: s.cwd, title: 'T', body: 'B', outputPath: join(s.root, 'out2'), targetOutputPath: join(s.root, 'target2'),
        enqueuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
        attempts: 1, state: 'shipped', receipt: { head: 'a'.repeat(40), url: 'https://hq.invalid/pull/502' },
      };
      writeFileSync(join(q2, 'crash-after-ship.json'), JSON.stringify(shippedItem));
      const replay = await runShipmentSender({ queueDir: q2, relay, env: s.env, sleep: async () => {} });
      if (replay.shipped !== 1 || Number(shipCalls) !== 1 || !readFileSync(shippedItem.outputPath, 'utf8').includes('pull/502')) {
        return fail('replayed-ship-called-hq', JSON.stringify({ replay, shipCalls }));
      }
      return { ok: true };
      } finally { rmSync(s.root, { recursive: true, force: true }); }
    },
  },
  {
    id: 'SHIP-WAITS-NOT-LOST-PROOF',
    title: 'HQ cannot open the PR now: the finished mission waits and ships later, and only an empty branch ends at once',
    async run() {
      for (const empty of [false, true]) {
        const s = setupSpot();
        try {
        const policy = loadHqRelayMissionPolicy();
        let why: string | null = empty ? 'nothing to ship: the branch is in main' : 'gh pr list: GitHub cooldown';
        let shipCalls = 0, asked = 0;
        const fetchRelay = makeRelayFetch({ isConfirmed: () => true, hqFails: () => { asked++; return why; }, onShip: () => { shipCalls++; } });
        const relay = { url: () => 'http://hq.invalid', token: () => 'sim', fetch: fetchRelay };
        await runMissionOutWorker(s.root, s.record.missionId, undefined, {
          relay: { env: s.env, relayPolicy, slotsDir: s.slotsDir, shipQueueDir: s.queueDir, relay, sleep: async () => {}, spawnSender: () => {} },
        });
        const after = s.store.read(s.record.missionId);
        if (empty) {
          if (after?.status !== 'failed' || !after.error?.includes('nothing to ship') || asked !== 1) return fail('empty-branch-waited', JSON.stringify({ after, asked }));
          continue;
        }
        if (after?.status !== 'running' || !after.shipmentWaiting || asked !== policy.shipAttempts) return fail('finished-work-lost', JSON.stringify({ after, asked }));
        // HQ's conductor reads this answer over ssh and gives the slot back on it
        let said = '';
        const program = new Command();
        registerMissionOutCommand(program, { stateRoot: () => s.root, write: text => { said += text; } });
        await program.parseAsync(['mission', 'status', s.record.missionId, '--json'], { from: 'user' });
        const view = JSON.parse(said) as { status?: string; shipmentWaiting?: boolean };
        if (view.status !== 'running' || view.shipmentWaiting !== true) return fail('waiting-not-said', said.slice(0, 300));
        const still = await runShipmentSender({ queueDir: s.queueDir, relay, env: s.env, sleep: async () => {}, maxPasses: 1 });
        if (still.waiting !== 1 || still.failed !== 0) return fail('waiting-work-dropped', JSON.stringify(still));
        why = null;
        const res = await runShipmentSender({ queueDir: s.queueDir, relay, env: s.env, sleep: async () => {} });
        const done = s.store.read(s.record.missionId);
        if (res.shipped !== 1 || shipCalls !== 1 || done?.status !== 'completed') return fail('not-shipped-once', JSON.stringify({ res, shipCalls, done }));
        } finally { rmSync(s.root, { recursive: true, force: true }); }
      }
      return { ok: true };
    },
  },
  {
    id: 'SHIP-QUEUE-ALWAYS-HAS-A-SENDER-PROOF',
    title: 'COREFIX-50954: work that comes in as the sender leaves is shipped, a dead sender is replaced on the next status read, and a confirmed PR is never called a failure',
    async run() {
      const s = setupSpot();
      try {
        const policy = loadHqRelayMissionPolicy();
        let why: string | null = 'gh pr list: GitHub cooldown', shipCalls = 0;
        let nowMs = Date.now();
        const now = () => nowMs;
        const hq = () => makeRelayFetch({ isConfirmed: () => true, hqFails: () => why, onShip: () => { shipCalls++; } });
        const relay = { url: () => 'http://hq.invalid', token: () => 'sim', fetch: hq() };
        const sender = { queueDir: s.queueDir, relay, env: s.env, now, sleep: async () => {} };
        let n = 0;
        const waits = async () => {
          writeFileSync(join(s.cwd, `work-${++n}.txt`), 'work\n'); // each mission has something of its own to ship
          rmSync(join(s.cwd, 'greeting.txt'), { force: true });
          const record = s.store.create({ agent: 'acp-hq-relay', cwd: s.cwd, prompt: 'Ship greeting.', outputPath: join(s.root, `out-${n}`), targetOutputPath: join(s.root, `target-${n}`) });
          await runMissionOutWorker(s.root, record.missionId, undefined, { relay: { env: s.env, relayPolicy, slotsDir: s.slotsDir, shipQueueDir: s.queueDir, relay: { ...relay, fetch: hq() }, now, sleep: async () => {}, spawnSender: () => {} } });
          const entry = join(s.queueDir, `${record.missionId}.json`);
          if (!existsSync(entry)) throw new Error(`mission ${n} did not wait: ${JSON.stringify(s.store.read(record.missionId))}`);
          return { id: record.missionId, entry, item: JSON.parse(readFileSync(entry, 'utf8')) as PendingShipment };
        };
        /** What HQ's conductor reads each turn, with the sender it starts run to its end here. */
        const status = async (id: string) => {
          let said = '', started = 0;
          const run: Promise<unknown>[] = [];
          const program = new Command();
          registerMissionOutCommand(program, { stateRoot: () => s.root, write: text => { said += text; }, startShipmentSender: () => { started++; run.push(runShipmentSender({ ...sender, maxPasses: 1 })); } });
          await program.parseAsync(['mission', 'status', id, '--json'], { from: 'user' });
          await Promise.all(run);
          return { ...(JSON.parse(said) as { status?: string }), started };
        };

        // ① the queue was empty at the last look; the work comes in before the lock is let go, and its own sender finds the lock held
        const late = await waits();
        why = null;
        rmSync(late.entry);
        let once = true, own: unknown = null;
        await runShipmentSender({ ...sender, beforeRelease: () => {
          if (!once) return;
          once = false; writeFileSync(late.entry, JSON.stringify(late.item)); own = runShipmentSender(sender);
        } });
        const left = await (own as unknown as Promise<{ shipped: number }>);
        if (left.shipped !== 0 || shipCalls !== 1 || s.store.read(late.id)?.status !== 'completed') return fail('work-left-in-the-queue', JSON.stringify({ left, shipCalls, status: s.store.read(late.id)?.status }));

        // ② the sender died and left its lock: the next status read starts another one, and the work is shipped
        const dead = Bun.spawnSync(['true']).pid;
        why = 'gh pr list: GitHub cooldown';
        const orphan = await waits();
        writeFileSync(join(s.queueDir, 'sender.lock'), `${dead}:gone\n`);
        why = null;
        const revived = await status(orphan.id);
        if (revived.started !== 1 || s.store.read(orphan.id)?.status !== 'completed') return fail('dead-sender-not-replaced', JSON.stringify({ revived, now: s.store.read(orphan.id) }));

        // ③ no sender until the entry expired: the mission ends with the reason, and does not wait for ever
        why = 'gh pr list: GitHub cooldown';
        const old = await waits();
        nowMs += policy.shipWaitMaxMs + 1000;
        await status(old.id);
        const expired = s.store.read(old.id);
        if (expired?.status !== 'failed' || !expired.error?.includes('GitHub cooldown')) return fail('expired-work-still-waits', JSON.stringify(expired));

        // ④ HQ opened the PR and this host could not record it: the receipt stays, the mission is not failed, and HQ is not asked twice
        const paid = await waits();
        why = null;
        const before = shipCalls;
        mkdirSync(paid.item.targetOutputPath); // the answer cannot be moved to its place
        const held = await runShipmentSender({ ...sender, maxPasses: 1 });
        const kept = JSON.parse(readFileSync(paid.entry, 'utf8')) as PendingShipment;
        if (held.failed !== 0 || held.waiting !== 1 || kept.state !== 'shipped' || !kept.receipt || s.store.read(paid.id)?.status !== 'running') return fail('confirmed-shipment-lost', JSON.stringify({ held, state: kept.state, now: s.store.read(paid.id) }));
        rmSync(paid.item.targetOutputPath, { recursive: true });
        await status(paid.id);
        const recorded = s.store.read(paid.id);
        if (recorded?.status !== 'completed' || shipCalls !== before + 1 || existsSync(paid.entry)) return fail('receipt-not-recorded-later', JSON.stringify({ recorded, asked: shipCalls - before }));

        // ⑤ the lease of this host is gone: nothing was asked of HQ, so nothing is «unknown» — it waits
        why = 'gh pr list: GitHub cooldown';
        const bare = await waits();
        const idle = await runShipmentSender({ ...sender, relay: { ...relay, token: () => undefined }, maxPasses: 1 });
        if (idle.waiting !== 1 || idle.failed !== 0 || s.store.read(bare.id)?.status !== 'running') return fail('no-lease-lost-the-work', JSON.stringify(idle));
        if (bare.item.relayUrl !== 'http://hq.invalid') return fail('relay-address-not-kept', JSON.stringify(bare.item.relayUrl ?? null));

        // ⑥ the entry itself is gone: the mission says so
        rmSync(bare.entry);
        const lost = await status(bare.id);
        if (lost.started !== 0 || !s.store.read(bare.id)?.error?.includes('queue entry is gone')) return fail('missing-entry-waits', JSON.stringify(s.store.read(bare.id)));

        // ⑦ HQ opened the PR in the mission's own ask, and then something of this host fails: no answer came back, the receipt cannot be
        // written, the result cannot be put in its place. Each time the mission waits, and the next ask gets the same PR.
        for (const broken of ['answer', 'receipt', 'result'] as const) {
          why = null;
          const record = s.store.create({ agent: 'acp-hq-relay', cwd: s.cwd, prompt: 'Ship greeting.', outputPath: join(s.root, `o-${broken}`), targetOutputPath: join(s.root, `t-${broken}`) });
          writeFileSync(join(s.cwd, `work-${broken}.txt`), 'work\n');
          rmSync(join(s.cwd, 'greeting.txt'), { force: true });
          const inWay = broken === 'receipt' ? record.outputPath : broken === 'result' ? record.targetOutputPath : null;
          const answer = hq();
          const fetchOnce = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
            const r = await answer(input, init);
            if (!String(input).endsWith('/ship-mission')) return r;
            if (inWay) mkdirSync(join(inWay, 'x'), { recursive: true }); else throw new Error('socket closed');
            return r;
          }) as typeof fetch;
          let handed = 0;
          await runMissionOutWorker(s.root, record.missionId, undefined, { relay: { env: s.env, relayPolicy, slotsDir: s.slotsDir, shipQueueDir: s.queueDir, relay: { ...relay, fetch: fetchOnce }, now, sleep: async () => {}, spawnSender: () => { handed++; } } });
          const after = s.store.read(record.missionId);
          if (after?.status !== 'running' || !after.shipmentWaiting || handed !== 1) return fail(`shipped-work-failed-${broken}`, JSON.stringify({ after, handed }));
          if (inWay) rmSync(inWay, { recursive: true });
          const asks: number = shipCalls;
          await status(record.missionId);
          const end = s.store.read(record.missionId);
          if (end?.status !== 'completed' || !readFileSync(record.targetOutputPath, 'utf8').includes('/pull/501') || shipCalls !== asks + (inWay ? 0 : 1)) return fail(`shipped-work-not-finished-${broken}`, JSON.stringify({ end, asks: shipCalls - asks }));
        }

        // ⑧ the worker died right after HQ was asked: the entry stands at `sending`, and nothing marked the mission as waiting
        why = 'gh pr list: GitHub cooldown';
        const cut = await waits();
        why = null;
        writeFileSync(cut.entry, JSON.stringify({ ...cut.item, state: 'sending' }));
        const file = join(s.root, 'agent-missions', `${cut.id}.json`);
        const { shipmentWaiting: _mark, ...unmarked } = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
        writeFileSync(file, JSON.stringify({ ...unmarked, workerPid: dead }));
        await status(cut.id);
        if (s.store.read(cut.id)?.status !== 'completed') return fail('dead-worker-lost-its-entry', JSON.stringify(s.store.read(cut.id)));

        // ⑨ HQ has the PR, the answer never reached the disk, and the entry expired before a sender looked: HQ is asked before anything is
        // called a failure. While HQ cannot say, the mission stays, and no sender runs for it between the status reads.
        why = 'gh pr list: GitHub cooldown';
        const late2 = await waits();
        writeFileSync(late2.entry, JSON.stringify({ ...late2.item, state: 'sending' }));
        nowMs += policy.shipWaitMaxMs + 1000;
        const mute = await runShipmentSender(sender); // it ends by itself, although HQ cannot say yet
        if (mute.failed !== 0 || s.store.read(late2.id)?.status !== 'running') return fail('unknown-called-a-failure', JSON.stringify({ mute, now: s.store.read(late2.id) }));
        why = null;
        const had = shipCalls;
        await status(late2.id);
        if (s.store.read(late2.id)?.status !== 'completed' || shipCalls !== had + 1) return fail('expired-pr-not-asked-for', JSON.stringify(s.store.read(late2.id)));

        // ⑪ an ask got no answer and HQ may hold the PR; the next ask is refused (4xx). A refusal speaks for its own ask only, so the work
        // waits, and the ask after it gets the PR. Without a lost answer before it, the same refusal ends the mission as before.
        for (const unanswered of [true, false]) {
          why = 'gh pr list: GitHub cooldown';
          const asked = await waits();
          if (unanswered) writeFileSync(asked.entry, JSON.stringify({ ...asked.item, unanswered: true }));
          why = null;
          const denied = (async () => Response.json({ error: { code: 'unauthorized' } }, { status: 401 })) as unknown as typeof fetch;
          const no = await runShipmentSender({ ...sender, relay: { ...relay, fetch: denied }, maxPasses: 1 });
          if (no.failed !== (unanswered ? 0 : 1) || s.store.read(asked.id)?.status !== (unanswered ? 'running' : 'failed')) return fail('refusal-after-a-lost-answer', JSON.stringify({ unanswered, no, now: s.store.read(asked.id) }));
          if (!unanswered) continue;
          await status(asked.id);
          if (s.store.read(asked.id)?.status !== 'completed') return fail('lost-answer-not-asked-for-again', JSON.stringify(s.store.read(asked.id)));
        }

        // ⑩ HQ opened the PR, and this host could write neither the entry nor the receipt; then the PR was merged or closed. HQ's real ship
        // door is asked again: the same PR is the receipt, and no second one is opened.
        const door = realHq(s);
        for (const ended of ['MERGED', 'CLOSED'] as const) {
          writeFileSync(join(s.cwd, `work-${ended}.txt`), 'work\n');
          rmSync(join(s.cwd, 'greeting.txt'), { force: true });
          const record = s.store.create({ agent: 'acp-hq-relay', cwd: s.cwd, prompt: 'Ship greeting.', outputPath: join(s.root, `o-${ended}`), targetOutputPath: join(s.root, `t-${ended}`) });
          const entry = join(s.queueDir, `${record.missionId}.json`), opened = door.prs.length;
          const said: string[] = [];
          let broken = true, onDisk = '';
          why = null;
          const answer = hq();
          const real = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
            if (!String(input).endsWith('/ship-mission')) return answer(input, init);
            const got = door.ship(JSON.parse(String(init?.body)) as Parameters<typeof door.ship>[0]);
            said.push(got.ok ? got.url! : got.detail);
            if (broken) { onDisk = readFileSync(entry, 'utf8'); rmSync(entry); mkdirSync(join(entry, 'x'), { recursive: true }); mkdirSync(join(record.outputPath, 'x'), { recursive: true }); }
            return got.ok ? Response.json({ head: got.head, url: got.url }) : Response.json({ error: { code: 'shipment-worker-failed', detail: got.detail } }, { status: 502 });
          }) as typeof fetch;
          await runMissionOutWorker(s.root, record.missionId, undefined, { relay: { env: s.env, relayPolicy, slotsDir: s.slotsDir, shipQueueDir: s.queueDir, relay: { ...relay, fetch: real }, now, sleep: async () => {}, spawnSender: () => {} } });
          if (s.store.read(record.missionId)?.status !== 'running' || (JSON.parse(onDisk || '{}') as PendingShipment).state !== 'sending') return fail(`two-writes-failed-${ended}`, JSON.stringify({ said, onDisk, now: s.store.read(record.missionId) }));
          for (const path of [entry, record.outputPath]) rmSync(path, { recursive: true });
          writeFileSync(entry, onDisk); broken = false;   // what the disk held all along
          door.end(ended);
          await runShipmentSender({ ...sender, relay: { ...relay, fetch: real }, maxPasses: 1 });
          const end = s.store.read(record.missionId);
          if (end?.status !== 'completed' || said.length !== 2 || said[0] !== said[1] || door.prs.length !== opened + 1 || !readFileSync(record.targetOutputPath, 'utf8').includes(said[0]!)) return fail(`ended-pr-not-the-receipt-${ended}`, JSON.stringify({ said, prs: door.prs.length - opened, end }));
        }
        return { ok: true };
      } finally { rmSync(s.root, { recursive: true, force: true }); }
    },
  },
];
