import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHECKLIST_TEST_CONTRACT, withChecklistProof } from '../../../../test/helpers/checklist-proof.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { listChecklist, setItemIfSnapshot, type Checklist, type ChecklistHistory } from '../../../release-loop/checklist.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export async function contractRoundTrip(dir: string) {
  const previous = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  const id = 'SIGNED';
  const from = '0.2.9';
  const to = '0.2.10';
  const run = async (...args: string[]) => {
    const result = await simCli(['release', 'checklist', ...withChecklistProof(args)], {
      allowPaths: [['release', 'checklist'], ['release', 'checklist', args[0]!], ['release', 'checklist', 'evidence', 'add']], stateRoot: dir, env: { ELANOUS_TRACK: 'OP' },
    });
    if (result.exitCode !== 0) throw new Error(result.stderr || result.stdout);
    return result.stdout;
  };
  setElanousConfigDir(dir);
  try {
    const original = Bun.YAML.parse(readFileSync(CHECKLIST_TEST_CONTRACT, 'utf8'));
    await run('add', id, 'Original', '--version', from, '--kind', 'code', '--contract', CHECKLIST_TEST_CONTRACT);
    const { title, status, evidence, contract, doneProof, doneCriterion } = listChecklist(from).items.find(item => item.id === id)!;
    setItemIfSnapshot(from, id, { status: 'green', evidence: 'signed' }, 'JUDGE-BUTLER',
      { title, status, evidence, contract, doneProof, doneCriterion });
    await run('retitle', id, 'Revised', '--version', from);
    await run('evidence', 'add', id, '#123', '--version', from);
    await run('move', id, '--from', from, '--to', to, '--reason', 'next release');
    const history: ChecklistHistory[] = JSON.parse(await run('history', id, '--json'));
    const moved = listChecklist(to).items.find(item => item.id === id);
    await run('export', '--version', to);
    const snapshot: Checklist = JSON.parse(readFileSync(join(dir, 'release', to, 'checklist.json'), 'utf8'));
    return { original, contract, history, moved, exported: snapshot.items.find(item => item.id === id),
      leftBehind: listChecklist(from).items.some(item => item.id === id) };
  } finally {
    if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-CLI-CONTRACT-CELL-ROUNDTRIP-TEST',
  title: 'A judge-signed contract survives checklist edits, move, history and export',
  async run(ctx) {
    const { original, contract, history, moved, exported, leftBehind } = await contractRoundTrip(ctx.universeRoot);
    const checks = {
      signed: history.some(row => row.field === 'status' && row.by === 'JUDGE-BUTLER' && row.to === 'green'),
      edited: moved?.title === 'Revised' && moved.evidence === 'signed\n#123',
      moved: !leftBehind && moved?.status === 'green' && history.some(row => row.field === 'move'),
      preserved: [contract, moved?.contract, exported?.contract].every(value => isDeepStrictEqual(value, original)),
    };
    ctx.recorder.event('contract-round-trip', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'contract round trip', diff: JSON.stringify(checks) };
  },
}];
