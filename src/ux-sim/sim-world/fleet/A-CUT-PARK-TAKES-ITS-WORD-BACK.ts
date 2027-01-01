// A-CUT-PARK-TAKES-ITS-WORD-BACK (1 January): `eln fleet park msb1` was cut on 31 December after it had told the server to stop, and
// its word stayed on the server for 20 hours; every check there was stopped (512). Here a cut command's file lies in the
// conductor's folder: its word is taken back from the server once; a command that still runs is left alone; a server that does
// not answer is asked again later, not every round.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tellServerScript } from '../../../kit/fleet-conductor/mission-copy-script.js';
import { takeBackDeadParks } from '../../../kit/fleet-conductor/park-word.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-CUT-PARK-TAKES-ITS-WORD-BACK',
  title: 'A park command that was cut gets its word taken back from the server; one that still runs is left alone',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet-conductor'), parking = join(dir, 'parking');
    mkdirSync(parking, { recursive: true });
    const DEAD = 7348, RUNS = 4242;
    writeFileSync(join(parking, 'made-up-cut.pid'), String(DEAD));        // the command was cut
    writeFileSync(join(parking, 'made-up-running.pid'), String(RUNS));    // another one still runs
    writeFileSync(join(parking, 'made-up-silent.pid'), String(DEAD));     // cut, and its server does not answer at first
    const asked: string[] = [], events: Array<Record<string, unknown>> = [];
    let clock = Date.parse('2027-01-01T00:00:00Z'), silentAnswers = false;
    const ports = { alive: (pid: number) => pid === RUNS, now: () => clock, emit: (e: Record<string, unknown>) => { events.push(e); },
      tellServer: async (host: string, notice: null) => { assert.equal(notice, null); asked.push(host); return host !== 'made-up-silent' || silentAnswers; } };

    // Round 1
    assert.deepEqual(await takeBackDeadParks(dir, ports), ['made-up-cut'], 'C1: the cut command\'s word was not taken back');
    assert.deepEqual([...asked].sort(), ['made-up-cut', 'made-up-silent'], 'C1: the running command\'s server was asked, or a cut one was not');
    assert.equal(existsSync(join(parking, 'made-up-cut.pid')), false, 'C1: the cut command\'s file is still there');
    assert.equal(existsSync(join(parking, 'made-up-running.pid')), true, 'C2: the file of a command that still runs was removed');
    assert.equal(existsSync(join(parking, 'made-up-silent.pid')), true, 'E1: a word that was not taken back counts as taken back');
    assert.deepEqual(events.map(e => [e.step, e.host]), [['word-taken-back', 'made-up-cut'], ['word-not-taken-back', 'made-up-silent']].sort((a, b) => events.findIndex(e => e.host === a[1]) - events.findIndex(e => e.host === b[1])));
    // Rounds 2 to 4, a minute apart: nothing is asked again (the silent server is not asked every round)
    for (let i = 0; i < 3; i++) { clock += 60_000; assert.deepEqual(await takeBackDeadParks(dir, ports), []); }
    assert.equal(asked.filter(h => h === 'made-up-silent').length, 1, 'E1: a server that did not answer was asked again within minutes');
    // Later the server answers: its word is taken back then
    clock += 10 * 60_000; silentAnswers = true;
    assert.deepEqual(await takeBackDeadParks(dir, ports), ['made-up-silent'], 'E1: the silent server was never asked again');
    assert.equal(existsSync(join(parking, 'made-up-silent.pid')), false);
    assert.equal(existsSync(join(parking, 'made-up-running.pid')), true);
    // E2: what is run on the server removes only HQ's own word, never a cloud's notice
    const script = tellServerScript('/made-up/notice.json', null);
    assert.ok(script.includes('"provider":"park"') && script.includes('rm -f'), `E2: the server-side line does not look for HQ's own word · ${script}`);
    // E3: no folder, or no way to tell a server: nothing happens and nothing is thrown
    assert.deepEqual(await takeBackDeadParks(join(ctx.universeRoot, 'none'), ports), []);
    assert.deepEqual(await takeBackDeadParks(dir, { ...ports, tellServer: undefined }), []);

    ctx.recorder.event('park.word-taken-back', { asked, events: events.map(e => `${e.step}:${e.host}`) });
    return { ok: true };
  },
}];
