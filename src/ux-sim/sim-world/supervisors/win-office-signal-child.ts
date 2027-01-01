import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import type { OfficeMemberDeps } from '../../../land-graph/office-member.js';
import { officeFixture } from './win-virtual-office-clones.js';

const root = process.argv[2];
const signal = process.argv[3];
if (!root || (signal !== 'SIGINT' && signal !== 'SIGTERM')) throw Error('Missing fixture root or signal');
const fixture = officeFixture(root, 'happy');
fixture.d.freeGb = () => Number.MAX_SAFE_INTEGER;
const deps: OfficeMemberDeps = fixture.d;
const invoke = async (args: string[]) => {
  const cli = new Command().exitOverride();
  registerWinOfficeCommands(cli, async () => deps);
  await cli.parseAsync(['win', 'office', ...args, '--carrier', 'sim-carrier'], { from: 'user' });
};
await invoke(['up', '--n', '4']);
const before = JSON.parse(readFileSync(fixture.journal, 'utf8')) as { members: { name: string }[] };
deps.handBackPart = () => new Promise<void>(resolve => {
  process.once(signal, () => resolve());
  console.log('OFFICE_SIGNAL_READY');
});
let aborted = false;
try { await invoke(['replace', before.members[0]!.name]); }
catch (error) { aborted = String(error).includes('aborted'); }
const after = JSON.parse(readFileSync(fixture.journal, 'utf8')) as { members: { name: string; phase: string }[] };
const intact = before.members.every(member => fixture.vms.get(member.name) === 'running' && after.members.some(row => row.name === member.name && row.phase === 'prepared'));
console.log(`OFFICE_SIGNAL_RESULT ${JSON.stringify({ aborted, intact })}`);
if (!aborted || !intact) process.exitCode = 1;
