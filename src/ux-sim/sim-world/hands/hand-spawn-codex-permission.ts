import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openSeat } from '../../../els/seat-open.js';
import type { ElsRequest } from '../../../els/protocol.js';
import { waitForCodexHandFirstTurnReadback } from '../../../seat/codex-hand-launch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-SPAWN-CODEX-PERMISSION',
  title: 'Codex hand launch permissions, seat profile, and first-turn readback',
  async run(ctx) {
    const checks: { name: string; pass: boolean; observed: unknown }[] = [];
    const check = (name: string, pass: boolean, observed: unknown) => {
      checks.push({ name, pass, observed });
      ctx.recorder.event('check', { name, pass, observed });
    };
    const runCase = async (name: string, profilePresent: boolean) => {
      const root = join(ctx.universeRoot, name);
      const stateRoot = join(root, 'seat-state');
      const codexHome = join(root, 'codex-home');
      const bin = join(root, 'bin');
      for (const dir of [join(stateRoot, 'steward'), codexHome, bin, join(root, '.elanous'), join(root, 'seats', 'HAND-CX-1')]) mkdirSync(dir, { recursive: true });
      writeFileSync(join(stateRoot, 'seat-registry.json'), JSON.stringify({ version: 1, seats: [{ address: 'HAND-CX-1', host: 'local', wake: 'none', replyBody: 'agent', optIn: false, runtime: 'codex' }] }));
      writeFileSync(join(root, '.elanous', 'federation.yaml'), `version: 1\nroot: ${root}\nroles:\n  hand-codex: { runtime: codex, profile: seat }\nseats:\n  HAND-CX-1: { role: hand-codex }\nspaces:\n  HND: { coordinator: "", seats: [HAND-CX-1] }\n`);
      writeFileSync(join(codexHome, 'config.toml'), profilePresent ? '[profiles.seat]\nsandbox_mode = "danger-full-access"\n' : '[profiles.other]\n');
      const eln = join(bin, 'eln');
      const codex = join(bin, 'codex');
      writeFileSync(eln, `#!/bin/sh\nif [ "$1" = work ] && [ "$2" = next ]; then\n  echo '{"at":"2026-12-01T15:00:01.000Z","seat":"HAND-CX-1","outcome":"claimed","exitCode":0}' >> '${join(stateRoot, 'steward', 'work-next.jsonl')}'\n  echo 'WORK_NEXT_OK'\n  exit 0\nfi\nexit 1\n`);
      writeFileSync(codex, '#!/bin/sh\nexec eln work next\n');
      chmodSync(eln, 0o755); chmodSync(codex, 0o755);
      const requests: ElsRequest[] = [];
      let screen = '';
      const request: Parameters<typeof openSeat>[2] = async r => {
        requests.push(r);
        if (r.op === 'ls') return { exitCode: 0, message: '{"panes":[],"workspaces":[]}' };
        if (r.op === 'new') {
          const child = spawnSync(join(bin, r.command[0]!), r.command.slice(1), { cwd: r.cwd, encoding: 'utf8', env: { NODE_ENV: 'test', PATH: bin } as NodeJS.ProcessEnv });
          screen = `${child.stdout ?? ''}${child.stderr ?? ''}`;
          return { exitCode: 0, message: '{"pane":"p1"}' };
        }
        if (r.op === 'read') return { exitCode: 0, message: screen };
        if (r.op === 'status') return { exitCode: 0, message: '{"alive":true}' };
        if (r.op === 'close') return { exitCode: 0, message: 'closed' };
        return { exitCode: 1, message: 'unexpected request' };
      };
      let collected: { exitCode: number | null; stdout: string; stderr: string } | undefined;
      let clock = Date.parse('2026-12-01T15:00:00.000Z');
      const result = await openSeat('HAND-CX-1', stateRoot, request, {
        codexHome,
        readback: async ({ seat, pane }) => {
          collected = await waitForCodexHandFirstTurnReadback({ seat, pane, stateRoot, openedAtMs: clock, request, timeoutMs: 500, pollMs: 100, now: () => clock, sleep: async ms => { clock += ms; } });
          return collected;
        },
      });
      ctx.recorder.event('launch', { name, requests, result, collected });
      return { requests, result, collected };
    };
    ctx.recorder.step('valid-profile');
    const valid = await runCase('valid', true);
    const launches = valid.requests.filter(r => r.op === 'new');
    const argv = launches[0]?.op === 'new' ? launches[0].command : [];
    check('one codex hand launched', launches.length === 1, launches.length);
    check('sandbox permission argv', argv.some((v, i) => v === '-s' && argv[i + 1] === 'danger-full-access'), argv);
    check('seat profile argv', argv.some((v, i) => v === '-p' && argv[i + 1] === 'seat'), argv);
    check('first turn rc=0', valid.result.exitCode === 0 && valid.collected?.exitCode === 0 && JSON.parse(valid.result.message).readback?.rc === 0, { result: valid.result, collected: valid.collected });
    check('permission denied count=0', (valid.collected?.stdout.match(/permission\s+denied/gi) ?? []).length === 0 && !!valid.collected, valid.collected);
    check('raw first-turn output exposed in launch result', valid.result.message.includes('WORK_NEXT_OK'), valid.result.message);
    ctx.recorder.step('missing-profile');
    const missing = await runCase('missing', false);
    const missingLaunches = missing.requests.filter(r => r.op === 'new');
    check('missing profile refused', missing.result.exitCode !== 0, missing.result);
    check('missing profile creates no hand', missingLaunches.length === 0, missingLaunches.length);
    check('missing profile reason exposed', /profile.*not found/i.test(missing.result.message), missing.result.message);
    const failed = checks.filter(c => !c.pass);
    return failed.length > 0
      ? { ok: false, reason: failed.map(c => c.name).join('; '), diff: failed.map(c => `${c.name}: ${JSON.stringify(c.observed)}`).join('\n') }
      : { ok: true };
  },
}];
