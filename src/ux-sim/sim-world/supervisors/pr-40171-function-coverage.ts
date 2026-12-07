import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { remoteHandCliForward } from '../../../kit/remote-hand/cli-forward.js';
import { readStage } from '../../../kit/stage-ledger/index.js';
import { addItem, assignItem, claimItem, HandPushWipError, listChecklist, setItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { simWorldScenarios as remoteHqScenes } from './remote-hand-hq-state.js';

const id = 'PR-40171-FUNCTION-COVERAGE';
const fail = (reason: string, details: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(details) });

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const remote = await remoteHqScenes[0]!.run(ctx);
  if (!remote.ok) return remote;
  const expectedCommands = [['msg', 'list'], ['work', 'next'], ['release', 'checklist'], ['fed', 'status'], ['steward', 'status']];
  const wrapper = join(ctx.universeRoot, 'synthetic-wrapper');
  const env = { ELANOUS_HQ_ELN: wrapper };
  for (const args of expectedCommands) {
    if (JSON.stringify(remoteHandCliForward(args, env)) !== JSON.stringify([wrapper, ...args])
      || remoteHandCliForward(args, { ...env, ELANOUS_HQ_FORWARDED: '1' }) !== null) {
      return fail('HQ routing or loop prevention failed', args);
    }
  }

  const root = mkdtempSync(join(ctx.universeRoot, 'checklist-'));
  const previousConfig = getElanousConfigDirOverride();
  const previousTrack = process.env.ELANOUS_TRACK;
  setElanousConfigDir(root);
  process.env.ELANOUS_TRACK = 'OP';
  try {
    const hand = 'HAND-COVERAGE';
    const version = '9.9.9';
    const state = join(root, 'seat-state');
    mkdirSync(state);
    writeFileSync(join(state, 'seat-registry.json'), JSON.stringify({ version: 2, seats: [
      { address: hand, host: 'fixture-' + 'host', runtime: 'eln', delivery: 'queue', replyBody: 'agent', optIn: true },
    ] }));
    addItem(version, { id: 'HELD', title: 'Held work' });
    addItem(version, { id: 'INCOMING', title: 'Incoming work' });
    assignItem(version, 'HELD', hand, { actor: 'OP', reason: 'Initial push' });
    const before = JSON.stringify(listChecklist(version));
    const pushes: ReadonlyArray<readonly [string, () => unknown]> = [
      ['claim', () => claimItem(version, 'INCOMING', hand)],
      ['force claim', () => claimItem(version, 'INCOMING', hand, { force: true, reason: 'Synthetic override' })],
      ['set owner', () => setItem(version, 'INCOMING', { owner: hand }, 'OP')],
      ['assign', () => assignItem(version, 'INCOMING', hand, { actor: 'OP', reason: 'Second push' })],
    ];
    for (const [path, push] of pushes) {
      try { push(); return fail('Busy hand accepted another cell', path); }
      catch (error) { if (!(error instanceof HandPushWipError)) throw error; }
      if (JSON.stringify(listChecklist(version)) !== before) return fail('Refused push changed the checklist', path);
    }
    const refusals = readStage(root, 'assign').filter(row => row.subject === 'INCOMING' && row.outcome === 'refused');
    if (refusals.length !== pushes.length || refusals.some(row => !row.reason.includes('already holds HELD'))) {
      return fail('Missing, duplicate or incomplete audit outcomes', refusals);
    }
    setItem(version, 'HELD', { status: 'done' }, 'OP');
    const after = claimItem(version, 'INCOMING', hand);
    if (after.items.find(row => row.id === 'INCOMING')?.owner !== hand) return fail('Idle hand could not claim', after.items);
    ctx.recorder.event('pr-40171-coverage', { hqCommands: expectedCommands.map(([word]) => word), refused: pushes.map(([path]) => path), audits: refusals.length });
    return { ok: true };
  } finally {
    if (previousTrack === undefined) delete process.env.ELANOUS_TRACK;
    else process.env.ELANOUS_TRACK = previousTrack;
    resetElanousConfigDir();
    if (previousConfig) setElanousConfigDir(previousConfig);
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Remote HQ stores and loop prevention, audited hand WIP-1 refusals, and a successful claim after completion', run,
}];
