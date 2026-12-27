// RELAY-STATION — Relay station baton door validates and stores once under HQ-chosen name.
// Drives the real shipped brain-relay door (makeBrainRelayHandler + createRelayStation) and
// checkpoint HQ fetch (checkpointPass + liveFetchCheckpoints) inside ctx.universeRoot.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { createRelayStation } from '../../../llm/brain-relay/relay-station.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import { checkpointPass, emptyCheckpointState, liveFetchCheckpoints } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function joinRoot(): string {
  return new URL('../../../..', import.meta.url).pathname;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RELAY-STATION',
    title: 'Relay station baton door validates and stores once under HQ-chosen name',
    async run(ctx) {
      const workRoot = join(ctx.universeRoot, 'relay-station-run');
      const sourceDir = join(workRoot, 'source');
      const storeDir = join(workRoot, 'store');
      const stationDir = join(workRoot, 'station-bucket');
      mkdirSync(sourceDir, { recursive: true });
      mkdirSync(storeDir, { recursive: true });
      mkdirSync(stationDir, { recursive: true });

      const git = (cwd: string, args: readonly string[]) =>
        execFileSync('git', ['-C', cwd, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();

      const audit: RelayAuditRow[] = [];
      let stationEnabled = true;
      const policy: RelayPolicy = { ...RELAY_OFF, enabled: true };
      const admission = new RelayAdmission(policy);
      const spotToken = `spot-lease-seed-${ctx.seed}`;

      let baseSha = '';
      let headSha = '';

      const relayStation = createRelayStation({
        stationRoot: stationDir,
        maxBytes: 16 * 1024,
        currentBatch: () => 'batch-1',
        leasedGoal: (_peer, capsule) => (capsule === 'spot-relay-1' ? 'G1' : null),
        isBaseOnMain: (base) => base === baseSha,
      });

      const handler = makeBrainRelayHandler({
        policy: () => ({ ...policy, enabled: stationEnabled }),
        admission,
        token: () => 'hq-master-token',
        tailnetPeer: () => '100.64.0.42',
        spotKey: (tok, peer) =>
          tok === spotToken && peer === '100.64.0.42'
            ? { backends: ['claude'] }
            : null,
        refOf: () => null,
        provider: () => {
          throw new Error('relay-station must not start a provider session');
        },
        endSession: () => 0,
        record: (row) => audit.push(row),
        relayStation,
      });

      try {
        git(sourceDir, ['init', '-q', '-b', 'main']);
        writeFileSync(join(sourceDir, 'README.md'), 'base\n', 'utf8');
        git(sourceDir, ['add', 'README.md']);
        git(sourceDir, ['commit', '-q', '-m', 'base']);
        baseSha = git(sourceDir, ['rev-parse', 'HEAD']);

        writeFileSync(join(sourceDir, 'work.txt'), `seed-${ctx.seed}\n`, 'utf8');
        git(sourceDir, ['add', 'work.txt']);
        git(sourceDir, ['commit', '-q', '-m', 'goal G1 work']);
        headSha = git(sourceDir, ['rev-parse', 'HEAD']);

        const checkpointPolicy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(joinRoot()));
        const ref = `${checkpointPolicy.capsule.refPrefix}G1`;
        git(sourceDir, ['update-ref', ref, headSha]);

        const bundlePath = join(workRoot, 'valid.bundle');
        git(sourceDir, ['bundle', 'create', bundlePath, `${baseSha}..HEAD`]);
        const validBundleB64 = readFileSync(bundlePath).toString('base64');

        const postStation = (payload: Record<string, unknown>, method = 'POST', path = '/v1/brain/relay/station') =>
          handler.handle(
            new Request(`http://hq.invalid${path}`, {
              method,
              headers: {
                authorization: `Bearer ${spotToken}`,
                'content-type': 'application/json',
              },
              body: method === 'POST' ? JSON.stringify({ capsule: 'spot-relay-1', ...payload }) : undefined,
            }),
          );

        const errorCodeOf = async (res: Response): Promise<string> => {
          const text = await res.text().catch(() => '');
          try {
            return String((JSON.parse(text) as { error?: { code?: string } })?.error?.code ?? '');
          } catch {
            return text;
          }
        };

        // U1: A body with a relay lease puts a baton at the real relay door of a test universe
        const validRes = await postStation({
          goal: 'G1',
          batch: 'batch-1',
          base: baseSha,
          head: headSha,
          bundleBase64: validBundleB64,
        });
        if (validRes.status !== 200) {
          const code = await errorCodeOf(validRes);
          return simWorldFailure(`POST /v1/brain/relay/station returned ${validRes.status} (${code})`);
        }
        const validJson = (await validRes.json()) as { ok?: boolean; storedName?: string; already?: boolean };
        const expectedStoredName = 'relay-station/G1/batch-1/1.bundle';
        if (!validJson.ok || validJson.storedName !== expectedStoredName || validJson.already !== false) {
          return simWorldFailure(`expected storedName=${expectedStoredName}, got ${JSON.stringify(validJson)}`);
        }
        if (!existsSync(join(stationDir, expectedStoredName))) {
          return simWorldFailure(`stored baton missing at ${expectedStoredName}`);
        }

        // C1: Good baton submitted again is stored once (already=true, same HQ-chosen name)
        const dupRes = await postStation({
          goal: 'G1',
          batch: 'batch-1',
          base: baseSha,
          head: headSha,
          bundleBase64: validBundleB64,
        });
        const dupJson = (await dupRes.json()) as { ok?: boolean; storedName?: string; already?: boolean };
        if (dupRes.status !== 200 || !dupJson.already || dupJson.storedName !== expectedStoredName) {
          return simWorldFailure(`duplicate baton was not idempotent: ${JSON.stringify(dupJson)}`);
        }

        // C1: Refusal checks with exact reason codes
        const wrongGoalRes = await postStation({ goal: 'G2', batch: 'batch-1', base: baseSha, head: headSha, bundleBase64: validBundleB64 });
        if (wrongGoalRes.status !== 403 || (await errorCodeOf(wrongGoalRes)) !== 'wrong-goal') {
          return simWorldFailure(`wrong-goal baton not refused with wrong-goal (status=${wrongGoalRes.status})`);
        }

        const staleBatchRes = await postStation({ goal: 'G1', batch: 'batch-0', base: baseSha, head: headSha, bundleBase64: validBundleB64 });
        if (staleBatchRes.status !== 409 || (await errorCodeOf(staleBatchRes)) !== 'stale-batch') {
          return simWorldFailure(`stale-batch baton not refused with stale-batch (status=${staleBatchRes.status})`);
        }

        const oversizedRes = await postStation({
          goal: 'G1',
          batch: 'batch-1',
          base: baseSha,
          head: headSha,
          bundleBase64: Buffer.alloc(32 * 1024, 65).toString('base64'),
        });
        if (oversizedRes.status !== 413 || (await errorCodeOf(oversizedRes)) !== 'oversized') {
          return simWorldFailure(`oversized baton not refused with oversized (status=${oversizedRes.status})`);
        }

        const unknownBaseRes = await postStation({ goal: 'G1', batch: 'batch-1', base: 'f'.repeat(40), head: headSha, bundleBase64: validBundleB64 });
        if (unknownBaseRes.status !== 400 || (await errorCodeOf(unknownBaseRes)) !== 'unknown-base') {
          return simWorldFailure(`unknown-base baton not refused with unknown-base (status=${unknownBaseRes.status})`);
        }

        const keyRes = await postStation({
          goal: 'G1',
          batch: 'batch-1',
          base: baseSha,
          head: headSha,
          bundleBase64: Buffer.from('-----BEGIN OPENSSH PRIVATE KEY-----\nsecret').toString('base64'),
        });
        if (keyRes.status !== 400 || (await errorCodeOf(keyRes)) !== 'key-detected') {
          return simWorldFailure(`key-containing baton not refused with key-detected (status=${keyRes.status})`);
        }

        // E2: Path-containing storedName is refused; read/list requests are refused
        const pathNameRes = await postStation({
          goal: 'G1',
          batch: 'batch-1',
          base: baseSha,
          head: headSha,
          storedName: '../../etc/passwd',
          bundleBase64: validBundleB64,
        });
        if (pathNameRes.status !== 400 || (await errorCodeOf(pathNameRes)) !== 'invalid-stored-name') {
          return simWorldFailure(`path-containing storedName not refused (status=${pathNameRes.status})`);
        }
        const readRes = await postStation({}, 'GET', `/v1/brain/relay/station/${expectedStoredName}`);
        if (readRes.status !== 403) {
          return simWorldFailure(`station read must be refused with 403, got ${readRes.status}`);
        }
        const listRes = await postStation({}, 'GET', '/v1/brain/relay/station');
        if (listRes.status !== 405) {
          return simWorldFailure(`station list must be refused with 405, got ${listRes.status}`);
        }

        // E1: Station off -> body goes on and HQ fetches saved commit as today
        stationEnabled = false;
        const offRes = await postStation({ goal: 'G1', batch: 'batch-1', base: baseSha, head: headSha, bundleBase64: validBundleB64 });
        if (offRes.status !== 503) {
          return simWorldFailure(`disabled station must return 503, got ${offRes.status}`);
        }
        stationEnabled = true;

        const pulled = liveFetchCheckpoints('spot-relay-1', {
          policy: checkpointPolicy,
          storeAbs: storeDir,
          objectsFromAbs: sourceDir,
          remoteRepo: 'unused',
          url: () => sourceDir,
        });
        if (!pulled.ok || pulled.refs[0]?.head !== headSha) {
          return simWorldFailure('HQ fallback fetch of saved commit failed');
        }

        // E3: Same saved commit arrives through station and HQ's own fetch -> pinned to one goal state
        const cpState = emptyCheckpointState();
        const ledger = {
          batches: { 'batch-1': { host: 'spot-relay-1', state: 'placed', ship: true, goals: ['G1'] } },
          goals: { G1: { status: 'placed', host: 'spot-relay-1' } },
        };
        checkpointPass({
          ledger,
          state: cpState,
          policy: checkpointPolicy.hq,
          now: new Date(Date.UTC(2026, 11, 25, 0, 1)),
          ports: { goingAway: () => true, fetchCheckpoints: () => ({ ok: true, refs: [{ goal: 'G1', head: headSha, base: baseSha, reason: null }] }) },
        });
        if (cpState.goals.G1?.head !== headSha) {
          return simWorldFailure(`expected pinned head ${headSha}, got ${cpState.goals.G1?.head}`);
        }

        ctx.recorder.event('relay-station.checked', {
          goal: 'G1',
          storedName: expectedStoredName,
          auditCount: audit.length,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 1,
          completed: 1,
          hints: 0,
          calls: audit.length,
          costUsd: 0,
          timeMs: 1,
        });
        return { ok: true };
      } finally {
        handler.endAllParked('sim-cleanup');
        for (const t of handler.idleTimers.values()) clearTimeout(t);
        handler.idleTimers.clear();
        if (existsSync(workRoot)) rmSync(workRoot, { recursive: true, force: true });
      }
    },
  },
];
