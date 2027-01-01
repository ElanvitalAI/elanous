import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PlaybookRunner, type PlaybookDriver, type PlaybookRunnerOptions } from '../../../kit/test-playbooks/index.js';
import type { TestMachine } from '../../../kit/test-machines/index.js';
import type { CleanIo } from '../../../kit/test-playbooks/clean-start.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-CLONE-STARTS-CLEAN', title: 'Each Windows playbook run restores its reserved snapshot',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'playbook');
    mkdirSync(join(root, 'graphs/test-playbooks'), { recursive: true });
    writeFileSync(join(root, 'graphs/test-playbooks/sim.yaml'), `schema: recipe@1\nkind: test\nid: sim\ntitle: { en: Sim, ko: 심 }\nwhy: Test\narea: chat\nmachines: [windows]\nsteps:\n  - { id: open, do: app.open, expect: { contains: ready } }\n`);
    const machine: TestMachine = { id: 'clone', kind: 'windows', processor: 'arm64', carrier: 'here', entry: { prlctl: 'clone-vm' }, purposes: ['chat'], snapshot: 'base', owner: 'GUARDIAN' };
    let available = true, started = 0, mark = false, file = false, setting = 'original', state = 'stopped';
    const switches: string[] = [], observations: string[] = [];
    const io: CleanIo = {
      sh(command) { return { status: 0, stdout: command.includes('mkdir') ? 'got' : '' }; },
      run(args) {
        const [verb, vm] = args;
        if (verb === 'list') return { status: 0, stdout: 'ID: {12345678-1234-1234-1234-123456789abc}\n' };
        if (verb === 'snapshot-list') return { status: 0, stdout: JSON.stringify({ 'abc-def': { name: 'base' } }) };
        if (verb === 'snapshot-switch') { switches.push(vm!); mark = false; file = false; setting = 'original'; state = 'stopped'; return { status: 0, stdout: '' }; }
        if (verb === 'status') return { status: 0, stdout: `VM state ${state}` };
        if (verb === 'start' || verb === 'resume') { state = 'running'; return { status: 0, stdout: '' }; }
        if (verb === 'suspend') { state = 'suspended'; return { status: 0, stdout: '' }; }
        if (verb === 'exec') {
          const command = args.at(-1) ?? '';
          if (command.includes('Test-Path')) return { status: 0, stdout: mark ? 'present' : 'absent' };
          if (command.includes('Set-Content')) mark = true;
          return { status: 0, stdout: '' };
        }
        return { status: 1, stdout: '' };
      },
    };
    const driver: PlaybookDriver = { name: 'fake', actions: ['app.open'], async open() { observations.push(`${file}:${setting}`); file = true; setting = 'changed'; }, async look() { return { text: 'ready' }; } };
    const acquire: NonNullable<PlaybookRunnerOptions['acquireMachine']> = () => available ? { row: machine, reason: 'reserved', lease: {} } : null;
    const runner = new PlaybookRunner({ root, stateRoot: join(root, 'state'), commit: 'abcdef1', runLimitMs: 10000, drivers: { app: driver }, cleanIo: io, acquireMachine: acquire, releaseMachine: () => {}, startApp: () => { started++; return {}; } });
    for (let n = 0; n < 2; n++) {
      const row = await runner.run('sim');
      const record = JSON.parse(readFileSync(join(runner.runsRoot, row.id, 'run.json'), 'utf8'));
      assert.equal(row.state, 'ok', `run ${n}: expected ok, observed ${row.state}`);
      assert.equal(record.clean, 'yes', `run ${n}: expected clean yes, observed ${record.clean}`);
      assert.equal(record.snapshot, 'base', `run ${n}: expected snapshot base, observed ${record.snapshot}`);
      assert.equal(typeof record.clean_seconds, 'number', `run ${n}: expected duration seconds, observed ${record.clean_seconds}`);
      assert(record.clean_seconds >= 0 && Number.isFinite(record.clean_seconds));
    }
    assert.deepEqual(observations, ['false:original', 'false:original'], `expected both runs clean, observed ${observations}`);
    assert.deepEqual(switches, ['clone-vm', 'clone-vm', 'clone-vm', 'clone-vm'], `expected reserved VM only before and after each run, observed ${switches}`);
    assert.equal(state, 'stopped', `expected stopped clone, observed ${state}`);
    available = false;
    await assert.rejects(runner.run('sim'), /no free test machine/);
    assert.equal(switches.length, 4, `expected no switch without reservation, observed ${switches.length}`);
    available = true; machine.snapshot = 'renamed';
    const missing = await runner.run('sim');
    assert.equal(missing.state, 'not-measured', `expected missing snapshot not-measured, observed ${missing.state}`);
    assert.equal(started, 2, `expected no app start for missing snapshot, observed ${started}`);
    machine.snapshot = '';
    const noSnapshot = await runner.run('sim');
    assert.equal(noSnapshot.clean, 'no', `expected clean no without snapshot, observed ${noSnapshot.clean}`);
    ctx.recorder.event('desktop.clone-restored', { observations, switches, state });
    return { ok: true };
  },
}];
