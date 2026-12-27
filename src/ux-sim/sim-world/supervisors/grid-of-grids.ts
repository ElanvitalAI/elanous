// GRID-OF-GRIDS — Three captains share one large piece of work.
// Real code: lendLoop (lend-chunk.ts), lendSeats/renewSeats/returnSeats (seat-lease.ts),
// placeNextCaptain (carry-live.ts), carryOnce (carry.ts), writeJobReceiptIfComplete (job-receipt.ts),
// and readReceiptRows (receipt/index.ts). Only servers, clock, and subscriptions are fake in ctx.universeRoot.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { lendLoop, type LendPorts } from '../../../kit/fleet-conductor/lend-chunk.js';
import { lendSeats, renewSeats, residenceOf, returnSeats, seatHost } from '../../../kit/fleet-conductor/seat-lease.js';
import { carryingIsOver, carryOnce, type CarryBook, type CarryPorts, type Looked } from '../../../kit/grid/carry.js';
import { placeNextCaptain } from '../../../kit/grid/carry-live.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { writeJobReceiptIfComplete } from '../../../kit/grid/job-receipt.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { goal } from '../fleet/fleet-place-in-two-minutes.js';
import { plainWork } from '../fleet/grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-26T00:00:00Z');
const MIN = 60_000;
const JOB = 'grid-of-grids-job';
const sha = (n: number): string => n.toString(16).padStart(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRID-OF-GRIDS',
    title: 'Three captains share one large piece of work',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'grid-of-grids');
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });

      const allCells = ['C0', 'C1', 'C2', 'C3', 'C4', 'C5'] as const;
      const basePolicy = loadFleetConductorPolicy();
      const policy = {
        ...basePolicy,
        grid: {
          ...basePolicy.grid,
          captainShare: 1,
          allShare: 1,
          lend: {
            ...basePolicy.grid.lend,
            atOnce: 3,
            perDay: 10,
            minutes: 30,
            loopSec: 3600,
            placeMin: 3,
            awayMin: 2,
            resultShare: 0,
            againMin: 0,
          },
        },
      };

      writeFileSync(
        join(dir, 'ledger.json'),
        JSON.stringify({
          goals: Object.fromEntries(allCells.map(id => [id, goal(id, 'verified')])),
          batches: {},
          pregates: {},
        }),
      );

      let now = T0;
      const hosts = ['server-1', 'server-2', 'server-3'] as const;
      const subscriptions: Record<string, { route: string; payer: string; account: string }> = {
        'server-1': { route: 'agy-1', payer: 'agy', account: 'sub-agy' },
        'server-2': { route: 'claude-1', payer: 'claude', account: 'sub-claude' },
        'server-3': { route: 'grok-1', payer: 'grok', account: 'sub-grok' },
      };
      const gone = new Set<string>();
      const executed: { cell: string; host: string; captain: string; sub: string }[] = [];
      const initialAssignments: { batch: string; host: string; sub: string }[] = [];
      let stoppedHost: string | null = null;
      let stoppedCell: string | null = null;

      const ports: Partial<ConductorPorts> = {
        clock: () => now,
        hosts: (_p, r) => (r ? r.candidates.map(c => c.host) : hosts.filter(h => !gone.has(h))),
        market: () => 'local' as never,
        resourceRoom: (_h, _n, _b, bodies) => { const c = 8; return { cap: c, left: Math.max(0, c - (bodies?.length ?? 0)), slots: c }; },
        batchHost: h => ({
          hostname: h,
          cpus: 16,
          load1: 1,
          totalRamMb: 131072,
          freeRamMb: 120000,
          measuredAt: new Date(now).toISOString(),
        }),
        sandbox: () => true,
        preemptible: () => false,
        goingAway: h => gone.has(h),
        machineEnded: h => gone.has(h),
        busyFolders: async () => [],
        accountPin: h => {
          const s = subscriptions[h];
          return s ? { account: s.account, brain: s, why: 'sim' } : { account: null, why: 'unknown', wait: 'no brain' };
        },
        throughput: () => ({ lands: null, target: null }),
        boards: () => [],
        mail: () => true,
        brain: async () => 'brief',
        readBatch: () => null,
        endedBatches: async () => [],
        seedResume: () => ({ ok: true, ref: 'refs/elanous-resume/x' }),
        launch: () => ({ ok: true, detail: 'started' }),
      };

      const d = (runId = 'grid-of-grids'): ConductorDeps => ({
        dir,
        now: new Date(now),
        liveNow: () => new Date(now),
        runId,
        policy,
        ports: ports as ConductorPorts,
        checkpoint: loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..'))),
      });

      const plan = {
        at: T0,
        main: sha(1),
        step: 3,
        job: JOB,
        why: 'share one large job across three captains',
        chunks: [
          { organ: 'supervisors', branch: 'find-lines' as const, cells: ['C0', 'C1'] },
          { organ: 'supervisors', branch: 'find-lines' as const, cells: ['C2', 'C3'] },
          { organ: 'supervisors', branch: 'find-lines' as const, cells: ['C4', 'C5'] },
        ],
      };

      const receiptLedger = join(root, 'loop-agents', 'grid', 'job-receipts.jsonl');
      const bookFile = (batch: string) => join(root, 'loop-agents', 'grid', `${batch}.json`);

      const lendPorts: LendPorts = {
        receiptLedger,
        plan: () => ({ plan, atOnce: 3, shares: { captainShare: 1, allShare: 1 } }),
        load: () => 5,
        wait: async ms => { now += ms; await new Promise(r => setTimeout(r, 1)); },
        keepFor: () => true,
        work: async (taken, ask) => {
          const target = ask.plan?.cells ?? [];
          const free = target.filter(c => !taken.has(c));
          if (!free.length) return 'every cell in this chunk is taken';
          const envelopes = free.map((c, i) => plainWork({ do: `Work on ${c} for ${JOB}.`, write: [`src/${c}.ts`], id: `${ask.batch}-${i}` } as never));
          const goals = Object.fromEntries(envelopes.map((e, i) => [envelopeId(e), [free[i]!]]));
          return {
            chunk: { batch: ask.batch, captain: ask.captain, base: sha(1), places: ask.places, tries: 1, envelopes },
            goals,
          };
        },
        carry: async (ask, say, wait) => {
          const file = bookFile(ask.batch);
          const book: CarryBook = existsSync(file)
            ? JSON.parse(readFileSync(file, 'utf8')) as CarryBook
            : { ...ask, seats: [], running: {}, done: [], turn: 0, captains: 0, leaseUntil: 1 };
          const save: CarryPorts['save'] = b => writeFileSync(file, JSON.stringify(b));
          const unfit = new Set<string>();
          const rows: Record<string, unknown>[] = [];
          let nth = 0;
          let running = true;
          let begunOn: string | null = null;
          let deliberatelyStopped = false;

          const carryPorts: CarryPorts = {
            root: join(root, 'runs'),
            now: () => now,
            save,
            working: () => {},
            alive: () => {},
            put: () => true,
            start: () => ({ no: 'local only' }),
            bring: () => null,
            launch: () => ({ ok: false, detail: '' }),
            read: () => null,
            hostOf: (seat, epoch) => seatHost(d(), seat, epoch),
            renew: () => renewSeats(d(), book.captain, book.batch),
            lend: async () => [],
            back: seats => returnSeats(d(), book.captain, seats),
            holdOwn: () => renewSeats(d(), book.captain, `${book.batch}-captain`),
            keep: () => ({ ok: true }),
            machineEnded: h => gone.has(h),
            place: (estate, past) =>
              placeNextCaptain(book, estate, past, unfit, {
                lend: sAsk => lendSeats(d(), book.captain, sAsk),
                back: seats => returnSeats(d(), book.captain, seats),
                host: (seat, epoch) => seatHost(d(), seat, epoch),
                settle: () => null,
                workDir: '~/fleet-work',
              }),
            begin: at => {
              begunOn = at;
              running = true;
              if (initialAssignments.length < 3 && !initialAssignments.some(a => a.batch === book.batch)) {
                initialAssignments.push({ batch: book.batch, host: at, sub: subscriptions[at]!.payer });
              }
              return true;
            },
            look: (host, _dir, rowsRead): Looked | null => {
              if (!begunOn || begunOn !== host || gone.has(host)) return null;
              const env = book.chunk.envelopes[nth];
              if (running && env) {
                const id = envelopeId(env);
                const cell = env.write[0]!.replace(/^src\/|\.ts$/gu, '');
                executed.push({ cell, host, captain: book.captain, sub: subscriptions[host]!.payer });
                rows.push({ envelope: id, settled: 'taken', head: sha(100 + executed.length) });
                nth++;
                // Deliberately stop the first captain after it finishes its first cell (C0), leaving C1 unfinished.
                if (initialAssignments.length === 3 && host === initialAssignments[0]!.host && !stoppedHost && nth < book.chunk.envelopes.length) {
                  stoppedHost = host;
                  stoppedCell = book.chunk.envelopes[nth]!.write[0]!.replace(/^src\/|\.ts$/gu, '');
                  gone.add(host);
                  running = false;
                  deliberatelyStopped = true;
                }
              }
              return {
                rows: rows.slice(rowsRead).map(r => JSON.stringify(r)),
                out: [],
                keep: rows
                  .filter(r => typeof r.head === 'string')
                  .map(r => ({ envelope: String(r.envelope), head: String(r.head) }))
                  .filter(k => !book.kept?.[k.envelope]?.includes(k.head)),
                without: [],
                ended: running && nth >= book.chunk.envelopes.length,
                running,
                quiet: 0,
              };
            },
          };

          for (;;) {
            const said = await carryOnce(book, carryPorts);
            say(said);
            // If this captain was deliberately stopped and no other server is free yet, end this chunk so others can finish its rest.
            if (deliberatelyStopped && said.note?.includes('no place:')) {
              book.over = 'captain stopped on purpose';
              save(book);
            }
            if (carryingIsOver(book, carryPorts)) {
              await carryPorts.back([...book.seats, ...(book.own ? [book.own] : [])]);
              return book;
            }
            await wait(MIN);
          }
        },
      };

      await lendLoop(() => d(), lendPorts);

      // 1. Three captains on three distinct servers.
      assert.equal(initialAssignments.length, 3, 'three captains started');
      assert.equal(new Set(initialAssignments.map(a => a.host)).size, 3, 'three captains on three distinct servers');

      // 2. At least three distinct subscriptions.
      assert.ok(new Set(executed.map(e => e.sub)).size >= 3, 'at least three distinct subscriptions used');

      // 3. One shared job, no work done twice.
      assert.equal(executed.length, allCells.length, 'each cell executed once');
      assert.deepEqual([...new Set(executed.map(e => e.cell))].sort(), [...allCells]);

      // 4. One captain was deliberately stopped and its unfinished work was finished by another captain/server.
      assert.ok(stoppedHost && stoppedCell, 'one captain was deliberately stopped mid-chunk');
      const finishOfStopped = executed.find(e => e.cell === stoppedCell);
      assert.ok(finishOfStopped, 'unfinished work of stopped captain was completed');
      assert.notEqual(finishOfStopped!.host, stoppedHost, 'rest was finished by another server/captain');

      // 5. HQ writes exactly one receipt for the job (and a repeated call does not write a second).
      const receipts = readReceiptRows<{
        kind: string;
        job: string;
        status: string;
        goals: Record<string, string | null>;
        servers: string[];
        subscriptions: string[];
      }>(receiptLedger);
      assert.equal(receipts.length, 1, 'HQ writes exactly one receipt');
      assert.equal(receipts[0]!.kind, 'grid-job');
      assert.equal(receipts[0]!.job, JOB);
      assert.equal(receipts[0]!.status, 'PASS');
      assert.deepEqual(Object.keys(receipts[0]!.goals).sort(), [...allCells]);
      assert.equal(receipts[0]!.servers.length, 3);
      assert.equal(receipts[0]!.subscriptions.length, 3);

      const repeat = writeJobReceiptIfComplete({
        ledgerPath: receiptLedger,
        job: JOB,
        expectedGoals: allCells,
        rows: Object.values(readLedger(d()).chunks ?? {}),
        now,
      });
      assert.equal(repeat.written, false);
      assert.equal(readReceiptRows(receiptLedger).length, 1);
      assert.deepEqual(new Set(initialAssignments.map(a => residenceOf(a.host))), new Set(receipts[0]!.servers));

      ctx.recorder.event('grid-of-grids', {
        captains: initialAssignments.length,
        servers: receipts[0]!.servers.length,
        subscriptions: receipts[0]!.subscriptions,
        executed: executed.length,
        stoppedHost,
        stoppedCell,
        finishedBy: finishOfStopped!.host,
        receipts: receipts.length,
      });
      ctx.recorder.event('simkit.metric', { tasks: allCells.length, completed: executed.length, hints: 0, calls: 4 });
      return { ok: true };
    },
  },
];
