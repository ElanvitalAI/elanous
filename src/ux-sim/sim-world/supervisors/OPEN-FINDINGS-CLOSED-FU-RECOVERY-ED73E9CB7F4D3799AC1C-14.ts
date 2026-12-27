import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { sweepOpRevival } from '../../../kit/op-mandate/nexus-watch.js';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { acquireTickLock, tickGuardPolicy, tickHolderPath } from '../../../loops/trigger-tick-guard.js';
import type { SimWorldScenario } from '../types.js';

// This helper runs in a network-isolated, read-only sandbox; the state directory is
// its only writable mount. It uses the shipped trigger dispatcher and graph runner.
export async function exercise(root: string) {
  const repo = resolve(import.meta.dir, '../../../..');
  const ledger = join(root, 'elan/organs/op/ceo-ticks.jsonl');
  mkdirSync(join(root, 'elan/organs/op'), { recursive: true });
  mkdirSync(join(root, 'loop-logs'), { recursive: true, mode: 0o700 });
  const now = new Date();
  const stale = new Date(now.getTime() - 32 * 60_000 - 234);
  writeFileSync(ledger, '');
  utimesSync(ledger, stale, stale);
  // A damaged declaration is rejected before registration or ledger changes.
  const broken = join(root, 'broken-trigger.yaml');
  writeFileSync(broken, 'graph_id: [broken');
  const ledgerBefore = readFileSync(ledger, 'utf8');
  assert.throws(() => readTriggerDecl(broken, repo), /flow sequence|unexpected|end of the stream/i);
  assert.throws(() => readTriggerDecl(join(root, 'missing-trigger.yaml'), repo), /ENOENT/);
  assert.equal(existsSync(join(root, 'graph-trigger-registry.db')), false);
  assert.equal(readFileSync(ledger, 'utf8'), ledgerBefore);
  assert.equal(statSync(ledger).mtimeMs, stale.getTime());
  const db = openTriggerRegistry(root);
  try { registerTrigger(db, readTriggerDecl('graphs/triggers/op-ceo-tick.yaml', repo), { now: stale }); } finally { db.close(); }
  const proc = { startMs: () => now.getTime(), command: () => 'eln loop trigger tick', kill: () => assert.fail('live holder'), toleranceMs: 0 };
  const lock = acquireTickLock(root, { now, proc, policy: tickGuardPolicy(), self: { pid: 123, pidStartedAt: now.toISOString(), at: now.toISOString() } });
  assert.ok(lock.acquired);
  try {
    const spawn = async (command: string) => {
      const args = Array.from(command.matchAll(/"(?:[^"\\]|\\.)*"/g), m => JSON.parse(m[0]) as string).slice(1);
      const cli = new Command().exitOverride();
      registerTriggerCommands(cli.command('loop'), { stateRoot: root, root: repo, now: () => now, tickLockProcess: proc, hqGate: null, isolate: null, launcher: null });
      await cli.parseAsync(args, { from: 'user' });
      return { code: Number(process.exitCode ?? 0) };
    };
    const first = await sweepOpRevival({ stateRoot: root, now, spawn });
    assert.equal(first.status, 'restarted');
    const rows = readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    assert.equal(rows.length, 1, 'the real graph must append a CEO row');
    assert.ok(Date.parse(rows[0].at) >= now.getTime());
    const written = statSync(ledger).mtimeMs;
    assert.ok(written > stale.getTime());
    const nextNow = new Date();
    assert.ok(nextNow.getTime() >= written, 'observation must follow the write');
    const next = await sweepOpRevival({ stateRoot: root, now: nextNow, spawn });
    assert.equal(next.status, 'recovered');
    assert.equal(statSync(ledger).mtimeMs, written);
  } finally { lock.release(); }

  const malformedRoot = join(root, 'malformed-holder');
  const holderNow = new Date(now.getTime() + 1_000);
  const held = acquireTickLock(malformedRoot, {
    now: holderNow,
    proc,
    policy: tickGuardPolicy(),
    self: { pid: 456, pidStartedAt: holderNow.toISOString(), at: holderNow.toISOString() },
  });
  assert.ok(held.acquired);
  try {
    writeFileSync(tickHolderPath(malformedRoot), JSON.stringify({ pid: 456, pidStartedAt: holderNow.toISOString(), at: 'not-a-date' }));
    const contender = acquireTickLock(malformedRoot, {
      now: new Date(holderNow.getTime() + 1_000),
      proc,
      policy: tickGuardPolicy(),
      self: { pid: 789, pidStartedAt: holderNow.toISOString(), at: new Date(holderNow.getTime() + 1_000).toISOString() },
    });
    assert.equal(contender.acquired, false);
    assert.equal(contender.why, 'held-unidentified');
    writeFileSync(tickHolderPath(malformedRoot), JSON.stringify({ pid: 456, pidStartedAt: holderNow.toISOString(), at: holderNow.toISOString() }));
  } finally { held.release(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-FU-RECOVERY-ED73E9CB7F4D3799AC1C-14',
  title: 'Recovery uses the shipped CEO graph and its actual ledger write',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const helper = import.meta.path;
    const code = `import { exercise } from ${JSON.stringify(helper)}; await exercise(${JSON.stringify(root)});`;
    const bwrapArgs = [
      'bwrap', '--unshare-net', '--ro-bind', '/', '/', '--bind', root, root,
      '--proc', '/proc', '--dev', '/dev', '--setenv', 'HOME', root,
      '--setenv', 'ELANOUS_STATE_DIR', root, '--setenv', 'ELANOUS_STATE_DIR_SOURCE', 'test',
      '--setenv', 'TMPDIR', root, process.execPath, '-e', code,
    ];
    const sandbox = Bun.spawn(bwrapArgs, { stdout: 'pipe', stderr: 'pipe' });
    const [out, err, status] = await Promise.all([new Response(sandbox.stdout).text(), new Response(sandbox.stderr).text(), sandbox.exited]);
    assert.equal(status, 0, `${out}\n${err}`);
    ctx.recorder.event('recovery', { status: 'recovered' });
    return { ok: true };
  },
}];
