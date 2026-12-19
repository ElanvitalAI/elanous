import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { planHandResponseAction } from '../../../../scripts/release-loop/hand-response-node.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage } from '../../../loops/trigger-registry.js';
import { releaseSteps } from '../../../release-loop/release-graph-exec.js';

const root = resolve(import.meta.dir, '../../../..');
const host = resourceFacts({ ledgerPath: join(root, 'test', 'unused-rail-world.jsonl') }).hosts.find(h => !h.hq && !h.paid)!.host;
const sha = '1'.repeat(40);

// Each invocation opens a fresh registry connection. Only graph execution and the remote worker are synthetic.
function scene() {
  const dir = mkdtempSync(join(tmpdir(), 'rail-emit-'));
  const db = openTriggerRegistry(dir, root);
  registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', root), { now: new Date(), packageRoot: root });
  setTriggerStage(db, 'rail', 'live', new Date());
  db.close();
  const eln = join(dir, 'eln');
  const remote = join(dir, 'installed');
  const env = { ...process.env, HOME: dir, ELANOUS_STATE_DIR: dir, NODE_ENV: 'test',
    ELANOUS_SEAT_STATE: dir, ELANOUS_BIN: eln, ELANOUS_ACTOR: '', ELANOUS_WHY: '', RAIL_CATCHUP_NO_NOTIFY: '1' };
  const executable = (name: string, body: string) => {
    const path = join(dir, name);
    writeFileSync(path, body, { mode: 0o755 });
    return path;
  };
  executable('eln', `#!/bin/sh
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
  return { dir, eln, env, executable, remote, close: () => rmSync(dir, { recursive: true, force: true }),
    rows: () => readFileSync(triggerEventLedgerPath(dir), 'utf8').trim().split('\n').map(line => JSON.parse(line)) };
}

test('empty labels leave only named refusals across CLI exits', () => {
  const s = scene();
  try {
    for (const data of [['actor=REL', 'why=  '], ['why=repair'], ['why=', 'actor=']]) {
      const r = spawnSync(s.eln, ['loop', 'trigger', 'emit', 'rail.now', '--data', 'caller=replay', ...data], { env: s.env, encoding: 'utf8' });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('rail-emit-unlabeled: replay');
    }
    expect(s.rows().map(({ topic, caller, missing }) => [topic, caller, missing])).toEqual(
      ['why', 'actor', 'why,actor'].map(field => ['rail-emit-unlabeled', 'replay', field]));
  } finally { s.close(); }
}, 120_000);

for (const caller of ['release-graph-exec', 'hand-response-node', 'rail-catchup']) {
  test(`${caller} dispatches a labeled rail with its original target`, () => {
    const s = scene();
    try {
      const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { env: s.env, encoding: 'utf8', cwd: root });
      let result;
      if (caller === 'release-graph-exec') {
        const at = new Date().toISOString();
        const step = releaseSteps('0.4.20', { rehearsalAt: at, cutAt: at, publishAt: at },
          { notesFile: join(s.dir, 'notes.md'), prepDir: s.dir }, { cli: s.eln, railHqHost: host, pregateHosts: [host] })
          .find(x => x.id === 'rail')!;
        expect(step.cmd).not.toContain('rail-now.sh');
        result = run('sh', ['-c', step.cmd!]);
      } else if (caller === 'hand-response-node') {
        const action = 'rla-rail-now';
        const plan = planHandResponseAction(action, { graphId: 'release-loop', nodeId: action, runId: 'sim',
          input: { version: '0.4.20', previousVersion: '0.4.19' }, outputs: {}, nodeInput: { apply: true, approvedAction: action, hosts: [host] } }, s.env);
        expect(plan.command).toBe(s.eln);
        result = run(plan.command, plan.args);
      } else {
        writeFileSync(s.remote, 'a'.repeat(40));
        Object.assign(s.env, {
          RAIL_SSH_BIN: s.executable('ssh', `#!/bin/sh\ncat "${s.remote}"`),
          RAIL_PHASE_PY: s.executable('phase.py', 'print(\'{"rules":{"rail":true}}\')'),
          RAIL_FACTS_CLI: s.eln,
        });
        result = run('python3', ['scripts/ops/rail-catchup.py', '--host', host, '--ssh-wait', '0']);
        expect(result.stdout).toContain('"status": "READY"');
      }
      expect(result.status, result.stderr).toBe(0);
      const fields = { caller, actor: caller === 'rail-catchup' ? 'RES-INFRA' : 'REL', hosts: host,
        why: expect.stringMatching(new RegExp(`^${caller}: .+`)), ...(caller === 'rail-catchup' ? { expected_sha: sha } : {}) };
      expect(s.rows()).toEqual([expect.objectContaining({ topic: 'rail.now', ...fields })]);
      const reopened = openTriggerRegistry(s.dir, root);
      try {
        const fire = reopened.query('SELECT event_input FROM graph_trigger_fires WHERE graph_id = ?').get('rail') as { event_input: string };
        const input = JSON.parse(fire.event_input);
        expect(input).toMatchObject({ actor: fields.actor, why: fields.why, hosts: host });
        expect(JSON.parse(readFileSync(join(s.dir, 'input'), 'utf8'))).toMatchObject(input);
      } finally { reopened.close(); }
    } finally { s.close(); }
  }, 120_000);
}
