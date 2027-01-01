import { createPcsDoor } from '../../../rtcu/multi-os/pcs-door.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Synthetic Parallels answers only: the shipped door is exercised, no PC is created or changed. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRL-VIRTUAL-PCS-IN-THE-APP', title: 'See and safely wake or sleep virtual PCs',
  async run(ctx) {
    const states = new Map([['ours-asleep', 'stopped'], ['ours-ready', 'running'], ['ours-working', 'running'], ['yours', 'stopped']]);
    const calls: string[][] = [];
    let mode: 'normal' | 'missing' | 'wake-timeout' = 'normal';
    const run: PrlRun = (args) => {
      calls.push(args);
      if (mode === 'missing') return { status: null, stdout: '', stderr: 'ENOENT' };
      if (args[0] === 'list' && args.includes('-a')) return { status: 0, stdout: JSON.stringify([...states].map(([uuid, status]) => ({ uuid, name: uuid, status }))) };
      if (args[0] === 'list') return { status: 0, stdout: JSON.stringify([{ OS: 'win-11', Hardware: { memory: { size: '4096Mb' } } }]) };
      if (mode === 'wake-timeout' && args[0] === 'resume') return { status: null, stdout: '', timedOut: true };
      if (args[0] === 'resume') states.set(args[1]!, 'running');
      if (args[0] === 'suspend') states.set(args[1]!, 'suspended');
      return { status: 0, stdout: '' };
    };
    const door = createPcsDoor({ run, license: () => 'status="ACTIVE"\nedition="pro"', freeMb: () => 16_384,
      ours: id => id.startsWith('ours-'), signedIn: id => id === 'ours-working' ? true : id === 'ours-ready' ? false : null,
      lock: () => ({ unlock() {} }),
    });
    const first = door.read();
    const expectedNames = ['ours-asleep', 'ours-ready', 'ours-working', 'yours'];
    if (first.guests.map(pc => pc.name).join(',') !== expectedNames.join(',') || first.guests.some(pc => !pc.state || !pc.why) || first.fits !== 2)
      return simWorldFailure(`expected four named PCs with state, ownership, readiness reason, and capacity 4; observed ${JSON.stringify(first)}`, 'list contract mismatch');
    const yours = door.act('yours', 'wake');
    if (yours.ok || yours.reason !== 'This virtual PC belongs to you.')
      return simWorldFailure(`expected wake refusal for the person's PC; observed ${JSON.stringify(yours)}`, 'ownership guard mismatch');
    const working = door.act('ours-working', 'sleep');
    if (working.ok || working.reason !== 'This PC is at work and will not be put to sleep.')
      return simWorldFailure(`expected sleep refusal for a working PC; observed ${JSON.stringify(working)}`, 'work guard mismatch');
    if (!door.act('ours-asleep', 'wake').ok || !door.act('ours-ready', 'sleep').ok)
      return simWorldFailure(`expected owned wake and sleep to succeed; observed ${JSON.stringify({ calls, states: [...states] })}`, 'owned action mismatch');
    mode = 'missing';
    const missing = door.read();
    const missingSay = new Set(['Parallels is not available.', 'Parallels is not installed or its command is unavailable. Install Parallels Desktop and enable its command-line tools, then try again.']);
    if (!missingSay.has(missing.say)) return simWorldFailure(`expected Parallels unavailable message; observed ${missing.say}`, 'missing Parallels mismatch');
    mode = 'normal';
    states.set('ours-asleep', 'stopped');
    mode = 'wake-timeout';
    const late = door.act('ours-asleep', 'wake');
    if (late.ok || late.reason !== 'The PC did not answer the wake in time.') return simWorldFailure(`expected wake timeout refusal; observed ${JSON.stringify(late)}`, 'wake timeout mismatch');
    ctx.recorder.event('virtual-pcs.checked', { rows: first.guests.length, fits: first.fits, synthetic: true });
    return { ok: true };
  },
}];
