import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadDrLadderPolicy, runDrLadderTick } from '../../../hq/dr-ladder.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DR-LADDER-CONTROL-SYNC',
  title: 'Fast handback closes the stale cloud incident before dream sends alerts',
  async run(ctx) {
    const home = ctx.universeRoot;
    const stateDir = join(home, '.elanous-hq/dr');
    mkdirSync(stateDir, { recursive: true });
    const file = join(stateDir, 'state.json');
    writeFileSync(file, JSON.stringify({ version: 1, incident: {
      id: 'INC-20261214-123701', holder: 'hq-cloud', generation: 13, firstSeenAt: 1797219421,
      consecutive: 489, goodStreak: 0, worst: 'degraded', alertedAt: 1797219721, leaseMovedTo: 'mshq',
    }, unsent: [{ kind: 'suspect', text: 'obsolete outage' }] }));
    const sent: string[] = [];
    const tick = await runDrLadderTick({
      stateDir, decisionsDir: join(stateDir, 'decisions'), eventLedger: join(home, 'events.jsonl'),
      controlHost: 'dream', synthetic: true, now: () => 1797379621, holdExists: () => false,
      observe: () => ({
        at: 1797379621, self: { tailnet: true },
        hq: { host: 'hq-cloud', health: false, ping: false },
        lease: { holder: 'mshq', generation: 16, renewAgeSec: 65 },
        holder: { host: 'mshq', health: true, ping: true },
        standby: { host: 'msb1', ping: true, viewAgeSec: 418, viewsHqReachable: null },
      }),
      send: async text => { sent.push(text); return { sent: true }; },
    }, loadDrLadderPolicy());
    const state = JSON.parse(readFileSync(file, 'utf8'));
    ctx.recorder.event('handback', { tick, state, sent });
    if (tick.status !== 'done' || tick.hq !== 'up' || tick.action !== 'handback' || state.incident !== null
      || state.unsent || tick.decisions.length || tick.cards.length || sent.length) {
      return { ok: false, reason: 'Handback did not close silently', diff: JSON.stringify({ tick, state, sent }) };
    }

    // Execute the installed cron command with fake Git, timeout and Bun devices.
    const repo = join(home, 'monad-agent');
    const bin = join(home, '.bun/bin');
    mkdirSync(repo, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const elnDir = join(home, '.local/share/elanous/bin');
    mkdirSync(elnDir, { recursive: true });
    writeFileSync(join(elnDir, 'eln'), '#!/bin/sh\ntest "$*" = "host path repo --absolute" && printf "%s\\n" "$HOME/monad-agent"', { mode: 0o755 });
    for (const [name, body] of Object.entries({
      git: 'test "$*" = "branch --show-current" && echo "$BRANCH"',
      timeout: 'shift; exec "$@"',
      bun: 'if test "$1" = -e; then echo "$HOME/config"; else test "$PWD" = "$HOME/monad-agent" && test "$NODE_ENV" = test && test -z "${DR_SIM_PARENT_ONLY+x}" && test "$2" = --config-dir && test "$3" = "$HOME/config" && echo "$1"; fi',
    })) writeFileSync(join(bin, name), '#!/bin/sh\n' + body, { mode: 0o755 });
    const cron = readFileSync(join(import.meta.dir, '../../../hq/dr-ladder.cron'), 'utf8').trim();
    const run = (branch: string) => {
      const env: NodeJS.ProcessEnv = { HOME: home, PATH: bin, BRANCH: branch, NODE_ENV: 'test' };
      return spawnSync('/bin/sh', ['-c', cron.replace(/^2-57\/5 \* \* \* \* /, '')], {
        cwd: home, env, encoding: 'utf8',
      });
    };
    const main = run('main');
    const other = run('drill');
    ctx.recorder.event('cron', { main: main.stdout, other: other.stdout });
    return main.status === 0 && main.stdout.trim() === 'src/hq/dr-ladder.ts' && other.status === 1 && other.stdout === ''
      ? { ok: true } : { ok: false, reason: 'Unexpected cron checkout', diff: JSON.stringify({ main, other }) };
  },
}];
