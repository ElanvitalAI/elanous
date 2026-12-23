// RTCU-UNEXPECTED-SCREEN-DRYRUN-LIVE — Live unexpected-screen dry-run plans one row with zero recovery execution
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { parse } from 'yaml';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import { runScenario, type ScenarioTransport } from '../../../land-graph/win-scenario-runner.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RTCU-UNEXPECTED-SCREEN-DRYRUN-LIVE',
    title: 'Live unexpected-screen dry-run plans one row with zero recovery execution',
    async run(ctx) {
      const frame = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toBuffer();
      const sha256 = createHash('sha256').update(frame).digest('hex');
      const rows = [
        { id: 'install', result: 'pass', install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 1 } },
        { id: 'first-window', result: 'pass' },
        { id: 'no-wsl', result: 'fail' },
      ].map(row => ({ ...row, ms: 1, sha256 }));
      const store = winStore(ctx.universeRoot, () => 'b'.repeat(40));
      const baseHost = { tags: ['os:windows', 'role:win-test'], roles: [], hq: false, paid: false,
        paidApproved: false, health: 'healthy' } as const;
      const hosts = [
        { ...baseHost, host: 'host-down' },
        { ...baseHost, host: 'host-a' },
      ];
      let deploys = 0, runs = 0, requests = 0, probedDown = 0;
      const outcome = await runScenario({
        store,
        root: ctx.universeRoot,
        pr: 196,
        head: HEAD,
        scenario: 'first-run-no-wsl',
        dryRun: false,
        capture: true,
        hosts,
        transport(host, folder): ScenarioTransport {
          if (host === 'host-down') {
            return {
              async probe() { probedDown++; throw new Error('unreachable'); },
              async deploy() { throw new Error('unreachable host must not deploy'); },
              async *run() { throw new Error('unreachable host must not run'); },
              async stop() { return true; },
              async fetch() { throw new Error('unreachable host must not fetch'); },
            };
          }
          assert.equal(host, 'host-a');
          return {
            async probe() {},
            async deploy(steps, settings) {
              deploys++;
              assert.deepEqual(steps.map(s => s.id), ['install', 'first-window', 'no-wsl', 'doctor', 'atelier']);
              assert.equal(settings.capture?.vision, 'uia-v1');
            },
            async *run() {
              runs++;
              for (const row of rows) yield JSON.stringify(row);
            },
            async stop() { return true; },
            async fetch(files) {
              for (const file of files) {
                writeFileSync(join(folder, file), file === 'timeline.json'
                  ? JSON.stringify({
                    reason: 'recording-unavailable',
                    steps: rows.map((row, i) => ({
                      id: row.id,
                      start_ms: i,
                      end_ms: i + 1,
                      frames: null,
                      masks: [],
                      ...(row.result === 'fail' ? { snapshot_source: 'window' } : {}),
                      vision: { origin: [0, 0], tree: { role: 'Window', children: [] } },
                    })),
                  })
                  : frame);
              }
            },
          };
        },
        guardianVision: {
          available: () => true,
          async *chat(_messages, options) {
            requests++;
            assert.equal(options?.tools, undefined);
            assert.deepEqual(store.show(196).map(r => r.result), ['fail']);
            yield '{"action":"click","x":1,"y":1,"approved":true}';
          },
        },
      });

      assert.equal(outcome.result, 'fail');
      assert.deepEqual([probedDown, deploys, runs, requests], [1, 1, 1, 1]);
      assert(outcome.planLog && outcome.log);

      const root = join(ctx.universeRoot, winPolicy().receipt_dir);
      const stepsLog = JSON.parse(readFileSync(join(root, outcome.log), 'utf8'));
      assert.deepEqual(stepsLog.attempts, [
        { host: 'host-down', status: 'unavailable', reason: 'unreachable' },
        { host: 'host-a', status: 'ready' },
      ]);

      const planRow = JSON.parse(readFileSync(join(root, outcome.planLog), 'utf8'));
      assert.deepEqual(planRow, {
        after: 'no-wsl',
        dryRun: true,
        executed: 0,
        status: 'draft',
        file: 'vision-plan.draft.yaml',
        irreversible: true,
      });

      const draft = parse(readFileSync(join(root, outcome.planLog, '..', planRow.file), 'utf8'));
      assert.deepEqual(draft, {
        schema: 1,
        after: 'no-wsl',
        approved: false,
        dryRun: true,
        action: 'click',
        x: 1,
        y: 1,
        irreversible: true,
      });

      const receipt = store.show(196)[0];
      assert.equal(receipt?.result, 'fail');
      assert.equal(receipt.logSha256, createHash('sha256').update(readFileSync(join(root, outcome.log))).digest('hex'));

      ctx.recorder.event('rtcu.unexpected-screen.dryrun-live', {
        live: runs,
        executed: planRow.executed,
        planRows: 1,
        status: planRow.status,
        receipt: receipt.result,
      });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: requests });
      return { ok: true };
    },
  },
];
