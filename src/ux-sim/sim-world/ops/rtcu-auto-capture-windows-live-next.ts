// RTCU-AUTO-CAPTURE-WINDOWS-LIVE-NEXT — Windows live auto-capture exports both validated video and linked documentation
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import { runScenario, type ScenarioTransport } from '../../../land-graph/win-scenario-runner.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);
const STEP_IDS = ['install', 'first-window', 'no-wsl', 'doctor', 'atelier'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RTCU-AUTO-CAPTURE-WINDOWS-LIVE-NEXT',
    title: 'Windows live auto-capture exports both validated video and linked documentation',
    async run(ctx) {
      const root = ctx.universeRoot;
      const png = await sharp({
        create: { width: 32, height: 24, channels: 3, background: '#1e293b' },
      }).png().toBuffer();
      const sha256 = createHash('sha256').update(png).digest('hex');
      const hasFfmpeg = Boolean(Bun.which(process.env.ELANOUS_FFMPEG_BIN || 'ffmpeg'));

      const store = winStore(root, () => 'b'.repeat(40));
      const hostBase = {
        tags: ['os:windows', 'role:win-test'],
        roles: [],
        hq: false,
        paid: false,
        paidApproved: false,
        health: 'healthy',
      } as const;
      const hosts = [
        { ...hostBase, host: 'host-down' },
        { ...hostBase, host: 'host-live' },
      ];

      const rows = STEP_IDS.map(id => JSON.stringify({
        id,
        result: 'pass',
        ms: 500,
        sha256,
        ...(id === 'doctor' ? { rc: 0 } : {}),
        ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 40 } } : {}),
      }));
      const steps = STEP_IDS.map((id, i) => ({
        id,
        result: 'pass',
        start_ms: i * 500,
        end_ms: (i + 1) * 500,
        frames: [i + 1, i + 1] as [number, number],
        masks: i === 1 ? [{ kind: 'password', rect: [2, 2, 10, 10] }] : [],
      }));

      let runDir = '';
      let deployedHost = '';
      const outcome = await runScenario({
        root,
        store,
        pr: 301,
        head: HEAD,
        scenario: 'first-run-no-wsl',
        capture: true,
        installer: 'elanous',
        hosts,
        ...(hasFfmpeg ? {} : {
          encodeVideo: async (_framesDir, outPath) => {
            writeFileSync(outPath, 'synthetic-mp4-ftyp');
            return true;
          },
        }),
        transport(alias, dir): ScenarioTransport {
          return {
            async probe() {
              if (alias === 'host-down') throw Error('unreachable');
            },
            async deploy() {
              deployedHost = alias;
              runDir = dir;
            },
            async *run() { yield* rows; },
            async fetch(files) {
              if (files.includes('timeline.json')) {
                writeFileSync(join(dir, 'timeline.json'), JSON.stringify({ complete: true, steps }));
              } else {
                for (const file of files) writeFileSync(join(dir, file), png);
              }
            },
            async stop() { return true; },
          };
        },
      });

      assert.equal(deployedHost, 'host-live');
      assert.equal(outcome.result, 'pass');
      assert(outcome.video?.endsWith('capture.mp4'), 'Expected capture.mp4 video path');
      const videoPath = join(runDir, 'capture.mp4');
      assert(existsSync(videoPath) && statSync(videoPath).size > 0, 'Expected non-empty capture.mp4');
      if (hasFfmpeg) {
        assert(readFileSync(videoPath).subarray(0, 32).includes('ftyp'), 'Expected valid MP4 ftyp header');
      }

      const doc = readFileSync(join(runDir, 'capture.md'), 'utf8');
      assert.match(doc, /Status: Complete\./);
      assert.match(doc, /\[encoded video\]\(capture\.mp4\)/);
      for (const [, link] of doc.matchAll(/\]\(([^)]+)\)/g)) {
        assert(existsSync(join(runDir, link)), 'Missing linked artifact: ' + link);
      }

      const stepsLog = JSON.parse(readFileSync(join(root, winPolicy().receipt_dir, outcome.log!), 'utf8'));
      assert.deepEqual(stepsLog.attempts, [
        { host: 'host-down', status: 'unavailable', reason: 'unreachable' },
        { host: 'host-live', status: 'ready' },
      ]);

      // Edge: invalid frame range must reject both capture.md and capture.mp4.
      let invalidDir = '';
      const invalid = await runScenario({
        root,
        store,
        pr: 302,
        head: HEAD,
        scenario: 'first-run-no-wsl',
        capture: true,
        hosts: [hosts[1]],
        transport(_alias, dir): ScenarioTransport {
          invalidDir = dir;
          return {
            async deploy() {},
            async *run() { yield* rows; },
            async fetch(files) {
              if (files.includes('timeline.json')) {
                const bad = steps.map((s, idx) => idx === 0 ? { ...s, frames: [0, 1] } : s);
                writeFileSync(join(dir, 'timeline.json'), JSON.stringify({ complete: true, steps: bad }));
              } else {
                for (const file of files) writeFileSync(join(dir, file), png);
              }
            },
            async stop() { return true; },
          };
        },
      });
      assert.equal(invalid.reason, 'timeline');
      assert.equal(existsSync(join(invalidDir, 'capture.md')), false);
      assert.equal(existsSync(join(invalidDir, 'capture.mp4')), false);

      // Edge: unexpected screen on expect step writes dry-run plan only (executed: 0) and no capture.md/capture.mp4.
      let staleDir = '';
      const staleRows = [
        ...rows.slice(0, -1),
        JSON.stringify({ id: 'atelier', result: 'fail', reason: 'stale-window', ms: 42 }),
      ];
      const staleSteps = [
        ...steps.slice(0, -1),
        {
          id: 'atelier',
          result: 'fail',
          start_ms: 2000,
          end_ms: 2042,
          frames: null,
          masks: [],
          snapshot_source: 'window',
          vision: { origin: [0, 0, 100, 100], tree: { role: 'Window', children: [] } },
        },
      ];
      const stale = await runScenario({
        root,
        store,
        pr: 303,
        head: HEAD,
        scenario: 'first-run-no-wsl',
        capture: true,
        hosts: [hosts[1]],
        guardianVision: {
          available: () => false,
          async *chat() {},
        },
        transport(_alias, dir): ScenarioTransport {
          staleDir = dir;
          return {
            async deploy() {},
            async *run() { yield* staleRows; },
            async fetch(files) {
              if (files.includes('timeline.json')) {
                writeFileSync(join(dir, 'timeline.json'), JSON.stringify({ complete: false, steps: staleSteps }));
              } else {
                for (const file of files) writeFileSync(join(dir, file), png);
              }
            },
            async stop() { return true; },
          };
        },
      });
      assert.equal(stale.reason, 'stale-window');
      assert(stale.planLog, 'Expected dry-run vision plan log');
      const planJson = JSON.parse(readFileSync(join(root, winPolicy().receipt_dir, stale.planLog), 'utf8'));
      assert.equal(planJson.dryRun, true);
      assert.equal(planJson.executed, 0);
      assert.equal(existsSync(join(staleDir, 'capture.md')), false);
      assert.equal(existsSync(join(staleDir, 'capture.mp4')), false);

      // Edge: no reachable host -> needs-human with 0 deployments.
      let deployments = 0;
      const unreachable = await runScenario({
        root,
        store,
        pr: 304,
        head: HEAD,
        scenario: 'first-run-no-wsl',
        capture: true,
        hosts: [hosts[0]],
        transport(): ScenarioTransport {
          return {
            async probe() { throw Error('unreachable'); },
            async deploy() { deployments++; },
            async *run() {},
            async fetch() {},
            async stop() { return true; },
          };
        },
      });
      assert.deepEqual(unreachable, { result: 'needs-human', reason: 'no reachable Windows test host' });
      assert.equal(deployments, 0);

      ctx.recorder.event('windows.capture.live_next', {
        document: 'capture.md',
        video: 'capture.mp4',
        failover: true,
        dryRunPlanOnly: true,
        invalidRejected: true,
      });
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4 });
      return { ok: true };
    },
  },
];
