import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { planHandResponseAction } from '../../../../scripts/release-loop/hand-response-node.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { host, scene, sha } from './GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { releaseSteps } from '../../../release-loop/release-graph-exec.js';

const root = resolve(import.meta.dir, '../../../..');
test('empty labels leave only named refusals across CLI exits', () => {
  const s = scene();
  try {
    for (const data of [['actor=REL', 'why=  '], ['why=repair'], ['why=', 'actor=']]) {
      const r = spawnSync(s.cliStub, ['loop', 'trigger', 'emit', 'rail.now', '--data', 'caller=replay', ...data], { env: s.env, encoding: 'utf8' });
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
          { notesFile: join(s.dir, 'notes.md'), prepDir: s.dir }, { cli: s.cliStub, railHqHost: host, pregateHosts: [host] })
          .find(x => x.id === 'rail')!;
        expect(step.cmd).not.toContain('rail-now.sh');
        result = run('sh', ['-c', step.cmd!]);
      } else if (caller === 'hand-response-node') {
        const action = 'rla-rail-now';
        const plan = planHandResponseAction(action, { graphId: 'release-loop', nodeId: action, runId: 'sim',
          input: { version: '0.4.20', previousVersion: '0.4.19' }, outputs: {}, nodeInput: { apply: true, approvedAction: action, hosts: [host] } }, s.env);
        expect(plan.command).toBe(s.cliStub);
        result = run(plan.command, plan.args);
      } else {
        writeFileSync(s.remote, 'a'.repeat(40));
        result = s.catchup(`cat "${s.remote}"`);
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

test('stalled install retains the observed worker SHA', () => {
  const s = scene();
  try {
    const stale = 'a'.repeat(sha.length);
    const result = s.catchup(`echo ${stale}`);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout.trim().split('\n').at(-1)!)).toMatchObject({
      status: 'BLOCKED', reason: 'installed SHA mismatch after rail request', installedSha: stale, desiredSha: sha,
    });
  } finally { s.close(); }
}, 120_000);

test('registered rail proof passes both engines', async () => {
  const only = 'GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'rail-proof-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, engine: 'both', seed: 1, runDir,
      expectFile: join(packRoot, 'expect', 'supervisors', 'goal-rail-nolabel-install-stall-proof.json'), expectBaseFile: null,
    });
    expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);
