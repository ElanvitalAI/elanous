import { strict as assert } from 'node:assert';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario } from '../types.js';

const id = 'RE-SUCCESS-RATIO-IS-MEASURED-ON-HQ';
const hour = 3_600_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Fed KPI reads HQ seat evidence without a seat override and reports its actual cohort',
  async run({ universeRoot }) {
    const home = join(universeRoot, 'home');
    const state = join(universeRoot, 'state');
    const seats = join(home, 'elanous-hq', 'seat-state');
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'test', ELANOUS_SKIP_LOGIN_ENV: '1' };
    delete env.ELANOUS_SEAT_STATE;
    delete env.ELANOUS_CONFIG_DIR;
    const run = () => {
      const proc = spawnElanousSync(['fed', 'kpi'], { stateDir: state, env, encoding: 'utf8', timeout: 120_000 });
      if (typeof proc.stdout !== 'string' || typeof proc.stderr !== 'string') throw new Error('Expected UTF-8 process output');
      assert.equal(proc.status, 0, proc.stderr);
      const line = proc.stdout.split('\n').find(s => s.startsWith('re_success_ratio ·'));
      assert.ok(line, proc.stdout);
      return line;
    };
    assert.match(run(), /unmeasured .*seat-state pregate lanes missing/);
    const now = Date.now();
    const lane = (name: string) => join(seats, 'RES', 'evidence', `PREGATE-${name}`);
    mkdirSync(lane('RED'), { recursive: true });
    mkdirSync(lane('GREEN'), { recursive: true });
    const receipt = (name: string, pr: number, at: number) => {
      const dir = join(lane(name), `${pr}-aaaaaaaaaaaa-host`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ status: name }));
      utimesSync(dir, new Date(at), new Date(at));
      return dir;
    };
    receipt('RED', 101, now - 3 * hour);
    receipt('RED', 102, now - 2 * hour);
    const green = receipt('GREEN', 101, now - hour);
    const doctor = join(state, 'loop-agents', 'run-doctor');
    mkdirSync(doctor, { recursive: true });
    writeFileSync(join(doctor, 'state.json'), JSON.stringify({ marks: { 'doctor:open-red': JSON.stringify([[103, now - 72 * hour]]) } }));
    const line = run();
    assert.match(line, /0\.333 · 1\/3 settled RED PRs recovered/);
    assert.match(line, /open RED marks of any age plus RED receipts in last 24h; GREEN receipts in last 48h; settled >= 60min/);
    writeFileSync(join(green, 'SUMMARY.json'), '{damaged');
    assert.match(run(), /unmeasured .*damaged/);
    writeFileSync(join(green, 'SUMMARY.json'), JSON.stringify({ status: 'GREEN' }));
    writeFileSync(join(doctor, 'state.json'), '{damaged');
    assert.match(run(), /unmeasured .*run-doctor state unreadable or damaged/);
    return { ok: true };
  },
}];
