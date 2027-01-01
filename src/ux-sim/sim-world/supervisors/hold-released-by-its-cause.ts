// HOLD-RELEASED-BY-ITS-CAUSE — A server closed for its disk opens only when the disk has room
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { idlePolicy, runIdleCapacity } from '../../../kit/res-organs/idle-capacity.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { lifecycleHold, machineLifecycle, type MachineDoors } from '../../../res-graphs/machine-lifecycle.js';
import { wholeThenBrokenOffThenWhole } from '../clean-second-run.js';
import { idleFixture } from './guardian-idle-while-queued.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOLD-RELEASED-BY-ITS-CAUSE',
    title: 'A server closed for its disk opens only when the disk has room',
    run: context => wholeThenBrokenOffThenWhole(context, 'hold-released.first-part', async ctx => {
      const failures: string[] = [];
      const check = (row: string, label: string, actual: unknown, expected: unknown) => {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${row}: ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}.`);
        }
      };

      const openedDirs: string[] = [];
      const createWorld = (tag: string) => {
        const root = join(ctx.universeRoot, `${tag}-s${ctx.seed}`);
        mkdirSync(root, { recursive: true });
        openedDirs.push(root);
        let minute = 0;
        const s = { health: 'ready', freeGb: 34, calls: [] as string[], stopped: [] as string[] };
        const start = Date.parse('2026-12-22T18:07:00Z');
        const now = () => new Date(start + minute * 60_000);
        const host = (): HostFact =>
          ({
            ...idleFixture().hosts[1]!,
            host: 'worker',
            paid: true,
            paidApproved: true,
            preemptible: false,
            roles: [],
            registryHealth: s.health,
            diskFreeMb: s.freeGb * 1024,
            readiness: { verdict: 'ready', at: now().toISOString(), failed: [] },
          }) as unknown as HostFact;
        const doors: MachineDoors = {
          async provision() {
            throw Error('no replacement');
          },
          async join() {},
          async verify() {
            return true;
          },
          live() {
            s.calls.push('open');
            s.health = 'ready';
          },
          withdraw() {},
          busy: () => false,
          retire() {},
          async deleteDevice() {},
          async terminate() {},
          async reuse() {},
          escalate(step) {
            if (step.startsWith('disk:')) s.calls.push('alarm');
          },
          growDisk: async () => ({ outcome: 'capped', volumeGb: 300 }),
          reclaim: async () => s.freeGb,
          hold() {
            s.calls.push('hold');
            s.health = 'degraded';
          },
        };
        const lifecycleTick = async () => {
          minute += 1;
          try {
            await machineLifecycle(root, host(), { measuredAt: now().toISOString(), outcome: 'ready' }, doors);
          } catch (e) {
            if (!String(e).includes('failed at provision')) throw e;
            s.stopped.push(String(e));
          }
        };
        const idlePulses = () => {
          let reprobes = 0;
          for (let i = 0; i < 2; i++) {
            minute += 3;
            const f = idleFixture();
            runIdleCapacity(
              root,
              now(),
              {
                post: () => 1,
                reprobe: () => {
                  reprobes++;
                  return true;
                },
                clearReady: h => {
                  s.calls.push('reopen ' + h.host);
                  s.health = 'ready';
                  return true;
                },
              },
              {
                ...f,
                desk: { ...f.desk!, at: now().toISOString() },
                hosts: [...f.hosts.map(h => ({ ...h, loadAt: now().toISOString() })), host()],
                held: h => lifecycleHold(root, h.host),
              },
              idlePolicy(root),
            );
          }
          return reprobes;
        };
        const writeLifecycleState = (raw: string) => {
          mkdirSync(join(root, 'machine-lifecycle'), { recursive: true });
          writeFileSync(join(root, 'machine-lifecycle/worker.json'), raw);
        };
        /** What the lifecycle itself wrote about this server: the step and how it went. */
        const journal = (step: string) => readFileSync(join(root, 'machine-lifecycle/ledger.jsonl'), 'utf8').trim().split('\n')
          .map(line => JSON.parse(line) as { step: string; outcome?: string }).filter(row => row.step === step).map(row => row.outcome);
        return { root, s, journal, lifecycleTick, idlePulses, writeLifecycleState };
      };

      try {
        // C1: 디스크로 막은 서버를 유휴 자리 점검이 풀지 못하고, 디스크가 풀리면 수명 점검이 연다
        const c1 = createWorld('c1');
        await c1.lifecycleTick();
        const c1Reprobes = c1.idlePulses();
        check('C1', 'idle check cannot reopen disk-blocked server', [c1Reprobes, c1.s.health, lifecycleHold(c1.root, 'worker'), c1.s.calls], [0, 'degraded', 'disk at the cap', ['hold', 'alarm']]);
        c1.s.freeGb = 120;
        await c1.lifecycleTick();
        check('C1', 'lifecycle check opens server once disk space recovers', [c1.s.health, lifecycleHold(c1.root, 'worker'), c1.s.calls], ['ready', null, ['hold', 'alarm', 'open']]);
        check('C1', 'the journal of the lifecycle holds one hold and one opening', [c1.journal('hold'), c1.journal('live')], [['ok'], ['recover']]);
        check('C1', 'no step of the lifecycle failed while it held and opened the server', c1.s.stopped, []);
        ctx.recorder.event('hold-released.first-part', { held: c1.journal('hold'), opened: c1.journal('live'), stopped: c1.s.stopped });

        // E1: 막은 까닭(디스크 상한, 새 서버로 넘기는 중, 상태 읽기 불가)이 전혀 없으면 유휴 자리 점검이 준비됨으로 다시 연다; 까닭이 있으면 닫힌 채로 둔다
        const e1Clear = createWorld('e1-clear');
        e1Clear.s.health = 'degraded';
        e1Clear.s.freeGb = 120;
        const e1Reprobes = e1Clear.idlePulses();
        check('E1', 'idle check reopens degraded ready-passing server without valid hold cause', [e1Reprobes, e1Clear.s.health, e1Clear.s.calls], [1, 'ready', ['reopen worker']]);

        const e1Held = createWorld('e1-held');
        await e1Held.lifecycleTick();
        for (const [label, raw, expectedHold] of [
          ['disk limit', '{"at":"","failures":0,"held":true}', 'disk at the cap'],
          ['handover to new server', '{"at":"","failures":0,"successor":"fresh"}', 'handing over to fresh'],
          ['unreadable state', '{', 'lifecycle state unreadable'],
        ] as const) {
          e1Held.writeLifecycleState(raw);
          e1Held.s.health = 'degraded';
          const reprobes = e1Held.idlePulses();
          check('E1', `idle check keeps server closed when held by ${label}`, [reprobes, e1Held.s.health, lifecycleHold(e1Held.root, 'worker')], [0, 'degraded', expectedHold]);
        }

        // U1: 정책 디스크 상한으로 수명 점검이 막고 경보를 보낸 뒤 유휴 자리 점검은 풀지 못하고, 밖에서 열리면 추가 경보 없이 다시 막으며, 디스크 여유 복구 후 수명 점검이 연다
        const u1 = createWorld('u1');
        await u1.lifecycleTick();
        const u1Reprobes = u1.idlePulses();
        check('U1', 'held with alarm and stays degraded after idle check', [u1Reprobes, u1.s.health, lifecycleHold(u1.root, 'worker'), u1.s.calls], [0, 'degraded', 'disk at the cap', ['hold', 'alarm']]);
        u1.s.health = 'ready';
        await u1.lifecycleTick();
        check('U1', 'externally reopened while disk short is reblocked without another alarm', [u1.s.health, lifecycleHold(u1.root, 'worker'), u1.s.calls], ['degraded', 'disk at the cap', ['hold', 'alarm', 'hold']]);
        u1.s.freeGb = 120;
        await u1.lifecycleTick();
        check('U1', 'disk space recovery lets lifecycle check reopen server', [u1.s.health, lifecycleHold(u1.root, 'worker'), u1.s.calls], ['ready', null, ['hold', 'alarm', 'hold', 'open']]);

        ctx.recorder.event('hold-released-by-its-cause', { seed: ctx.seed, failures });
        return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
      } catch (error) {
        return simWorldFailure(`scene: expected lifecycle and idle checks to complete, observed ${String(error)}.`);
      } finally {
        for (const dir of openedDirs) {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    }, true),
  },
];
