// PROMISE-KEPT-FU-RECOVERY-5D759BA6EBC5EF6EAB8B-268 — Invalid Codex CLI mirror is renewed on owner host and independently verified
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { runNode, type NodeDeps } from '../../../../graphs/loop-agents/guardian/nodes/codex-mirror.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { liveWriteRows, sweepReadiness, type SshPort } from '../../../kit/host-readiness/live.js';
import { liveApply } from '../../../kit/host-readiness/normalize.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { CODEX_LEASE_REMOTE_DIR, codexMirrorHomes } from '../../../secret/codex-cli-mirror.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

function writeInvalidMirror(home: string): void {
  const dir = join(home, CODEX_LEASE_REMOTE_DIR);
  const codexDefault = join(dir, 'codex-default');
  mkdirSync(codexDefault, { recursive: true });
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({
    version: 1,
    providers: {
      'openai-codex': {
        source: 'mirror',
        codexHome: codexDefault,
        tokens: { accessToken: 'stale-access', refreshToken: 'forbidden-refresh', expiresAt: Date.now() + 3_600_000 },
      },
    },
  }));
  writeFileSync(join(codexDefault, 'auth.json'), JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: { access_token: 'stale-access' },
  }));
}

function writeValidMirror(home: string, nowMs: number): void {
  const dir = join(home, CODEX_LEASE_REMOTE_DIR);
  const codexDefault = join(dir, 'codex-default');
  mkdirSync(codexDefault, { recursive: true });
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({
    version: 1,
    providers: {
      'openai-codex': {
        source: 'mirror',
        codexHome: codexDefault,
        tokens: { accessToken: 'renewed-access-token', expiresAt: nowMs + 3_600_000 },
      },
    },
  }));
  writeFileSync(join(codexDefault, 'auth.json'), JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: { access_token: 'renewed-access-token' },
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-FU-RECOVERY-5D759BA6EBC5EF6EAB8B-268',
    title: 'Invalid Codex CLI mirror is renewed on owner host and independently verified',
    async run(ctx) {
      // An assertion failure at the repaired relay check must not contaminate a later run.
      const interrupted = join(ctx.universeRoot, 'interrupted');
      const rerun = join(ctx.universeRoot, 'rerun');
      const interruption = new Error('synthetic failure at relay check');
      let reached = false;
      try {
        await runPromise({ ...ctx, universeRoot: interrupted }, () => { reached = true; throw interruption; });
        assert.fail('relay check did not throw');
      } catch (error) {
        if (error !== interruption) throw error;
      }
      assert.equal(reached, true);
      assert.equal(existsSync(interrupted), false, 'failed run cleaned its fixture universe');
      try {
        const result = await runPromise({ ...ctx, universeRoot: rerun });
        if (!result.ok) return result;
      } finally {
        rmSync(rerun, { recursive: true, force: true });
      }
      assert.equal(existsSync(rerun), false, 'successful rerun cleaned its fixture universe');
      return runPromise(ctx);
    },
  },
];

async function runPromise(ctx: SimWorldScenarioContext, onRelayCheck?: () => void): Promise<Awaited<ReturnType<SimWorldScenario['run']>>> {
  if (onRelayCheck) {
    try { return await runPromiseBody(ctx, onRelayCheck); }
    finally { rmSync(ctx.universeRoot, { recursive: true, force: true }); }
  }
  return runPromiseBody(ctx);
}

/** Run the same injected disk failure with or without the owner renewal. */
export async function runMirrorRecoveryProof(ctx: SimWorldScenarioContext, repair: boolean): Promise<Awaited<ReturnType<SimWorldScenario['run']>>> {
  return runPromiseBody(ctx, undefined, repair);
}

async function runPromiseBody(ctx: SimWorldScenarioContext, onRelayCheck?: () => void, repair = true): Promise<Awaited<ReturnType<SimWorldScenario['run']>>> {
      const inboxRoot = join(ctx.universeRoot, 'inbox');
      const ledger = resourceLedgerPath(inboxRoot);
      const relayHome = join(ctx.universeRoot, 'relay-worker');
      const fixedHome = join(ctx.universeRoot, 'fixed-worker');
      writeInvalidMirror(relayHome);
      writeInvalidMirror(fixedHome);

      // The mirror inspector uses the real clock, so keep the fixture's expiry in its future.
      const nowMs = Date.now();
      const now = () => new Date(nowMs);
      const epochSec = Math.floor(nowMs / 1000);
      const homes: Record<string, string> = { 'relay-worker': relayHome, 'fixed-worker': fixedHome };
      const mirrorLine = 'Codex CLI mirror invalid. Renew on the owner host.';

      // Run the actual owner command in a child with a private HOME, state, lease and transport.
      // The only ssh executable available to that child accepts the fixture host and executes
      // the shipped remote installer locally in its own HOME. No credentials are real.
      const ownerFixed = join(ctx.universeRoot, 'owner-push-worker');
      // A second real sweep uses a separate invalid named-account mirror, not the
      // legacy sweep's fabricated default-account push callback.
      const realSweepHome = join(ctx.universeRoot, 'real-sweep-worker');
      const realMirrorDir = join(realSweepHome, CODEX_LEASE_REMOTE_DIR);
      const realMirrorHome = join(realMirrorDir, 'codex-accounts', 'team');
      mkdirSync(realMirrorHome, { recursive: true });
      writeFileSync(join(realMirrorDir, 'auth.json'), JSON.stringify({ version: 1, providers: { 'openai-codex:team': { source: 'mirror', codexHome: realMirrorHome, tokens: { accessToken: 'stale-access', refreshToken: 'forbidden-refresh', expiresAt: nowMs + 3_600_000 } } } }));
      writeFileSync(join(realMirrorHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'stale-access' } }));
      const ownerMirrorDir = join(ownerFixed, CODEX_LEASE_REMOTE_DIR);
      const ownerMirrorHome = join(ownerMirrorDir, 'codex-accounts', 'team');
      mkdirSync(ownerMirrorHome, { recursive: true });
      writeFileSync(join(ownerMirrorDir, 'auth.json'), JSON.stringify({ version: 1, providers: { 'openai-codex:team': { source: 'mirror', codexHome: ownerMirrorHome, tokens: { accessToken: 'stale-access', refreshToken: 'forbidden-refresh', expiresAt: nowMs + 3_600_000 } } } }));
      writeFileSync(join(ownerMirrorHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'stale-access' } }));
      const ownerHome = join(ctx.universeRoot, 'owner');
      const ownerState = join(ownerHome, '.elanous');
      const ownerCodex = join(ownerHome, '.codex');
      const bin = join(ownerHome, 'bin');
      for (const dir of [ownerState, ownerCodex, bin, join(ownerHome, '.elanous-hq')]) mkdirSync(dir, { recursive: true });
      const putJson = (path: string, value: unknown) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(value)); };
      const expiry = nowMs + 240 * 3_600_000;
      const access = `fixture.${Buffer.from(JSON.stringify({ exp: Math.floor(expiry / 1000) })).toString('base64url')}.fixture`;
      putJson(join(ownerState, 'config.json'), { hq: { hostName: 'owner-fixture', arbiter: 'local', standby: '' }, llm: { codexTokenOwnerHost: 'owner-fixture' } });
      putJson(join(ownerState, 'auth.json'), { version: 1, providers: { 'openai-codex:team': { authMode: 'chatgpt', codexHome: ownerCodex, tokens: { accessToken: access, refreshToken: 'fixture-refresh', expiresAt: expiry } } } });
      putJson(join(ownerCodex, 'auth.json'), { auth_mode: 'chatgpt', tokens: { access_token: access, refresh_token: 'fixture-refresh' } });
      putJson(join(ownerHome, '.elanous-hq', 'lease.json'), { holder: 'owner-fixture', generation: 1, acquiredAt: epochSec, renewedAt: epochSec, ttlSeconds: 3600 });
      const sshBin = join(bin, 'ssh');
      writeFileSync(sshBin, `#!/bin/sh\ncase "$7" in fixed-worker) export HOME=${JSON.stringify(ownerFixed)} ;; real-sweep-worker) export HOME=${JSON.stringify(realSweepHome)} ;; *) exit 97 ;; esac\nexec /bin/sh -c "$8"\n`);
      chmodSync(sshBin, 0o700);
      const pushOwnerMirror = (host = 'fixed-worker') => spawnElanousSync(['codex', 'mirror', 'push', host, '--only', 'codex'], {
        stateDir: ownerState, cwd: ctx.universeRoot,
        env: { NODE_ENV: 'test', HOME: ownerHome, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, ELANOUS_STATE_DIR: ownerState, ELANOUS_STATE_DIR_SOURCE: 'explicit',
          ELANOUS_SEAT_STATE: join(ownerHome, 'no-seat'), ELANOUS_HOME: join(ownerHome, 'install'), CODEX_HOME: ownerCodex,
          TMPDIR: join(ownerHome, 'tmp'), XDG_CONFIG_HOME: join(ownerHome, 'xdg'), XDG_CACHE_HOME: join(ownerHome, 'cache') },
        encoding: 'utf8', timeout: 180_000,
      });
      mkdirSync(join(ownerHome, 'tmp'), { recursive: true });

      recordWorldEvents([
        { event: 'world-actor', by: 'GUARDIAN', at: now().toISOString(), actor: { id: 'host:relay-worker', kind: 'host', host: 'relay-worker', registered: true, declaredState: 'live', mode: 'owner', meta: { registryState: 'active', registryHealth: 'ready', tags: ['billing:spot', 'role:hand'], roles: ['hand'], paid: true, paidApproved: true } } },
        { event: 'world-actor', by: 'GUARDIAN', at: now().toISOString(), actor: { id: 'host:fixed-worker', kind: 'host', host: 'fixed-worker', registered: true, declaredState: 'live', mode: 'owner', meta: { registryState: 'active', registryHealth: 'ready', tags: ['billing:fixed', 'role:hand'], roles: ['hand'], paid: true, paidApproved: true } } },
      ], ledger);

      const inspectDisk = (host: string) => {
        const inspected = codexMirrorHomes(homes[host]!, ['default']);
        return inspected?.status.default ?? 'absent';
      };

      assert.equal(inspectDisk('fixed-worker'), 'invalid', 'before repair: fixed-worker mirror on disk must be invalid');
      assert.equal(inspectDisk('relay-worker'), 'invalid', 'before repair: relay-worker mirror on disk is invalid');
      assert.equal(codexMirrorHomes(ownerFixed, ['team'])?.status.team, 'invalid', 'owner push starts with an invalid team mirror');
      if (!repair) {
        const policy = loadReadinessPolicy();
        const fact: HostFact = { host: 'owner-push-worker', roles: ['hand'], hq: false, paid: true, paidApproved: true,
          health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger', state: 'active', tags: ['billing:fixed', 'role:hand'] };
        const noRepairInbox = join(ctx.universeRoot, 'no-repair-inbox');
        const before = await sweepReadiness({ policy, done: null, hosts: [fact], inboxRoot: noRepairInbox, now,
          writeRows: rows => rows.length, ssh: async () => ({ status: 0, startMs: nowMs, endMs: nowMs, stderr: '',
            stdout: `os=Linux\nbrain_mirror=${codexMirrorHomes(ownerFixed, ['team'])?.status.team}\nbrain_auth=ok\n` }) });
        assert.equal(before.results[0]?.mirrorFailure, 'invalid');
        assert.deepEqual(failures(noRepairInbox).filter(f => f.closed === undefined && f.line === mirrorLine).map(f => f.ref), ['owner-push-worker']);
        ctx.recorder.event('mirror-recovery-control', { repair: false, status: 'invalid' });
        return simWorldFailure('Owner renewal disabled: invalid mirror failure remains open', 'mirror failure row remained open after renewal');
      }
      const ownerPush = pushOwnerMirror();
      assert.equal(ownerPush.status, 0, `owner mirror push must succeed: ${ownerPush.stderr}`);
      assert.equal(codexMirrorHomes(ownerFixed, ['team'])?.status.team, 'ready', 'shipped owner push renews the invalid mirror');
      assert.equal(inspectDisk('relay-worker'), 'invalid', 'owner push does not modify the relay mirror');

      const ssh: SshPort = async (host) => {
        const status = host === 'real-sweep-worker' ? (codexMirrorHomes(realSweepHome, ['team'])?.status.team ?? 'absent') : inspectDisk(host);
        return {
          status: 0,
          startMs: nowMs,
          endMs: nowMs,
          stderr: '',
          stdout: [
            'os=Linux',
            `epoch=${epochSec}`,
            'tailnet=ok',
            'bun=1.3.4',
            'node=v25.8.2',
            'git=git version 2.43.0',
            'mirror_clean=ok',
            'source_managed=ok',
            'source_whole=ok',
            'history_whole=ok',
            'repo=/r',
            `head_epoch=${epochSec}`,
            'modules=/r',
            'native=ok',
            'pty_spawn=ok',
            'disk_free_kb=209715200',
            'mem_total_kb=33554432',
            'work_tree=true',
            'origin_url=https://example.invalid/repo.git',
            'git_name=Worker',
            'git_email=worker@example.invalid',
            'gate_runtime=ok',
            `brain_mirror=${status}`,
            'brain_auth=ok',
          ].join('\n') + '\n',
        };
      };

      const relayFact: HostFact = {
        host: 'relay-worker', roles: ['hand'], hq: false, paid: true, paidApproved: true,
        health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger', state: 'active', tags: ['billing:spot'],
      };
      const fixedFact: HostFact = { ...relayFact, host: 'fixed-worker', tags: ['billing:fixed'] };
      const policy = loadReadinessPolicy();

      // This child runs the shipped liveApply without the optional push seam. Its
      // environment is the private owner fixture, including a closed fake SSH transport.
      const seamFree = join(ctx.universeRoot, 'seam-free.ts');
      const normalizeUrl = pathToFileURL(resolve('src/kit/host-readiness/normalize.ts')).href;
      const policyUrl = pathToFileURL(resolve('src/kit/host-readiness/index.ts')).href;
      writeFileSync(seamFree, `import { liveApply } from ${JSON.stringify(normalizeUrl)};\nimport { loadReadinessPolicy } from ${JSON.stringify(policyUrl)};\nconst apply = liveApply(loadReadinessPolicy(), async () => { throw Error('unexpected ssh'); });\nconst ok = await apply('brain-auth', ${JSON.stringify({ ...fixedFact, host: 'real-sweep-worker' })}, []);\nprocess.exitCode = ok ? 0 : 1;\n`);
      const ownerEnv = { NODE_ENV: 'test' as const, HOME: ownerHome, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, ELANOUS_STATE_DIR: ownerState, ELANOUS_STATE_DIR_SOURCE: 'explicit',
        ELANOUS_SEAT_STATE: join(ownerHome, 'no-seat'), ELANOUS_HOME: join(ownerHome, 'install'), CODEX_HOME: ownerCodex,
        TMPDIR: join(ownerHome, 'tmp'), XDG_CONFIG_HOME: join(ownerHome, 'xdg'), XDG_CACHE_HOME: join(ownerHome, 'cache') };
      const seamFreePush = () => spawnElanousSync([], { bin: seamFree, stateDir: ownerState, cwd: ctx.universeRoot,
        env: ownerEnv, encoding: 'utf8', timeout: 180_000 });

      // The outer sweep transports the seam-free child's result only. The shipped
      // liveApply inside that child itself opens the owner mirror push entry.
      const realInbox = join(ctx.universeRoot, 'real-sweep-inbox');
      const realLedger = resourceLedgerPath(realInbox);
      recordWorldEvents([{ event: 'world-actor', by: 'GUARDIAN', at: now().toISOString(), actor: { id: 'host:real-sweep-worker', kind: 'host', host: 'real-sweep-worker', registered: true, declaredState: 'live', mode: 'owner', meta: { registryState: 'active', registryHealth: 'ready', tags: ['billing:fixed', 'role:hand'], roles: ['hand'], paid: true, paidApproved: true } } }], realLedger);
      const realFact: HostFact = { ...fixedFact, host: 'real-sweep-worker' };
      assert.equal(codexMirrorHomes(realSweepHome, ['team'])?.status.team, 'invalid');
      const realBefore = await sweepReadiness({ policy, done: null, hosts: [realFact], inboxRoot: realInbox, now, tipEpoch: epochSec,
        writeRows: rows => liveWriteRows(rows, realLedger, now()), ssh });
      assert.equal(realBefore.results[0]?.mirrorFailure, 'invalid');
      const realPushed: string[] = [];
      const realAfter = await sweepReadiness({ policy, done: null, hosts: [realFact], inboxRoot: realInbox, now, tipEpoch: epochSec,
        writeRows: rows => liveWriteRows(rows, realLedger, now()), ssh,
        apply: async (action, fact) => {
          if (action !== 'brain-auth' || fact.host !== 'real-sweep-worker') return false;
          realPushed.push(fact.host);
          return seamFreePush().status === 0;
        },
      });
      assert.deepEqual(realPushed, ['real-sweep-worker']);
      assert.equal(codexMirrorHomes(realSweepHome, ['team'])?.status.team, 'ready', 'the shipped owner push renewed the swept mirror');
      assert.equal(realAfter.results[0]?.brainAuth, 'ok');
      assert.equal(realAfter.results[0]?.mirrorFailure, undefined);
      assert.ok(realAfter.results[0]?.passed?.includes('codex_mirror'));
      assert.ok(realAfter.results[0]?.actions?.includes('brain-auth:applied'));
      assert.deepEqual(failures(realInbox).filter(f => f.closed === undefined && f.line === mirrorLine), [], 'real owner renewal closes the invalid mirror failure');

      // Control sweep without repair: mirror remains invalid and failure is recorded for fixed-worker only.
      const before = await sweepReadiness({
        policy, done: null, hosts: [relayFact, fixedFact], inboxRoot, now, tipEpoch: epochSec,
        writeRows: rows => liveWriteRows(rows, ledger, now()), ssh,
      });
      const beforeRelay = before.results.find(r => r.host === 'relay-worker');
      const beforeFixed = before.results.find(r => r.host === 'fixed-worker');
      assert.equal(beforeRelay?.brainAuth, 'ok');
      assert.equal(beforeRelay?.mirrorFailure, undefined);
      assert.equal(beforeFixed?.brainAuth, 'missing');
      assert.equal(beforeFixed?.mirrorFailure, 'invalid');
      assert.equal(inspectDisk('fixed-worker'), 'invalid', 'without repair: fixed-worker mirror remains invalid');
      assert.deepEqual(
        failures(inboxRoot).filter(f => f.closed === undefined && f.line === mirrorLine).map(f => f.ref),
        ['fixed-worker'],
      );

      // Repair sweep via shipped liveApply -> owner-host pushMirror -> independent re-probe.
      const pushed: string[] = [];
      const apply = liveApply(policy, ssh, fixedHome, undefined, (host) => {
        pushed.push(host);
        writeValidMirror(homes[host]!, nowMs);
        return { rc: 0 };
      });
      const after = await sweepReadiness({
        policy, done: null, hosts: [relayFact, fixedFact], inboxRoot, now, tipEpoch: epochSec,
        writeRows: rows => liveWriteRows(rows, ledger, now()), ssh, apply,
      });
      const afterRelay = after.results.find(r => r.host === 'relay-worker');
      const afterFixed = after.results.find(r => r.host === 'fixed-worker');

      assert.deepEqual(pushed, ['fixed-worker'], 'only non-relay host receives owner-host mirror renewal');
      assert.equal(inspectDisk('fixed-worker'), 'ready', 'after repair: independent mirror inspection must be ready');
      assert.equal(afterRelay?.brainAuth, 'ok');
      assert.equal(afterRelay?.mirrorFailure, undefined);
      onRelayCheck?.();
      assert.equal(inspectDisk('relay-worker'), 'invalid', 'relay mirror remains invalid after the repaired sweep');
      assert.ok(!afterRelay?.actions?.some(action => action.startsWith('brain-auth:')), 'relay receives no brain-auth repair');

      // Run the scheduler's shipped nodes against the same relay disk. Its lease result is
      // deliberately independent of the selected mirror targets and of mirror health.
      const schema = loadHostTagSchema();
      const scheduledPushes: string[] = [];
      const scheduler: NodeDeps = {
        stateRoot: join(ctx.universeRoot, 'scheduler'), now,
        schema: () => schema,
        facts: () => resolveFacts({ actors: null, ledger: null, tagSchema: schema, hqHost: null, policy: { hosts: {
          'relay-worker': { roles: ['hand'], health: 'healthy', tags: ['role:hand'] },
          'fixed-worker': { roles: ['hand'], health: 'healthy', tags: ['role:hand'] },
        } } }),
        spotHost: host => host === 'relay-worker',
        push: host => { scheduledPushes.push(host); return { rc: 0, line: 'fixture transport accepted' }; },
        renewRelay: () => [{ host: 'relay-worker', ok: true, action: 'renewed', expiresAt: new Date(nowMs + 3_600_000).toISOString() }],
      };
      assert.equal(runNode('relay-renew', scheduler).outcome, 'ok');
      assert.equal(runNode('relay-verify', scheduler).outcome, 'ok');
      assert.equal(inspectDisk('relay-worker'), 'invalid', 'a renewed relay lease does not renew or remove its mirror');
      const targets = runNode('targets', scheduler);
      assert.deepEqual(targets.targets, ['fixed-worker'], 'scheduled mirror targets exclude the spot host');
      assert.deepEqual(targets.skipped, [{ host: 'relay-worker', reason: 'spot' }]);
      assert.equal(runNode('push', scheduler).outcome, 'ok');
      assert.deepEqual(scheduledPushes, ['fixed-worker']);
      assert.equal(runNode('verify', scheduler).outcome, 'ok');
      assert.equal(inspectDisk('relay-worker'), 'invalid', 'scheduled push leaves the relay mirror invalid');
      assert.equal(afterFixed?.mirrorFailure, undefined);
      assert.equal(afterFixed?.brainAuth, 'ok');
      assert.ok(afterFixed?.passed?.includes('codex_mirror'), 'codex_mirror check must pass after renewal');
      assert.ok(afterFixed?.actions?.includes('brain-auth:applied'), 'brain-auth repair must be applied');
      assert.ok(!afterFixed?.actions?.includes('verification:failed'), 'post-repair verification must succeed');

      const mirrorRows = failures(inboxRoot).filter(f => f.ref === 'fixed-worker' && f.line === mirrorLine);
      assert.equal(mirrorRows.length, 1, 'one fixed-worker mirror failure row');
      assert.ok(mirrorRows[0]?.closed !== undefined, 'verified renewal closes the mirror failure row');
      if (mirrorRows.length !== 1 || mirrorRows[0]!.closed === undefined) {
        return simWorldFailure(
          `Expected fixed-worker mirror failure row to be closed after renewal; observed ${JSON.stringify(mirrorRows)}`,
          'mirror failure row remained open after renewal',
        );
      }

      ctx.recorder.event('promise-kept-mirror-recovery', {
        pushed,
        beforeFixed: beforeFixed?.mirrorFailure,
        afterFixed: { mirrorFailure: afterFixed?.mirrorFailure, brainAuth: afterFixed?.brainAuth, actions: afterFixed?.actions },
        afterRelay: { mirrorFailure: afterRelay?.mirrorFailure, brainAuth: afterRelay?.brainAuth },
        diskAfter: inspectDisk('fixed-worker'),
      });
      return { ok: true };
}
