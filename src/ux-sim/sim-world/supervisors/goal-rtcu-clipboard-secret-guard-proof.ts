import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeClipboardDetailed, type ClipboardWriteTransports } from '../../../clipboard/index.js';
import {
  createComputerUseCapabilityRegistry,
  createComputerUseProvider,
} from '../../../graph-runner/capability-providers/computer-use.js';
import type { authorComputerUseScenario } from '../../../graph-runner/capability-providers/computer-use-scenario.js';
import { dispatchDeclaredGraphExternalEvent } from '../../../graph-runner/graph-events.js';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { authorizeTailnetRequest } from '../../../remote-helper/tailnet-helper.js';
import { surfaceRows } from '../../../rtcu/run-surfaces.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import type { SimWorldScenario } from '../types.js';

type Bundle = ReturnType<typeof authorComputerUseScenario>;

// Synthetic clipboard receivers at the real routing entry. No OS clipboard or terminal is touched.
// E2–E7: proc-lifecycle/setsid, double-fork, sync-busy, reaper, windows, inherited-fd: n/a;
// this change refuses text before transport dispatch and introduces no process lifecycle.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-CLIPBOARD-SECRET-GUARD-PROOF',
  title: 'Secrets cannot reach clipboard tools, terminal escapes or fallback files',
  async run(ctx) {
    const keys = ['ELANOUS_CLIPBOARD_MODE', 'SSH_CLIENT', 'SSH_CONNECTION', 'SSH_TTY'] as const;
    const saved = keys.map(key => process.env[key]);
    const calls: string[] = [];
    const transports: ClipboardWriteTransports = {
      local: async () => { calls.push('local'); return true; },
      osc52: () => { calls.push('osc52'); return true; },
      file: async () => { calls.push('file'); return 'synthetic-clipboard-file'; },
    };
    const secrets = [
      'sk-proj-syntheticClipboardSecret123',
      'password=synthetic-private-value',
      'Authorization: Bearer syntheticCredential123',
      '-----BEGIN PRIVATE KEY-----\nsynthetic\n-----END PRIVATE KEY-----',
      'Notes\napi_key=synthetic-private-value\nEnd',
      'x'.repeat(80_000) + '\npassword=synthetic-private-value',
    ];
    let blocked = 0;
    const seed = ctx.seed ?? 1;
    const ownTempRoot = ctx.universeRoot ? null : mkdtempSync(join(tmpdir(), 'rtcu-clipboard-guard-'));
    const sceneRoot = ctx.universeRoot ?? ownTempRoot!;
    try {
      for (const key of keys) delete process.env[key];
      for (const remote of [false, true]) {
        if (remote) process.env.SSH_TTY = 'synthetic-remote-tty';
        for (const mode of ['auto', 'local', 'osc52', 'file', 'off']) {
          process.env.ELANOUS_CLIPBOARD_MODE = mode;
          for (const text of secrets) {
            const result = await writeClipboardDetailed(text, transports);
            assert.equal(result.ok, false, 'secret clipboard write must be refused');
            assert.equal(result.via, 'none');
            assert.equal(result.path, undefined);
            assert.equal(result.note, 'Clipboard blocked: possible secret. Remove secrets and retry.');
            assert.equal(calls.length, 0, 'secret reached a clipboard transport');
            blocked++;
          }
        }
      }
      delete process.env.SSH_TTY;
      for (const [mode, expected] of [['auto', 'local'], ['local', 'local'], ['osc52', 'osc52'], ['file', 'file']] as const) {
        process.env.ELANOUS_CLIPBOARD_MODE = mode;
        const result = await writeClipboardDetailed('Meeting notes: release ready.', transports);
        assert.equal(result.ok, true);
        assert.equal(result.via, expected);
        assert.equal(calls.pop(), expected);
      }
      process.env.ELANOUS_CLIPBOARD_MODE = 'auto';
      process.env.SSH_TTY = 'synthetic-remote-tty';
      assert.equal((await writeClipboardDetailed('Public notes', transports)).via, 'osc52');
      assert.equal(calls.pop(), 'osc52');
      const fallback = { ...transports, osc52: () => { calls.push('osc52'); return false; } };
      assert.equal((await writeClipboardDetailed('Public notes', fallback)).via, 'file');
      assert.deepEqual(calls.splice(0), ['osc52', 'file']);
      process.env.ELANOUS_CLIPBOARD_MODE = 'off';
      assert.equal((await writeClipboardDetailed('Public notes', transports)).ok, false);
      assert.equal(calls.length, 0);
      ctx.recorder.event('clipboard.secret-blocked', { blocked, secretTransportCalls: 0 });

      // E1 (1/3): Unreachable scenario host fails over to the next host through runScenario.
      const hosts = [0, 1].map(index => ({
        host: `sim-${seed}-${index}`,
        tags: ['os:windows', 'role:win-test', index === 0 ? 'arch:x86_64' : 'arch:arm64'],
        roles: [],
        hq: false,
        paid: false,
        paidApproved: false,
        health: 'healthy' as const,
      }));
      const head = 'a'.repeat(40);
      const failoverRoot = join(sceneRoot, `failover-${seed}`);
      const store = winStore(failoverRoot, () => head);
      const deployed: string[] = [];
      const started: string[] = [];
      const ceilings: number[] = [];
      const failoverResult = await runScenario({
        root: failoverRoot,
        store,
        head,
        pr: seed,
        scenario: 'first-run-no-wsl',
        hosts,
        transport(host) {
          return {
            async deploy(steps) {
              deployed.push(host);
              ceilings.push(steps[0]!.timeout_sec);
              if (host === hosts[0]!.host) {
                throw Object.assign(Error('Synthetic unreachable transport'), { code: 'ECONNREFUSED' });
              }
            },
            async *run() {
              started.push(host);
              yield JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 1 });
            },
            async stop() { return true; },
            async fetch() { throw Error('No frames expected'); },
          };
        },
      });
      assert.deepEqual(deployed, hosts.map(h => h.host));
      assert.deepEqual(started, [hosts[1]!.host]);
      assert.equal(failoverResult.result, 'needs-human');
      assert.equal(failoverResult.reason, 'uac');
      assert(ceilings[1]! > ceilings[0]!, 'fallback must recompute the architecture budget');
      if (failoverResult.log) {
        const log = JSON.parse(readFileSync(join(failoverRoot, winPolicy().receipt_dir, failoverResult.log), 'utf8'));
        assert.deepEqual(log.attempts, deployed.map(host => ({ host, status: 'unavailable' })));
      }

      // E1 (2/3) & U1: Synthetic unexpected-screen event through the shipped entry produces only a dry-run plan, zero execution, and no shadow mode.
      const screenRoot = join(sceneRoot, `unexpected-screen-${seed}`);
      const authorBrain = fakeBrain();
      authorBrain.host.supervisor = { stateRoot: screenRoot };
      const authored = await createComputerUseProvider(authorBrain.host)({
        graphId: ctx.scenarioId ?? 'GOAL-RTCU-CLIPBOARD-SECRET-GUARD-PROOF',
        runId: `author-run-${seed}`,
        nodeId: authorBrain.session.created.id,
        input: { goal: 'Preview', target_app: authorBrain.session.targetApp },
        outputs: {},
      });
      assert.equal(authored.outcome, 'done');
      const scenario = (authored.result as { scenario?: Bundle }).scenario;
      assert(scenario, 'completed dry-run must author a scenario');
      const graphsDir = join(screenRoot, 'graphs');
      mkdirSync(graphsDir, { recursive: true });
      writeFileSync(join(graphsDir, 'recipes.yaml'), '{}\n');
      const graphPath = join(graphsDir, `${scenario.id}.yaml`);
      writeFileSync(graphPath, scenario.yaml);

      const dispatchBrain = fakeBrain();
      dispatchBrain.host.supervisor = { stateRoot: screenRoot };
      let bindExecution: 'drive' | 'background' | undefined = 'drive';
      const origBind = dispatchBrain.host.bind.bind(dispatchBrain.host);
      dispatchBrain.host.bind = (request, signal, execution) => {
        bindExecution = execution;
        return origBind(request, signal, execution);
      };
      try {
        const dispatched = await dispatchDeclaredGraphExternalEvent(graphPath, {
          eventId: `evt-unexpected-screen-${seed}`,
          type: 'unexpected-screen',
          dedupeKey: `unexpected-screen:${seed}`,
          at: '2026-12-25T10:00:00.000Z',
          payload: { reason: 'unexpected-screen', targetApp: authorBrain.session.targetApp },
        }, {
          registryRoot: screenRoot,
          stateRoot: screenRoot,
          runRoot: screenRoot,
          weaveSignalDirs: false,
          graphRunOptions: {
            quiet: true,
            deps: { capabilityProviders: createComputerUseCapabilityRegistry(dispatchBrain.host) },
          },
        });
        assert.equal(dispatched.disposition, 'started');
        assert.equal(dispatched.state?.status, 'done');
        const screenNode = dispatched.state?.nodes[0];
        const parsedOutput = typeof screenNode?.output === 'string'
          ? JSON.parse(screenNode.output) as Record<string, unknown>
          : (screenNode?.output ?? {}) as Record<string, unknown>;
        const screenResult = (parsedOutput.result ?? parsedOutput.evidence ?? parsedOutput) as Record<string, unknown>;
        const planRow = surfaceRows(screenRoot, dispatched.runId)
          .find(r => r.surface === 'screen' && r.part === screenNode?.nodeId && r.what === 'done');
        const bindCall = dispatchBrain.calls.find(c => c.name === 'bind');
        const bindData = (bindCall?.args?.data ?? {}) as Record<string, unknown>;
        const actCalls = dispatchBrain.calls.filter(c => c.name === 'freefall_act').length;
        assert(Boolean(planRow), 'unexpected-screen must record a screen plan row');
        assert.equal(screenResult.mode, 'dry-run');
        assert.notEqual(screenResult.mode, 'shadow');
        assert.equal(screenResult.outcome, 'done');
        assert(Array.isArray(screenResult.lines) && screenResult.lines[0] === 'click 12 34');
        assert.equal(bindExecution, undefined);
        assert.equal(bindData.mode, 'dry-run');
        assert.equal(bindData.drive_consent, false);
        assert.equal(actCalls, 0);
        assert.equal(scenario.expect.inputsInjected, 0);
      } finally {
        dispatchBrain.host.bind = origBind;
      }

      // E1 (3/3): Remote support makes zero connections without consent.
      const facts = { node: hosts[1]!.host, user: `requester-${seed}`, tags: ['role:win-test'] };
      const audit: string[] = [];
      let connections = 0;
      for (const consent of [false, true]) {
        const allowed = await authorizeTailnetRequest({ peer: facts.node, verb: 'remote-support', args: [] }, {
          owner: `owner-${seed}`,
          allowedNodes: [facts.node],
          allowedTags: facts.tags,
          consents: consent ? [facts.user] : [],
        }, { whois: async () => facts, audit: row => audit.push(row) });
        if (allowed) connections++;
        assert.equal(allowed, consent);
        assert.equal(connections, consent ? 1 : 0);
      }
      assert.deepEqual(audit, ['deny', 'allow']);

      ctx.recorder.event('rtcu.clipboard-secret-guard.promise', {
        failoverHost: hosts[1]!.host,
        unexpectedScreenMode: 'dry-run',
        unexpectedScreenExecutions: 0,
        remoteSupportDeniedConnections: 0,
        remoteSupportApprovedConnections: connections,
      });
      return { ok: true };
    } finally {
      keys.forEach((key, index) => {
        if (saved[index] === undefined) delete process.env[key];
        else process.env[key] = saved[index];
      });
      if (ownTempRoot) rmSync(ownTempRoot, { recursive: true, force: true });
    }
  },
}];
