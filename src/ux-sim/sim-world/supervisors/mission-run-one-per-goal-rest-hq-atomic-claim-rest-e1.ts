// The CLI and HQ-relay mission claim are real; only the external worker is replaced.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { Command } from 'commander';
import { createMissionOutStore, registerMissionOutCommand } from '../../../agent-mission/mission-out.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const proof = { kind: 'sim', ref: 'supervisors/MISSION-RUN-ONE-PER-GOAL-REST-HQ-ATOMIC-CLAIM-REST-E1', status: 'exists' } as const;
function goal(id: string): string {
  return contractDocumentBlock({ contract: 'goal-contract@1', goal: id,
    sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: 'Deliver the requested result', security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'A different goal', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'Run a synthetic mission', proof }] });
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-RUN-ONE-PER-GOAL-REST-HQ-ATOMIC-CLAIM-REST-E1', title: 'HQ claims one active mission per goal and opens again when it ends',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'missions'); mkdirSync(root, { recursive: true });
    const store = createMissionOutStore(root); let starts = 0;
    const run = async (prompt: string) => {
      const program = new Command(); let printed = ''; const old = process.exitCode;
      registerMissionOutCommand(program, { stateRoot: () => root, write: text => { printed += text; }, error: () => {},
        resolveNexusUrl: () => null, startWorker: () => { starts++; return process.pid; } });
      try { await program.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'acp-hq-relay', '--prompt', prompt,
        '--workdir', root, '--out', join(root, `result-${starts}.md`), '--json']); }
      finally { process.exitCode = old; }
      return JSON.parse(printed);
    };
    try {
      const first = await run(goal('GOAL-A'));
      assert.equal(first.status, 'running', 'first goal starts');
      const second = await run(goal('GOAL-A'));
      assert.equal(second.refused, true, 'second run is refused');
      assert.equal(second.missionId, first.missionId, 'refusal names the first mission');
      assert.equal(starts, 1, 'refusal starts no worker');
      const other = await run(goal('GOAL-B'));
      assert.equal(other.status, 'running', 'a different goal starts while the first is active');
      assert.notEqual(other.missionId, first.missionId);
      const record = store.read(first.missionId)!;
      writeFileSync(record.outputPath, 'finished');
      assert.equal((await store.complete(first.missionId)).status, 'completed', 'first mission really finishes');
      const again = await run(goal('GOAL-A'));
      assert.equal(again.status, 'running', 'the first goal opens after completion');
      assert.notEqual(again.missionId, first.missionId);
      assert.equal(starts, 3, 'only the three allowed runs start workers');
      const concurrent = await Promise.all([run(goal('GOAL-C')), run(goal('GOAL-C'))]);
      const accepted = concurrent.filter(result => result.status === 'running');
      const rejected = concurrent.filter(result => result.refused === true);
      assert.equal(accepted.length, 1, 'one simultaneous request starts');
      assert.equal(rejected.length, 1, 'the other simultaneous request is refused');
      assert.equal(rejected[0].missionId, accepted[0].missionId, 'simultaneous refusal names the active mission');
      assert.equal(starts, 4, 'simultaneous requests start only one worker');
      // Separate launchers share only the instance root; the worker is the fake outside device.
      const modulePath = join(process.cwd(), 'src/agent-mission/mission-out.ts');
      const marker = join(root, 'worker-starts');
      const childCode = `
        import { Command } from 'commander';
        import { appendFileSync } from 'node:fs';
        import { registerMissionOutCommand } from ${JSON.stringify(modulePath)};
        const [root, prompt, marker] = process.argv.slice(1);
        const program = new Command(); let printed = '';
        registerMissionOutCommand(program, { stateRoot: () => root, write: text => { printed += text; }, error: () => {},
          resolveNexusUrl: () => null, startWorker: () => { appendFileSync(marker, 'started\\n'); return process.pid; } });
        await program.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'acp-hq-relay', '--prompt', prompt,
          '--workdir', root, '--out', root + '/child-' + process.pid + '.md', '--json']);
        process.stdout.write(printed); process.exitCode = 0;
      `;
      const child = () => Bun.spawn([process.execPath, '-e', childCode, root, goal('GOAL-D'), marker], { stdout: 'pipe', stderr: 'pipe' });
      const children = [child(), child()];
      const results = await Promise.all(children.map(async proc => {
        const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
        assert.equal(code, 0, `launcher exited successfully: ${stderr}`);
        return JSON.parse(stdout);
      }));
      const childAccepted = results.filter(result => result.status === 'running');
      const childRejected = results.filter(result => result.refused === true);
      assert.equal(childAccepted.length, 1, 'one process starts');
      assert.equal(childRejected.length, 1, 'the other process is refused');
      assert.equal(childRejected[0].missionId, childAccepted[0].missionId, 'cross-process refusal names the active mission');
      assert.equal(readFileSync(marker, 'utf8'), 'started\n', 'only one process starts a worker');

      // Slow the real record scan with completed records, then cut the real launcher while it holds the goal lock.
      const records = join(root, 'agent-missions');
      for (let i = 0; i < 4000; i++) {
        const id = `00000000-0000-0000-0000-${i.toString(16).padStart(12, '0')}`;
        writeFileSync(join(records, `${id}.json`), JSON.stringify({ missionId: id, prompt: 'earlier goal', status: 'completed' }));
      }
      const crashMarker = join(root, 'crash-worker');
      const hash = createHash('sha256').update('GOAL-E').digest('hex');
      const lockBase = join(records, 'goal-locks', hash);
      const cut = Bun.spawn([process.execPath, '-e', childCode, root, goal('GOAL-E'), crashMarker], { stdout: 'pipe', stderr: 'pipe' });
      let locked = false;
      try {
        for (let i = 0; i < 10000 && !locked; i++) {
          if (existsSync(`${lockBase}.lock`)) locked = true;
          if (existsSync(`${lockBase}.sqlite`)) {
            const probe = new Database(`${lockBase}.sqlite`);
            try { probe.exec('PRAGMA busy_timeout = 0'); probe.exec('BEGIN IMMEDIATE'); probe.exec('ROLLBACK'); }
            catch (error) { if (String(error).includes('locked')) locked = true; else throw error; }
            finally { probe.close(); }
          }
          if (!locked) await Bun.sleep(1);
        }
        assert.equal(locked, true, 'launcher reached its actual goal lock');
        cut.kill('SIGKILL');
        await cut.exited;
      } finally { if (cut.exitCode === null) { cut.kill('SIGKILL'); await cut.exited; } }
      assert.equal(existsSync(crashMarker), false, 'cut occurred before the worker started');
      const recovered = await run(goal('GOAL-E'));
      assert.equal(recovered.status, 'running', 'the goal opens after its lock holder is killed');
      assert.equal((store.read(recovered.missionId))?.status, 'running', 'recovered run is recorded');

      // Cut after the atomic mission record is published, before the fake worker returns.
      const recordMarker = join(root, 'crash-after-record');
      const holdCode = childCode.replace(
        "startWorker: () => { appendFileSync(marker, 'started\\n'); return process.pid; }",
        "startWorker: (_root, id) => { appendFileSync(marker, id); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000); return process.pid; }",
      );
      assert.notEqual(holdCode, childCode, 'worker cut fixture is installed');
      const cutAfterRecord = Bun.spawn([process.execPath, '-e', holdCode, root, goal('GOAL-F'), recordMarker], { stdout: 'pipe', stderr: 'pipe' });
      try {
        for (let i = 0; i < 20000 && !existsSync(recordMarker); i++) await Bun.sleep(1);
        assert.equal(existsSync(recordMarker), true, 'launcher published the record before interruption');
        cutAfterRecord.kill('SIGKILL');
        await cutAfterRecord.exited;
      } finally { if (cutAfterRecord.exitCode === null) { cutAfterRecord.kill('SIGKILL'); await cutAfterRecord.exited; } }
      const keptId = readFileSync(recordMarker, 'utf8');
      const kept = store.read(keptId);
      assert.equal(kept?.status, 'running', 'interrupted launcher leaves its record intact');
      const afterCut = await run(goal('GOAL-F'));
      assert.equal(afterCut.refused, true, 'an intact active record still refuses another run');
      assert.equal(afterCut.missionId, keptId, 'refusal names the surviving record');
      writeFileSync(kept!.outputPath, 'finished after interruption');
      assert.equal((await store.complete(keptId)).status, 'completed', 'surviving record can finish');
      assert.equal((await run(goal('GOAL-F'))).status, 'running', 'goal reopens when the surviving record finishes');
      ctx.recorder.event('hq-goal-claim', { refused: true, otherStarted: true, reopened: true });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'one active mission per goal', diff: String(error) }; }
  },
}];
