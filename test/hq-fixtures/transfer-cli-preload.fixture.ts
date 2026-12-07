// Loaded only by the isolated CLI regression subprocess; no production runners are used.
import { mock } from 'bun:test';
import { writeFileSync } from 'node:fs';
import * as actual from '../../src/hq/transfer.js';
import { drill } from './transfer-fixture.js';

const f = drill([['gcp1', 'gcp1'], ['mshq', 'mshq']]);
const local: string[] = [], ssh: string[] = [], stopped = new Set<string>(), started = new Set<string>();
const simulate: typeof f.deps.run = (host, command, input) => {
  const label = command.match(/com\.elanous\.[\w-]+/)?.[0];
  if (label && command.includes('systemctl --user stop')) { stopped.add(label); return { status: 0, stdout: '', stderr: '' }; }
  if (label && command.includes('systemctl --user start')) { started.add(label); return { status: 0, stdout: '', stderr: '' }; }
  if (label && command.includes('systemctl --user is-active')) return { status: (host === 'gcp1' ? !stopped.has(label) : started.has(label)) ? 0 : 1, stdout: '', stderr: '' };
  if (command.includes('systemctl --user') || command.includes('test -f "$HOME/.config/systemd/user/')) return { status: 0, stdout: '', stderr: '' };
  return f.deps.run(host, command, input);
};
const run = actual.transferHostRunner('gcp1', (host, command, input) => { local.push(command); return simulate(host, command, input); }, (host, command, input) => {
  ssh.push(host);
  if (host === 'gcp1') return { status: 255, stdout: '', stderr: 'Permission denied (publickey)' };
  if (host !== 'mshq') throw new Error(`unexpected SSH host ${host}`);
  return simulate(host, command, input);
});
const originalTransferHq = actual.transferHq;
mock.module('../../src/hq/transfer.js', () => ({ ...actual, transferHq: (direction: 'promote' | 'handback', apply: boolean) => originalTransferHq(direction, apply, { ...f.deps, run, services: actual.sshServiceController(run) }) }));
process.on('exit', () => {
  writeFileSync(process.env.HQ_CLI_TRACE!, JSON.stringify({ local, ssh, stopped: [...stopped], promotions: f.promotions }));
  f.cleanup();
});
