import { expect, spyOn, test } from 'bun:test';
import { performance } from 'node:perf_hooks';
import { mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { debug } from '../debug/log.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { readResourceLedger, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { actorStateQuietly, loadActorContractPolicy, registerActorQuietly, releaseActorQuietly } from './actor-register.js';

test('process registration, coalesced heartbeat and idempotent release share one actor row', async () => {
  const root = mkdtempSync('/tmp/actor-contract-');
  const previous = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  const path = resourceLedgerPath(root);
  const id = 'process:synthetic@test-host';
  const { gapMs, stallAfterMin } = loadActorContractPolicy();
  const events = () => readResourceLedger(path);
  const actor = () => foldWorld(events(), new Date()).actors[0];

  async function failTwoAppends(write: () => void) {
    const backup = path + '.backup';
    renameSync(path, backup);
    mkdirSync(path);
    let failures = 0;
    const twoFailures = Promise.withResolvers<void>();
    const unsubscribe = debug.registerSink({
      name: 'actor-contract-write-failure',
      emit(log) {
        if (log.event === 'actor-write-failed' && ++failures === 2) twoFailures.resolve();
      },
    });
    try {
      write();
      await Promise.race([twoFailures.promise, delay(gapMs * 3, undefined, { ref: false }).then(() => {
        throw new Error('Expected two state append failures');
      })]);
    } finally {
      unsubscribe();
      rmdirSync(path);
      renameSync(backup, path);
    }
  }

  try {
    expect(registerActorQuietly({
      id, kind: 'process', host: 'test-host', owner: 'test-owner', purpose: 'Synthetic process',
      placement: 'pod', capabilities: { shell: 'test-shell' },
    }, 'process-test')).toBe(true);
    expect(actor()).toMatchObject({
      id, kind: 'process', host: 'test-host', owner: 'test-owner', state: 'live', registered: true,
      wake: 'on-demand', meta: { placement: 'pod', capabilities: { shell: 'test-shell' } },
    });
    const initial = events().length;
    actorStateQuietly(id, 'working', 'process-events');
    actorStateQuietly(id, 'stalled', 'process-events');
    expect(events()).toHaveLength(initial);
    await delay(gapMs + 30);
    expect(actor()).toMatchObject({ heartbeatSource: 'process-events', meta: { state: 'stalled' } });
    expect(events()).toHaveLength(initial + 2);

    actorStateQuietly(id, 'stalled', 'process-events');
    expect(events()).toHaveLength(initial + 2);
    const afterSla = new Date(Date.parse(actor()!.heartbeatAt!) + stallAfterMin * 60_000 + 1);
    expect(foldWorld(events(), afterSla).actors[0]?.state).toBe('zombie');

    await failTwoAppends(() => actorStateQuietly(id, 'working', 'process-events'));
    // Both writes failed. No second state event is needed to publish the transition.
    expect(actor()?.meta.state).toBe('stalled');
    await delay(gapMs * 2 + 30);
    expect(actor()?.meta.state).toBe('working');

    actorStateQuietly(id, 'stalled', 'process-events');
    await failTwoAppends(() => {
      releaseActorQuietly(id, 'process-test');
      releaseActorQuietly(id, 'process-test');
      actorStateQuietly(id, 'idle', 'process-events');
    });
    expect(actor()?.declaredState).toBe('live');
    await delay(gapMs * 2 + 30);
    releaseActorQuietly(id, 'process-test');
    expect(events()).toHaveLength(initial + 5);
    expect(actor()).toMatchObject({ declaredState: 'off', state: 'off', meta: { state: 'working' } });
  } finally {
    releaseActorQuietly(id, 'process-test');
    if (previous === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previous, previousSource);
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

test('#43722 a live actor repeating the same state refreshes its heartbeat past the refresh interval (no zombie)', async () => {
  const root = mkdtempSync('/tmp/actor-refresh-');
  const previous = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  const path = resourceLedgerPath(root);
  const id = 'process:refresh@test-host';
  const { gapMs, refreshMs } = loadActorContractPolicy();
  // graphs/policies/actor-contract.yaml sets the refresh interval to five minutes.
  expect(refreshMs).toBe(300_000);
  const events = () => readResourceLedger(path);
  let skew = 0;
  const realNow = performance.now.bind(performance);
  const clock = spyOn(performance, 'now').mockImplementation(() => realNow() + skew);
  try {
    expect(registerActorQuietly({ id, kind: 'process', host: 'test-host', purpose: 'Refresh' }, 'refresh-test')).toBe(true);
    await delay(gapMs + 30);
    actorStateQuietly(id, 'working', 'refresh-events');
    const afterState = events().length;
    actorStateQuietly(id, 'working', 'refresh-events');
    expect(events()).toHaveLength(afterState);
    skew = refreshMs + 1;
    actorStateQuietly(id, 'working', 'refresh-events');
    expect(events().length).toBeGreaterThan(afterState);
    expect(events().at(-1)).toMatchObject({ event: 'world-sweep', beats: { [id]: expect.any(String) } });
  } finally {
    clock.mockRestore();
    releaseActorQuietly(id, 'refresh-test');
    if (previous === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previous, previousSource);
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
