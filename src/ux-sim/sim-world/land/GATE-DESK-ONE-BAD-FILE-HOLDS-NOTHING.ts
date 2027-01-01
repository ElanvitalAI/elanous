import { spyOn } from 'bun:test';
import { mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { submit, type Job } from '../../../kit/gate-desk/index.js';
import { capacityLedgerPath, deskRoot, liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import * as placement from '../../../kit/gate-desk/placement.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scenario: SimWorldScenario = {
  id: 'GATE-DESK-ONE-BAD-FILE-HOLDS-NOTHING',
  title: 'One job file or one ledger line that cannot be read never makes every check wait',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk-fixture');
    const ledger = join(root, 'world.jsonl');
    const now = Date.now();
    const keys = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'RESOURCE_FACTS_LEDGER'];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    const override = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    process.env.RESOURCE_FACTS_LEDGER = ledger;

    const placeSpy = spyOn(placement, 'gatePlacement').mockImplementation(() => ({ candidates }) => candidates.map((h) => h.host));
    try {
      for (const host of ['server-a', 'server-b']) {
        writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'sim' }, { ledgerPath: ledger, now: new Date(now) });
      }
      liveWriteRows(
        ['server-a', 'server-b'].map((host) => ({
          host,
          row: { verdict: 'ready' as const, at: new Date(now + 1).toISOString(), failed: [], passed: ['userns'] },
        })),
        ledger,
        new Date(now + 1),
      );
      resetResourceFactsCache();
      const store = liveDeskStore(root);
      const kinds = loadJobKinds();
      const head = 'a'.repeat(40);

      // E2: a job file removed between folder listing and stat (dangling symlink yields ENOENT on statSync) changes nothing.
      mkdirSync(join(store.root, 'jobs'), { recursive: true });
      symlinkSync(join(store.root, 'jobs', 'missing-target.json'), join(store.root, 'jobs', 'vanished-job.json'));

      // C1: one damaged job file + one unknown running kind on server-a + one torn ledger line in capacity.jsonl.
      writeFileSync(join(store.root, 'jobs', 'broken-seat.json'), '{broken');

      const pgRunning = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '10', head } }, now).job;
      store.write({ ...pgRunning, status: 'running', host: 'server-a', startedAt: new Date(now).toISOString() });

      writeFileSync(
        join(store.root, 'jobs', 'unknown-kind-running.json'),
        JSON.stringify({
          key: 'unknown-kind-running',
          kind: 'future-build-kind',
          by: 'sim',
          params: {},
          status: 'running',
          attempt: 1,
          host: 'server-a',
          queuedAt: new Date(now).toISOString(),
          updatedAt: new Date(now).toISOString(),
          startedAt: new Date(now).toISOString(),
        }),
      );

      const qPregate = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '11', head } }, now).job;
      const qEvidence = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: 'C-1', build: 'sim', version: '0.4.30' } }, now).job;

      mkdirSync(deskRoot(root), { recursive: true });
      const roomRow = {
        v: 1,
        id: 'room',
        type: 'room',
        at: new Date(now).toISOString(),
        by: 'GUARDIAN',
        why: 'sim',
        lanes: {
          pregate: ['server-a', 'server-b'].map((host) => ({
            host,
            slots: 2,
            freeSlots: 2,
            leaseId: host,
            grantedAt: new Date(now).toISOString(),
            expiresAt: null,
          })),
          'test-run': [
            { host: 'server-b', slots: 2, freeSlots: 2, leaseId: 'server-b-test', grantedAt: new Date(now).toISOString(), expiresAt: null },
          ],
        },
      };
      writeFileSync(capacityLedgerPath(root), `${JSON.stringify(roomRow)}\n{torn-capacity-line\n`);

      const launched: Job[] = [];
      const first = liveDispatch(root, now, {
        launch: (job) => {
          launched.push(job);
          return process.pid;
        },
        sameHead: () => () => null,
      });
      ctx.recorder.event('first-dispatch', { launched: first.launched, waiting: first.waiting });

      const launchedEvidence = first.launched.find((l) => l.key === qEvidence.key);
      if (!launchedEvidence || launchedEvidence.host !== 'server-b') {
        const ev = readFileSync(join(store.root, 'events.jsonl'), 'utf8');
        return simWorldFailure(`C1 expected queued e4-evidence to launch on server-b, observed: ${JSON.stringify(first)} | events: ${ev}`);
      }
      const launchedPregate = first.launched.find((l) => l.key === qPregate.key);
      if (!launchedPregate || launchedPregate.host !== 'server-b') {
        return simWorldFailure(`C1 expected queued pregate-light to launch on free server-b (not full server-a), observed: ${JSON.stringify(first)}`);
      }

      // Second pass on the same broken file and torn line: events must only be reported once.
      const qPregate2 = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '12', head } }, now + 1000).job;
      const second = liveDispatch(root, now + 1000, {
        launch: (job) => {
          launched.push(job);
          return process.pid;
        },
        sameHead: () => () => null,
      });
      ctx.recorder.event('second-dispatch', { launched: second.launched, waiting: second.waiting });

      const events = readFileSync(join(store.root, 'events.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const brokenJobEvents = events.filter((e) => e.file === 'broken-seat.json');
      if (brokenJobEvents.length !== 1) {
        return simWorldFailure(`C1 expected broken-seat.json reported once in events.jsonl, got ${brokenJobEvents.length}`);
      }
      const vanishedJobEvents = events.filter((e) => e.file === 'vanished-job.json');
      if (vanishedJobEvents.length !== 0) {
        return simWorldFailure(`E2 expected vanished-job.json (ENOENT) not to be reported as unread, got ${vanishedJobEvents.length}`);
      }
      const tornCapEvents = events.filter((e) => e.ev === 'capacity-line-unreadable');
      if (tornCapEvents.length !== 1) {
        return simWorldFailure(`C1 expected torn capacity.jsonl line reported once, got ${tornCapEvents.length}`);
      }

      // E3: when server-a (1 known + 1 unknown = 2/2) and server-b (2/2) are both full, waiting reason names the full servers.
      const qPregate3 = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '13', head } }, now + 2000).job;
      const fullPass = liveDispatch(root, now + 2000, {
        launch: (job) => {
          launched.push(job);
          return process.pid;
        },
        sameHead: () => () => null,
      });
      const fullWhy = fullPass.waiting?.find((w) => w.key === qPregate3.key)?.why ?? '';
      if (!fullWhy.includes('server-a busy (2 slots; 2/2 used)') || !fullWhy.includes('server-b busy (2 slots; 2/2 used)')) {
        return simWorldFailure(`E3 expected waiting reason to name both full servers, got: ${fullWhy}`);
      }

      // E1: with every room row of a lane unreadable, the lane waits and says unread.
      unlinkSync(join(store.root, 'jobs', 'broken-seat.json'));
      writeFileSync(
        capacityLedgerPath(root),
        `${JSON.stringify({ v: 1, type: 'room', at: new Date(now).toISOString(), lanes: { pregate: [{ host: 'server-a', slots: 2, freeSlots: 'unknown' }] } })}\n`,
      );
      const unreadPass = liveDispatch(root, now + 3000, {
        launch: (job) => {
          launched.push(job);
          return process.pid;
        },
        sameHead: () => () => null,
      });
      const unreadWhy = unreadPass.waiting?.find((w) => w.key === qPregate3.key)?.why ?? '';
      if (!unreadWhy.includes('unread') || unreadPass.launched.some((l) => l.key === qPregate3.key)) {
        return simWorldFailure(`E1 expected unread wait when all room rows of lane are unreadable, got: ${JSON.stringify(unreadPass)}`);
      }

      return { ok: true };
    } finally {
      placeSpy.mockRestore();
      if (override) setElanousConfigDir(override, source);
      else resetElanousConfigDir();
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [scenario];
