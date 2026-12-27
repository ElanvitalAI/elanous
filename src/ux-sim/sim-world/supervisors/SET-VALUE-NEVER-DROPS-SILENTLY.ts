import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { invalidateOpsValues, resolveOpsValues, withOpsValues } from '../../../kit/ops-values/reader.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import type { SimWorldScenario } from '../types.js';

const file = 'fleet.yaml';
const keys = ['expired', 'replaced', 'removed', 'raised', 'same', 'soon'];
const key = (name: string) => `${file}#${name}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SET-VALUE-NEVER-DROPS-SILENTLY',
  title: 'A fleet reader observes falls and warns before the end, retrying failed observation',
  async run(ctx) {
    const root = join(ctx.universeRoot, `ledger-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const alarm = join(root, 'alarms', 'ops.jsonl');
    const registry = join(root, 'registry.yaml');
    const policy = (names: string[]) => writeFileSync(registry, stringify({ version: 1, writers: ['OP'],
      expiry_notice_hours: 1, alarm_file: alarm,
      keys: Object.fromEntries(names.map(name => [key(name), { type: 'int', min: 0, max: 100 }])) }));
    const start = Date.parse('2026-12-26T10:00:00Z') + ctx.seed * 1000;
    const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
    const doc = Object.fromEntries(keys.map(name => [name, 3]));
    const put = (name: string, value: number, by: string, until: string | null) => {
      const store = OpsValueStore.open(root)!;
      try { store.set(key(name), value, by, 'scene', until, at(0)); } finally { store.close(); invalidateOpsValues(); }
    };
    const read = (minute: number) => withOpsValues(file, doc, { stateRoot: root, registryPath: registry, now: new Date(at(minute)) }) as Record<string, number>;
    const events = (): Record<string, unknown>[] => existsSync(alarm)
      ? readFileSync(alarm, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    try {
      policy(keys);
      const emptyState = join(root, 'empty-state');
      withOpsValues('unrelated.yaml', {}, { stateRoot: emptyState, registryPath: registry });
      assert.equal(existsSync(emptyState), false, 'unregistered policy must not write state');
      put('expired', 94, 'expired-writer', at(120));
      put('replaced', 94, 'old-writer', at(240));
      put('removed', 94, 'removed-writer', at(240));
      put('raised', 40, 'raise-writer', at(240));
      put('same', 40, 'same-writer', at(240));
      put('soon', 94, 'soon-writer', at(90));
      assert.equal(read(0).expired, 94);
      const state = join(root, 'ops-values', 'observations', `${Buffer.from(file).toString('base64url')}.json`);
      const stateInode = statSync(state).ino;
      for (let i = 0; i < 100; i++) read(0);
      assert.equal(statSync(state).ino, stateInode, 'unchanged observations must not rewrite state');
      const lock = `${state}.lock`;
      mkdirSync(lock);
      const stale = new Date(Date.now() - 61_000);
      utimesSync(lock, stale, stale);
      put('replaced', 20, 'new-writer', at(240));
      put('raised', 50, 'new-writer', at(240));
      put('same', 40, 'new-writer', at(240));
      policy(keys.filter(name => name !== 'removed'));
      // Obstruct the named alarm path. Reads must still work, and the next read must retry.
      mkdirSync(alarm, { recursive: true });
      const duringFailure = read(31);
      assert.equal(duringFailure.replaced, 20);
      assert.equal(duringFailure.removed, 3);
      rmSync(alarm, { recursive: true });
      read(31); read(31);
      const beforeExpiry = events();
      for (const [name, cause] of [['replaced', 'replaced'], ['removed', 'removed'], ['soon', 'ending-soon']]) {
        assert.equal(beforeExpiry.filter(e => e.key === key(name!) && e.cause === cause).length, 1, `${name}: missing retry or warning before expiry`);
      }
      assert.equal(read(121).expired, 3);
      read(121);
      const observed = events();
      ctx.recorder.event('ops-value-alarms', { seed: ctx.seed, events: observed });
      const one = (name: string, cause: string, before: number, after: number) => {
        const found = observed.filter(e => e.key === key(name) && e.cause === cause);
        assert.equal(found.length, 1, `${name}/${cause}: expected one event, observed ${found.length}`);
        assert.equal(found[0]!.before, before);
        assert.equal(found[0]!.after, after);
        return found[0]!;
      };
      assert.equal(one('expired', 'expired', 94, 3).beforeBy, 'expired-writer');
      const replaced = one('replaced', 'replaced', 94, 20);
      assert.equal(replaced.beforeBy, 'old-writer'); assert.equal(replaced.afterBy, 'new-writer');
      assert.equal(one('removed', 'removed', 94, 3).beforeBy, 'removed-writer');
      const warning = one('soon', 'ending-soon', 94, 3);
      assert.equal(warning.until, at(90));
      assert.equal(observed.filter(e => e.key === key('raised') || e.key === key('same')).length, 0);

      // Removing the last registered key still observes a cached row, without marking a reader.
      const loneFile = 'lone.yaml', loneKey = `${loneFile}#limit`;
      writeFileSync(registry, stringify({ version: 1, writers: ['OP'], alarm_file: alarm,
        keys: { [loneKey]: { type: 'int', min: 0, max: 100 } } }));
      const store = OpsValueStore.open(root)!;
      try { store.set(loneKey, 80, 'lone-writer', 'scene', at(240), at(0)); } finally { store.close(); invalidateOpsValues(); }
      const loneDoc = { limit: 3 };
      withOpsValues(loneFile, loneDoc, { stateRoot: root, registryPath: registry, now: new Date(at(0)) });
      const readers = join(root, 'ops-values', 'readers');
      const readerFile = join(readers, readdirSync(readers)[0]!);
      const readerBefore = readFileSync(readerFile, 'utf8');
      writeFileSync(registry, stringify({ version: 1, writers: ['OP'], alarm_file: alarm, keys: {} }));
      assert.equal((withOpsValues(loneFile, loneDoc, { stateRoot: root, registryPath: registry, now: new Date(at(1)) }) as typeof loneDoc).limit, 3);
      withOpsValues(loneFile, loneDoc, { stateRoot: root, registryPath: registry, now: new Date(at(1)) });
      const removed = events().filter(e => e.key === loneKey && e.cause === 'removed');
      assert.equal(removed.length, 1);
      assert.deepEqual([removed[0]!.before, removed[0]!.after, removed[0]!.beforeBy, removed[0]!.afterBy], [80, 3, 'lone-writer', null]);
      assert.equal(readFileSync(readerFile, 'utf8'), readerBefore, 'unregistered file must not record a reader');
      resolveOpsValues(root);
      const stateBefore = readdirSync(join(root, 'ops-values', 'observations')).sort();
      withOpsValues('unrelated.yaml', {}, { stateRoot: root, registryPath: registry });
      assert.deepEqual(readdirSync(join(root, 'ops-values', 'observations')).sort(), stateBefore);
      assert.equal(readFileSync(readerFile, 'utf8'), readerBefore, 'unrelated policy must not write a reader mark with a populated ledger');

      // Separate processes contend on the same observation, rather than sharing a memo.
      const raceFile = 'race.yaml', raceKey = `${raceFile}#limit`;
      writeFileSync(registry, stringify({ version: 1, writers: ['OP'], alarm_file: alarm,
        keys: { [raceKey]: { type: 'int', min: 0, max: 100 } } }));
      const setRace = (value: number, by: string) => {
        const db = OpsValueStore.open(root)!;
        try { db.set(raceKey, value, by, 'scene', at(240), at(0)); } finally { db.close(); invalidateOpsValues(); }
      };
      setRace(90, 'race-old');
      withOpsValues(raceFile, { limit: 3 }, { stateRoot: root, registryPath: registry, now: new Date(at(0)) });
      setRace(10, 'race-new');
      const readerModule = fileURLToPath(new URL('../../../kit/ops-values/reader.ts', import.meta.url));
      const script = `import { withOpsValues } from ${JSON.stringify(readerModule)}; withOpsValues(${JSON.stringify(raceFile)}, {limit:3}, {stateRoot:${JSON.stringify(root)}, registryPath:${JSON.stringify(registry)}, now:${start + 60_000}});`;
      const child = () => new Promise<void>((resolve, reject) => {
        const proc = spawn(process.execPath, ['-e', script], { stdio: 'pipe' });
        let errors = '';
        proc.stderr.on('data', data => { errors += String(data); });
        proc.on('error', reject);
        proc.on('close', code => code === 0 ? resolve() : reject(new Error(`reader exited ${code}: ${errors}`)));
      });
      await Promise.all([child(), child()]);
      const raced = events().filter(e => e.key === raceKey && e.cause === 'replaced');
      assert.equal(raced.length, 1, 'simultaneous readers must say the fall once');
      assert.deepEqual([raced[0]!.before, raced[0]!.after, raced[0]!.beforeBy, raced[0]!.afterBy], [90, 10, 'race-old', 'race-new']);
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    }
  },
}];
