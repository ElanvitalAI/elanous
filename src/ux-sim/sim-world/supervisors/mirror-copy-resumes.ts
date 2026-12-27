// MIRROR-COPY-RESUMES — HEAL resumes cut mirror copy across runs, verifies chunk hashes, and closes the incident
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seedGateMirror, type MirrorRun } from '../../../guardian/heal-gate-mirror.js';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { resourceProbes } from '../../../kit/host-readiness/resource-probes.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MIRROR-COPY-RESUMES',
    title: 'HEAL resumes cut mirror copy across runs, verifies chunk hashes, and closes the incident',
    async run(ctx) {
      const root = mkdtempSync(join(realpathSync(ctx.universeRoot), 'mirror-resumes-'));
      const home = join(root, 'worker');
      const repo = join(root, 'repo');
      const state = join(root, 'state');
      const bin = join(root, 'bin');
      const tmp = join(root, 'tmp');
      for (const p of [home, repo, state, bin, tmp]) mkdirSync(p, { recursive: true });

      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: home,
        TMPDIR: tmp,
        GIT_SSH_COMMAND: join(bin, 'ssh'),
        GIT_SSH_VARIANT: 'ssh',
      };
      for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[k];
      writeFileSync(join(bin, 'ssh'), '#!/bin/bash\ncd "$HOME" && exec bash -c "${@: -1}"\n', { mode: 0o755 });

      const shell = (cmd: string, args: string[]) => {
        const r = spawnSync(cmd, args, { env, encoding: 'utf8' });
        if (r.status !== 0) throw Error(r.stderr || 'Command failed: ' + cmd);
        return r.stdout;
      };
      const git = (...args: string[]) => shell('git', ['-C', repo, ...args]).trim();
      git('init', '-qb', 'main');
      // Create enough incompressible data so seed.bundle spans ~10 chunks of 2 KiB.
      const blocks: Buffer[] = [];
      let h = Buffer.from('mirror-copy-resumes-seed');
      for (let i = 0; i < 600; i++) {
        h = createHash('sha256').update(h).digest();
        blocks.push(h);
      }
      writeFileSync(join(repo, 'payload.bin'), Buffer.concat(blocks));
      git('add', 'payload.bin');
      git('-c', 'user.name=SIM', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'seed');
      const sha = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', sha);

      const io = { stateRoot: state, policy: loadIncidentPolicy().policy! };
      const ledger = resourceLedgerPath(state);
      const now = new Date('2026-12-23T10:30:00Z');
      const hostMeta = (at: Date) => ({
        registryState: 'active',
        registryHealth: 'ready',
        roles: ['gate'],
        tags: ['role:gate', 'billing:spot'],
        readiness: { at: at.toISOString(), verdict: 'ready', failed: [], passed: ['base', 'gate_role', 'gate_runtime', 'pty_spawn', 'data_disk'] },
      });
      const addHost = (host: string, at: Date) => recordWorldEvents([{
        event: 'world-actor',
        at: at.toISOString(),
        by: 'SIM',
        actor: { id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, declaredState: 'live', meta: hostMeta(at) },
      }], ledger);

      addHost('gate-worker', now);

      const chunkBytes = 2048;
      let cutAfterScp = 3;
      let scpThisRun = 0;
      let corruptScpOnce = false;
      const mirrorPathFor = (host: string) => `~/mirror/${host}.git`;
      const transfers: { host: string; dest: string }[] = [];
      const mismatchObservation: { value?: { part: boolean; chunk: boolean } } = {};

      const makeRun = (host: string): MirrorRun => async (cmd, args) => {
        if (cmd === 'ssh' && args.at(-1)!.includes('HASH_MISMATCH:')) {
          const out = shell('bash', ['-c', args.at(-1)!]);
          if (out.includes('HASH_MISMATCH:')) {
            const dest = transfers.filter(t => t.host === host).at(-1)?.dest;
            if (dest) mismatchObservation.value = {
              part: existsSync(dest),
              chunk: existsSync(dest.replace(/\.part$/, '')),
            };
          }
          return out;
        }
        if (cmd === 'ssh') return shell('bash', ['-c', args.at(-1)!]);
        if (cmd === 'scp') {
          if (scpThisRun >= cutAfterScp) throw Error('Mirror seed deadline exceeded');
          scpThisRun++;
          const dest = args.at(-1)!.slice(host.length + 1);
          transfers.push({ host, dest });
          copyFileSync(args.at(-2)!, dest);
          if (corruptScpOnce) {
            corruptScpOnce = false;
            writeFileSync(dest, 'corrupted-transfer-payload');
          }
          return '';
        }
        return shell(cmd, args);
      };

      const tickHost = (host: string, at: Date) => sanityTick({
        root: state,
        ledger,
        now: at,
        apply: true,
        scheduled: true,
        io,
        panes: () => [],
        federation: () => ({ hosts: [host], seats: {}, path: join(state, 'federation.yaml') }),
        repair: {
          busy: () => false,
          mirror: h => seedGateMirror(h, { run: makeRun(h), repo, mirror: mirrorPathFor(h), chunkBytes }),
        },
      });

      const t1 = now;
      const t2 = new Date(+now + 5 * 60_000);
      const t3 = new Date(+now + 10 * 60_000);
      const t4 = new Date(+now + 15 * 60_000);

      // C1 Run 1: gate-worker cuts after 3 chunks -> incident raised, 3 verified chunks retained on server
      scpThisRun = 0;
      cutAfterScp = 3;
      const run1 = await tickHost('gate-worker', t1);
      const run1Incidents = readIncidents(io).filter(i => i.key === 'heal:mirror-cut:gate-worker');
      const stageDirsAfterCut = readdirSync(tmp).filter(d => d.startsWith('gate-mirror-seed.'));
      const retainedChunks = stageDirsAfterCut.length === 1
        ? readdirSync(join(tmp, stageDirsAfterCut[0]!)).filter(f => /^chunk\.\d{6}$/.test(f))
        : [];
      const lockDirsAfterCut = readdirSync(tmp).filter(d => d.endsWith('.lock'));
      const workerFirstTransfers = transfers.filter(t => t.host === 'gate-worker').length;

      // C1 Run 2: gate-worker resumes from retained chunks -> sends only remaining chunks, finishes, closes incident
      scpThisRun = 0;
      cutAfterScp = Infinity;
      const run2 = await tickHost('gate-worker', t2);
      const scpRun2 = scpThisRun;
      const run2Incidents = readIncidents(io).filter(i => i.key === 'heal:mirror-cut:gate-worker');
      const stageDirsAfterDone = readdirSync(tmp).filter(d => d.startsWith('gate-mirror-seed.'));
      const probeScript = resourceProbes.find(s => s.includes('gate_mirror=ok'))!;
      const probeWorker = spawnSync('bash', ['-c', `R=${JSON.stringify(repo)}; ${probeScript.replace('$HOME/mirror/elanous-agent.git', join(home, 'mirror/gate-worker.git'))}`], { env, encoding: 'utf8' }).stdout.trim();
      const workerHeadRes = spawnSync('git', ['--git-dir=' + join(home, 'mirror/gate-worker.git'), 'rev-parse', 'main'], { env, encoding: 'utf8' });
      const workerHead = workerHeadRes.status === 0 ? workerHeadRes.stdout.trim() : `ERR:${workerHeadRes.stderr.trim()}`;

      // E1: gate-corrupt cuts after 3 chunks, server chunk.000001 is corrupted, next run resends from chunk 0
      addHost('gate-corrupt', t3);
      scpThisRun = 0;
      cutAfterScp = 3;
      const corruptRun1 = await tickHost('gate-corrupt', t3);
      const corruptFirstTransfers = transfers.filter(t => t.host === 'gate-corrupt').length;
      const corruptStage = readdirSync(tmp).filter(d => d.startsWith('gate-mirror-seed.'))[0];
      if (corruptStage) {
        writeFileSync(join(tmp, corruptStage, 'chunk.000001'), 'tampered-chunk-bytes');
      }
      scpThisRun = 0;
      cutAfterScp = Infinity;
      const corruptRun2 = await tickHost('gate-corrupt', t4);
      const corruptScpRun2 = scpThisRun;
      const corruptIncidents = readIncidents(io).filter(i => i.key === 'heal:mirror-cut:gate-corrupt');

      // Hash-gate check: a corrupted .part upload is rejected and never committed as chunk.000000
      let hashMismatchRejected = false;
      corruptScpOnce = true;
      scpThisRun = 0;
      cutAfterScp = Infinity;
      try {
        await seedGateMirror('gate-part-check', { run: makeRun('gate-part-check'), repo, mirror: '~/mirror/gate-part-check.git', chunkBytes });
      } catch (e) {
        hashMismatchRejected = String(e).includes('hash mismatch');
      }

      const totalChunks = 3 + scpRun2;
      const transferNames = (host: string) => transfers.filter(t => t.host === host)
        .map(t => t.dest.split('/').at(-1)!.replace(/\.part$/, ''));
      const workerAll = transferNames('gate-worker');
      const workerResent = workerAll.slice(workerFirstTransfers);
      const corruptAll = transferNames('gate-corrupt');
      const corruptResent = corruptAll.slice(corruptFirstTransfers);
      const expectedFirst = ['chunk.000000', 'chunk.000001', 'chunk.000002'];
      const expectedRemaining = ['chunk.000003', 'chunk.000004', 'chunk.000005', 'chunk.000006',
        'chunk.000007', 'chunk.000008', 'chunk.000009'];
      const expectedFull = ['chunk.000000', 'chunk.000001', 'chunk.000002', 'chunk.000003', 'chunk.000004',
        'chunk.000005', 'chunk.000006', 'chunk.000007', 'chunk.000008', 'chunk.000009'];
      const sameNames = (actual: string[], expected: string[]) => JSON.stringify(actual) === JSON.stringify(expected);
      const checks: [string, boolean][] = [
        [`run1 cut raises open P1 incident owned by HEAL (err=${JSON.stringify(run1.errors)})`, run1.errors.some(e => e.includes('deadline exceeded')) && run1Incidents.length === 1 && run1Incidents[0]!.state !== 'resolved' && run1Incidents[0]!.owner === 'HEAL'],
        [`run1 retains 3 verified chunks in single staging dir without lock leak`, stageDirsAfterCut.length === 1 && retainedChunks.length === 3 && lockDirsAfterCut.length === 0],
        [`run2 resumes without resending first 3 chunks (scpRun2=${scpRun2}, total=${totalChunks}, err=${JSON.stringify(run2.errors)})`, run2.errors.length === 0 && scpRun2 > 0 && scpRun2 < totalChunks],
        [`C1/U1 expected retained ${JSON.stringify(expectedFirst)} and resumed transfers ${JSON.stringify(expectedRemaining)}; observed retained ${JSON.stringify([...retainedChunks].sort())}, first transfers ${JSON.stringify(workerAll.slice(0, workerFirstTransfers))}, resumed ${JSON.stringify(workerResent)}`,
          sameNames([...retainedChunks].sort(), expectedFirst) && sameNames(workerAll.slice(0, workerFirstTransfers), expectedFirst) && sameNames(workerResent, expectedRemaining)],
        [`run2 completes mirror seed, cleans staging dir, and auto-closes incident`, workerHead === sha && probeWorker.split('\n').includes('gate_mirror=ok') && stageDirsAfterDone.length === 0 && run2Incidents.length === 1 && run2Incidents[0]!.state === 'resolved'],
        [`E1 corrupt chunk triggers full resend from chunk 0 and closes incident (corruptScpRun2=${corruptScpRun2}, total=${totalChunks})`, corruptRun1.errors.length === 1 && corruptRun2.errors.length === 0 && corruptScpRun2 === totalChunks && corruptIncidents[0]?.state === 'resolved'],
        [`E1 expected first transfers ${JSON.stringify(expectedFirst)} and full resend ${JSON.stringify(expectedFull)}; observed first ${JSON.stringify(corruptAll.slice(0, corruptFirstTransfers))}, resend ${JSON.stringify(corruptResent)}`,
          sameNames(corruptAll.slice(0, corruptFirstTransfers), expectedFirst) && sameNames(corruptResent, expectedFull)],
        [`corrupt .part upload is rejected before writing chunk`, hashMismatchRejected],
        [`U1 expected corrupted chunk.000000.part and chunk.000000 absent immediately after hash rejection; observed ${JSON.stringify(mismatchObservation.value ?? null)}, transfers ${JSON.stringify(transferNames('gate-part-check'))}`,
          hashMismatchRejected && mismatchObservation.value?.part === false && mismatchObservation.value?.chunk === false
          && sameNames(transferNames('gate-part-check'), ['chunk.000000'])],
      ];

      ctx.recorder.event('mirror.copy.resumes', {
        retainedChunks: retainedChunks.length,
        scpRun2,
        totalChunks,
        corruptScpRun2,
        workerIncidentState: run2Incidents[0]?.state,
        corruptIncidentState: corruptIncidents[0]?.state,
        hashMismatchRejected,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 2,
        completed: (run2.errors.length === 0 ? 1 : 0) + (corruptRun2.errors.length === 0 ? 1 : 0),
        hints: 0,
        calls: 3 + scpRun2 + 3 + corruptScpRun2,
        costUsd: 0,
        timeMs: 0,
      });

      const bad = checks.filter(([, ok]) => !ok).map(([m]) => m);
      return bad.length ? simWorldFailure(bad.join(' | '), 'MIRROR-COPY-RESUMES') : { ok: true };
    },
  },
];
