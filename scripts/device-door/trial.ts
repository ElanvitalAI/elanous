// A small Elanous of its own in one folder, for trying a device without touching anybody's real work: the real door, the real requests, the real
// graph runner, the real decisions. Only the planner is fixed (no AI is asked). `bun scripts/device-door/trial.ts <folder> [port]` listens on this
// computer only; type the six digits of the device and Enter to let it in, `end` to end every device.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DecisionLedger } from '../../src/decisions/decision-ledger.js';
import { ExecRequestRunner } from '../../src/exec-requests/runner.js';
import { ExecRequestStore } from '../../src/exec-requests/store.js';
import { createDeviceDoor, DEVICE_DOOR_PORT } from '../../src/device-door/door.js';
import { createDeviceList, doorKeys } from '../../src/device-door/device-list.js';
import { createElanousSources } from '../../src/device-door/elanous-sources.js';

/** One worker that writes a line and asks, one that only asks. The first may be taken back; the second says nothing, so it may not. */
const end = '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\n', go = (from: string, to: string): string => `  - { from: ${from}, on: outcome, map: { ok: ${to}, fail: failed, error: failed } }\n`;
const graph = (id: string, step: string, writes: boolean): string => `graph_id: ${id}\nversion: 1\nentry_node: ${writes ? 'write' : 'ask'}\nterminal_nodes: [done, failed]\nnodes:\n${writes ? '  - { node_id: write, kind: prompt, recipe: "prompt:write", max_visits: 1 }\n' : ''}  - { node_id: ask, kind: hitl, recipe: 'approval:${step}', max_visits: 1 }\n${end}edges:\n${writes ? go('write', 'ask') : ''}${go('ask', 'done')}`;

/** What the played AI writes. */
export const trialAnswer = async (): Promise<string> => JSON.stringify({ outcome: 'ok', summary: '함께해 주셔서 고맙습니다' });

export async function createTrial(folder: string, lookMs?: number) {
  const root = resolve(folder); mkdirSync(root, { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'recipes.yaml'), 'write:\n  prompt: Write one line of thanks.\n  output: { fields: { outcome: [ok, fail], summary: string }, outcome: outcome }\ndraft:\n  approval: 이 초안으로 이어 갈까요?\n  irreversible: false\nlast:\n  approval: 손님에게 보낼까요?\n');
  for (const [id, step] of [['trial-draft', 'draft'], ['trial-last', 'last']] as const) writeFileSync(join(root, `${id}.yaml`), graph(id, step, step === 'draft'));
  const graphs = ['trial-draft', 'trial-last'].map((id) => ({ id, title: id, description: '', path: join(root, `${id}.yaml`) }));
  const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => graphs, callLLM: trialAnswer, plan: async () => [{ seat: 'CMO', title: '초안 쓰기', graphId: 'trial-draft', inputs: {} }, { seat: 'COO', title: '보내기', graphId: 'trial-last', inputs: {} }] });
  const ledger = new DecisionLedger({ stateDir: root }), keys = await doorKeys(root), devices = createDeviceList(root);
  return { root, runner, ledger, devices, graphs, door: createDeviceDoor({ keys, devices, sources: createElanousSources({ runner, ledger, root, configDir: root }), ...(lookMs ? { lookMs } : {}) }) };
}

if (import.meta.main) {
  const [folder, port] = process.argv.slice(2);
  if (!folder) { process.stderr.write('Usage: bun scripts/device-door/trial.ts <folder> [port]\n'); process.exit(2); }
  const { door, devices } = await createTrial(folder);
  process.stdout.write(`ws://127.0.0.1:${door.listen('127.0.0.1', port ? Number(port) : DEVICE_DOOR_PORT)}/device\n`);
  for await (const typed of console) {
    if (typed.trim() === 'end') for (const d of devices.list()) door.end(d.id);
    else { const got = door.accept(typed, { may: ['see', 'say', 'decide'], titles: true, answers: true }); process.stdout.write(`${got.ok ? `joined ${got.id}` : got.text}\n`); }
  }
}
