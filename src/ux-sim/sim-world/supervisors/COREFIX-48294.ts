import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { releaseSteps } from '../../../release-loop/release-graph-exec.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48294', title: 'Rail waits for completion, preserves requests and checks desired',
  async run(ctx) {
    const failures: string[] = [];
    const root = resolve(import.meta.dir, '../../../..');
    const dir = join(ctx.universeRoot, `corefix-${ctx.seed}-${ctx.engine}`);
    mkdirSync(dir, { recursive: true });
    const cli = join(dir, 'eln'), now = new Date().toISOString();
    for (const mode of ['missing', 'failed', 'success']) {
      const answer = mode === 'missing' ? { ticked: [], events: [] } : { ticked: ['rail'], events: [{ event: mode === 'failed' ? 'failed' : 'done' }] };
      writeFileSync(cli, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(answer)}'\n`, { mode: 0o755 });
      const step = releaseSteps('0.4.27', { rehearsalAt: now, cutAt: now, publishAt: now }, { notesFile: join(dir, 'notes'), prepDir: dir }, { cli, railHqHost: 'worker1', pregateHosts: ['worker1'] }).find(x => x.id === 'rail')!;
      const result = spawnSync('sh', ['-c', step.cmd!], { cwd: root, encoding: 'utf8', timeout: 15000 });
      const expected = mode === 'success' ? 0 : 1, observed = result.status === 0 ? 0 : 1;
      if (observed !== expected) failures.push(`release ${mode}: expected exit ${expected}, observed ${observed}`);
    }
    const state = join(dir, 'queue'); mkdirSync(state, { recursive: true });
    const db = openTriggerRegistry(state, root);
    try {
      let clock = Date.now();
      registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', root), { now: new Date(clock - 120000), packageRoot: root });
      setTriggerStage(db, 'rail', 'live', new Date(clock - 120000));
      const cooldown = join(state, 'ops-graphs', 'rail.done'); mkdirSync(join(state, 'ops-graphs'), { recursive: true }); writeFileSync(cooldown, 'done'); utimesSync(cooldown, new Date(clock), new Date(clock));
      const starts: Array<{ hosts?: string; expected_sha?: string }> = [];
      const deps = { now: () => new Date(clock), vars: { stateRoot: state, seatState: state }, railLoad5: () => 0, probes: { ...defaultConditionProbes(), now: () => new Date(clock) }, runLiveness: async () => ({ alive: true, startedAt: new Date(clock).toISOString(), why: 'fixture' }),
        runGraph: async (_decl: unknown, input: { window: string }, runId: string) => { const row = db.query("SELECT event_input FROM graph_trigger_fires WHERE graph_id = 'rail' AND window = ?").get(input.window) as { event_input: string }; starts.push(JSON.parse(row.event_input)); return { status: 'done' as const, runId }; }, postCard: async () => 'card', scheduleAction: async () => {} };
      for (const [host, sha] of [['worker1', 'a'.repeat(40)], ['worker2', 'b'.repeat(40)]]) { appendTriggerEvent(triggerEventLedgerPath(state), 'rail.now', { why: 'install', actor: 'REL', hosts: host!, expected_sha: sha! }, new Date(clock)); await tickTriggers(db, deps as never, { only: 'rail' }); clock += 1000; }
      clock += 61000; await tickTriggers(db, deps as never, { only: 'rail' }); clock += 61000; await tickTriggers(db, deps as never, { only: 'rail' });
      for (const [host, sha] of [['worker1', 'a'.repeat(40)], ['worker2', 'b'.repeat(40)]]) { const count = starts.filter(x => x.hosts === host && x.expected_sha === sha).length; if (count !== 1) failures.push(`queue ${host}: expected 1 completion, observed ${count}`); }
    } catch (e) { failures.push(`queue: expected both completions, observed ${String(e)}`); } finally { db.close(); }
    for (const changed of [true, false]) {
      const path = join(dir, changed ? 'changed' : 'unchanged'); mkdirSync(path, { recursive: true });
      const old = 'a'.repeat(40), fresh = 'b'.repeat(40), wanted = join(path, 'wanted'), desired = join(path, 'desired.py'), fact = join(path, 'eln'), ssh = join(path, 'ssh');
      writeFileSync(wanted, old); writeFileSync(desired, 'import os\nfrom pathlib import Path\nprint(Path(os.environ["WANTED_FILE"]).read_text())\n');
      writeFileSync(fact, '#!/bin/sh\nif [ "$1" = world ]; then echo \'["worker1"]\'; fi\n', { mode: 0o755 });
      writeFileSync(ssh, `#!/bin/sh\n${changed ? `printf ${fresh} > "$WANTED_FILE"\n` : ''}echo ${old}\n`, { mode: 0o755 });
      const env = { ...process.env, ELANOUS_SEAT_STATE: path, RAIL_DESIRED_PY: desired, ELANOUS_BIN: fact, RAIL_FACTS_CLI: fact, RAIL_SSH_BIN: ssh, WANTED_FILE: wanted, ELANOUS_STATE_DIR: path, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
      const r = spawnSync('python3', ['scripts/ops/rail-catchup.py', '--host', 'worker1', '--ssh-wait', '0'], { cwd: root, env, encoding: 'utf8', timeout: 30000 });
      let status = 'missing'; try { status = JSON.parse(readFileSync(join(path, 'RES-INFRA/rail-admission/worker1.json'), 'utf8')).status; } catch {}
      const expected = changed ? '1/BLOCKED' : '0/READY', observed = `${r.status}/${status}`;
      if (observed !== expected) failures.push(`catchup ${changed ? 'changed' : 'unchanged'}: expected ${expected}, observed ${observed}`);
    }
    ctx.recorder.event('rail.corefix', { failures });
    if (failures.length) return { ok: false, diff: ['C1', 'E1', 'U1'].flatMap(part => failures.map(f => `${part} ${f}`)).join('\u2028') };
    return { ok: true };
  },
}];
