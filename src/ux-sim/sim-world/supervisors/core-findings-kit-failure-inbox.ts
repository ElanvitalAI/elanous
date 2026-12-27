// CORE-FINDINGS-KIT-FAILURE-INBOX — Verify kit failure-inbox, immune queue-stuck, and stage-slots demand/RAM findings
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { closeFailure, failures, recordFailure, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { runQueueImmunePatrol } from '../../../kit/immune/queue-patrol.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { fileQueueStore, parseQueue } from '../../../land-graph/train/queue.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { conductorLockPath } from '../../../kit/fleet-conductor/conductor-lock.js';
import { planScale, parseCapacityPolicy } from '../../../kit/gate-desk/capacity.js';
import { parseJobKinds, type Job } from '../../../kit/gate-desk/index.js';
import { hostRoom, parseStageSlotsPolicy, stageDemandOf, stageSlotsTick } from '../../../kit/stage-slots/index.js';
import { gateStageSlots } from '../../../kit/stage-slots/knob.js';
import { liveLaneHosts, measureStageSlots, recordStageSlotsOverride } from '../../../kit/stage-slots/live.js';
import { loadElanLedgerPolicy, type KnobRow } from '../../../kit/elan-ledger/index.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const yaml = (name: string) => readFileSync(new URL(`../../../../graphs/policies/${name}.yaml`, import.meta.url), 'utf8');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDINGS-KIT-FAILURE-INBOX',
    title: 'Verify kit failure-inbox, immune queue-stuck, and stage-slots demand/RAM findings',
    async run(ctx) {
      const errors: string[] = [];
      const check = (name: string, expected: unknown, observed: unknown) => {
        if (JSON.stringify(expected) !== JSON.stringify(observed)) {
          errors.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
        }
      };

      const minute = 60_000;
      const start = Date.UTC(2026, 11, 21) + ctx.seed * minute;

      // C1: IMMUNE-ESCALATION-FIELD-FIRST — unclosed incidents remain eligible for escalation despite pendingProof
      {
        const root = join(ctx.universeRoot, 'c1');
        mkdirSync(root, { recursive: true });
        // Part 1: pendingProof without row.error on an unclosed incident
        const pendingId = recordFailure(`C1 pending without error seed ${ctx.seed}`, { kind: 'host', ref: `c1-host-${ctx.seed}`, evidence: '{"state":"failed","host":null}' }, root, start);
        await sweepFailures(root, start);
        const pendingRow = failures(root).find(r => r.id === pendingId)!;
        appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...pendingRow, pendingProof: 'test green' }) + '\n');
        await sweepFailures(root, start + 15 * minute);
        check('c1 pendingProof without error escalates step 1', [1, 'GUARDIAN'], [
          failures(root).find(r => r.id === pendingId)!.escalationStep,
          failures(root).find(r => r.id === pendingId)!.escalationTo,
        ]);
        await sweepFailures(root, start + 30 * minute);
        check('c1 pendingProof without error escalates step 2', [2, 'OP'], [
          failures(root).find(r => r.id === pendingId)!.escalationStep,
          failures(root).find(r => r.id === pendingId)!.escalationTo,
        ]);

        // Part 2: closure failure in finish (conductor lock busy) synthesizes error and continues escalating
        const failRoot = join(ctx.universeRoot, 'c1-finish-fail');
        mkdirSync(failRoot, { recursive: true });
        const testRef = 'src/kit/failure-inbox/main-ratchet-close.test.ts > the measured main gate closes its own incident after the repair lands';
        const failId = recordFailure(`C1 finish failure seed ${ctx.seed}`, { kind: 'test', ref: testRef, evidence: 'error: synthetic test failure' }, failRoot, start);
        const failOld = failures(failRoot).find(r => r.id === failId)!;
        appendFileSync(join(failRoot, 'failure-inbox.jsonl'), JSON.stringify({ ...failOld, goalId: `TEST-C1-${ctx.seed}`, routed: start, owner: 'RECOVERY', status: 'fixing', verdict: 'STRUCTURAL' }) + '\n');
        const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', failRoot);
        mkdirSync(dir, { recursive: true });
        writeFileSync(conductorLockPath(dir), JSON.stringify({ run: 'active-conductor', at: new Date(start).toISOString() }));
        const failReceipt = join(failRoot, 'synthetic-receipt.json');
        writeFileSync(failReceipt, JSON.stringify({
          file: 'src/kit/failure-inbox/main-ratchet-close.test.ts',
          host: 'synthetic-host',
          main: '9818400dd94484aaff7cb4a56a0125d185fcdc3a',
          cases: { [testRef]: 'pass' },
        }));
        await closeFailure(failId, 'test green ' + failReceipt, failRoot, start + minute, { git: gitAt(process.cwd()) });
        const failAfterClose = failures(failRoot).find(r => r.id === failId)!;
        check('c1 failed finish stays open with pendingProof and error', [true, true, true], [
          failAfterClose.closed === undefined,
          !!failAfterClose.pendingProof,
          !!failAfterClose.error,
        ]);
        await sweepFailures(failRoot, start + 16 * minute, { brain: async () => 'STRUCTURAL' });
        await sweepFailures(failRoot, start + 31 * minute, { brain: async () => 'STRUCTURAL' });
        const failEscalated = failures(failRoot).find(r => r.id === failId)!;
        check('c1 failed finish escalates to OP', [2, 'OP'], [failEscalated.escalationStep, failEscalated.escalationTo]);
        const store = openMsgStore(join(failRoot, 'msg', 'messages.db'));
        try {
          check('c1 failed finish OP mail', 1, store.list('OP', 0, 100, { includeAcked: true }).filter(m => m.body.includes(failId) && m.body.startsWith('Escalate-2')).length);
        } finally { store.close(); }

        // Part 3: actual closure stops escalation
        const closeRoot = join(ctx.universeRoot, 'c1-closed');
        mkdirSync(closeRoot, { recursive: true });
        const closedInc = await submitFailure(`C1 closed incident seed ${ctx.seed}`, { kind: 'loop', ref: `c1-closed-${ctx.seed}` }, closeRoot, start);
        await sweepFailures(closeRoot, start);
        const closedReceipt = join(closeRoot, 'synthetic-supply-receipt.json');
        writeFileSync(closedReceipt, JSON.stringify({
          graphId: `c1-closed-${ctx.seed}`,
          status: 'done',
          dryRun: false,
          runId: `c1-closed-run-${ctx.seed}`,
          startedAt: new Date(start + 10_000).toISOString(),
          finishedAt: new Date(start + 20_000).toISOString(),
        }));
        await closeFailure(closedInc.id, 'test green ' + closedReceipt, closeRoot, start + minute);
        await sweepFailures(closeRoot, start + 20 * minute);
        check('c1 closed incident does not escalate', [true, undefined], [
          failures(closeRoot).find(r => r.id === closedInc.id)!.closed !== undefined,
          failures(closeRoot).find(r => r.id === closedInc.id)!.escalationStep,
        ]);
      }

      // C2: IMMUNE-QUEUE-CAR-STUCK-HEAL — re-starved promoted car enters a new observation & recovery cycle, once-per-patrol retained
      {
        const stateRoot = join(ctx.universeRoot, 'c2');
        const policyDir = join(stateRoot, 'policies');
        mkdirSync(policyDir, { recursive: true });
        const source = policiesDir();
        for (const name of ['immune.yaml', 'land-train.yaml']) writeFileSync(join(policyDir, name), readFileSync(join(source, name)));
        const immune = parse(readFileSync(join(policyDir, 'immune.yaml'), 'utf8'));
        const train = parse(readFileSync(join(policyDir, 'land-train.yaml'), 'utf8'));
        train.intake.window = 2;
        writeFileSync(join(policyDir, 'land-train.yaml'), stringify(train));
        const wait = immune.queue_patrol.stuck_wait_min * minute;
        const queueFile = join(stateRoot, 'lane.queue');
        const trainLedger = join(stateRoot, 'train.jsonl');
        const pr = 28000 + ctx.seed * 10;
        const other = pr + 1, blocker = pr + 2, new1 = pr + 3, new2 = pr + 4, peer = pr + 5;
        const line = `${pr}|head=old receipt=verified stack-parent=7`;
        const peerLine = `${peer}|head=peer receipt=verified stack-parent=8`;
        writeFileSync(queueFile, `${other}|first\n${blocker}|second\n${line}\n`);
        writeFileSync(trainLedger, '');
        const patrol = (at: number) => runQueueImmunePatrol({ stateRoot, queueFile, trainLedger, policyDir, now: new Date(at), by: 'fixture' });

        check('c2 cycle 1 fresh patrol recovers none', [], patrol(start).recovered);
        const due1 = start + wait;
        const res1 = patrol(due1);
        check('c2 cycle 1 promotes pr once', [pr], res1.recovered);
        // Simulate train skipping pr once after promotion, then new cars pushing pr (and peer) outside intake
        writeFileSync(trainLedger, JSON.stringify({ event: 'train.skip', at: new Date(due1 + 500).toISOString(), pr }) + '\n');
        fileQueueStore(queueFile).transact(before => `${new1}|new-first\n${new2}|new-second\n${before}${peerLine}\n`);

        const reopenAt = due1 + 1000;
        check('c2 cycle 2 re-observation starts without immediate promotion', [], patrol(reopenAt).recovered);
        const reopenedCase = readCases(stateRoot, 'immune-queue-stuck').find(c => c.meta.pr === pr);
        check('c2 cycle 2 reopened case is detected at reopenAt', ['detected', new Date(reopenAt).toISOString()], [reopenedCase?.state, reopenedCase?.detectedAt]);
        check('c2 cycle 2 waits full stuck_wait_min', [], patrol(reopenAt + wait - 1).recovered);
        const res2 = patrol(reopenAt + wait);
        check('c2 cycle 2 promotes re-starved pr once (once-per-patrol)', [pr], res2.recovered);
        check('c2 cycle 2 pr is back at head of queue', true, parseQueue(readFileSync(queueFile, 'utf8'))[0]?.pr === pr);
      }

      // C3a: PREGATE-CEILING-FROM-DEMAND-V2 — missing demand keeps host bound; empty queue with active work honors active work
      {
        const policy = parseStageSlotsPolicy(parse(yaml('stage-slots')));
        const kinds = parseJobKinds(yaml('job-kinds'));
        const capacity = parseCapacityPolicy(yaml('job-kinds'));
        const at = new Date(start).toISOString();
        const hosts = Array.from({ length: 4 }, (_, i) => ({ host: `c3a-${i}`, ok: true, why: 'ready', capacity: null, active: 0, ramGb: 64, ncpu: 16 }));
        const room = hosts.reduce((s, h) => s + hostRoom(h, policy.stages.test!.remoteLane!), 0);
        check('c3a host room is 16', 16, room);

        const missingDemand = stageSlotsTick({
          now: start, policy, hosts: [], testHosts: hosts, ghShareLeft: null,
          prev: { stages: { test: { cap: 16 } } },
          signalRows: [{ at, stage: 'test', cap: 16, waiting: 0, done: 0, refused: {} }],
        });
        check('c3a missing demand with waiting=0 preserves host room bound', [16, 16], [
          (missingDemand.snapshot.stages.test as { demandCeiling?: number }).demandCeiling,
          missingDemand.testPlan!.cap,
        ]);

        const activeJobs: Job[] = Array.from({ length: 10 }, (_, i) => ({
          schema: 1, key: `active-${i}`, kind: 'pregate-light', by: 'sim',
          status: 'running', attempt: 1, params: {}, submittedAt: at, queuedAt: at, startedAt: at, updatedAt: at,
        }));
        const scale = planScale({
          jobs: activeJobs, kinds, policy: capacity, room: { pregate: 16 }, hostRoom: { pregate: 16 },
          capRoom: { pregate: 16 }, scaleSlotsMax: 16, rows: [], state: { lanes: {} }, nowMs: start,
        });
        const demand = stageDemandOf({ now: start, policy, deskScale: { at, lanes: scale.lanes }, stageTable: null });
        const emptyWithActive = stageSlotsTick({
          now: start, policy, hosts: [], testHosts: hosts, ghShareLeft: null,
          prev: { stages: { test: { cap: 16 } } }, demand,
          signalRows: [{ at, stage: 'test', cap: 16, waiting: 0, done: 0, refused: {} }],
        });
        check('c3a empty queue with 10 active jobs keeps cap >= 10', [true, true], [
          ((emptyWithActive.snapshot.stages.test as { demandCeiling?: number }).demandCeiling ?? 0) >= 10,
          emptyWithActive.testPlan!.cap >= 10,
        ]);
      }

      // C3b (disproven finding): measureStageSlots preserves StageSlotsOverride (apply/expire) & gateStageSlots freeze;
      // demand mode intentionally ignores fixed test ceiling (12) in favor of demand + host room.
      {
        const stateRoot = join(ctx.universeRoot, 'c3b');
        mkdirSync(stateRoot, { recursive: true });
        recordStageSlotsOverride({
          actor: 'OP', stage: 'test', reason: 'sim override check',
          at: new Date(start).toISOString(), expiresAt: new Date(start + 10 * minute).toISOString(),
          floor: 8,
        }, { stateRoot, now: new Date(start) });
        const applied = measureStageSlots({ stateRoot, now: start });
        check('c3b override floor applied in measureStageSlots', 8, applied.policy.stages.test!.floor);
        const expired = measureStageSlots({ stateRoot, now: start + 11 * minute });
        check('c3b override floor restored after expiry', 6, expired.policy.stages.test!.floor);

        const elanPolicy = loadElanLedgerPolicy();
        const frozenLedger: KnobRow[] = [
          { kind: 'knob', id: 'GUARDIAN:stage-slots.test.cap:1', elan: 'GUARDIAN', knob: 'stage-slots.test.cap', from: 8, to: 10, clamp: [6, 12], at: new Date(start - 20 * minute).toISOString(), verify_at: new Date(start - 10 * minute).toISOString(), status: 'reverted', reason: 'no effect', revert_if: 'test.done <= 0', expected: 'test.done > 0' },
          { kind: 'knob', id: 'GUARDIAN:stage-slots.test.cap:2', elan: 'GUARDIAN', knob: 'stage-slots.test.cap', from: 8, to: 10, clamp: [6, 12], at: new Date(start - 5 * minute).toISOString(), verify_at: new Date(start - 1 * minute).toISOString(), status: 'frozen', reason: 'no effect', revert_if: 'test.done <= 0', expected: 'test.done > 0', hosts: ['h-a'] },
        ];
        const gated = gateStageSlots({
          snapshot: { ...applied.snapshot, stages: { ...applied.snapshot.stages, test: { ...applied.snapshot.stages.test, wired: true, cap: 10, prev: 8, delta: 2, queueDepth: 12, doneInWindow: 1, lane: { open: [{ host: 'h-a' }] } } } } as never,
          policy: applied.policy, ledger: frozenLedger, elan: 'GUARDIAN', parent: 'OP', now: new Date(start), elanPolicy,
        });
        check('c3b freeze holds test cap up-step', [['test'], 8], [gated.held, (gated.snapshot.stages.test as { cap: number }).cap]);
      }

      // C3c: liveLaneHosts must not use memAvailGb as total RAM when total RAM and spotProfile are absent
      {
        const c3cDir = join(ctx.universeRoot, 'c3c');
        mkdirSync(c3cDir, { recursive: true });
        const prevLedger = process.env.RESOURCE_FACTS_LEDGER;
        const prevPolicy = process.env.RESOURCE_FACTS_POLICY;
        const policyPath = join(c3cDir, 'policy.json');
        writeFileSync(policyPath, JSON.stringify({ hosts: {} }));
        process.env.RESOURCE_FACTS_POLICY = policyPath;
        const c3cBase = Date.now() - 2 * minute;
        const schema = loadHostTagSchema();
        try {
          const policy = parseStageSlotsPolicy(parse(yaml('stage-slots')));
          const hostName = `c3c-worker-${ctx.seed}`;
          const caps: number[] = [];
          for (const [idx, memAvail] of [64, 16, 8].entries()) {
            const t = c3cBase + idx * 1000;
            const ledgerPath = join(c3cDir, `resource-facts-${idx}.jsonl`);
            writeFileSync(ledgerPath, '');
            process.env.RESOURCE_FACTS_LEDGER = ledgerPath;
            writeHost({ op: 'add', host: hostName, kind: 'host', by: 'GUARDIAN', reason: 'sim host', addTags: ['role:gate', 'role:test'] }, { ledgerPath, now: new Date(t), schema });
            writeHost({ op: 'set', host: hostName, by: 'GUARDIAN', reason: 'sim ready', health: 'ready' }, { ledgerPath, now: new Date(t), schema });
            writeHostFacts([{ host: hostName, reachable: true, load1: 0, ncpu: 16, memAvailGb: memAvail, diskFreeMb: 100_000, factsOnly: true }], new Date(t), ledgerPath);
            resetResourceFactsCache();
            const hosts = liveLaneHosts('pregate', t);
            const target = hosts.find(h => h.host === hostName);
            check(`c3c tick ${idx} host is eligible (${target?.why ?? 'missing'})`, true, target?.ok ?? false);
            check(`c3c tick ${idx} ramGb is null when total RAM unmeasured`, null, target?.ramGb ?? null);
            const tick = stageSlotsTick({
              now: t, policy, hosts: [], testHosts: hosts, ghShareLeft: null,
              prev: { stages: { test: { cap: 4 } } },
              signalRows: [{ at: new Date(t).toISOString(), stage: 'test', cap: 4, waiting: 12, done: 0, refused: {} }],
            });
            caps.push(tick.testPlan!.cap);
          }
          check('c3c multi-tick cap stays 4 despite falling memAvailGb', [4, 4, 4], caps);
        } finally {
          resetResourceFactsCache();
          if (prevLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
          else process.env.RESOURCE_FACTS_LEDGER = prevLedger;
          if (prevPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY;
          else process.env.RESOURCE_FACTS_POLICY = prevPolicy;
        }
      }

      ctx.recorder.event('core-findings.kit-failure-inbox', { seed: ctx.seed, ok: errors.length === 0 });
      return errors.length ? simWorldFailure(errors.join('\n'), errors[0]!) : { ok: true };
    },
  },
];
