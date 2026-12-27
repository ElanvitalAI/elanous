// REHEARSAL-STARTS-BY-ITSELF — the rehearsal of the next release starts once by itself in the evening before the cut
// Drives the real release-rocket body + liveDeps + release-graph-knob + createRehearsal in an isolated universe under ctx.universeRoot.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { createBody as releaseRocketBody, liveDeps as rocketLiveDeps } from '../../../loop-agent/bodies/release-rocket.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import { createRun, loadRun, rehearsalKey, saveRun } from '../../../release-loop/release-graph-exec.js';
import { releaseGraphConfigPath } from '../../../release-loop/release-graph-knob.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['0.4.27', '0.4.28'],
  ['0.4.28', '0.4.29'],
  ['0.9.9', '1.0.0'],
  ['0.3.99', '0.4.1'],
  ['0.4.9', '0.4.10'],
];
const MIN = 60_000;

function makePorts(stateRoot: string, card: ReturnType<typeof loadCard>): { ports: AgentPorts; posts: string[] } {
  const memory = fileAgentMemory(join(stateRoot, 'agents'), card.id, card.supervisor);
  const posts: string[] = [];
  const ports: AgentPorts = {
    memory,
    post: (key) => { posts.push(key); return posts.length; },
    beat: () => {},
    speak: () => {},
    llm: null,
  };
  return { ports, posts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REHEARSAL-STARTS-BY-ITSELF',
    title: 'the rehearsal of the next release starts once by itself in the evening before the cut',
    async run(ctx) {
      const priorConfig = getElanousConfigDirOverride();
      const [prev, next] = PAIRS[((ctx.seed % PAIRS.length) + PAIRS.length) % PAIRS.length]!;
      const t0 = new Date('2026-12-24T13:00:00.000Z'); // 22:00 KST (rehearsalAt)
      const iso = (min: number) => new Date(t0.getTime() + min * MIN).toISOString();
      const prevClock = { rehearsalAt: iso(-1440), cutAt: iso(-1080), publishAt: iso(-960) };
      const nextClock = { rehearsalAt: iso(0), cutAt: iso(360), publishAt: iso(480) };
      try {
        // ① Normal evening: prev is published, knob is still on prev, next rehearsalAt is 22:00 KST; tick at 22:05 KST.
        const rootA = join(ctx.universeRoot, `s${ctx.seed}-auto`);
        mkdirSync(rootA, { recursive: true });
        setElanousConfigDir(rootA, 'programmatic');
        const stateA = effectiveInstanceRoot();
        writeSchedule(prev, { rehearsalAt: prevClock.rehearsalAt, cutAt: prevClock.cutAt, publishAt: prevClock.publishAt }, 'SIM');
        writeSchedule(next, { rehearsalAt: nextClock.rehearsalAt, cutAt: nextClock.cutAt, publishAt: nextClock.publishAt }, 'SIM');
        mkdirSync(join(rootA, 'release', prev), { recursive: true });
        writeFileSync(join(rootA, 'release', prev, 'release.json'), `${JSON.stringify({ version: prev, publishedAt: iso(-959) })}\n`);
        writeFileSync(releaseGraphConfigPath(), `${JSON.stringify({ release: { graph: { mode: 'live', version: prev } } })}\n`);

        const card = loadCard('release-rocket');
        const { ports: portsA } = makePorts(stateA, card);
        const bodyA = releaseRocketBody({ stateRoot: stateA, card }, rocketLiveDeps(stateA, card));

        const r1 = await tickAgent(card, bodyA, portsA, new Date(t0.getTime() + 5 * MIN));
        const expectedAction = `start-rehearsal:${next}`;
        if (JSON.stringify(r1.acted) !== JSON.stringify([expectedAction])) {
          return simWorldFailure('next-rehearsal-not-started', `expected acted [${expectedAction}], got ${JSON.stringify(r1.acted)}`);
        }
        const rehRun1 = loadRun(stateA, rehearsalKey(next));
        if (!rehRun1 || rehRun1.kind !== 'rehearsal' || rehRun1.version !== next) {
          return simWorldFailure('rehearsal-run-missing', `expected ${rehearsalKey(next)} run, got ${JSON.stringify(rehRun1)}`);
        }

        // ② E1: tick again while running, and again after rehearsal is done -> no second rehearsal started.
        const r2 = await tickAgent(card, bodyA, portsA, new Date(t0.getTime() + 25 * MIN));
        if (r2.acted.length !== 0) {
          return simWorldFailure('second-rehearsal-started-while-running', `expected no action, got ${JSON.stringify(r2.acted)}`);
        }
        saveRun(stateA, { ...rehRun1, done: true });
        const r3 = await tickAgent(card, bodyA, portsA, new Date(t0.getTime() + 45 * MIN));
        if (r3.acted.length !== 0) {
          return simWorldFailure('second-rehearsal-started-after-done', `expected no action after done, got ${JSON.stringify(r3.acted)}`);
        }
        const rehRunAfter = loadRun(stateA, rehearsalKey(next));
        if (!rehRunAfter || rehRunAfter.createdAt !== rehRun1.createdAt) {
          return simWorldFailure('rehearsal-createdAt-changed', `createdAt changed from ${rehRun1.createdAt} to ${rehRunAfter?.createdAt}`);
        }

        // ③ E2: another version's cut/publish is running -> rehearsal waits; once done -> starts once.
        const rootB = join(ctx.universeRoot, `s${ctx.seed}-wait`);
        mkdirSync(rootB, { recursive: true });
        setElanousConfigDir(rootB, 'programmatic');
        const stateB = effectiveInstanceRoot();
        writeSchedule(prev, { rehearsalAt: prevClock.rehearsalAt, cutAt: prevClock.cutAt, publishAt: prevClock.publishAt }, 'SIM');
        writeSchedule(next, { rehearsalAt: nextClock.rehearsalAt, cutAt: nextClock.cutAt, publishAt: nextClock.publishAt }, 'SIM');
        writeFileSync(releaseGraphConfigPath(), `${JSON.stringify({ release: { graph: { mode: 'live', version: prev } } })}\n`);
        const prevRun = createRun(stateB, { version: prev, quick: true, clock: prevClock, profile: 'quick-surgery', by: 'release-rocket' }, new Date(t0.getTime() - 1080 * MIN));

        const { ports: portsB } = makePorts(stateB, card);
        const bodyB = releaseRocketBody({ stateRoot: stateB, card }, rocketLiveDeps(stateB, card));

        const w1 = await tickAgent(card, bodyB, portsB, new Date(t0.getTime() + 5 * MIN));
        if (w1.acted.includes(expectedAction) || loadRun(stateB, rehearsalKey(next)) !== null) {
          return simWorldFailure('rehearsal-did-not-wait', `expected rehearsal to wait while ${prev} runs, got acted=${JSON.stringify(w1.acted)}`);
        }

        saveRun(stateB, { ...prevRun, done: true });
        const w2 = await tickAgent(card, bodyB, portsB, new Date(t0.getTime() + 7 * MIN));
        if (JSON.stringify(w2.acted) !== JSON.stringify([expectedAction])) {
          return simWorldFailure('rehearsal-did-not-start-after-wait', `expected [${expectedAction}], got ${JSON.stringify(w2.acted)}`);
        }
        if (!loadRun(stateB, rehearsalKey(next))) {
          return simWorldFailure('rehearsal-run-missing-after-wait', `expected ${rehearsalKey(next)} after ${prev} finished`);
        }

        ctx.recorder.event('sup:rehearsal-starts-by-itself', { seed: ctx.seed, prev, next, acted: r1.acted, waitedThenActed: w2.acted, ok: true });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 5, costUsd: 0, timeMs: 7 });
        return { ok: true };
      } finally {
        if (priorConfig) setElanousConfigDir(priorConfig, 'programmatic');
        else resetElanousConfigDir();
      }
    },
  },
];
