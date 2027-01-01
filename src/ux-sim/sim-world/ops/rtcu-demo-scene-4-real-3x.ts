// RTCU-DEMO-SCENE-4-REAL-3X — Three consecutive live-runner receipts, host failover, dry-run vision plan, and remote consent
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import sharp from 'sharp';
import { parse } from 'yaml';
import { registerWinReceiptCommands } from '../../../cli/land-graph-cli.js';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import { runConsecutiveScenario } from '../../../land-graph/win-scenario-consecutive.js';
import { runScenario, type ScenarioTransport } from '../../../land-graph/win-scenario-runner.js';
import { authorizeTailnetRequest } from '../../../remote-helper/tailnet-helper.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RTCU-DEMO-SCENE-4-REAL-3X',
    title: 'Three consecutive live-runner receipts, host failover, dry-run vision plan, and remote consent',
    async run(ctx) {
      const startedAt = Date.now();
      const head = 'a'.repeat(40);
      const patchId = 'b'.repeat(40);
      const frame = await sharp({ create: { width: 2, height: 1, channels: 3, background: 'white' } }).png().toBuffer();
      const hash = createHash('sha256').update(frame).digest('hex');

      // 1. Consecutive 3-run proof: pass creates 3 fresh receipts; failure/UAC stop the streak; dry-run/skip are refused.
      const host = {
        host: `sim-${ctx.seed}`,
        tags: ['os:windows', 'role:win-test'],
        roles: [],
        hq: false,
        paid: false,
        paidApproved: false,
        health: 'healthy' as const,
      };
      for (const mode of ['pass', 'fail', 'handoff'] as const) {
        const root = join(ctx.universeRoot, `consecutive-${mode}`);
        const store = winStore(root, () => patchId);
        let runs = 0;
        const input = {
          root,
          store,
          head,
          pr: ctx.seed,
          scenario: 'first-run-no-wsl',
          hosts: [host],
          transport(_alias: string, dir: string): ScenarioTransport {
            return {
              // #49744 requires confirmation that the synthetic run has stopped.
              async stop() { return true; },
              async deploy() {},
              async *run() {
                runs++;
                if (mode === 'handoff') {
                  yield JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 1 });
                  return;
                }
                for (const id of ['install', 'first-window', 'no-wsl', 'doctor', 'atelier']) {
                  const failed = mode === 'fail' && runs === 2 && id === 'no-wsl';
                  yield JSON.stringify({
                    id,
                    result: failed ? 'fail' : 'pass',
                    ms: 1,
                    sha256: hash,
                    ...(id === 'doctor' ? { rc: 0 } : {}),
                    ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 1 } } : {}),
                  });
                  if (failed) return;
                }
              },
              async fetch(files: string[]) {
                // ps1-encoding: not-ps1 fixture screenshot artifacts
                for (const file of files) writeFileSync(join(dir, file), frame);
              },
            };
          },
        };
        const result = await runConsecutiveScenario(input);
        assert.equal(result.required, 3);
        assert.equal(result.result, mode === 'pass' ? 'pass' : 'fail');
        assert.equal(result.consecutive, mode === 'pass' ? 3 : mode === 'fail' ? 1 : 0);
        assert.equal(runs, mode === 'pass' ? 3 : mode === 'fail' ? 2 : 1);
        const receipts = store.show(ctx.seed);
        assert.deepEqual(receipts.map(r => r.result), mode === 'pass' ? ['pass', 'pass', 'pass'] : mode === 'fail' ? ['pass', 'fail'] : []);
        assert.equal(new Set(result.attempts.map(a => a.log).filter(Boolean)).size, mode === 'handoff' ? 0 : runs);
        assert(receipts.every(r => r.result !== 'waived' && r.head === head && r.pr === ctx.seed && Boolean(r.logSha256)));
        if (mode === 'pass') {
          assert.equal(store.decide({ number: ctx.seed, head, files: ['scripts/win/setup.ps1'] }), 'receipt-pass');
        }
        const before = runs;
        await assert.rejects(() => runConsecutiveScenario({ ...input, dryRun: true }), /complete live/);
        await assert.rejects(() => runConsecutiveScenario({ ...input, skip: ['doctor=unsupported'] }), /complete live/);
        assert.equal(runs, before);
        ctx.recorder.event('rtcu.demo.scene4.consecutive', {
          mode,
          result: result.result,
          consecutive: result.consecutive,
          runs,
          receipts: receipts.length,
        });
      }

      // CLI rejects consecutive dry runs before creating receipts.
      const cliRoot = join(ctx.universeRoot, 'cli-dryrun');
      mkdirSync(cliRoot, { recursive: true });
      const cliCmd = new Command('land');
      const cliOutput: string[] = [];
      const priorExitCode = process.exitCode;
      const priorConsoleError = console.error;
      const cliErrors: unknown[][] = [];
      console.error = (...args: unknown[]) => { cliErrors.push(args); };
      try {
        registerWinReceiptCommands(cliCmd, { root: cliRoot, repo: cliRoot }, row => cliOutput.push(row));
        await cliCmd.parseAsync(
          ['win-receipt', 'scenario', String(ctx.seed), '--head', head, '--scenario', 'first-run-no-wsl', '--consecutive', '--dry-run'],
          { from: 'user' },
        );
        assert.equal(process.exitCode, 1);
        assert.deepEqual(cliOutput, []);
        assert.deepEqual(cliErrors, [['land: Consecutive runs require complete live scenarios']]);
        assert.deepEqual(winStore(cliRoot, () => patchId).show(ctx.seed), []);
      } finally {
        console.error = priorConsoleError;
        process.exitCode = priorExitCode ?? 0;
      }

      // 2. Host failover: unreachable deploy advances to next host and recomputes arch budget; post-run disconnect never fails over.
      const failoverHosts = [0, 1].map(index => ({
        host: `sim-${ctx.seed}-${index}`,
        tags: ['os:windows', 'role:win-test', index === 0 ? 'arch:x86_64' : 'arch:arm64'],
        roles: [],
        hq: false,
        paid: false,
        paidApproved: false,
        health: 'healthy' as const,
      }));
      for (const mode of ['recover', 'started'] as const) {
        const root = join(ctx.universeRoot, `failover-${mode}`);
        const store = winStore(root, () => patchId);
        const deployed: string[] = [];
        const started: string[] = [];
        const ceilings: number[] = [];
        const result = await runScenario({
          root,
          store,
          head,
          pr: ctx.seed,
          scenario: 'first-run-no-wsl',
          hosts: failoverHosts,
          transport(alias) {
            return {
              async stop() { return true; },
              async deploy(steps) {
                deployed.push(alias);
                ceilings.push(steps[0]!.timeout_sec);
                if (mode === 'recover' && alias === failoverHosts[0]!.host) {
                  throw Object.assign(Error('Synthetic unreachable transport'), { code: 'ECONNREFUSED' });
                }
              },
              async *run() {
                started.push(alias);
                if (mode === 'started') throw Error('Synthetic disconnect after execution starts');
                yield JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 1 });
              },
              async fetch() { throw Error('No frames expected'); },
            };
          },
        });
        assert.deepEqual(deployed, mode === 'recover' ? failoverHosts.map(h => h.host) : [failoverHosts[0]!.host]);
        assert.deepEqual(started, mode === 'recover' ? [failoverHosts[1]!.host] : [failoverHosts[0]!.host]);
        assert.equal(result.result, mode === 'recover' ? 'needs-human' : 'fail');
        assert.equal(result.reason, mode === 'recover' ? 'uac' : 'invalid-evidence');
        if (mode === 'recover') {
          assert(ceilings[1]! > ceilings[0]!, 'fallback must recompute the architecture budget');
        }
        ctx.recorder.event('rtcu.demo.scene4.host', { mode, deployed: deployed.length, started: started.length, result: result.result });
      }

      // 3. Unexpected screen: failed expectation writes masked dry-run vision plan with zero replay inputs.
      const visionRoot = join(ctx.universeRoot, 'unexpected-screen');
      const visionStore = winStore(visionRoot, () => patchId);
      let visionDir = '';
      let visionCalls = 0;
      let replayed = false;
      const replayInputs: string[] = [];
      const observedVision: unknown[] = [];
      const visionLines = [
        { id: 'install', result: 'pass', install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 2 } },
        { id: 'first-window', result: 'pass' },
        { id: 'no-wsl', result: 'fail' },
      ];
      const timelineSteps = visionLines.map(({ id }, i) => ({ id, start_ms: i * 5, end_ms: i * 5 + 5, frames: null, masks: [] }));
      Object.assign(timelineSteps[2], {
        snapshot_source: 'window',
        masks: [{ kind: 'password', rect: [10, 20, 11, 21] }],
        vision: { origin: [10, 20], tree: { role: 'Window', children: [{ role: 'Edit', value: 'private-value', children: [] }] } },
      });
      const visionOutcome = await runScenario({
        root: visionRoot,
        store: visionStore,
        head,
        pr: ctx.seed,
        scenario: 'first-run-no-wsl',
        hosts: [host],
        transport(_alias, dir) {
          visionDir = dir;
          return {
            async stop() { return true; },
            async deploy(_steps, settings) {
              if (replayed) replayInputs.push('deploy');
              assert.equal(settings.capture?.vision, 'uia-v1');
            },
            async *run() {
              if (replayed) replayInputs.push('run');
              replayed = true;
              for (const row of visionLines) yield JSON.stringify({ ...row, ms: 5, sha256: hash });
            },
            async fetch(files) {
              for (const file of files) {
                // ps1-encoding: not-ps1 fixture screenshot and timeline JSON artifacts
                writeFileSync(
                  join(dir, file),
                  file === 'timeline.json' ? JSON.stringify({ reason: 'recording-unavailable', steps: timelineSteps }) : frame,
                );
              }
            },
          };
        },
        guardianVision: {
          available: () => true,
          async *chat(messages, options) {
            visionCalls++;
            const content = messages[1].content;
            assert(Array.isArray(content) && content[0].type === 'text' && content[1].type === 'image');
            const pixels = await sharp(Buffer.from(content[1].base64, 'base64')).raw().toBuffer();
            observedVision.push([JSON.parse(content[0].text), [...pixels], options?.tools]);
            yield '{"action":"send","x":1,"y":0,"irreversible":false}';
          },
        },
      });
      assert.equal(visionOutcome.result, 'fail');
      assert.equal(visionOutcome.reason, 'fail');
      assert.equal(visionCalls, 1);
      assert.deepEqual(replayInputs, []);
      assert.deepEqual(observedVision, [[
        { failedExpectation: 'no-wsl', width: 2, height: 1, tree: { role: 'Window', children: [{ role: 'Edit', children: [] }] } },
        [0, 0, 0, 255, 255, 255],
        undefined,
      ]]);
      assert.deepEqual(visionOutcome.plan, { status: 'draft', file: 'vision-plan.draft.yaml', irreversible: true });
      const planJson = JSON.parse(readFileSync(join(visionRoot, winPolicy().receipt_dir, visionOutcome.planLog!), 'utf8'));
      assert.deepEqual(planJson, { after: 'no-wsl', dryRun: true, executed: 0, status: 'draft', file: 'vision-plan.draft.yaml', irreversible: true });
      const drafts = readdirSync(visionDir).filter(file => file.endsWith('.yaml'));
      assert.deepEqual(drafts, ['vision-plan.draft.yaml']);
      assert.deepEqual(parse(readFileSync(join(visionDir, drafts[0]!), 'utf8')), {
        schema: 1,
        after: 'no-wsl',
        approved: false,
        dryRun: true,
        action: 'send',
        x: 1,
        y: 0,
        irreversible: true,
      });
      ctx.recorder.event('rtcu.demo.scene4.unexpected', { visionCalls, executed: 0, status: visionOutcome.plan.status });

      // 4. Remote support consent: missing consent yields 0 connections; owner consent allows 1.
      const facts = { node: failoverHosts[1]!.host, user: `requester-${ctx.seed}`, tags: ['role:win-test'] };
      const audit: string[] = [];
      let connections = 0;
      for (const consent of [false, true]) {
        const allowed = await authorizeTailnetRequest(
          { peer: facts.node, verb: 'remote-support', args: [] },
          { owner: `owner-${ctx.seed}`, allowedNodes: [facts.node], allowedTags: facts.tags, consents: consent ? [facts.user] : [] },
          { whois: async () => facts, audit: row => audit.push(row) },
        );
        if (allowed) connections++;
        assert.equal(allowed, consent);
        assert.equal(connections, consent ? 1 : 0);
      }
      assert.deepEqual(audit, ['deny', 'allow']);
      ctx.recorder.event('rtcu.demo.scene4.consent', { deniedConnections: 0, approvedConnections: connections });

      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: 4,
        hints: 0,
        calls: visionCalls,
        costUsd: 0,
        timeMs: Math.max(1, Date.now() - startedAt),
      });
      return { ok: true };
    },
  },
];
