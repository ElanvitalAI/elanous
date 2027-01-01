// Isolate the fake model from other scenes: the live writer still constructs and parses its request.
import { mock } from 'bun:test';
import { resolve } from 'node:path';

const [requestJson, responseJson] = process.argv.slice(2);
if (!requestJson || !responseJson) throw new Error('missing model fixture');
const { pr, id } = JSON.parse(requestJson);
let calls = 0;
mock.module(resolve(import.meta.dir, '../../../loop-agent/role-llm.js'), () => ({
  agentVoiceLlm: () => ({ llm: { async complete(system: string, user: string) {
    calls++;
    const input = JSON.parse(user);
    if (!system.includes('goal-contract@1') || input.pr !== pr.number || input.cell !== id || input.title !== pr.title || JSON.stringify(input.files) !== JSON.stringify(pr.files)) throw Error('writer did not send the merged PR to the model');
    return { text: responseJson, model: 'scene-model' };
  } } }),
}));
const { liveSweepDeps } = await import('../../../land-steward/cell-link-live.js');
const result = await liveSweepDeps('.').writeRows!(pr, id);
if (calls !== 1) throw Error(`expected one model call, observed ${calls}`);
process.stdout.write(JSON.stringify({ result }));
