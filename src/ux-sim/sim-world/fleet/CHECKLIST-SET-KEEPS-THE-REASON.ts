// The synthetic event is a person taking back three cells. All commands go through
// the shipped entry and the actual checklist ledger and history command.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHECKLIST-SET-KEEPS-THE-REASON',
  title: 'A person takes back three cells with one reason',
  async run() {
    const root = mkdtempSync(join('/tmp', 'sim-checklist-reason-'));
    const ids = ['SCENE-REASON-A', 'SCENE-REASON-B', 'SCENE-REASON-C'];
    const version = '9.9.9', reason = 'The proof needs another review';
    const run = (...args: string[]) => {
      const result = spawnElanousSync(['--config-dir', root, 'release', 'checklist', ...args], {
        bin: resolve('bin/elanous.cjs'), stateDir: root, encoding: 'utf8', timeout: 60000,
        env: { ...process.env, HOME: root, XDG_DATA_HOME: join(root, 'share'), ELANOUS_NO_AUTO_DOCTOR: '1', NODE_ENV: 'test', ELANOUS_TRACK: 'TC' },
      });
      return { ...result, stdout: result.stdout?.toString() ?? '', stderr: result.stderr?.toString() ?? '' };
    };
    const success = (...args: string[]) => {
      const r = run(...args);
      if (r.status !== 0) throw new Error(`${args.join(' ')}: ${r.error ?? r.stderr}`);
      return r.stdout;
    };
    try {
      const template = readFileSync(resolve('test/helpers/checklist-contract.fixture.yaml'), 'utf8');
      const descriptions = [
        ['A passenger can board the train', 'A cancelled train cannot board', 'A passenger arrives at the platform'],
        ['A parcel reaches its destination', 'An unknown address cannot receive a parcel', 'A courier picks up a parcel'],
        ['A gardener waters a seedling', 'A frozen tap prevents watering', 'The gardener opens the tap'],
      ];
      for (const [index, id] of ids.entries()) {
        const contract = join(root, `${id}.yaml`), words = descriptions[index]!;
        writeFileSync(contract, template.replace('The fixture cell meets its done-when', words[0]!)
          .replace("Input outside the fixture's done-when keeps today's result", words[1]!)
          .replace("A synthetic event reaches the fixture cell's entry point", words[2]!));
        success('add', id, `Synthetic ${id}`, '--version', version, '--contract', contract);
      }
      success('set', ...ids, '--version', version, '--status', 'red', '--evidence', 'existing evidence');
      success('set', ...ids, '--version', version, '--status', 'yellow', '--reason', reason);
      const board = () => JSON.parse(success('list', '--version', version, '--json', '--history'));
      const after = board();
      for (const id of ids) {
        const item = after.items.find((row: { id: string }) => row.id === id);
        if (item?.status !== 'yellow' || item.evidence !== 'existing evidence') throw new Error(`${id}: status or evidence changed incorrectly`);
        const history = success('history', id, '--json');
        const row = JSON.parse(history).filter((r: { field: string }) => r.field === 'status').at(-1);
        if (row?.reason !== reason || row.from !== 'red' || row.to !== 'yellow' || !row.by || !row.at)
          throw new Error(`${id}: history did not record the reason beside the actor and time: ${history}`);
        if (!success('history', id).includes(reason)) throw new Error(`${id}: human-readable history omitted the reason`);
      }
      const refused = run('set', ids[0]!, '--version', version, '--reason', reason);
      if (refused.status === 0 || !refused.stderr.includes('--reason')) throw new Error(`reason without change not refused: ${refused.stderr}`);
      if (JSON.stringify(board()) !== JSON.stringify(after)) throw new Error('reason alone wrote to the board');
      const missing = run('set', ids[0]!, 'MISSING-CELL', ids[2]!, '--version', version, '--status', 'red', '--reason', reason);
      if (missing.status === 0) throw new Error('missing cell accepted');
      if (JSON.stringify(board()) !== JSON.stringify(after)) throw new Error('a missing cell allowed a partial write');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
