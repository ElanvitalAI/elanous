// PROMISE-KEPT-WEAVE-START-WAYS-ALL — The code does what WEAVE-START-WAYS-ALL promised
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { graphTick } from '../../../graph-runner/graph-tick.js';
import { handleGraphRunRoute } from '../../../graph-runner/graph-run-api.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { dispatchDeclaredGraphExternalEvent, dispatchHookInGraphTrigger } from '../../../graph-runner/graph-events.js';
import { routeElsHttpV1 } from '../../../els/http-v1.js';
import { signHook } from '../../../els/webhook-in.js';
import { listGraphRuns, runGraph } from '../../../graph-runner/runner.js';
import { dispatchGraphEventToDeclaredTargets, dispatchGraphTriggerRun } from '../../../loops/graph-trigger-dispatch.js';
import { createPluginGraphHookResolver, handlePluginGraphApiRun } from '../../../graph-runner/plugin-graph-entry.js';
import { graphScheduleEntries, graphWebhookEntries } from '../../../workflow-runtime/triggers/registry.js';
import { createScheduleSource } from '../../../workflow-runtime/triggers/schedule-source.js';
import { buildWebhookRouter } from '../../../workflow-runtime/triggers/webhook-router.js';
import { simWorldScenarios as weaveStartScenarios } from './weave-start-ways-all.js';
import { simkitPorts } from '../../simkit/isolation.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-WEAVE-START-WAYS-ALL',
    title: 'The code does what WEAVE-START-WAYS-ALL promised',
    async run(ctx) {
      // E1: Everything that fleet/WEAVE-START-WAYS-ALL checks today still holds.
      const baseline = await weaveStartScenarios[0]!.run(ctx);
      if (!baseline.ok) return baseline;

      // C1 / U1: Shipped entry path for v2 graph with graph.id (no top-level graph_id) and triggers.webhook.
      const sourceGraph = 'source';
      const root = join(ctx.universeRoot, 'promise-kept-webhook');
      const dir = join(root, 'graphs');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'recipes.yaml'), '{}\n');

      const webhookV2Path = join(dir, 'webhook-v2.yaml');
      writeFileSync(
        webhookV2Path,
        [
          'apiVersion: elanous.dev/graph/v2',
          'graph: { id: webhook-v2, version: 1.0.0, layer: flow, purpose: v2 webhook start }',
          'triggers:',
          '  webhook: { method: POST, path: /hooks/v2-start }',
          "  schedule: { type: cron, cron: '0 15 * * *' }",
          '  event: { from: source, on: demo.ready }',
          '  api: { auth: operator, run_scope: instance, input_schema: { type: object } }',
          'loop: { trigger: { events: [external.ready] } }',
          'entry: step',
          'nodes:',
          '  - { id: step, type: gate }',
          'edges:',
          '  - { from: step, on: outcome, map: { ok: done, failed: failed } }',
          'terminal: [done, failed]',
          '',
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'webhook-follow.yaml'),
        [
          'apiVersion: elanous.dev/graph/v2',
          'graph: { id: webhook-follow, version: 1.0.0, layer: flow, purpose: follow v2 webhook completion }',
          "loop: { trigger: { events: ['weave:webhook-v2.done'] } }",
          'entry: step',
          'nodes:',
          '  - { id: step, type: gate }',
          'edges:',
          '  - { from: step, on: outcome, map: { ok: done, failed: failed } }',
          'terminal: [done, failed]',
          '',
        ].join('\n'),
      );

      // Boot the shipped Nexus in its own process and state universe. The graph is
      // installed as a normal plugin, not handed to a router or callback by the scene.
      const nexusRoot = join(root, 'nexus-state');
      const pluginDir = join(nexusRoot, 'plugins', 'fixture', 'webhook-fixture', '1.0.0');
      mkdirSync(pluginDir, { recursive: true });
      const proxySecret = 'simulated-operator-secret';
      const proxySecretFile = join(nexusRoot, 'proxy-secret');
      writeFileSync(proxySecretFile, proxySecret, { mode: 0o600 });
      writeFileSync(join(nexusRoot, 'config.json'), JSON.stringify({ operator: { enabled: true, proxySecretFile } }));
      writeFileSync(join(pluginDir, 'plugin.ts'), 'export default {}\n');
      writeFileSync(join(pluginDir, 'graph.yaml'), readFileSync(webhookV2Path));
      writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify({
        id: 'webhook-fixture', name: 'webhook-fixture', version: '1.0.0', main: './plugin.ts',
        extensions: { 'ai.elanous': { graphs: ['./graph.yaml'], graphManifests: {
          'webhook-v2': { purpose: 'v2 webhook start', allow: { recipes: [] }, hitl: [] },
        } } },
      }));
      const port = simkitPorts()[0]!;
      const nexusModule = join(process.cwd(), 'src/nexus/index.ts');
      const child = Bun.spawn([process.execPath, '-e', `
        import { runNexus } from ${JSON.stringify(nexusModule)};
        const nexus = await runNexus({ detachForTesting: true, skipHttpServer: false,
          skipRuntimeApi: false, skipSupervisor: true, registerDaemonTab: false,
          registerSettingsTab: false, noAuth: true, autoMountShare: false,
          httpStartPort: ${port}, toolCwd: ${JSON.stringify(root)} });
        if (!nexus?.httpServer) throw new Error('Nexus HTTP server missing');
        process.on('SIGTERM', async () => { await nexus.release(); process.exit(0); });
      `], { env: { ...process.env, HOME: nexusRoot, ELANOUS_STATE_DIR: nexusRoot,
        ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: nexusRoot, ELANOUS_NEXUS_DIR: nexusRoot,
        ELANOUS_OBSIDIAN_VAULT: join(nexusRoot, 'vault') }, stdout: 'ignore', stderr: 'pipe' });
      try {
        const url = `http://127.0.0.1:${port}`;
        let ready = false;
        for (let i = 0; i < 150; i++) {
          try { if ((await fetch(`${url}/v1/health`)).ok) { ready = true; break; } } catch { /* booting */ }
          if (child.exitCode !== null) break;
          await Bun.sleep(100);
        }
        assert.equal(ready, true, `expected isolated Nexus listening at ${url}, observed exit=${child.exitCode}`);
        const response = await fetch(`${url}/v1/workflows/webhooks/hooks/v2-start`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-delivery-id': 'nexus-delivery-1' },
          body: '{"hello":"world"}',
        });
        const body = await response.text();
        assert.equal(response.status, 202, `expected Nexus webhook status 202; observed ${response.status}: ${body}`);
        const receipt = JSON.parse(body) as { runId?: string; workflow?: string };
        assert.equal(receipt.workflow, 'graph:webhook-v2', `expected graph:webhook-v2; observed ${body}`);
        assert.ok(receipt.runId, `expected a webhook run ID; observed ${body}`);
        const runs = listGraphRuns(nexusRoot);
        assert.equal(runs.unreadable, 0, `expected no unreadable run records; observed ${runs.unreadable}`);
        assert.deepEqual(runs.runs.map(run => [run.runId, run.graphId, run.status]),
          [[receipt.runId, 'webhook-v2', 'done']],
          `expected one completed webhook-v2 record; observed ${JSON.stringify(runs.runs)}`);
        {
        // Compare the persisted core outcome with an independent direct tick of the same v2 graph.
        const directRoot = join(root, 'direct-state');
        const direct = await graphTick(webhookV2Path, { startIfIdle: true, registryRoot: directRoot, deps: { root: directRoot } });
        assert.equal(direct.action, 'started');
        const directRuns = listGraphRuns(directRoot);
        assert.equal(directRuns.unreadable, 0);
        assert.deepEqual(directRuns.runs.map(run => [run.graphId, run.status, run.path]),
          [['webhook-v2', 'done', ['step', 'done']]], 'direct v2 run has the expected persisted outcome');
        assert.deepEqual(runs.runs.map(run => [run.graphId, run.status, run.path]),
          directRuns.runs.map(run => [run.graphId, run.status, run.path]), 'Nexus webhook and direct tick have the same persisted core outcome');
        // Drive the actual schedule subscription with only its clock and cron timer faked.
        const scheduleRoot = join(root, 'schedule-state');
        let fireSchedule: (() => Promise<void>) | undefined;
        const schedule = createScheduleSource({ now: () => Date.parse('2026-11-17T15:00:00Z'),
          cronSchedule: (_expression, callback) => {
            fireSchedule = () => Promise.resolve(callback());
            return { stop() {} };
          } });
        schedule.subscribeGraph(webhookV2Path, async occurrence => {
          await graphTick(webhookV2Path, { startIfIdle: true, registryRoot: scheduleRoot, deps: { root: scheduleRoot, startedBy: 'trigger' },
            triggerId: `schedule:${occurrence.nodeId}`,
            dedupeKey: `${occurrence.nodeId}@${new Date(occurrence.scheduledAt).toISOString()}` });
        });
        await schedule.start();
        try { assert.ok(fireSchedule); await fireSchedule(); await fireSchedule(); }
        finally { await schedule.stop(); }
        const scheduledRuns = listGraphRuns(scheduleRoot);
        assert.equal(scheduledRuns.unreadable, 0);
        assert.deepEqual(scheduledRuns.runs.map(run => [run.graphId, run.status, run.path]),
          [['webhook-v2', 'done', ['step', 'done']]], 'schedule redelivery saves one completed v2 record');
        assert.deepEqual(scheduledRuns.runs.map(run => [run.graphId, run.status, run.path]),
          runs.runs.map(run => [run.graphId, run.status, run.path]), 'scheduled and Nexus webhook core outcomes match');
        // Compare the complete persisted state, except execution-specific identity, clock,
        // location and trigger payload. Unknown future fields remain in the comparison.
        const comparable = (record: (typeof runs.runs)[number]) => {
          const { runId, startedAt, finishedAt, pid, pidStartedAt, statePath, graphPath, input, startedBy, hand, ...rest } = record;
          // Some sandbox roots have symlink aliases (e.g. ~/.cache -> /data/cache).
          // Normalize only the known graph-file prefix, preserving the warning suffix.
          const graphFiles = [join(pluginDir, 'graph.yaml'), webhookV2Path,
            join(root, 'hook-state', 'graphs', 'webhook-v2.yaml'),
            join(root, 'same-graph-event', 'graphs', 'webhook-v2.yaml')];
          const normalizeWarningPath = (path: string) => {
            for (const file of graphFiles) {
              for (const prefix of [file, realpathSync(file)]) {
                if (path === prefix || path.startsWith(`${prefix}/`)) return `<graph>${path.slice(prefix.length)}`;
              }
            }
            return path;
          };
          return { ...rest, graphWarnings: rest.graphWarnings?.map(warning => ({ ...warning,
            path: normalizeWarningPath(warning.path) })),
            nodes: rest.nodes.map(node => {
              const { executionId, startedAt, endedAt, seconds, ...stable } = node;
              return stable;
            }) };
        };
        const cliRoot = join(root, 'cli-state');
        const cli = spawnElanousBun(['graph', 'run', webhookV2Path, '--json'], {
          stateDir: cliRoot,
          env: { ...process.env, HOME: cliRoot, ELANOUS_STATE_DIR_SOURCE: 'test', ELANOUS_CONFIG_DIR: cliRoot,
            ELANOUS_CAPSULE_PROD_DISPATCH: '0' },
          stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
        });
        const [cliOut, cliErr, cliExit] = await Promise.all([new Response(cli.stdout).text(), new Response(cli.stderr).text(), cli.exited]);
        assert.equal(cliExit, 0, `CLI graph run failed: ${JSON.stringify({ cliErr, cliOut })}`);
        const cliRuns = listGraphRuns(cliRoot);
        assert.equal(cliRuns.unreadable, 0);
        assert.equal(cliRuns.runs.length, 1);
        assert.equal(cliRuns.runs[0]!.startedBy, 'person');
        const runnerRoot = join(root, 'runner-state');
        const runner = await runGraph(webhookV2Path, { deps: { root: runnerRoot }, quiet: true });
        assert.equal(runner.status, 'done');
        const runnerRuns = listGraphRuns(runnerRoot);
        assert.equal(runnerRuns.unreadable, 0);
        assert.equal(runnerRuns.runs.length, 1);
        const routedRoot = join(root, 'same-graph-event');
        mkdirSync(join(routedRoot, 'graphs'), { recursive: true });
        writeFileSync(join(routedRoot, 'graphs', 'webhook-v2.yaml'), readFileSync(webhookV2Path));
        writeFileSync(join(routedRoot, 'graphs', 'recipes.yaml'), '{}\n');
        const routed = await dispatchGraphEventToDeclaredTargets({ graphId: sourceGraph, runId: 'source-run',
          eventId: 'same-graph-event-1', sequence: 1, type: 'demo.ready', emittedAt: '2026-01-01T00:00:00Z',
          source: { kind: 'runner' } }, { graphRoot: routedRoot, registryRoot: routedRoot, stateRoot: routedRoot });
        assert.equal(routed.length, 1);
        const routedRuns = listGraphRuns(routedRoot);
        assert.equal(routedRuns.unreadable, 0);
        assert.equal(routedRuns.runs.length, 1);
        // HOOK-IN has a separate authenticated door and requires the legacy identity
        // and a distinct declaration; the executable graph itself remains identical.
        const hookRoot = join(root, 'hook-state');
        const hookGraphs = join(hookRoot, 'graphs');
        const hookPath = join(hookGraphs, 'webhook-v2.yaml');
        const hookSecrets = join(hookRoot, 'els');
        mkdirSync(hookGraphs, { recursive: true });
        mkdirSync(hookSecrets, { recursive: true });
        writeFileSync(join(hookGraphs, 'recipes.yaml'), '{}\n');
        writeFileSync(hookPath, 'graph_id: webhook-v2\n' + readFileSync(webhookV2Path, 'utf8')
          .replace('  webhook: { method: POST, path: /hooks/v2-start }', '  hook_in: { hook: scene-hook, secret_ref: scene.secret, danger: read }')
          .replace('events: [external.ready]', 'events: [external.ready, hook.in]'));
        const hookSecret = 'scene-hook-test-secret';
        writeFileSync(join(hookSecrets, 'scene.secret'), `${hookSecret}\n`);
        const hookBody = '{"hello":"world"}';
        const hookTime = '1760000000';
        const hookNonce = 'scene-hook-nonce-1';
        const hookResponse = await routeElsHttpV1({ stateDir: hookSecrets, patRoot: hookRoot,
          execute: async () => ({ exitCode: 0, message: 'unused' }), nonces: new Map(), now: () => 1760000000000,
          resolvePluginHook: createPluginGraphHookResolver([hookPath]),
          dispatchHookInGraphTrigger: envelope => dispatchHookInGraphTrigger(envelope, {
            registryRoot: hookRoot, stateRoot: hookRoot, runRoot: hookRoot, graphRunOptions: { quiet: true },
          }),
        }, { method: 'POST', rawUrl: '/els/v1/hook/scene-hook', body: hookBody, source: '127.0.0.1',
          hookTimestamp: hookTime, hookNonce, hookSignature: signHook(hookSecret, 'scene-hook', hookTime, hookNonce, hookBody) });
        assert.equal(hookResponse.status, 202, `signed hook failed: ${hookResponse.body}`);
        const hookRuns = listGraphRuns(hookRoot);
        assert.equal(hookRuns.unreadable, 0);
        assert.equal(hookRuns.runs.length, 1);
        assert.equal(hookRuns.runs[0]!.startedBy, 'trigger');
        assert.deepEqual(hookRuns.runs[0]!.hand, { by: 'nobody', acts: ['started by trigger'] });
        const hookDirectRoot = join(root, 'hook-direct-state');
        const hookDirect = await graphTick(hookPath, { startIfIdle: true, registryRoot: hookDirectRoot, deps: { root: hookDirectRoot } });
        assert.equal(hookDirect.action, 'started');
        const hookDirectRuns = listGraphRuns(hookDirectRoot);
        assert.equal(hookDirectRuns.unreadable, 0);
        assert.equal(hookDirectRuns.runs.length, 1);
        assert.deepEqual(comparable(hookRuns.runs[0]!), comparable(hookDirectRuns.runs[0]!), 'signed hook and direct execution of the same declaration preserve the same persisted state');
        const withoutDeclaration = (record: (typeof runs.runs)[number]) => {
          const { sourceHash, graphSnapshot, graphExtensionLedger, graphWarnings, ...outcome } = comparable(record);
          return outcome;
        };
        assert.notEqual(hookRuns.runs[0]!.sourceHash, runs.runs[0]!.sourceHash, 'different hook declarations must retain their different source hashes');
        assert.deepEqual(withoutDeclaration(hookRuns.runs[0]!), withoutDeclaration(runs.runs[0]!), 'signed hook and Nexus webhook have the same persisted execution outcome');
        const apiRoot = join(root, 'api-state');
        const apiDispatches: Array<ReturnType<typeof dispatchGraphTriggerRun>> = [];
        const api = await handlePluginGraphApiRun(new Request('http://localhost/v1/graph-plugins/webhook-v2/run', {
          method: 'POST', headers: { 'idempotency-key': 'scene-api-0001' }, body: '{}',
        }), 'webhook-v2', { graphFiles: [webhookV2Path], stateRoot: apiRoot, dispatch: (input, options) => {
          const pending = dispatchGraphTriggerRun(input, options);
          apiDispatches.push(pending);
          return pending;
        } });
        assert.equal(api.status, 202, `v2 graph.id API start: ${await api.text()}`);
        await Promise.all(apiDispatches);
        const apiRuns = listGraphRuns(apiRoot);
        assert.equal(apiRuns.unreadable, 0);
        assert.equal(apiRuns.runs.length, 1);
        const externalRoot = join(root, 'external-state');
        const external = await dispatchDeclaredGraphExternalEvent(webhookV2Path, {
          eventId: 'external-1', type: 'external.ready', dedupeKey: 'external-1',
          at: '2026-01-01T00:00:00Z', payload: {},
        }, { registryRoot: externalRoot, stateRoot: externalRoot, runRoot: externalRoot, graphRunOptions: { quiet: true } });
        assert.equal(external.disposition, 'started');
        const externalRuns = listGraphRuns(externalRoot);
        assert.equal(externalRuns.unreadable, 0);
        assert.equal(externalRuns.runs.length, 1);
        assert.equal(externalRuns.runs[0]!.startedBy, 'trigger');
        assert.deepEqual(externalRuns.runs[0]!.hand, { by: 'nobody', acts: ['started by trigger'] });
        assert.equal(apiRuns.runs[0]!.startedBy, 'trigger');
        assert.deepEqual(apiRuns.runs[0]!.hand, { by: 'nobody', acts: ['started by trigger'] });
        assert.equal(runs.runs[0]!.startedBy, 'trigger', 'Nexus webhook records automatic trigger origin');
        assert.deepEqual(runs.runs[0]!.hand, { by: 'nobody', acts: ['started by trigger'] });
        assert.equal(scheduledRuns.runs[0]!.startedBy, 'trigger');
        assert.deepEqual(scheduledRuns.runs[0]!.hand, { by: 'nobody', acts: ['started by trigger'] });
        assert.equal(routedRuns.runs[0]!.startedBy, 'trigger');
        assert.deepEqual(routedRuns.runs[0]!.hand, { by: 'nobody', acts: ['started by trigger'] });
        for (const record of [directRuns.runs[0]!, runnerRuns.runs[0]!]) {
          assert.equal(record.startedBy, undefined);
          assert.deepEqual(record.hand, { by: 'unknown', acts: [] });
        }
        for (const [way, record] of [['direct tick', directRuns.runs[0]], ['schedule', scheduledRuns.runs[0]],
          ['runner', runnerRuns.runs[0]], ['event', routedRuns.runs[0]], ['API', apiRuns.runs[0]],
          ['external event', externalRuns.runs[0]], ['CLI', cliRuns.runs[0]]] as const) {
          assert.ok(record, `${way} run missing`);
          assert.deepEqual(comparable(record), comparable(runs.runs[0]!), `${way} complete persisted state differs from Nexus webhook: ${JSON.stringify(comparable(record))} versus ${JSON.stringify(comparable(runs.runs[0]!))}`);
        }
        }
        const unknown = await fetch(`${url}/v1/workflows/webhooks/hooks/unknown-graph`, { method: 'POST', body: '{}' });
        const unknownBody = await unknown.text();
        assert.equal(unknown.status, 404, `expected unknown graph status 404; observed ${unknown.status}: ${unknownBody}`);
        assert.equal(unknownBody, 'No webhook registered for this route',
          `expected an explanation for unknown graph; observed ${unknownBody}`);
        const afterUnknown = listGraphRuns(nexusRoot);
        assert.equal(afterUnknown.unreadable, 0, `expected no unreadable run records after unknown graph; observed ${afterUnknown.unreadable}`);
        assert.deepEqual(afterUnknown.runs.map(run => run.runId), [receipt.runId],
          `expected no new run for unknown graph; observed ${JSON.stringify(afterUnknown.runs.map(run => run.runId))}`);
        const api = await fetch(`${url}/v1/graph-plugins/webhook-v2/run`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'api-request-0001', 'x-elanous-operator': proxySecret }, body: '{"hello":"world"}',
        });
        const apiBody = await api.text();
        assert.equal(api.status, 202, `expected v2 API start; observed ${api.status}: ${apiBody}`);
        const apiRunId = (JSON.parse(apiBody) as { runId: string }).runId;
        let apiRuns = listGraphRuns(nexusRoot);
        for (let i = 0; i < 100 && !apiRuns.runs.some(run => run.runId === apiRunId && run.status === 'done' && (run.pendingGraphEvents?.length ?? 0) === 0); i++) {
          await Bun.sleep(100);
          apiRuns = listGraphRuns(nexusRoot);
        }
        assert.equal(apiRuns.unreadable, 0);
        assert.deepEqual(apiRuns.runs.find(run => run.runId === apiRunId)?.pendingGraphEvents ?? [], [], 'API graph events must drain');
        const record = (id: string) => {
          const run = apiRuns.runs.find(row => row.runId === id);
          return run && { graphId: run.graphId, status: run.status, path: run.path,
            nodes: run.nodes.map(node => ({ nodeId: node.nodeId, ok: node.ok, exit: node.exit, executed: node.executed })) };
        };
        assert.deepEqual(record(receipt.runId!), record(apiRunId), 'Nexus webhook and API run records agree on graph result');
        assert.equal(record(apiRunId)?.status, 'done');
        assert.equal(record(apiRunId)?.graphId, 'webhook-v2');
        assert.deepEqual(record(apiRunId)?.nodes.map(node => node.nodeId), ['step', 'done']);
        assert.deepEqual(apiRuns.runs.find(row => row.runId === receipt.runId)?.input,
          { webhook: { method: 'POST', path: '/hooks/v2-start', body: '{"hello":"world"}' } });
        assert.deepEqual(apiRuns.runs.find(row => row.runId === apiRunId)?.input, { hello: 'world' });

        // The same graph and result through event, schedule, and direct tick doors.
        // Isolate state so each start has its own durable record and no dedupe interaction.
        const parityRoot = join(root, 'parity');
        const paths = ['event', 'schedule', 'direct', 'cli', 'runner', 'editor'].map(door => {
          const doorRoot = join(parityRoot, door);
          const graphDir = join(doorRoot, 'graphs');
          mkdirSync(graphDir, { recursive: true });
          writeFileSync(join(graphDir, 'recipes.yaml'), '{}\n');
          const path = join(graphDir, 'webhook-v2.yaml');
          writeFileSync(path, readFileSync(webhookV2Path, 'utf8'));
          return { root: doorRoot, path };
        });
        const eventDoor = paths[0]!;
        const paritySource = 'source';
        const eventResults = await dispatchGraphEventToDeclaredTargets({ graphId: paritySource, runId: 'source-run', eventId: 'parity-event', sequence: 1,
          type: 'demo.ready', emittedAt: '2026-01-01T00:00:00Z', source: { kind: 'runner' } },
          { graphRoot: eventDoor.root, registryRoot: eventDoor.root, stateRoot: eventDoor.root });
        assert.deepEqual(eventResults.map(row => row.state?.status), ['done']);
        const scheduleDoor = paths[1]!;
        let fireParity: (() => Promise<void>) | undefined;
        const scheduleTicks: string[] = [];
        const schedule = createScheduleSource({ now: () => Date.parse('2026-11-17T15:00:00Z'), cronSchedule: (_expr, cb) => {
          fireParity = () => Promise.resolve(cb()); return { stop() {} };
        } });
        schedule.subscribeGraph(scheduleDoor.path, async occurrence => {
          const at = new Date(occurrence.scheduledAt).toISOString();
          const tick = await graphTick(scheduleDoor.path, { startIfIdle: true, registryRoot: scheduleDoor.root, deps: { root: scheduleDoor.root },
            triggerId: `schedule:${occurrence.nodeId}`, dedupeKey: `${occurrence.nodeId}@${at}`,
            input: { schedule: { nodeId: occurrence.nodeId, scheduledAt: at } } });
          scheduleTicks.push(`${tick.action}:${tick.status}`);
        });
        await schedule.start();
        try { assert.ok(fireParity); await fireParity(); } finally { await schedule.stop(); }
        assert.deepEqual(scheduleTicks, ['started:done']);
        const directDoor = paths[2]!;
        const direct = await graphTick(directDoor.path, { startIfIdle: true, registryRoot: directDoor.root, deps: { root: directDoor.root } });
        assert.equal(direct.status, 'done');
        const cliDoor = paths[3]!;
        const cli = spawnElanousBun(['graph', 'run', cliDoor.path, '--json'], {
          stateDir: cliDoor.root,
          // This subprocess is a test-universe CLI, not a production capsule dispatch.
          env: { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: undefined, HOME: cliDoor.root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: cliDoor.root },
          stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
        });
        cli.stdin.end();
        const [cliOut, cliErr, cliExit] = await Promise.all([new Response(cli.stdout).text(), new Response(cli.stderr).text(), cli.exited]);
        assert.equal(cliExit, 0, `expected graph run CLI success (exit ${cliExit}): ${JSON.stringify({ stderr: cliErr, stdout: cliOut })}`);
        assert.equal(JSON.parse(cliOut).status, 'done');
        const runnerDoor = paths[4]!;
        const runner = await runGraph(runnerDoor.path, { quiet: true, deps: { root: runnerDoor.root } });
        assert.equal(runner.status, 'done');
        const editorDoor = paths[5]!;
        const editorResponse = handleGraphRunRoute('POST', '/v1/graphs/webhook-v2/run', {
          mineDir: join(editorDoor.root, 'graphs'), recipesFile: join(editorDoor.root, 'graphs', 'recipes.yaml'), root: editorDoor.root,
        });
        assert.ok(editorResponse);
        assert.equal(editorResponse.status, 202, await editorResponse.clone().text());
        const editorRunId = (await editorResponse.json() as { runId: string }).runId;
        let editorRuns = listGraphRuns(editorDoor.root);
        for (let i = 0; i < 100 && !editorRuns.runs.some(run => run.runId === editorRunId && run.status === 'done'); i++) {
          await Bun.sleep(100);
          editorRuns = listGraphRuns(editorDoor.root);
        }
        assert.equal(editorRuns.unreadable, 0);
        assert.deepEqual(editorRuns.runs.find(run => run.runId === editorRunId)?.input, { source: 'editor' });
        assert.equal(editorRuns.runs.find(run => run.runId === editorRunId)?.status, 'done');
        for (const door of paths) {
          const other = listGraphRuns(door.root);
          assert.equal(other.unreadable, 0);
          assert.equal(other.runs.length, 1);
          const run = other.runs[0]!;
          const expectedInput = door === eventDoor
            ? { graphEvent: { graphId: paritySource, runId: 'source-run', eventId: 'parity-event', sequence: 1,
                type: 'demo.ready', emittedAt: '2026-01-01T00:00:00Z', source: { kind: 'runner' } } }
            : door === scheduleDoor ? { schedule: { nodeId: ['schedule', '0'].join(':'), scheduledAt: '2026-11-17T15:00:00.000Z' } }
            : door === editorDoor ? { source: 'editor' } : undefined;
          assert.deepEqual(run.input, expectedInput, `recorded input for ${door.root}`);
          assert.ok(run.graphPath);
          assert.equal(realpathSync(run.graphPath), realpathSync(door === editorDoor ? join(editorDoor.root, 'graph-run-work', 'webhook-v2', editorRunId, 'graph.yaml') : door.path),
            `recorded graph path for ${door.root}`);
          const webhookRun = apiRuns.runs.find(row => row.runId === receipt.runId)!;
          assert.ok(webhookRun.graphPath);
          assert.equal(realpathSync(webhookRun.graphPath), realpathSync(join(pluginDir, 'graph.yaml')), 'webhook records its installed graph path');
          assert.ok(run.statePath);
          assert.ok(webhookRun.statePath);
          assert.equal(realpathSync(run.statePath), realpathSync(join(door.root, 'graph-runs', 'webhook-v2', `${run.runId}.json`)));
          assert.equal(realpathSync(webhookRun.statePath), realpathSync(join(nexusRoot, 'graph-runs', 'webhook-v2', `${receipt.runId}.json`)));
          for (const state of [webhookRun, run]) {
            assert.ok(state.runId.length > 0, 'each record names its own run');
            if (state.pid !== undefined) assert.ok(Number.isInteger(state.pid) && state.pid > 0);
            if (state.pidStartedAt !== undefined) assert.ok(Number.isFinite(Date.parse(state.pidStartedAt)));
            for (const node of state.nodes) {
              if (node.executionId !== undefined) assert.ok(node.executionId.length > 0);
              if (node.startedAt !== undefined) assert.ok(Number.isFinite(Date.parse(node.startedAt)));
              if (node.endedAt !== undefined) assert.ok(Number.isFinite(Date.parse(node.endedAt)));
              if (node.seconds !== undefined) assert.ok(Number.isFinite(node.seconds) && node.seconds >= 0);
            }
            assert.ok(state.startedAt && Number.isFinite(Date.parse(state.startedAt)), 'start time is recorded');
            assert.ok(state.finishedAt && Number.isFinite(Date.parse(state.finishedAt)), 'finish time is recorded');
            assert.ok(Date.parse(state.finishedAt) >= Date.parse(state.startedAt), 'finish is not before start');
          }
          assert.notEqual(run.runId, webhookRun.runId, 'different runs have different identities');
          // Start provenance is intentionally different for a direct tick. Check it
          // independently, then compare durable result fields and normalize per-run data.
          assert.equal(webhookRun.startedBy, 'trigger');
          assert.deepEqual(webhookRun.hand, { by: 'nobody', acts: ['started by trigger'] });
          assert.equal(run.startedBy, door === directDoor || door === runnerDoor || door === editorDoor ? undefined : door === cliDoor ? 'person' : 'trigger');
          assert.deepEqual(run.hand, door === directDoor || door === runnerDoor || door === editorDoor ? { by: 'unknown', acts: [] }
            : door === cliDoor ? { by: 'person', acts: ['started by a person'] }
            : { by: 'nobody', acts: ['started by trigger'] });
          const comparable = (state: typeof run) => {
            const { runId: _id, startedAt: _start, finishedAt: _finish, pid: _pid, pidStartedAt: _pidStart,
              startedBy: _by, hand: _hand, graphPath, statePath: _statePath, input: _input, graphWarnings, nodes, ...rest } = state;
            return { ...rest, graphWarnings: graphWarnings?.map(w => ({ ...w, path: w.path.replace(graphPath!, '<graph>') })),
              nodes: nodes.map(({ executionId: _execution, startedAt: _nodeStart, endedAt: _nodeEnd, seconds: _seconds, ...node }) => node) };
          };
          const actualComparable = comparable(run), webhookComparable = comparable(webhookRun);
          if (door === eventDoor) {
            const apiRun = apiRuns.runs.find(row => row.runId === apiRunId);
            assert.ok(apiRun, 'API run record exists');
            assert.equal(apiRun.startedBy, 'trigger');
            assert.deepEqual(apiRun.hand, { by: 'nobody', acts: ['started by trigger'] });
            assert.ok(apiRun.graphPath);
            assert.ok(apiRun.statePath);
            assert.equal(realpathSync(apiRun.graphPath), realpathSync(join(pluginDir, 'graph.yaml')));
            assert.equal(realpathSync(apiRun.statePath), realpathSync(join(nexusRoot, 'graph-runs', 'webhook-v2', `${apiRunId}.json`)));
            assert.notEqual(apiRun.runId, webhookRun.runId);
            assert.ok(apiRun.startedAt && Number.isFinite(Date.parse(apiRun.startedAt)));
            assert.ok(apiRun.finishedAt && Number.isFinite(Date.parse(apiRun.finishedAt)) && Date.parse(apiRun.finishedAt) >= Date.parse(apiRun.startedAt!));
            const apiComparable = comparable(apiRun);
            const apiDifferences = Object.keys({ ...apiComparable, ...webhookComparable }).filter(key =>
              JSON.stringify((apiComparable as Record<string, unknown>)[key]) !== JSON.stringify((webhookComparable as Record<string, unknown>)[key]));
            assert.deepEqual(apiComparable, webhookComparable, `API and webhook durable records agree: ${JSON.stringify(apiDifferences.map(key => [key, (apiComparable as Record<string, unknown>)[key], (webhookComparable as Record<string, unknown>)[key]]))}`);
          }
          const differences = Object.keys({ ...actualComparable, ...webhookComparable }).filter(key =>
            JSON.stringify((actualComparable as Record<string, unknown>)[key]) !== JSON.stringify((webhookComparable as Record<string, unknown>)[key]));
          assert.deepEqual(actualComparable, webhookComparable, `complete durable record differs: ${JSON.stringify(differences.map(key => [key, (actualComparable as Record<string, unknown>)[key], (webhookComparable as Record<string, unknown>)[key]]))}`);
          const result = { graphId: run.graphId, status: run.status, path: run.path,
            nodes: run.nodes.map(node => ({ nodeId: node.nodeId, ok: node.ok, exit: node.exit, executed: node.executed })) };
          assert.deepEqual(result, record(receipt.runId!), `webhook result matches ${door.root} run`);
        }
      } finally {
        child.kill('SIGTERM');
        await child.exited;
      }

      // Drive the declared-event door with a v2 graph identity, retaining the
      // same legacy baseline above. No scene callback starts the graph.
      const eventRoot = join(ctx.universeRoot, 'promise-kept-event');
      const eventDir = join(eventRoot, 'graphs');
      mkdirSync(eventDir, { recursive: true });
      writeFileSync(join(eventDir, 'recipes.yaml'), '{}\n');
      writeFileSync(join(eventDir, 'event-v2.yaml'), [
        'apiVersion: elanous.dev/graph/v2',
        'graph: { id: event-v2, version: 1.0.0, layer: flow, purpose: v2 event start }',
        'triggers: { event: { from: source, on: demo.ready } }',
        'entry: step',
        'nodes:',
        '  - { id: step, type: gate }',
        'edges:',
        '  - { from: step, on: outcome, map: { ok: done, failed: failed } }',
        'terminal: [done, failed]',
        '',
      ].join('\n'));
      const event = { graphId: sourceGraph, runId: 'source-run', eventId: 'event-1', sequence: 1,
        type: 'demo.ready', emittedAt: '2026-01-01T00:00:00Z', source: { kind: 'runner' as const } };
      const eventOptions = { graphRoot: eventRoot, registryRoot: eventRoot, stateRoot: eventRoot };
      let delivered: Awaited<ReturnType<typeof dispatchGraphEventToDeclaredTargets>>;
      try {
        delivered = await dispatchGraphEventToDeclaredTargets(event, eventOptions);
      } catch (error) {
        throw new Error(`expected event-v2 done; observed dispatch error: ${String(error)}`);
      }
      assert.deepEqual(delivered.map(row => [row.state?.graphId, row.state?.status]), [['event-v2', 'done']],
        `expected event-v2 done; observed ${JSON.stringify(delivered.map(row => [row.state?.graphId, row.state?.status]))}`);
      await dispatchGraphEventToDeclaredTargets(event, eventOptions);
      const eventRuns = listGraphRuns(eventRoot);
      assert.equal(eventRuns.unreadable, 0, `expected no unreadable event runs; observed ${eventRuns.unreadable}`);
      assert.deepEqual(eventRuns.runs.map(run => [run.graphId, run.status]), [['event-v2', 'done']],
        `expected one event-v2 run after redelivery; observed ${JSON.stringify(eventRuns.runs.map(run => [run.graphId, run.status]))}`);

      const v2Doc = parseYaml(readFileSync(webhookV2Path, 'utf8')) as unknown;
      const entries = graphWebhookEntries(v2Doc);
      assert.equal(entries.length, 1);
      assert.equal(entries[0]!.workflowName, 'graph:webhook-v2', 'v2 webhook must register under resolved graph.id, never graph:undefined');
      assert.equal(entries[0]!.nodeId, ['webhook', '0'].join(':'));
      assert.deepEqual(entries[0]!.trigger, { method: 'POST', path: '/hooks/v2-start' });

      // Route through the shipped webhook router -> graphTick using the registered graph:<id> identity.
      const graphPathsByWorkflow = new Map<string, string>([['graph:webhook-v2', webhookV2Path]]);
      const router = buildWebhookRouter({
        registry: entries,
        runWorkflow: async (entry, body, headers) => {
          const targetPath = graphPathsByWorkflow.get(entry.workflowName);
          if (!targetPath) return { ok: false, error: `unknown workflow ${entry.workflowName}` };
          const deliveryId = headers['x-delivery-id'] ?? 'delivery-1';
          const tick = await graphTick(targetPath, {
            startIfIdle: true,
            registryRoot: root,
            deps: { root },
            triggerId: `webhook:${entry.nodeId}`,
            dedupeKey: `${entry.nodeId}@${deliveryId}`,
            input: { webhook: { nodeId: entry.nodeId, body } },
          });
          return tick.runId ? { ok: true, runId: tick.runId } : { ok: false, error: 'no runId' };
        },
      });

      const first = await router({
        method: 'POST',
        path: '/hooks/v2-start',
        headers: { 'x-delivery-id': 'deliv-1' },
        body: '{"hello":"world"}',
      });
      assert.equal(first.status, 202);
      const firstRunId = (JSON.parse(first.body) as { runId: string }).runId;
      assert.ok(firstRunId.length > 0);

      // Duplicate delivery with same delivery id reuses the same run and does not start a second weave.
      const dup = await router({
        method: 'POST',
        path: '/hooks/v2-start',
        headers: { 'x-delivery-id': 'deliv-1' },
        body: '{"hello":"world"}',
      });
      assert.equal(dup.status, 202);
      assert.equal((JSON.parse(dup.body) as { runId: string }).runId, firstRunId);

      assert.deepEqual(
        listGraphRuns(root).runs.map(run => [run.graphId, run.status]).sort(),
        [['webhook-follow', 'done'], ['webhook-v2', 'done']],
      );

      // Existing guards and v1/schedule parity remain intact.
      const v1Entries = graphWebhookEntries(parseYaml([
        'graph_id: legacy-v1',
        'triggers:',
        '  webhook: { method: POST, path: /hooks/v1 }',
      ].join('\n')));
      assert.equal(v1Entries[0]?.workflowName, 'graph:legacy-v1');
      assert.equal(graphScheduleEntries({
        apiVersion: 'elanous.dev/graph/v2',
        graph: { id: 'sched-v2' },
        triggers: { schedule: { type: 'cron', cron: '0 15 * * *' } },
      })[0]?.workflowName, 'graph:sched-v2');
      assert.throws(
        () => graphWebhookEntries({
          apiVersion: 'elanous.dev/graph/v2',
          graph: { id: '' },
          triggers: { webhook: { method: 'POST', path: '/hooks/bad' } },
        }),
        /graph webhook requires a valid graph_id/,
      );
      assert.throws(
        () => graphWebhookEntries({
          apiVersion: 'elanous.dev/graph/v2',
          graph: { id: 'dup-v2' },
          triggers: {
            webhook: [
              { method: 'POST', path: '/hooks/same' },
              { method: 'POST', path: '/hooks/same' },
            ],
          },
        }),
        /route collision/,
      );

      ctx.recorder.event('promise-kept', { webhookWorkflow: entries[0]!.workflowName, runs: 2 });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
      return { ok: true };
    },
  },
];
