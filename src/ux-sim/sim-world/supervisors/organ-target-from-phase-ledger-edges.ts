// ORGAN-TARGET-FROM-PHASE-LEDGER-EDGES — Real TRAIN-MANAGER ticks (its primary KPI is the land rate, the one the phase ledger sets; BRD's is the
// roster depth since #60478) via runCoordinatorTickCli fall back to YAML target on
// missing/expired/corrupted phase ledgers, keep consumer mail <= 1 across N consecutive below-threshold ticks,
// and perform zero writes outside the temporary stateRoot.
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { situationDir } from '../../../kit/liaison/live.js';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveCaps, livePhasePolicy, phaseLedgerPath, standingTargets } from '../../../kit/op-phase/live.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { world } from '../../../loop-agent/v3/rights-turn-kind.fixture.js';
import { appendOnce } from '../../../msg/hand-raise-ladder.js';
import { openMsgStore, type MessageEnvelope } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type MessageIntent = NonNullable<MessageEnvelope['intent']>;

function messageIntent(kind: string): MessageIntent {
  if (kind === 'request' || kind === 'decision' || kind === 'alert' || kind === 'info') return kind;
  return 'info';
}

function snapshotFiles(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(dir)) return out;
  const walk = (cur: string) => {
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      const full = join(cur, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const st = statSync(full);
        out.set(full, `${st.size}:${st.mtimeMs}`);
      }
    }
  };
  walk(dir);
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ORGAN-TARGET-FROM-PHASE-LEDGER-EDGES',
    title: 'Real TRAIN-MANAGER ticks via runCoordinatorTickCli fall back to YAML target on missing/expired/corrupted phase ledgers, dedup consumer mail, and never write outside stateRoot',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'temp-state');
      const outsideRoot = join(ctx.universeRoot, 'outside-state');
      mkdirSync(root, { recursive: true });
      mkdirSync(outsideRoot, { recursive: true });

      const sitDir = situationDir(root);
      mkdirSync(sitDir, { recursive: true });
      const msgDbPath = join(root, 'msg.sqlite');

      const postToStore = (key: string, to: string, body: string, kind = 'request'): number | null => {
        const store = openMsgStore(msgDbPath);
        try {
          const w = appendOnce(store, key, () => ({ from: 'TRAIN-MANAGER', to, body, kind, intent: messageIntent(kind), refs: [key.slice(0, 200)] }));
          return w.fresh ? w.mail.id : null;
        } finally {
          store.close();
        }
      };

      const outsideBefore = snapshotFiles(outsideRoot);

      const tickLand = async (lands: number, at: Date) => {
        writeFileSync(join(sitDir, 'situation.json'), JSON.stringify({
          at: at.toISOString(),
          landsPerH: lands,
          readyCells: 25,
        }));
        const w = world({
          root,
          ready: 25,
          claims: lands,
          turn: [JSON.stringify({ summary: 'cell-body', commands: [{ cmd: 'cell-body', version: '0.4.27', cell: 'X', body: 'y' }] })],
        });
        const ports: Partial<CoordinatorTickPorts> = {
          stateRoot: root,
          now: at,
          agentPorts: async (card) => ({
            memory: fileAgentMemory(root, card.id, card.supervisor),
            llm: null,
            post: (key, to, body, kind) => postToStore(key, to, body, kind),
            beat: () => {},
            close: () => {},
          }),
          loadBody: async () => w.body,
          nodeRunners: () => ({ 'risk-report.respond': async () => 'ok' as const }),
          replacedTab: () => null,
          inboxPass: async () => null,
          flushSpeakers: async () => {},
          staleSec: () => undefined,
          mail: (key, m) => { postToStore(key, m.to, m.body, 'request'); },
          print: () => {},
          setExitCode: () => {},
          talkStore: () => null,
        };
        const prev = process.env.ELANOUS_STATE_DIR;
        process.env.ELANOUS_STATE_DIR = outsideRoot;
        try {
          await runCoordinatorTickCli({ id: 'train-manager' }, ports);
        } finally {
          if (prev === undefined) delete process.env.ELANOUS_STATE_DIR;
          else process.env.ELANOUS_STATE_DIR = prev;
        }
        return JSON.parse(readFileSync(join(root, 'loop-agents/train-manager/last-tick.json'), 'utf8')) as {
          kpiLine: string;
          kpiOk: boolean | null;
          flowKpiOk: boolean | null;
          breach: string | null;
          escalated: boolean;
        };
      };

      const t0 = new Date('2026-12-25T01:00:00Z');

      // 1. Missing phase ledger -> YAML default target (50). 35 < 50 -> breach.
      const missingTick = await tickLand(35, t0);
      ctx.recorder.event('edges.missing', missingTick);
      if (missingTick.kpiLine !== 'lands_per_hour 35 /h (target ≥ 50)' || missingTick.kpiOk !== false) {
        return simWorldFailure('Missing phase ledger must fall back to YAML default target 50', JSON.stringify(missingTick));
      }

      // 2. Active ACCEL --land 30 -> 35 >= 30 -> met (proves ledger overrides when valid).
      const policy = livePhasePolicy();
      const activeSet = decideSet(
        { phase: 'ACCEL', land: 30, budgets: {}, by: 'OP', why: 'Test active phase', untilMs: t0.getTime() + 10 * 60_000 },
        policy,
        standingTargets(),
        liveCaps(policy),
        new Date(t0.getTime() - 60_000),
      );
      if (!activeSet.ok) return simWorldFailure('Active phase set refused', JSON.stringify(activeSet));
      appendRow(root, activeSet.row);

      const activeTick = await tickLand(35, t0);
      ctx.recorder.event('edges.active', activeTick);
      if (activeTick.kpiLine !== 'lands_per_hour 35 /h (target ≥ 30)' || activeTick.kpiOk !== true) {
        return simWorldFailure('Active ACCEL phase must set the land target to 30', JSON.stringify(activeTick));
      }

      // 3. Expired phase ledger (t0 + 20m > 10m TTL) -> falls back to YAML default target 50.
      const expiredAt = new Date(t0.getTime() + 20 * 60_000);
      const expiredTick = await tickLand(35, expiredAt);
      ctx.recorder.event('edges.expired', expiredTick);
      if (expiredTick.kpiLine !== 'lands_per_hour 35 /h (target ≥ 50)' || expiredTick.kpiOk !== false) {
        return simWorldFailure('Expired phase ledger must fall back to YAML default target 50', JSON.stringify(expiredTick));
      }

      // 4. Corrupted phase ledger -> falls back to YAML default target 50.
      writeFileSync(phaseLedgerPath(root), '{"v":1,"type":"desired","phase":"ACCEL"\n{not-json\n{"broken":true}\n');
      const corruptedAt = new Date(expiredAt.getTime() + 5 * 60_000);
      const corruptedTick = await tickLand(35, corruptedAt);
      ctx.recorder.event('edges.corrupted', corruptedTick);
      if (corruptedTick.kpiLine !== 'lands_per_hour 35 /h (target ≥ 50)' || corruptedTick.kpiOk !== false) {
        return simWorldFailure('Corrupted phase ledger must fall back to YAML default target 50', JSON.stringify(corruptedTick));
      }

      // 5. N consecutive below-threshold flow ticks -> consumer mail <= 1.
      // Reset ledger & memory cleanly for the consecutive-ticks check.
      rmSync(phaseLedgerPath(root), { force: true });
      const mem = fileAgentMemory(root, 'train-manager', 'OP');
      mem.writeState({ ...mem.readState(), kpiOk: true, breachSince: null });

      const tSeq0 = new Date('2026-12-25T02:00:00Z');
      const seqOffsetsMin = [0, 35, 65, 95];
      const seqResults = [];
      for (const offset of seqOffsetsMin) {
        const res = await tickLand(8, new Date(tSeq0.getTime() + offset * 60_000));
        seqResults.push(res);
      }
      const store = openMsgStore(msgDbPath);
      const allMail = store.listAfter(0, 50);
      store.close();
      ctx.recorder.event('edges.consecutive', { seqResults, mailCount: allMail.length, mailKeys: allMail.map(m => m.refs) });
      if (seqResults.some(r => r.kpiOk !== false || r.kpiLine !== 'lands_per_hour 8 /h (target ≥ 50)')) {
        return simWorldFailure('Every consecutive below-threshold tick must record kpiOk false against target 50', JSON.stringify(seqResults));
      }
      if (allMail.length > 1) {
        return simWorldFailure(`Consumer mail across ${seqOffsetsMin.length} consecutive below-threshold ticks must be <= 1`, JSON.stringify({ mailCount: allMail.length, allMail }));
      }

      // 6. Zero writes outside temporary stateRoot.
      const outsideAfter = snapshotFiles(outsideRoot);
      const outsideDiff: string[] = [];
      for (const [k, v] of outsideAfter) {
        if (outsideBefore.get(k) !== v) outsideDiff.push(k);
      }
      ctx.recorder.event('edges.outside-writes', { count: outsideDiff.length, files: outsideDiff });
      if (outsideDiff.length > 0) {
        return simWorldFailure('runCoordinatorTickCli must not write outside temporary stateRoot', JSON.stringify(outsideDiff));
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 0 });
      return { ok: true };
    },
  },
];
