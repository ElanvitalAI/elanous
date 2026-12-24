import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { admittedWorkers } from '../fleet/admitted-workers.js';
import { world } from './goal-fleet-host-multi-batch-proof.js';
import { simWorldScenarios as expiryScenes } from './CONDUCTOR-HOST-PLACE-HOLD-WITH-EXPIRY.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'COREFIX-51507', title: 'Dotted hosts have independent holds and releases',
  run: async ctx => {
    // A capsule's TMPDIR can be inside the real ~/.elanous; keep the CLI ledger outside the operational root.
    ctx = { ...ctx, universeRoot: mkdtempSync(join(tmpdir(), 'corefix-51507-')) };
    const failures: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    for (const [held, other] of [['worker.a', 'worker.b'], ['worker.b', 'worker.a']] as const) {
      const w = world(ctx, `dotted-${held}`, { goals: 1 });
      const now = new Date();
      const until = new Date(now.getTime() + 3600_000).toISOString();
      const root = join(w.d.dir, 'operator-state');
      const target = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(w.d.dir, target, 'dir');
      const command = (...args: string[]) => spawnElanousSync(['--config-dir', root, 'autopilot', 'host', ...args], { stateDir: root, encoding: 'utf8', env: { ...process.env, ELANOUS_TRACK: 'OP', ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
      const set = command('hold', held, '--until', until, '--why', 'maintenance');
      check(`U1 ${held} CLI hold exit`, 0, set.status);
      const d = { ...w.d, now, ports: { ...w.d.ports, hosts: admittedWorkers([held, other], { [held]: 0.125, [other]: 0.125 }) } };
      const waiting = Object.values(readLedger(d).goals)[0]!;
      nodePlace(d);
      const placed = Object.values(readLedger(d).batches).map(b => b.host);
      check(`C1 ${held} held, ${other} available`, [other], placed);
      const releaseOther = command('release', other);
      check(`E1 releasing ${other} leaves ${held} held`, true, !!readLedger(d).operatorHostHolds?.[held]);
      check(`U1 ${other} CLI release exit`, 0, releaseOther.status);
      command('hold', other, '--until', until, '--why', 'other maintenance');
      command('release', held);
      check(`E1 releasing ${held} leaves ${other} held`, true, !!readLedger(d).operatorHostHolds?.[other]);
      check(`E1 releasing ${held} removes only it`, false, !!readLedger(d).operatorHostHolds?.[held]);
      const ledger = readLedger(d);
      ledger.goals['after-release'] = { ...waiting, id: 'after-release' };
      writeFileSync(join(d.dir, 'ledger.json'), JSON.stringify(ledger));
      nodePlace(d);
      check(`E1 ${held} takes work on the next tick after release`, held, Object.values(readLedger(d).batches).find(b => b.goals.includes('after-release'))?.host ?? null);
    }
    const expiry = await expiryScenes[0]!.run(ctx);
    if (!expiry.ok) failures.push(`C1 expiry and federation: expected success, observed ${expiry.reason ?? expiry.diff}`);
    {
      const w = world(ctx, 'legacy-prefix', { goals: 1 });
      const now = new Date(), until = new Date(now.getTime() + 3600_000).toISOString();
      const ledger = readLedger(w.d), waiting = Object.values(ledger.goals)[0]!;
      // Exact pre-upgrade ledger: the old writer discarded the suffix and had no version marker.
      ledger.operatorHostHolds = { worker: { until, why: 'legacy maintenance', by: 'OP', at: now.toISOString() } };
      writeFileSync(join(w.d.dir, 'ledger.json'), JSON.stringify(ledger));
      const root = join(w.d.dir, 'operator-state'), target = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dirname(target), { recursive: true }); symlinkSync(w.d.dir, target, 'dir');
      const command = (...args: string[]) => spawnElanousSync(['--config-dir', root, 'autopilot', 'host', ...args], { stateDir: root, encoding: 'utf8', env: { ...process.env, ELANOUS_TRACK: 'OP', ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
      const d = { ...w.d, now, ports: { ...w.d.ports, hosts: admittedWorkers(['worker.a', 'worker.b', 'spare']) } };
      nodePlace(d);
      check('C1 legacy prefix blocks both possible original hosts', ['spare'], Object.values(readLedger(d).batches).map(b => b.host));
      const refused = command('release', 'worker.a');
      check('E1 ambiguous dotted release is refused', true, refused.status !== 0);
      check('E1 refusal identifies the stored key', true, String(refused.stderr).includes('release worker explicitly'));
      check('E1 ambiguous legacy hold remains', true, !!readLedger(d).operatorHostHolds?.worker);
      check('C1 explicit stored-key release succeeds', 0, command('release', 'worker').status);
      const after = readLedger(d);
      check('C1 stored-key release removes the legacy hold', false, !!after.operatorHostHolds?.worker);
      after.goals['after-legacy-release'] = { ...waiting, id: 'after-legacy-release' };
      writeFileSync(join(d.dir, 'ledger.json'), JSON.stringify(after));
      nodePlace({ ...d, ports: { ...d.ports, hosts: admittedWorkers(['worker.a']) } });
      check('C1 original host accepts work after release', 'worker.a', Object.values(readLedger(d).batches).find(b => b.goals.includes('after-legacy-release'))?.host ?? null);
    }
    {
      const w = world(ctx, 'short-host', { goals: 1 });
      const now = new Date(), until = new Date(now.getTime() + 3600_000).toISOString();
      const root = join(w.d.dir, 'operator-state'), target = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dirname(target), { recursive: true }); symlinkSync(w.d.dir, target, 'dir');
      const hold = spawnElanousSync(['--config-dir', root, 'autopilot', 'host', 'hold', 'worker', '--until', until, '--why', 'short host'], { stateDir: root, encoding: 'utf8', env: { ...process.env, ELANOUS_TRACK: 'OP', ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
      check('E1 new short-host hold succeeds', 0, hold.status);
      nodePlace({ ...w.d, now, ports: { ...w.d.ports, hosts: admittedWorkers(['worker', 'worker.a']) } });
      check('E1 new short-host hold leaves dotted host available', ['worker.a'], Object.values(readLedger(w.d).batches).map(b => b.host));
    }
    {
      const running = { id: 'already-running', host: 'worker.a', goals: [], at: new Date().toISOString(), state: 'placed' as const, account: null };
      const w = world(ctx, 'two-operator-holds', { goals: 1, batches: { 'already-running': running } });
      const now = new Date();
      const until = new Date(now.getTime() + 3600_000).toISOString();
      const root = join(w.d.dir, 'operator-state');
      const target = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dirname(target), { recursive: true }); symlinkSync(w.d.dir, target, 'dir');
      const command = (...args: string[]) => spawnElanousSync(['--config-dir', root, 'autopilot', 'host', ...args], { stateDir: root, encoding: 'utf8', env: { ...process.env, ELANOUS_TRACK: 'OP', ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
      for (const host of ['worker.a', 'worker.b']) {
        const result = command('hold', host, '--until', until, '--why', `maintenance-${host}`);
        check(`U1 ${host} hold command exit`, 0, result.status);
        const row = readLedger(w.d).operatorHostHolds?.[host];
        check(`U1 ${host} ledger expiry reason and operator`, { until, why: `maintenance-${host}`, by: 'OP' }, row && { until: row.until, why: row.why, by: row.by });
      }
      const hosts = ['worker.a', 'worker.b', 'worker.c'];
      const d = { ...w.d, now, ports: { ...w.d.ports, hosts: admittedWorkers(hosts) } };
      nodePlace(d);
      const ledger = readLedger(d);
      check('U1 new work skips both held servers', ['worker.c'], Object.values(ledger.batches).filter(b => b.id !== running.id).map(b => b.host));
      check('E1 existing work remains unchanged while held', running, ledger.batches[running.id]);
    }
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
