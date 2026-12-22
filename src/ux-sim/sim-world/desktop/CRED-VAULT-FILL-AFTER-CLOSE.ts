import assert from 'node:assert/strict';
import { existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { createScreenLedger } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { createNativeComputerUseHost } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import pack from '../../worlds/packs/desktop/CRED-VAULT-FILL-AFTER-CLOSE.yaml';
import { cmd, supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import type { SimWorldScenario } from '../types.js';
import { gatedDrive } from './rtcu-native-execute-through-gate.js';

const proof = 'CRED-VAULT-FILL-AFTER-CLOSE';
type Mode = 'close-during-begin' | 'open' | 'unwritable-during-begin' | 'close-after-started';

const cases: readonly [id: string, mode: Mode][] = [
  [proof, 'close-during-begin'],
  [`${proof}-OPEN`, 'open'],
  [`${proof}-UNWRITABLE`, 'unwritable-during-begin'],
  [`${proof}-STARTED`, 'close-after-started'],
];

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, mode]) => ({
  id,
  title: `Vault sign-in close race (${mode})`,
  async run(ctx) {
    const root = join(ctx.universeRoot, id, String(ctx.seed));
    const plan = mode === 'close-after-started'
      ? [cmd('type private-input', 1), cmd('type private-input', 2)]
      : [cmd('type private-input', 1)];
    const brain = supervisedBrain(join(root, 'supervisor'), plan);
    const app = brain.session.targetApp;
    const rawLedger = createScreenLedger({ dir: join(root, 'screen'), allowedApps: [app], allowedWindows: ['active'] });
    const moved = rawLedger.dir + '-moved';
    const calls: string[][] = [];
    const replies: Array<Record<string, unknown>> = [];
    let hands = 0;
    let activeSession: Awaited<ReturnType<ReturnType<typeof createNativeComputerUseHost>['bind']>> | undefined;
    let closeDone: Promise<void> | undefined;

    const ledger: typeof rawLedger = {
      ...rawLedger,
      append(input) {
        const row = rawLedger.append(input);
        if (input.result === 'pending') {
          if (mode === 'close-during-begin' && activeSession) {
            closeDone = activeSession.close();
          } else if (mode === 'unwritable-during-begin') {
            renameSync(rawLedger.dir, moved); // also stops a run as root, where file modes do not
          }
        }
        return row;
      },
    };

    const leaseRoot = join(root, 'lease'); // never the lock of a real hand session on this computer
    const host = createNativeComputerUseHost({
      ...brain.host,
      leaseRoot,
      brain: (request, signal) => brain.host.bind(request, signal),
      screen: {
        ledger,
        capture: async () => ({
          app,
          windowId: 'active',
          width: 2,
          height: 2,
          pixels: new Uint8Array(16).fill(171),
          regions: [{ kind: 'window', name: 'Sign in', app, rect: [0, 0, 2, 2], windowId: 'active' }],
        }),
      },
      vault: {
        targetApp: app,
        accountRef: pack.facts.account_ref,
        async inject(ref, target, signal) {
          signal.throwIfAborted();
          calls.push([ref, target]);
          if (mode === 'close-after-started' && activeSession) {
            closeDone = activeSession.close();
            throw new Error('vault interrupted by close');
          }
          return { applied: true };
        },
      },
      backend: { platform: 'synthetic', async apply() { hands++; return { applied: true }; } },
    });

    const observedHost: typeof host = {
      ...host,
      async bind(request, signal, execution) {
        const session = await host.bind(request, signal, execution);
        activeSession = session;
        return {
          ...session,
          async execute(command, run) {
            const reply = await session.execute(command, run);
            replies.push(reply as Record<string, unknown>);
            return reply;
          },
        };
      },
    };

    try {
      const result = await gatedDrive(observedHost, {
        mode: 'drive',
        goal: 'Sign in',
        target_app: app,
        irreversible: ['submit'],
      }, id);
      await closeDone;

      assert.equal(hands, 0);
      assert.ok(existsSync(leaseRoot));
      const rows = rawLedger.rows();
      assert.ok(!JSON.stringify([result, rows]).includes('private-input'));

      if (mode === 'open') {
        assert.deepEqual(calls, [[pack.facts.account_ref, app]]);
        assert.equal(result.outcome, 'done');
        assert.deepEqual(rows.map(r => r.result), ['pending', 'done']);
      } else if (mode === 'close-during-begin') {
        assert.deepEqual(calls, []);
        assert.equal(result.outcome, 'failed');
        assert.deepEqual(rows.map(r => r.result), ['pending', 'failed']);
        assert.equal(replies[0]?.reason, 'session closed');
        assert.equal(replies[0]?.retry, false);
      } else if (mode === 'unwritable-during-begin') {
        assert.deepEqual(calls, []);
        assert.equal(result.outcome, 'failed');
        assert.equal(replies[0]?.retry, false);
      } else {
        assert.deepEqual(calls, [[pack.facts.account_ref, app]]);
        assert.equal(result.outcome, 'failed');
        assert.equal(replies[0]?.status, 'applied-unknown');
        assert.equal(replies[0]?.applied, 'unknown');
        assert.equal(replies[0]?.retry, false);
      }

      ctx.recorder.event('rtcu.vault-close', { mode, hands, injections: calls.length });
      return { ok: true };
    } finally {
      if (existsSync(moved)) renameSync(moved, rawLedger.dir);
    }
  },
}));
