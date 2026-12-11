import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { liveTrainStall, requestTrainRestart, trainStallPaths } from '../../../kit/train-stall/live.js';
import { createBody } from '../../../loop-agent/bodies/train-manager.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

const MINUTE_MS = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-PROGRESS-20M-DEADLOCK',
  title: 'Live train monitoring opens one incident for an inherited queue-lock stall',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, `no-progress-deadlock-s${ctx.seed}-`));
    try {
      const servePid = 6100 + ctx.seed;
      const holderPid = 6200 + ctx.seed;
      const trainDir = join(root, 'land-graph', 'train');
      const procRoot = join(root, 'proc');
      mkdirSync(trainDir, { recursive: true });
      mkdirSync(join(procRoot, String(servePid), 'fd'), { recursive: true });
      mkdirSync(join(procRoot, String(holderPid), 'fd'), { recursive: true });

      const env: NodeJS.ProcessEnv = {
        ...process.env,
        LAND_TRAIN_QUEUE: join(trainDir, 'hq-lane'),
        LAND_TRAIN_QUEUE_LOCK: join(trainDir, 'hq-lane.queue.lk'),
        LAND_TRAIN_PROC_ROOT: procRoot,
      };
      const paths = trainStallPaths(root, env);
      writeFileSync(paths.queueLock, '');
      writeFileSync(join(procRoot, String(holderPid), 'status'), `Name:\tgit\nPPid:\t${servePid}\n`);
      symlinkSync(paths.queueLock, join(procRoot, String(servePid), 'fd', '8'));
      symlinkSync(paths.queueLock, join(procRoot, String(holderPid), 'fd', '8'));

      const baseMs = Date.parse('2026-12-09T02:00:00.000Z') + ctx.seed * MINUTE_MS;
      writeFileSync(paths.ledger, JSON.stringify({ at: new Date(baseMs).toISOString(), pr: 44100 + ctx.seed, head: 'a'.repeat(40), mode: 'live', event: 'landed' }) + '\n');
      writeFileSync(paths.queue, '44201|head-a\n44202|head-b\n');
      writeFileSync(paths.trainLedger, JSON.stringify({ at: new Date(baseMs + 5 * MINUTE_MS).toISOString(), event: 'train.serve-pick', pid: servePid }) + '\n');

      const card = loadCard('train-manager');
      const memory = fileAgentMemory(root, card.id, card.supervisor);
      const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
      const body = createBody({ stateRoot: root, card }, {
        readLedger: () => [],
        listPrs: async () => [],
        policy: () => null,
        post: () => null,
        trainStall: () => liveTrainStall(root, paths),
        restartTrain: (now = new Date()) => requestTrainRestart(root, now, paths),
      });
      const policy = loadIncidentPolicy().policy;
      if (!policy) return { ok: false, reason: 'Incident policy failed to load', diff: 'incident policy missing' };
      const io = { stateRoot: root, policy };

      ctx.recorder.step('below-20m');
      await tickAgent(card, body, ports, new Date(baseMs + 19 * MINUTE_MS));
      const before = readIncidents(io);

      ctx.recorder.step('at-20m');
      await tickAgent(card, body, ports, new Date(baseMs + 20 * MINUTE_MS));
      const atDeadline = readIncidents(io);

      ctx.recorder.step('dedupe-25m');
      await tickAgent(card, body, ports, new Date(baseMs + 25 * MINUTE_MS));
      const deduped = readIncidents(io);

      ctx.recorder.step('reset-on-landing');
      unlinkSync(join(procRoot, String(holderPid), 'fd', '8'));
      unlinkSync(join(procRoot, String(servePid), 'fd', '8'));
      writeFileSync(
        paths.ledger,
        [
          JSON.stringify({ at: new Date(baseMs).toISOString(), pr: 44100 + ctx.seed, head: 'a'.repeat(40), mode: 'live', event: 'landed' }),
          JSON.stringify({ at: new Date(baseMs + 26 * MINUTE_MS).toISOString(), pr: 44201, head: 'b'.repeat(40), mode: 'live', event: 'landed' }),
        ].join('\n') + '\n',
      );
      await tickAgent(card, body, ports, new Date(baseMs + 27 * MINUTE_MS));
      const afterReset = readIncidents(io);

      ctx.recorder.event('train.no-progress-deadlock', {
        seed: ctx.seed,
        beforeCount: before.length,
        deadlineCount: atDeadline.length,
        dedupedCount: deduped.length,
        detail: atDeadline[0]?.meta.detail ?? null,
        afterResetState: afterReset[0]?.state ?? null,
      });

      if (
        before.length !== 0 ||
        atDeadline.length !== 1 ||
        atDeadline[0]!.key !== 'train-no-progress' ||
        atDeadline[0]!.state !== 'detected' ||
        !atDeadline[0]!.meta.detail.includes('train.serve-pick') ||
        !atDeadline[0]!.meta.detail.includes(new Date(baseMs + 5 * MINUTE_MS).toISOString()) ||
        !atDeadline[0]!.meta.detail.includes(String(holderPid)) ||
        !atDeadline[0]!.meta.detail.includes(`serve:${servePid}`) ||
        deduped.length !== 1 ||
        deduped[0]!.detectedAt !== atDeadline[0]!.detectedAt ||
        afterReset.length !== 1 ||
        afterReset[0]!.state !== 'resolved'
      ) {
        return {
          ok: false,
          reason: 'Live train no-progress incident contract failed',
          diff: JSON.stringify({ before, atDeadline, deduped, afterReset }),
        };
      }
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
