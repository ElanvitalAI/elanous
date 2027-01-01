import { strict as assert } from 'node:assert';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { pregateLaneDir, writePregateReceipt, type PregateLane } from '../../../kit/receipt/index.js';
import { agentHome } from '../../../loop-agent/memory.js';
import type { SimWorldScenario } from '../types.js';

const goal = 'GOAL-IMMUNE-RE-SUCCESS-RATIO-PROOF';
const now = Date.parse('2026-12-22T12:00:00Z');
const min = 60_000; // not-policy: unit conversion
const hour = 3_600_000; // not-policy: unit conversion

function receipt(root: string, lane: PregateLane, pr: number, head12: string, host: string, atMs: number) {
  const dir = join(pregateLaneDir(lane, root), `${pr}-${head12}-${host}`);
  const head = head12.padEnd(40, '0');
  const status = lane === 'PREGATE-GREEN' ? 'GREEN' : 'RED';
  writePregateReceipt(dir, { pr, head, host, status, steps: [] }, { pr, head, host, status, stages: ['focused'] });
  utimesSync(dir, new Date(atMs), new Date(atMs));
}

function writeDoctorState(root: string, content: string) {
  const home = agentHome(root, 'run-doctor');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'state.json'), content);
}

async function runCli(root: string, json: boolean): Promise<string> {
  const prevConfig = getElanousConfigDirOverride();
  const prevSeat = process.env.ELANOUS_SEAT_STATE;
  const origLog = console.log;
  const lines: string[] = [];
  setElanousConfigDir(root);
  process.env.ELANOUS_SEAT_STATE = root;
  console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  try {
    const code = await runFedKpiCli({ json, window: '2h' }, {
      now: () => new Date(now),
      observeIdle: async () => null,
      readHands: async () => null,
    });
    assert.equal(code, 0);
    return lines.at(-1) ?? '';
  } finally {
    console.log = origLog;
    if (prevConfig) setElanousConfigDir(prevConfig);
    else resetElanousConfigDir();
    if (prevSeat === undefined) delete process.env.ELANOUS_SEAT_STATE;
    else process.env.ELANOUS_SEAT_STATE = prevSeat;
  }
}

// No process lifecycle changes. setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are N/A.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: goal,
  title: 'Settled RED PRs recovering to GREEN reach eln fed kpi JSON and row output',
  async run({ universeRoot: root }) {
    receipt(root, 'PREGATE-RED', 101, 'aaaaaaaaaaaa', 'synth-host-a', now - 3 * hour);
    receipt(root, 'PREGATE-RED', 101, 'bbbbbbbbbbbb', 'synth-host-b', now - 2 * hour);
    receipt(root, 'PREGATE-RED', 102, 'cccccccccccc', 'synth-host-a', now - 2 * hour);
    receipt(root, 'PREGATE-RED', 103, 'dddddddddddd', 'synth-host-b', now - 2 * hour);
    receipt(root, 'PREGATE-GREEN', 101, 'bbbbbbbbbbbb', 'synth-host-b', now - hour);
    receipt(root, 'PREGATE-GREEN', 102, 'cccccccccccc', 'synth-host-a', now - 30 * min);
    const payload = JSON.parse(await runCli(root, true)) as { re_success_ratio: number | null };
    assert.equal(payload.re_success_ratio, 2 / 3);
    const text = await runCli(root, false);
    assert.ok(text.split('\n').includes('re_success_ratio · 0.667 · 2/3 settled RED PRs recovered (open RED marks of any age plus RED receipts in last 24h; GREEN receipts in last 48h; settled >= 60min) (target >= 0.5 · met)'));
    return { ok: true };
  },
}, {
  id: `${goal}-STALE`,
  title: 'Premature or future GREENs do not count while carried-over open REDs stay in the breached cohort',
  async run({ universeRoot: root }) {
    receipt(root, 'PREGATE-RED', 201, '111111111111', 'synth-host-a', now - 2 * hour);
    receipt(root, 'PREGATE-GREEN', 201, '111111111111', 'synth-host-a', now - 3 * hour);
    receipt(root, 'PREGATE-GREEN', 201, '222222222222', 'synth-host-b', now + 5 * min);
    receipt(root, 'PREGATE-RED', 202, '333333333333', 'synth-host-a', now - 10 * min);
    receipt(root, 'PREGATE-GREEN', 204, '444444444444', 'synth-host-b', now - hour);
    writeDoctorState(root, JSON.stringify({
      marks: { 'doctor:open-red': JSON.stringify([[203, now - 30 * hour], [204, now - 30 * hour]]) },
    }));
    const payload = JSON.parse(await runCli(root, true)) as { re_success_ratio: number | null };
    assert.equal(payload.re_success_ratio, 1 / 3);
    const text = await runCli(root, false);
    assert.ok(text.split('\n').includes('re_success_ratio · 0.333 · 1/3 settled RED PRs recovered (open RED marks of any age plus RED receipts in last 24h; GREEN receipts in last 48h; settled >= 60min) (target >= 0.5 · breached)'));
    return { ok: true };
  },
}, {
  id: `${goal}-EMPTY`,
  title: 'Missing lanes, empty settled cohorts and corrupt doctor state stay unmeasured until live evidence arrives',
  async run({ universeRoot: root }) {
    assert.equal(JSON.parse(await runCli(root, true)).re_success_ratio, null);
    assert.ok((await runCli(root, false)).split('\n').includes('re_success_ratio · unmeasured (seat-state pregate lanes missing, unreadable or damaged)'));
    mkdirSync(pregateLaneDir('PREGATE-RED', root), { recursive: true });
    mkdirSync(pregateLaneDir('PREGATE-GREEN', root), { recursive: true });
    receipt(root, 'PREGATE-RED', 301, '555555555555', 'synth-host-a', now + 5 * min);
    receipt(root, 'PREGATE-RED', 302, '666666666666', 'synth-host-a', now - 5 * min);
    assert.equal(JSON.parse(await runCli(root, true)).re_success_ratio, null);
    receipt(root, 'PREGATE-RED', 303, '777777777777', 'synth-host-a', now - 2 * hour);
    receipt(root, 'PREGATE-GREEN', 303, '777777777777', 'synth-host-b', now - 30 * min);
    writeDoctorState(root, '{corrupt-json');
    assert.equal(JSON.parse(await runCli(root, true)).re_success_ratio, null);
    writeDoctorState(root, JSON.stringify({ marks: {} }));
    assert.equal(JSON.parse(await runCli(root, true)).re_success_ratio, 1);
    assert.ok((await runCli(root, false)).split('\n').includes('re_success_ratio · 1.000 · 1/1 settled RED PRs recovered (open RED marks of any age plus RED receipts in last 24h; GREEN receipts in last 48h; settled >= 60min) (target >= 0.5 · met)'));
    return { ok: true };
  },
}];
