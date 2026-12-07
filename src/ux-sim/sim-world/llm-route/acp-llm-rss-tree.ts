import { fileURLToPath } from 'node:url';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ACP-LLM-RSS-TREE',
  title: 'Recycle an ACP worker when its process tree exceeds the RSS cap',
  async run(ctx) {
    for (const { grandchildKiB, expectedRecycle } of [
      { grandchildKiB: 6144, expectedRecycle: true },
      { grandchildKiB: 5120, expectedRecycle: false },
    ]) {
      const pool = new AcpLlmPool({
        ...ACP_LLM_BACKENDS.agy,
        spec: async () => ({
          id: 'fake-acp-llm',
          label: 'Fake ACP peer',
          command: process.execPath,
          args: [fileURLToPath(new URL('../../../../test/fixtures/fake-acp-llm-server.ts', import.meta.url))],
          npmPackage: '', npmVersion: '', transport: 'acp',
        }),
      }, {
        cwd: ctx.universeRoot,
        policy: { ...defaultPoolPolicy(), maxWorkers: 1, memoryCapMb: 10 },
        readRssSnapshot: async () => [
          '2 1 1048576', // unrelated process
          `4 3 ${grandchildKiB}`, // grandchild listed before its parent
          `${root} 1 3072`,
          `3 ${root} 2048`,
        ].join('\n'),
      });
      let root: number | null = null;
      try {
        const first = await pool.lease();
        root = first.agent.pid;
        if (root === null) return { ok: false, diff: 'The fake ACP worker has no PID.' };
        first.release({ healthy: true });
        const next = await pool.lease();
        const recycled = next.worker !== first.worker;
        ctx.recorder.event('acp-llm:memory-cap', { grandchildKiB, expectedRecycle, recycled });
        if (recycled !== expectedRecycle) {
          return { ok: false, diff: `Grandchild RSS ${grandchildKiB} KiB: expected recycled=${expectedRecycle}, got ${recycled}` };
        }
      } finally {
        await pool.dispose();
      }
    }
    return { ok: true };
  },
}];
