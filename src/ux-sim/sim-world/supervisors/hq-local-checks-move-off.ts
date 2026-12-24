// HQ-LOCAL-CHECKS-MOVE-OFF — GATE-DESK executes tests-gates-offload on remote host without local HQ checks or promotion
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { readDeskMailbox } from '../../../kit/gate-desk/mailbox-read.js';
import { loadHostTagSchema, resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { planHostWrite } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { actOwner } from '../../../msg/order-doors.js';
import { loadOrderRoutes, sendOrder, type OrderDoor } from '../../../msg/order-routes.js';
import { gatePost } from '../../../msg/post-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-23T14:00:00.000Z');

function initRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git(['init', '-q']);
  git(['config', 'user.email', 'sim@elanous.invalid']);
  git(['config', 'user.name', 'Sim']);
  writeFileSync(join(dir, 'README.md'), 'sim\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'init']);
  return git(['rev-parse', 'HEAD']);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HQ-LOCAL-CHECKS-MOVE-OFF',
    title: 'GATE-DESK executes tests-gates-offload on remote host without local HQ checks or promotion',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'state');
      const repoDir = join(ctx.universeRoot, 'repo');
      const noRepoDir = join(ctx.universeRoot, 'not-a-repo');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(noRepoDir, { recursive: true });
      const headSha = initRepo(repoDir);

      // Keep OP alive so replies to OP are not blocked.
      const opHome = agentHome(stateRoot, 'op-ceo');
      mkdirSync(opHome, { recursive: true });
      writeFileSync(join(opHome, 'last-tick.json'), JSON.stringify({ at: new Date(T0).toISOString() }));

      const routes = loadOrderRoutes();
      const testsGatesRoute = routes.symptoms['tests-gates'];
      if (testsGatesRoute?.act !== 'tests-gates-offload' || testsGatesRoute.cell !== undefined) {
        return simWorldFailure(JSON.stringify(testsGatesRoute), 'order-routes.yaml must name tests-gates act: tests-gates-offload');
      }
      if (actOwner('tests-gates-offload') !== 'GATE-DESK') {
        return simWorldFailure(JSON.stringify(actOwner('tests-gates-offload')), 'actOwner(tests-gates-offload) must be GATE-DESK');
      }

      const mail = openMsgStore(defaultMsgStorePath(stateRoot));
      const priorState = process.env.ELANOUS_STATE_DIR;
      const priorLedger = process.env.RESOURCE_FACTS_LEDGER;
      const ledgerPath = resourceLedgerPath(stateRoot);
      process.env.ELANOUS_STATE_DIR = stateRoot;
      process.env.RESOURCE_FACTS_LEDGER = ledgerPath;
      const hostPlan = planHostWrite(null, { op: 'add', host: 'remote-host-a', health: 'ready', addTags: ['role:test'], by: 'GUARDIAN', reason: 'sim remote ledger host' }, loadHostTagSchema(), new Date(T0).toISOString());
      const readyAt = new Date(T0 + 1).toISOString();
      const readyEvent = {
        event: 'world-actor', at: readyAt, by: 'loop:heal/readiness',
        actor: {
          id: 'host:remote-host-a', kind: 'host', mode: 'owner', host: 'remote-host-a',
          meta: {
            tags: ['role:test'],
            loadAt: readyAt, load1: 0.5, ncpu: 8, memAvailGb: 16, memTotalGb: 32, diskFreeMb: 50000,
            readiness: { verdict: 'ready', at: readyAt, failed: [], passed: ['base', 'userns', 'gate_mirror'] },
            capability: { base: true, userns: true, gate_mirror: true },
          },
        },
      };
      mkdirSync(dirname(ledgerPath), { recursive: true });
      writeFileSync(ledgerPath, [...hostPlan.events, readyEvent].map(e => JSON.stringify(e)).join('\n') + '\n');
      resetResourceFactsCache();
      try {
        const releasedCells: string[] = [];
        const door: OrderDoor = argv => {
          if (argv[0] === 'release') {
            releasedCells.push(argv.join(' '));
            return { rc: 0, out: 'added' };
          }
          const at = (flag: string) => argv[argv.indexOf(flag) + 1] ?? '';
          const refs = argv.flatMap((a, i) => argv[i - 1] === '--ref' ? [a] : []);
          const g = gatePost(
            { envelope: { from: at('--from'), to: at('--to'), kind: at('--kind'), body: at('--body'), refs }, entrance: 'cli' },
            { divertedRoot: '/dev/null', isOrgan: () => true, pendingPassive: () => 0, turnsLastHour: () => 0, append: () => undefined, log: () => undefined } as unknown as Parameters<typeof gatePost>[1],
          );
          if (g.action === 'refuse') return { rc: 2, out: `msg: ${g.error}` };
          const posted = mail.post({ from: at('--from'), to: at('--to'), kind: at('--kind') as 'request', body: at('--body'), refs });
          return { rc: 0, out: `posted #${posted.id}` };
        };

        const orderArgv = [
          'msg', 'post', '--from', 'OP', '--to', 'GATE-DESK', '--kind', 'request',
          '--body', '[OP · 오더 · 기한 30분] 본부 시험·게이트 3.8코어 — 원장 원격 호스트로 offload(eln offload run --remote · eln self gate --changed) · 본부 로컬 검사 0 · 승격 아님',
        ];
        const routed = sendOrder(door, orderArgv, 'tests-gates', { version: '0.4.25' });
        if (routed.rc !== 0 || routed.routed?.to !== 'GATE-DESK' || routed.routed?.act !== 'tests-gates-offload' || releasedCells.length !== 0) {
          return simWorldFailure(JSON.stringify({ routed, releasedCells }), 'tests-gates order did not route to GATE-DESK act tests-gates-offload');
        }

        const launched: Array<{ key: string; kind: string; host?: string; cmd?: string; snapshot?: string }> = [];
        const runner = gateDeskScaleWith({
          mailbox: (root, address, nowMs) => readDeskMailbox(root, address, nowMs, { offloadRepo: repoDir }),
          boundary: {
            room: lane => lane === 'test-run' ? [{ host: 'remote-host-a', free: 2, memAvailGb: 16, roles: ['test'], toolchain: { bun: true } }] : [],
            laneCap: () => 8,
            launch: job => {
              launched.push({ key: job.key, kind: job.kind, host: job.host, cmd: job.params.cmd, snapshot: job.params.snapshot });
              return 4242;
            },
          },
        });

        const firstTick = await runner({ stateRoot, nowMs: T0 });
        const secondTick = await runner({ stateRoot, nowMs: T0 + 1000 });
        const jobs = liveDeskStore(stateRoot).list();
        const opReplies = mail.list('OP').filter(m => m.from === 'GATE-DESK');
        const unread = mail.list('GATE-DESK');

        if (jobs.length !== 1 || jobs[0]!.kind !== 'offload-run' || jobs[0]!.params.snapshot !== headSha) {
          return simWorldFailure(JSON.stringify(jobs), 'expected exactly one offload-run job at repo snapshot');
        }
        if (jobs[0]!.params.cmd !== JSON.stringify(['bun', 'bin/elanous.mjs', 'self', 'gate', '--changed'])) {
          return simWorldFailure(JSON.stringify(jobs[0]!.params.cmd), 'unexpected offload-run cmd');
        }
        if (launched.length !== 1 || launched[0]!.host !== 'remote-host-a') {
          return simWorldFailure(JSON.stringify({ launched, dispatch: (firstTick.summary as { dispatch?: unknown }).dispatch }), 'expected remote-host-a dispatch and zero local HQ launches');
        }
        if (opReplies.length !== 1 || !opReplies[0]!.body.includes('tests-gates-offload') || !opReplies[0]!.body.includes('no local HQ checks, no promotion')) {
          return simWorldFailure(JSON.stringify(opReplies), 'expected single reply to OP confirming remote offload with no local checks or promotion');
        }
        if (unread.length !== 0) {
          return simWorldFailure(JSON.stringify(unread), 'expected GATE-DESK inbox to be acknowledged');
        }
        const secondInbox = (secondTick.summary as { inbox: { seen: number; queued: number; replied: number } }).inbox;
        if (secondInbox.seen !== 0 || secondInbox.queued !== 0 || secondInbox.replied !== 0) {
          return simWorldFailure(JSON.stringify(secondInbox), 'repeated tick must be idempotent');
        }

        // Edge E1: snapshot failure must fail closed (no local HQ checks, no job queued, honest failure reply).
        const badOrder = sendOrder(door, orderArgv, 'tests-gates', { version: '0.4.25' });
        if (badOrder.rc !== 0) return simWorldFailure(JSON.stringify(badOrder), 'failed to post edge order');
        const failInbox = readDeskMailbox(stateRoot, 'GATE-DESK', T0 + 2000, { offloadRepo: noRepoDir });
        const failReplies = mail.list('OP').filter(m => m.from === 'GATE-DESK' && m.body.includes('failed: snapshot not-a-repo'));
        if (failInbox.queued !== 0 || failReplies.length !== 1 || liveDeskStore(stateRoot).list().length !== 1) {
          return simWorldFailure(JSON.stringify({ failInbox, failReplies, jobs: liveDeskStore(stateRoot).list().length }), 'snapshot failure must not queue a job or run locally');
        }

        ctx.recorder.event('hq-local-checks-move-off', {
          act: testsGatesRoute.act,
          owner: actOwner('tests-gates-offload'),
          jobKey: jobs[0]!.key,
          host: launched[0]!.host,
          firstInbox: (firstTick.summary as { inbox: unknown }).inbox,
          secondInbox,
          failInbox,
        });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2 });
        return { ok: true };
      } finally {
        mail.close();
        if (priorState === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = priorState;
        if (priorLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
        else process.env.RESOURCE_FACTS_LEDGER = priorLedger;
        resetResourceFactsCache();
      }
    },
  },
];
