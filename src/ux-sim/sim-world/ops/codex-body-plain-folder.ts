import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { codexBackend, runAgentMission } from '../../../agent-mission/driver.js';
import { runCodexExec } from '../../../agent-mission/codex-exec.js';
import { runCopilotGoal } from '../../../copilot/graph.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import type { CopilotEvent } from '../../../copilot/events.js';
import { createSimWorld, SIM_GOALS } from '../copilot/copilot-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CODEX-BODY-PLAIN-FOLDER',
  title: 'Codex structured body supports plain contract folders',
  async run(ctx) {
    const root = ctx.universeRoot;
    const calls: Array<{ command: string; args: string[]; cwd: string }> = [];
    let reassignments = 0;
    const run = async (name: string, outsideWrite: boolean, folder?: string) => {
      const workdir = folder ?? join(root, name);
      mkdirSync(workdir, { recursive: true });
      const external = join(root, `${name}-external.txt`);
      if (outsideWrite) {
        writeFileSync(external, 'before');
        symlinkSync(external, join(workdir, 'link.txt'));
      }
      if (spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: workdir, stdio: 'ignore' }).status === 0) throw new Error('fixture is inside a git checkout');
      const result = await runAgentMission({ mission: 'Write the document', workdir, agent: codexBackend,
        evidence: { kind: 'doc', dirRel: '.', glob: /result\.txt$/ }, memory: false, enhance: false,
        followUp: 'Confirm the document', resources: 'off', screensDir: join(workdir, 'screens') }, {
        startPty: (() => { reassignments++; throw new Error('unexpected PTY or reassignment'); }) as never,
        runCodexExec: (options) => runCodexExec({ ...options, spawn: (command, args, opts) => {
          calls.push({ command, args, cwd: opts.cwd });
          const child = new EventEmitter() as ChildProcessWithoutNullStreams;
          const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
          Object.assign(child, { stdin, stdout, stderr, kill: () => true });
          stdin.on('finish', () => {
            if (command !== 'codex' || opts.cwd !== workdir || !args.includes('--skip-git-repo-check')) {
              child.emit('close', 1); return;
            }
            writeFileSync(join(workdir, 'result.txt'), 'document');
            writeFileSync(join(workdir, 'report.md'), '# Sales\nTotal north 150, south 80, east 50\n');
            if (outsideWrite) writeFileSync(join(workdir, 'link.txt'), 'after');
            stdout.write('{"type":"thread.started","thread_id":"fixture-thread"}\n{"type":"item.completed","item":{"type":"agent_message","text":"document complete"}}\n{"type":"turn.completed"}\n');
            child.emit('close', 0);
          });
          stdin.resume();
          return child;
        } }),
      });
      return { result, workdir };
    };
    const plain = await run('plain', false);
    const boundary = await run('boundary', true);
    const goal = SIM_GOALS[0]!;
    const copilotRoot = join(root, 'copilot');
    mkdirSync(copilotRoot);
    const world = createSimWorld(copilotRoot, goal, loadCopilotPolicy(), { supply: { codex: 90, claude: 80, agy: 85 } });
    const events: CopilotEvent[] = [];
    const bodies: string[] = [];
    const copilot = await runCopilotGoal({ goal: goal.goal, workdir: world.dir, mode: 'mixed' }, {
      ...world.ports,
      runPart: async (req) => {
        bodies.push(`${req.body}:${req.via}`);
        if (req.body !== 'codex' || req.via !== 'structured') return { ended: 'error', via: req.via, text: 'unexpected body', turns: 0, asks: [], session: null };
        const mission = await run('copilot-body', false, req.workdir);
        return { ended: mission.result.ok ? 'ok' : 'error', via: req.via, text: mission.result.detail, turns: mission.result.rounds, asks: [], session: 'fixture-thread' };
      },
    }, { stateRoot: join(copilotRoot, 'state'), runId: 'codex-plain', onEvent: (event) => events.push(event) });
    ctx.recorder.event('codex.invocations', { calls, plain: plain.result, boundary: boundary.result, copilot: copilot.terminal, bodies, events, reassignments });
    const initial = ['exec', '--json', '--skip-git-repo-check', '--approve-for-me', '-'];
    const resume = ['exec', 'resume', '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="workspace-write"', '-c', 'approval_policy="never"', 'fixture-thread', '-'];
    const checks: Array<[string, boolean]> = [
      ['initial Codex invocation and contract cwd', calls[0]?.command === 'codex' && calls[0]?.cwd === plain.workdir && JSON.stringify(calls[0]?.args) === JSON.stringify(initial)],
      ['resumed Codex invocation and contract cwd', calls[1]?.command === 'codex' && calls[1]?.cwd === plain.workdir && JSON.stringify(calls[1]?.args) === JSON.stringify(resume)],
      ['structured session completes without reassignment', plain.result.ok === true && plain.result.rounds === 2 && plain.result.evidenceSatisfied === true && reassignments === 0 && calls.length === 6],
      ['copilot finishes on Codex without reassignment', copilot.terminal === 'done' && JSON.stringify(bodies) === JSON.stringify(['codex:structured']) && !events.some((event) => event.type === 'autopsy' && event.next === 'reassign')],
      ['external symlink write remains forbidden', boundary.result.ok === false && boundary.result.reason === 'outside-write' && JSON.stringify(boundary.result.paths) === JSON.stringify([join(boundary.workdir, 'link.txt')])],
    ];
    for (const [name, pass] of checks) {
      ctx.recorder.step(name);
      if (!pass) return { ok: false, reason: name, diff: `${name}: expected true, observed false` };
    }
    return { ok: true };
  },
}];
