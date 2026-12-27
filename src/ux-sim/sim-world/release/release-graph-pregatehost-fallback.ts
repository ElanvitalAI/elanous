import { Command } from 'commander';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultExecDeps, registerReleaseGraphCommands } from '../../../cli/release-graph-cli.js';
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { createRun, saveRun } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-GRAPH-PREGATEHOST-FALLBACK',
  title: 'A stale pregate host preference falls back and posts one card',
  async run({ universeRoot: root, recorder }) {
    const version = '0.4.7';
    const admitted = 'sim-registered-gate';
    const preferred = `${admitted}-retired`;
    const clock = { rehearsalAt: '2026-11-25T13:00:00Z', cutAt: '2026-11-25T19:00:00Z', publishAt: '2026-11-25T21:00:00Z' };
    const now = new Date(clock.cutAt);
    const starts: Array<{ step: string; host: string; cmd: string }> = [];
    const mail: Array<{ to: string; kind: string; body: string }> = [];
    const previousRoot = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    const previousExit = process.exitCode;
    const originalWrite = process.stdout.write;

    setElanousConfigDir(root);
    try {
      writeFileSync(join(root, 'config.json'), JSON.stringify({ release: { graph: { mode: 'live', version, pregateHost: preferred } } }));
      recorder.event('pregate.configured', { preferred, admitted });
      const state = createRun(root, { version, quick: true, clock }, now, { pregateHost: preferred, pregateHosts: [admitted] });
      // Replay a stored prediction with synthetic receipts for the other steps.
      for (const [id, step] of Object.entries(state.steps)) {
        step.status = id === 'pregate' ? 'would-run' : 'done';
      }
      state.done = true;
      saveRun(root, state);

      const run = async () => {
        let output = '';
        process.stdout.write = ((chunk: string) => { output += chunk; return true; }) as typeof originalWrite;
        const program = new Command().exitOverride();
        registerReleaseGraphCommands(program.command('release'), {
          stateRoot: root,
          exec: () => ({
            now: () => now,
            planOptions: { ...defaultExecDeps(root).planOptions, pregateHosts: [admitted] },
            detect: async () => null,
            start: (step, cmd, _log, rc) => {
              const started = { step: step.id, host: step.host, cmd };
              starts.push(started);
              recorder.event('pregate.started', started);
              writeFileSync(rc, '0');
              return 1;
            },
            post: (to, kind, body) => {
              mail.push({ to, kind, body });
              recorder.event('pregate.card', { to, kind, body });
              return `msg#${mail.length}`;
            },
          }),
        });
        await program.parseAsync(['node', 'elanous', 'release', 'graph', 'run', version, '--json']);
        return JSON.parse(output) as { ok: boolean; mode?: string; done?: boolean; error?: string; events?: Array<{ kind: string; requested?: string; host?: string }> };
      };

      const first = await run();
      if (!first.ok || first.mode !== 'live') return { ok: false, diff: `Live run failed: ${first.error ?? first.mode}` };
      if (mail.length !== 1) return { ok: false, diff: 'Expected the fallback card on the first live tick' };
      const fallback = first.events?.find(event => event.kind === 'pregate-host-fallback');
      if (!fallback || fallback.requested !== preferred || fallback.host !== admitted) return { ok: false, diff: 'Missing fallback ledger event' };
      const second = await run();
      if (!second.ok || !second.done) return { ok: false, diff: `Pregate did not complete: ${second.error ?? second.done}` };
      const start = starts[0];
      if (starts.length !== 1 || start?.step !== 'pregate' || start.host !== admitted
        || !start.cmd.includes('pregate.py --light --focused test/rules-contract.test.ts') || start.cmd.includes(' --host ')) {
        return { ok: false, diff: `Expected one pregate start on ${admitted}, got ${JSON.stringify(starts)}` };
      }
      const card = mail[0];
      if (mail.length !== 1 || card?.to !== 'OP' || card.kind !== 'request'
        || !card.body.includes(preferred) || !card.body.includes(`Using ${admitted}`)) {
        return { ok: false, diff: `Expected one OP card naming the fallback, got ${JSON.stringify(mail)}` };
      }
      return { ok: true };
    } finally {
      process.stdout.write = originalWrite;
      process.exitCode = previousExit;
      if (previousRoot) setElanousConfigDir(previousRoot, previousSource);
      else resetElanousConfigDir();
    }
  },
}];
