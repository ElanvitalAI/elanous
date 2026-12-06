// MASS-KILL-TRAP scenes — the 12-06 15:15 outage command and its siblings are refused; narrow and exact-PID kills run.
import { describe, expect, test } from 'bun:test';
import { massKillTrap } from './mass-kill-trap.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { relaxHold } from './relax-hold.js';

describe('MASS-KILL-TRAP — refused', () => {
  test('SCENE incident: `pkill -f "rest.sh" -n 2>/dev/null` (BSD reads -n as a second pattern)', () => {
    const trap = massKillTrap('pkill -f "rest.sh" -n 2>/dev/null; sleep 1; pgrep -fl rest.sh; tail -3 /tmp/op-lby/run.log');
    expect(trap?.program).toBe('pkill');
    expect(trap?.reason).toContain('-n');
    expect(trap?.reason).toContain('ANOTHER pattern');
  });
  test('trailing signal option after the pattern', () => {
    expect(massKillTrap('pkill my-job -9')).not.toBeNull();
  });
  test('-f pattern that names a seat (its holder carries the seat argv)', () => {
    expect(massKillTrap('pkill -f "ELANOUS_TRACK=OP"')).not.toBeNull();
    expect(massKillTrap("pkill -f 'seats/OP'")).not.toBeNull();
    expect(massKillTrap('pkill -f holder-main')).not.toBeNull();
    expect(massKillTrap('pkill -f "side serve"')).not.toBeNull();
    expect(massKillTrap('pkill -f "loop view"')).not.toBeNull();
    expect(massKillTrap('pkill -f elanous')).not.toBeNull();
  });
  test('name patterns and killall of the pane runtime', () => {
    expect(massKillTrap('pkill bun')).not.toBeNull();
    expect(massKillTrap('killall zsh')).not.toBeNull();
    expect(massKillTrap('sudo killall -9 bun')).not.toBeNull();
  });
  test('too-broad patterns', () => {
    expect(massKillTrap('pkill -f .')).not.toBeNull();
    expect(massKillTrap('pkill -f "^b"')).not.toBeNull();
  });
  test('wrapped forms: sh -c body · timeout · env · pgrep | xargs kill', () => {
    expect(massKillTrap("bash -lc 'pkill -f rest.sh -n'")).not.toBeNull();
    expect(massKillTrap('timeout 5 pkill -f holder-main')).not.toBeNull();
    expect(massKillTrap('pgrep -f eln | xargs kill')).not.toBeNull();
  });
  test('any seat, not only OP: a pattern naming another seat\'s path or title also names its holder', () => {
    expect(massKillTrap("pkill -f 'seats/MK'")).not.toBeNull();
    expect(massKillTrap('pkill -f "ELANOUS_TRACK=UX"')).not.toBeNull();
    expect(massKillTrap('pkill -f HAND-07')).not.toBeNull();
  });
  test('wrapper options with values are skipped: sudo -u · timeout -k · nice -n · env -u', () => {
    expect(massKillTrap('sudo -u joosung pkill -f holder-main')).not.toBeNull();
    expect(massKillTrap('timeout -k 1 5 pkill -f holder-main')).not.toBeNull();
    expect(massKillTrap('nice -n 5 pkill -f holder-main')).not.toBeNull();
    expect(massKillTrap('env -u FOO pkill -f holder-main')).not.toBeNull();
  });
  test('a live holder under ANY work path is protected: its real meta (cwd · title · command) is a probe', () => {
    const root = mkdtempSync(join(tmpdir(), 'mkt-state-'));
    const prev = process.env.ELANOUS_STATE_ROOT;
    try {
      mkdirSync(join(root, 'els', 'holders'), { recursive: true });
      writeFileSync(join(root, 'els', 'holders', 'pabc.json'), JSON.stringify({ paneId: 'pabc', cwd: '/Volumes/work/custom-desk-77', title: 'ODD-SEAT', command: ['codex', '-p', 'seat'] }));
      process.env.ELANOUS_STATE_ROOT = root;
      expect(massKillTrap('pkill -f custom-desk-77')).not.toBeNull();
      expect(massKillTrap('pkill -f ODD-SEAT')).not.toBeNull();
      expect(massKillTrap('pkill -f zz-not-a-pane-anywhere')).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.ELANOUS_STATE_ROOT; else process.env.ELANOUS_STATE_ROOT = prev;
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('env -S runs its string as a command: judged too', () => {
    expect(massKillTrap("env -S 'pkill -f holder-main'")).not.toBeNull();
    expect(massKillTrap("env --split-string='pkill -f holder-main'")).not.toBeNull();
  });
  test('relaxHold (RunShell) holds it as destructive', () => {
    expect(relaxHold(['pkill', '-f', 'rest.sh', '-n'])?.class).toBe('destructive');
    expect(relaxHold(['bash', '-c', 'pkill -f "loop view"'])?.class).toBe('destructive');
    expect(relaxHold(['bash', '-c', 'pgrep -f holder-main | xargs kill'])?.class).toBe('destructive');
    expect(relaxHold(['sudo', '-u', 'joosung', 'pkill', '-f', 'holder-main'])?.class).toBe('destructive');
  });
});

describe('MASS-KILL-TRAP — runs', () => {
  test('narrow patterns, options first, exact-PID kill, plain pgrep reads', () => {
    expect(massKillTrap('pkill -n -f rest.sh')).toBeNull();
    expect(massKillTrap('pkill -9 -f /tmp/op-lby/rest.sh')).toBeNull();
    expect(massKillTrap('pkill -f "rail-asap-on-merge.sh"')).toBeNull();
    expect(massKillTrap('kill 12345')).toBeNull();
    expect(massKillTrap('pgrep -fl rest.sh')).toBeNull();
    expect(massKillTrap('pgrep -fl holder-main')).toBeNull(); // reading is not killing
    expect(massKillTrap('echo pkill is banned')).toBeNull();
    expect(relaxHold(['pkill', '-f', 'rail-asap-on-merge.sh'])).toBeNull();
  });
});
