import { expect, test } from 'bun:test';
import { agentRightsFor, runProfileCommand, type ProfilePorts } from '../../kit/agent-rights/profile.js';

// Characterization of PRODUCT GAP: this is not the promised refusal. Replace
// this assertion with a refusal check when the common authoring gate is enforced.
test('DSP currently accepts a direct conductor ledger write outside the authoring gate', async () => {
  const rights = agentRightsFor('dsp');
  expect(rights).not.toBeNull();
  const writes: string[] = [];
  const ports: ProfilePorts = {
    hosts: () => [],
    exec: () => ({ rc: 0, out: '' }),
    backup: () => null,
    writeFile: path => { writes.push(path); },
    realPath: path => path.replace('{state}', '/sim/state').replace('{seat-state}', '/sim/seat'),
    ledger: () => {},
    now: () => new Date('2026-12-12T00:00:00Z'),
  };
  const result = await runProfileCommand(rights!, {
    cmd: 'write', path: '{state}/conductor/ledger.json', content: '{}',
  }, ports, { agent: 'DSP', by: 'DSP' });
  expect(result?.status).toBe('done');
  expect(writes).toEqual(['/sim/state/conductor/ledger.json']);
});
