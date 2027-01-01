import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
export const host = resourceFacts({ ledgerPath: join(root, 'test', 'unused-rail-world.jsonl') }).hosts.find(h => !h.hq && !h.paid)!.host;
export const sha = '1'.repeat(40);

// Each invocation opens a fresh registry connection. Only graph execution and the remote worker are synthetic.
export function scene(parent = tmpdir()) {
  const dir = mkdtempSync(join(parent, 'rail-emit-'));
  const db = openTriggerRegistry(dir, root);
  registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', root), { now: new Date(), packageRoot: root });
  setTriggerStage(db, 'rail', 'live', new Date());
  db.close();
  const cliStub = join(dir, 'rail-cli-stub');
  const remote = join(dir, 'installed');
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, ELANOUS_STATE_DIR: dir, ELANOUS_STATE_DIR_SOURCE: 'explicit', NODE_ENV: 'test',
    ELANOUS_SEAT_STATE: dir, ELANOUS_BIN: cliStub, ELANOUS_ACTOR: '', ELANOUS_WHY: '', RAIL_CATCHUP_NO_NOTIFY: '1' };
  const executable = (name: string, body: string) => {
    const path = join(dir, name);
    writeFileSync(path, body, { mode: 0o755 });
    return path;
  };
  executable('rail-cli-stub', `#!/bin/sh
umask 077
case "$1" in
  world) echo '["${host}"]'; exit 0 ;;
  rail) [ "$2" = desired ] || exit 1; echo '{"desired":{"sha":"${sha}"}}'; exit 0 ;;
esac
exec bun "${dir}/emit.ts" "$@"`);
  writeFileSync(join(dir, 'emit.ts'), `
    import { Command } from '${root}/node_modules/commander';
    import { registerTriggerCommands } from '${root}/src/loops/trigger-cli.ts';
    import { defaultConditionProbes } from '${root}/src/loops/trigger-conditions.ts';
    import { writeFileSync } from 'node:fs';
    const cli = new Command();
    registerTriggerCommands(cli.command('loop'), {
      stateRoot: '${dir}', root: '${root}', isolate: null, hqGate: null,
      probes: { ...defaultConditionProbes(), mtimeMs: () => Date.now(), facts: () => ({}) },
      runGraph: async (_, input, runId) => {
        writeFileSync('${dir}/input', JSON.stringify(input));
        if (input.expected_sha) writeFileSync('${remote}', input.expected_sha);
        return { status: 'done', runId };
      },
    });
    await cli.parseAsync(process.argv);
  `);
  const catchup = (ssh: string) => spawnSync('python3', ['scripts/ops/rail-catchup.py', '--host', host, '--ssh-wait', '0'], {
    cwd: root, encoding: 'utf8',
    env: { ...env, RAIL_SSH_BIN: executable('ssh', `#!/bin/sh\n${ssh}`),
      RAIL_PHASE_PY: executable('phase.py', `print('{"rules":{"rail":true}}')`), RAIL_FACTS_CLI: cliStub },
  });
  return { catchup, dir, cliStub, env, remote, close: () => rmSync(dir, { recursive: true, force: true }),
    rows: () => readFileSync(triggerEventLedgerPath(dir), 'utf8').trim().split('\n').map(line => JSON.parse(line)) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF',
  title: 'Reject unlabeled rail requests and admit a worker only after its installed SHA matches',
  async run(ctx) {
    for (const stalled of [true, false]) {
      const s = scene(ctx.universeRoot);
      try {
        const refused = spawnSync(s.cliStub, ['loop', 'trigger', 'emit', 'rail.now', '--data',
          'caller=replay', 'actor=REL', 'why=  '], { env: s.env, encoding: 'utf8' });
        assert.equal(refused.status, 1, refused.stderr);
        assert.deepEqual(s.rows().map(({ topic, caller, missing }) => [topic, caller, missing]),
          [['rail-emit-unlabeled', 'replay', 'why']]);

        const stale = 'a'.repeat(sha.length);
        writeFileSync(s.remote, 'b'.repeat(sha.length));
        // A stalled worker reports a different, still incorrect SHA after dispatch.
        const result = s.catchup(stalled
          ? `if test -f "${s.dir}/input"; then echo ${stale}; else cat "${s.remote}"; fi`
          : `cat "${s.remote}"`);
        const admission = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
        const input = JSON.parse(readFileSync(join(s.dir, 'input'), 'utf8'));
        ctx.recorder.event('rail-admission', { stalled, admission, target: input.expected_sha });
        const rows = s.rows();
        assert.equal(rows.length, 2);
        const request = rows.at(-1);
        assert.equal(request.topic, 'rail.now');
        assert.equal(request.caller, 'rail-catchup');
        assert.match(request.why, /^rail-catchup: .+/);
        assert.equal(input.why, request.why);
        assert.equal(input.actor, 'RES-INFRA');
        assert.equal(input.hosts, host);
        assert.equal(input.expected_sha, sha);
        assert.equal(result.status, stalled ? 1 : 0, result.stderr);
        assert.equal(admission.status, stalled ? 'BLOCKED' : 'READY');
        assert.equal(admission.reason, stalled ? 'installed SHA mismatch after rail request' : 'verified');
        assert.equal(admission.desiredSha, sha);
        assert.equal(admission.installedSha, stalled ? stale : sha);
      } catch (error) {
        return simWorldFailure(String(error), 'rail label, dispatch or installation invariant failed');
      } finally { s.close(); }
    }
    // Keep each request in its own registry so cooldown and earlier fires cannot answer it.
    for (const [data, missing] of [
      [['actor=REL'], 'why'], [['actor=REL', 'why='], 'why'],
      [['why=repair'], 'actor'], [['why=repair', 'actor='], 'actor'],
      [['why=repair', 'actor=  '], 'actor'],
    ] as const) {
      const s = scene(ctx.universeRoot);
      try {
        const r = spawnSync(s.cliStub, ['loop', 'trigger', 'emit', 'rail.now', '--data', 'caller=replay', ...data], { env: s.env, encoding: 'utf8' });
        assert.equal(r.status, 1, `expected refusal for ${missing}; observed ${r.status}: ${r.stderr}`);
        assert.deepEqual(s.rows().map(({ topic, caller, missing }) => [topic, caller, missing]), [['rail-emit-unlabeled', 'replay', missing]]);
      } catch (error) { return simWorldFailure(String(error), 'rail refusal invariant failed'); }
      finally { s.close(); }
    }
    try {
      const policy = parseYaml(readFileSync(join(root, 'graphs/policies/graph-adoption.yaml'), 'utf8'));
      const exemptions = policy?.references?.allow;
      // Check the actual exemption list, including legacy script variants.
      assert.ok(Array.isArray(exemptions), 'expected graph-adoption exemptions array');
      assert.deepEqual(exemptions.filter((entry: { script?: string }) => /(?:^|\/)rail-now(?:-1127)?\.sh$/u.test(entry.script ?? '')), [], 'expected no rail-now.sh exemptions');
    } catch (error) { return simWorldFailure(String(error), 'graph adoption invariant failed'); }
    return { ok: true };
  },
}];
