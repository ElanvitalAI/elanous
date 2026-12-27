import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import sharp from 'sharp';
import { parse } from 'yaml';
import { registerBenchCommands } from '../../../cli/bench-cli.js';
import { createRecipeStore, type ReactionRow } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { runRecordedRemoteHelp, type RemoteHelpHost } from '../../../remote-helper/session-record.js';
import { ChannelBus } from '../../../terminal-matrix/channel-bus.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-SCENARIO-REACTION-BENCH-WEEKLY-PROOF',
  title: 'Weekly reaction CLI selects only dated samples in the requested UTC week',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'weekly-recipes');
    const store = createRecipeStore(dir, undefined);
    const sample: ReactionRow = { scenario: 'synthetic task', key: 'sample', attempt: 1,
      path: 'model', modelCalls: 1, ms: 40, revision: 1, outcome: 'done' };
    for (const recordedAt of ['2026-12-20T23:59:59.999Z', '2026-12-21T00:00:00.000Z',
      '2026-12-27T23:59:59.999Z', '2026-12-28T00:00:00.000Z']) {
      store.appendReaction({ ...sample, recordedAt });
    }
    store.appendReaction(sample);
    assert(Number.isFinite(Date.parse(store.reactions().at(-1)!.recordedAt!)), 'new samples are dated');
    // Remove the wall-clock-dependent sample from the reporting fixture.
    const ledger = join(dir, 'reaction.jsonl');
    writeFileSync(ledger, store.reactions().slice(0, 4).map(row => JSON.stringify(row)).join('\n') + '\n');
    appendFileSync(ledger, JSON.stringify(sample) + '\n');
    const before = readFileSync(ledger, 'utf8');
    const invoke = async (week: string, json = false) => {
      const output: string[] = [];
      const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
      registerBenchCommands(program, { write: line => output.push(line) });
      await program.parseAsync(['bench', 'reaction-weekly', '--dir', dir, '--week', week,
        ...(json ? ['--json'] : [])], { from: 'user' });
      return output.join('\n');
    };
    const report = JSON.parse(await invoke('2026-12-21', true));
    assert.deepEqual(report.rows.map((row: ReactionRow) => row.recordedAt),
      ['2026-12-21T00:00:00.000Z', '2026-12-27T23:59:59.999Z']);
    assert.equal(report.undated, 1);
    const table = await invoke('2026-12-21');
    assert(table.includes('Samples: 2; excluded undated rows: 1'));
    assert(table.includes('| Scenario | Round | Path |'));
    assert(table.includes('unmeasured'));
    assert((await invoke('2027-01-04')).includes('No dated reaction samples'));
    await assert.rejects(invoke('2026-12-22'), /UTC Monday/);
    await assert.rejects(invoke('2026-02-30'), /UTC Monday/);
    assert.equal(readFileSync(ledger, 'utf8'), before, 'reporting is read-only');
    appendFileSync(ledger, '{broken-json\n');
    await assert.rejects(invoke('2026-12-21'), /Cannot read weekly reaction benchmark/);
    ctx.recorder.event('rtcu.reaction.weekly', { samples: report.rows.length, undated: report.undated });

    const scenarioRoot = join(ctx.universeRoot, 'scenario-proof');
    const remoteHelpRoot = join(ctx.universeRoot, 'remote-help-proof');
    mkdirSync(scenarioRoot, { recursive: true });
    mkdirSync(remoteHelpRoot, { recursive: true });
    try {
      // Unreachable host failover + unexpected screen -> dry-run plan row, zero follow-up executions, no shadow mode.
      const unreachableHost = `sim-down-${ctx.seed}`;
      const backupHost = `sim-up-${ctx.seed}`;
      const frame = await sharp({ create: { width: 2, height: 1, channels: 3, background: 'white' } }).png().toBuffer();
      const sha256 = createHash('sha256').update(frame).digest('hex');
      const rows = [
        { id: 'install', result: 'pass', install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 2 } },
        { id: 'first-window', result: 'pass' },
        { id: 'no-wsl', result: 'fail' },
      ].map(row => ({ ...row, ms: 5, sha256 }));
      const timeline = {
        reason: 'recording-unavailable',
        steps: rows.map((row, i) => ({
          id: row.id, start_ms: i * 5, end_ms: (i + 1) * 5, frames: null, masks: [],
          ...(i === 2 ? { snapshot_source: 'window', vision: { origin: [0, 0], tree: { role: 'Window', children: [] } } } : {}),
        })),
      };
      const probedHosts: string[] = [];
      let folder = '', deployments = 0, executions = 0, requests = 0;
      const winReceiptStore = winStore(scenarioRoot, () => 'b'.repeat(40));
      const scenarioResult = await runScenario({
        root: scenarioRoot,
        store: winReceiptStore,
        pr: ctx.seed + 1,
        head: 'a'.repeat(40),
        scenario: 'first-run-no-wsl',
        hosts: [unreachableHost, backupHost].map(host => ({
          host, tags: ['os:windows', 'role:win-test'], roles: [],
          hq: false, paid: false, paidApproved: false, health: 'healthy',
        })),
        transport(host, runDir) {
          return {
            async probe() {
              probedHosts.push(host);
              if (host === unreachableHost) {
                throw Object.assign(new Error('synthetic-host-unreachable'), { code: 'EHOSTUNREACH' });
              }
            },
            async deploy() {
              assert.equal(host, backupHost);
              deployments++;
              folder = runDir;
            },
            async *run() {
              assert.equal(host, backupHost);
              executions++;
              yield* rows.map(row => JSON.stringify(row));
            },
            async stop() { return true; },
            async fetch(files) {
              for (const file of files) {
                writeFileSync(join(runDir, file), file === 'timeline.json' ? JSON.stringify(timeline) : frame);
              }
            },
          };
        },
        guardianVision: {
          available: () => true,
          async *chat(_messages, options) {
            requests++;
            assert.equal(options?.tools, undefined);
            assert.equal(winReceiptStore.show(ctx.seed + 1)[0]?.result, 'fail');
            yield '{"action":"click","x":1,"y":0}';
          },
        },
      });
      assert.deepEqual(probedHosts, [unreachableHost, backupHost]);
      assert.equal(scenarioResult.result, 'fail');
      assert.equal(scenarioResult.plan?.status, 'draft');
      assert.deepEqual([deployments, executions, requests], [1, 1, 1]);
      const stepsLog = JSON.parse(readFileSync(join(folder, 'steps.json'), 'utf8'));
      assert.deepEqual(stepsLog.attempts, [
        { host: unreachableHost, status: 'unavailable', reason: 'unreachable' },
        { host: backupHost, status: 'ready' },
      ]);
      const planRow = JSON.parse(readFileSync(join(folder, 'vision-plan.json'), 'utf8'));
      assert.equal(planRow.after, 'no-wsl');
      assert.equal(planRow.dryRun, true);
      assert.equal(planRow.executed, 0);
      assert.equal(planRow.status, 'draft');
      assert.equal('shadow' in planRow, false);
      assert.equal('shadowMode' in planRow, false);
      const draft = parse(readFileSync(join(folder, 'vision-plan.draft.yaml'), 'utf8'));
      assert.equal(draft.after, 'no-wsl');
      assert.equal(draft.dryRun, true);
      assert.equal(draft.approved, false);
      assert.equal(draft.action, 'click');
      assert.equal('shadow' in draft, false);
      assert.equal('shadowMode' in draft, false);

      // Zero remote-support connections without required access and recording consent.
      const bus = new ChannelBus();
      const audit: string[] = [];
      let consentCalls = 0, supportCalls = 0;
      const identity = { node: backupHost, user: `sim-user-${ctx.seed}`, tags: ['role:support'] };
      const policy = { owner: `sim-owner-${ctx.seed}`, allowedNodes: [backupHost], allowedTags: ['role:support'], consents: [] as string[] };
      const request = { peer: backupHost, verb: 'remote-support', args: [] as string[] };
      const helpHost: RemoteHelpHost = {
        bus,
        surfaceId: `support-${ctx.seed}`,
        stateRoot: remoteHelpRoot,
        whois: async () => identity,
        audit: value => { audit.push(value); },
        async consent() { consentCalls++; return false; },
        async support() { supportCalls++; },
      };
      const unauthorized = await runRecordedRemoteHelp(request, policy, helpHost);
      assert.equal(unauthorized.status, 'denied', `expected denial without access consent; observed ${unauthorized.status}`);
      assert.equal(consentCalls, 0, `expected no recording prompt before authorization; observed ${consentCalls}`);
      const declined = await runRecordedRemoteHelp(request, { ...policy, consents: [identity.user] }, helpHost);
      assert.equal(declined.status, 'denied', `expected denial without recording consent; observed ${declined.status}`);
      assert.equal(consentCalls, 1, `expected one recording-consent prompt; observed ${consentCalls}`);
      assert.equal(supportCalls, 0, `expected zero remote-support connections; observed ${supportCalls}`);
      assert.deepEqual(audit, ['deny', 'allow'], 'expected authorization denial then allowance');
      assert.equal(existsSync(join(remoteHelpRoot, 'remote-help')), false);
    } finally {
      rmSync(scenarioRoot, { recursive: true, force: true });
      rmSync(remoteHelpRoot, { recursive: true, force: true });
    }
    return { ok: true };
  },
}];
