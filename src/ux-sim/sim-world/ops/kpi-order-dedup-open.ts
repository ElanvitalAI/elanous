// KPI-ORDER-DEDUP-OPEN — OP CEO ticks update an open KPI breach order in-thread instead of creating a new order every 30 min
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildLiveTick, runCeoTick } from '../../../kit/op-mandate/live.js';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { overdueAsks, readPrescriptionMailPolicy } from '../../../kit/mail-door/prescription-mail.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000;

function touchAllUp(stateRoot: string, mandate: ReturnType<typeof loadMandate>, atMs: number) {
  const touch = (rel: string, ageMin = 1) => {
    const p = join(stateRoot, rel);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, JSON.stringify({ at: new Date(atMs - ageMin * MIN).toISOString(), status: 'responsive' }));
    const sec = (atMs - ageMin * MIN) / 1000;
    utimesSync(p, sec, sec);
  };
  for (const rel of mandate.inputs.guardian_diagnosis?.files ?? []) if (rel) touch(rel);
  for (const rel of mandate.inputs.hq_health?.files ?? []) if (rel) touch(rel);
  for (const rel of Object.values(mandate.inputs.elan_reports?.elans ?? {})) if (rel) touch(`loop-agents/${rel}`);
  const opThink = mandate.op_think;
  if (opThink) {
    const opPath = join(stateRoot, opThink);
    if (!existsSync(opPath)) {
      mkdirSync(join(opPath, '..'), { recursive: true });
      writeFileSync(opPath, JSON.stringify({
        at: new Date(atMs - MIN).toISOString(),
        accountable: mandate.accountable,
        observe: { complete: true, missing: [] },
        deviations: [],
        cognize: { l4: null, l5: null, l6: null },
        heal: null,
        missingOrgans: [],
        verify: null,
      }) + '\n');
    }
    const sec = (atMs - MIN) / 1000;
    utimesSync(opPath, sec, sec);
  }
}

function argVal(argv: readonly string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'KPI-ORDER-DEDUP-OPEN',
    title: 'OP CEO ticks update an open KPI breach order in-thread instead of creating a new order every 30 min',
    async run(ctx) {
      const root = join(ctx.universeRoot, `kpi-order-dedup-open-s${ctx.seed}`);
      rmSync(root, { recursive: true, force: true });
      const stateRoot = join(root, 'state');
      const hqRoot = join(root, 'hq');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(hqRoot, { recursive: true });

      const mandate = loadMandate();
      let nowMs = Date.parse('2026-12-22T00:00:00.000Z') + (ctx.seed - 1) * MIN;
      const store = new MsgStore(join(stateRoot, 'msg.db'), { now: () => new Date(nowMs) });
      try {
        const spawn = (argv: readonly string[]) => {
          if (argv[0] === 'msg' && argv[1] === 'post') {
            const from = argVal(argv, '--from') ?? 'OP';
            const to = argVal(argv, '--to') ?? 'COS';
            const kind = argVal(argv, '--kind') ?? 'notice';
            const replyToRaw = argVal(argv, '--reply-to');
            const body = argVal(argv, '--body') ?? '';
            const posted = store.post({
              from,
              to,
              kind,
              ...(replyToRaw ? { replyTo: Number(replyToRaw) } : {}),
              body,
              ...(kind === 'request' ? { deadlineAt: new Date(nowMs + 30 * MIN).toISOString() } : {}),
            }, { dedupe: false });
            return { status: 0, stdout: `#${posted.id}`, stderr: '' };
          }
          if (argv[0] === 'msg' && argv[1] === 'list' && argv.includes('--thread')) {
            const id = Number(argVal(argv, '--thread'));
            const rows = store.db.query('SELECT id, sender AS "from", body, created_at AS createdAt FROM msg_messages WHERE id = ? OR reply_to = ? ORDER BY id ASC').all(id, id);
            return { status: 0, stdout: JSON.stringify(rows), stderr: '' };
          }
          if (argv[0] === 'fed' && argv[1] === 'kpi') {
            return { status: 0, stdout: JSON.stringify({ landedPerHour: 50, aux: { greens: 0 } }), stderr: '' };
          }
          if (argv[0] === 'side' && argv[1] === 'ls') return { status: 0, stdout: JSON.stringify({ panes: [] }), stderr: '' };
          if (argv[0] === 'phase' && argv[1] === 'show') return { status: 0, stdout: JSON.stringify({ active: null }), stderr: '' };
          if (argv[0] === 'work' && argv[1] === 'workers') return { status: 0, stdout: JSON.stringify({ workers: [] }), stderr: '' };
          return { status: 0, stdout: 'null', stderr: '' };
        };

        const runTick = async (staleTrainManager = false) => {
          touchAllUp(stateRoot, mandate, nowMs);
          if (staleTrainManager) {
            const p = join(stateRoot, 'loop-agents', mandate.inputs.elan_reports!.elans!['TRAIN-MANAGER']!);
            const sec = (nowMs - 60 * MIN) / 1000;
            if (existsSync(p)) utimesSync(p, sec, sec);
          }
          let ticks = 0;
          const io = {
            root: stateRoot,
            hqRoot,
            nowMs,
            clock: () => { ticks += 10; return ticks; },
            spawn,
            ps: () => '',
            cwds: () => [] as string[],
            git: () => null,
            loadPerCpu: () => 0.2,
            start: () => ({ pid: 1000, exited: new Promise<number | null>(() => {}), unref: () => {}, tail: () => '' }),
          };
          const built = await buildLiveTick(io);
          return runCeoTick({
            root: stateRoot,
            nowMs,
            version: '0.4.24',
            door: built.door,
            detach: built.detach,
            ports: built.ports,
            mandate: built.mandate,
            noReader: built.noReader,
            decide: built.decide,
          });
        };

        // Tick 1 (T+0m): greens 0/10 -> creates initial open order #1 (kind=request)
        const r1 = await runTick();
        // Tick 2 (T+30m): same unresolved greens 0/10 -> must update #1 in-thread (order-update), NOT create a 2nd request
        nowMs += 30 * MIN;
        const r2 = await runTick();
        // Tick 3 (T+180m, past 120m cooldown, with another deviation as top): greens 0/10 in `also` still updates #1 instead of creating a new order
        nowMs += 150 * MIN;
        const r3 = await runTick(true);

        const requestsBeforeReply = (store.db.query("SELECT id FROM msg_messages WHERE sender = 'OP' AND recipient = 'COS' AND kind = 'request' ORDER BY id ASC").all() as { id: number }[]).map(x => x.id);
        const updates = store.db.query("SELECT id, reply_to AS replyTo, kind, body FROM msg_messages WHERE sender = 'OP' AND recipient = 'COS' AND kind = 'notice' ORDER BY id ASC").all() as { id: number; replyTo: number | null; kind: string; body: string }[];
        const pmPolicy = readPrescriptionMailPolicy()!;
        const overdue = overdueAsks(store.db, pmPolicy, new Date(nowMs + 35 * MIN));

        ctx.recorder.event('kpi-order-dedup-open', {
          seed: ctx.seed,
          r1Door: r1.heal?.door,
          r1MsgId: r1.heal?.msgId,
          r2Door: r2.heal?.door,
          r2MsgId: r2.heal?.msgId,
          r3AlsoDoors: r3.also?.map(h => ({ key: h.key, door: h.door, msgId: h.msgId })),
          requestsBeforeReply,
          updatesCount: updates.length,
          overdueCount: overdue.length,
        });
        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 3, costUsd: 0, timeMs: 30 });

        if (requestsBeforeReply.length !== 1) {
          return simWorldFailure('duplicate-kpi-requests', `expected 1 request order before reply, got ${requestsBeforeReply.length}: ${JSON.stringify(requestsBeforeReply)}`);
        }
        if (r2.heal?.door !== 'order-update' || r2.heal?.msgId !== requestsBeforeReply[0]) {
          return simWorldFailure('tick2-not-updated', `expected tick 2 order-update for #${requestsBeforeReply[0]}, got ${JSON.stringify(r2.heal)}`);
        }
        const r3Kpi = r3.also?.find(h => h.key === 'kpi-below-target:greens_per_hour');
        if (r3Kpi?.door !== 'order-update' || r3Kpi?.msgId !== requestsBeforeReply[0]) {
          return simWorldFailure('tick3-not-updated', `expected tick 3 also order-update for #${requestsBeforeReply[0]}, got ${JSON.stringify(r3Kpi)}`);
        }
        if (updates.length !== 2 || updates.some(u => u.replyTo !== requestsBeforeReply[0] || !u.body.includes(`#${requestsBeforeReply[0]}`))) {
          return simWorldFailure('thread-updates-mismatch', `expected 2 threaded notice updates on #${requestsBeforeReply[0]}, got ${JSON.stringify(updates)}`);
        }
        if (overdue.length !== 1) {
          return simWorldFailure('overdue-count-mismatch', `expected 1 overdue ask, got ${overdue.length}`);
        }

        // Tick 4 (T+210m): COS replies to #1 (closing it); unresolved greens 0/10 may now open a new order #2
        nowMs += 30 * MIN;
        store.post({ from: 'COS', to: 'OP', kind: 'reply', replyTo: requestsBeforeReply[0]!, body: 'working on judge throughput' }, { dedupe: false });
        const r4 = await runTick();
        const requestsAfterReply = (store.db.query("SELECT id FROM msg_messages WHERE sender = 'OP' AND recipient = 'COS' AND kind = 'request' ORDER BY id ASC").all() as { id: number }[]).map(x => x.id);
        if (r4.heal?.door !== 'order' || requestsAfterReply.length !== 2) {
          return simWorldFailure('closed-order-did-not-reopen', `expected new order after COS reply, got door=${r4.heal?.door}, requests=${JSON.stringify(requestsAfterReply)}`);
        }

        return { ok: true };
      } finally {
        store.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
