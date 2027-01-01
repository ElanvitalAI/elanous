// Partial proof: mine graph history survives beyond the former cap and can be reverted.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleGraphsPut, handleGraphsRevert, handleGraphVersionsGet } from '../../../nexus/api/graphs-api.js';
import { defaultGraphsDir } from '../../../self-implement/graph-templates.js';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-8FEC710B9EF21B0F63109DCA-PROOF',
  title: 'Mine graph history retains prior saves',
  async run(ctx) {
    const mineDir = join(ctx.universeRoot, 'mine');
    mkdirSync(mineDir, { recursive: true });
    const coreDir = defaultGraphsDir();
    const source = join(coreDir, 'research-loop.yaml');
    const base = oldFormText(readFileSync(source, 'utf8'), source).replace(/^graph_id:.*$/m, 'graph_id: sim-history');
    writeFileSync(join(mineDir, 'sim-history.yaml'), base);
    const deps = { mineDir, coreDir };
    for (let n = 0; n < 23; n++) {
      const res = await handleGraphsPut('/v1/graphs/sim-history/yaml', new Request('http://localhost/v1/graphs/sim-history/yaml', { method: 'PUT', body: JSON.stringify({ yaml: base.replace('max_visits: 7', `max_visits: ${10 + n}`) }) }), deps);
      if (res.status !== 200) return simWorldFailure(`save ${n}: ${res.status}`);
    }
    const response = handleGraphVersionsGet('/v1/graphs/sim-history/versions', deps);
    const body = await response.json() as { versions: Array<{ version: string }> };
    if (response.status !== 200 || body.versions.length !== 24) return simWorldFailure(`expected 24 versions, got ${body.versions?.length}`);
    const restored = await handleGraphsRevert('/v1/graphs/sim-history/revert', new Request('http://localhost/v1/graphs/sim-history/revert', { method: 'POST', body: JSON.stringify({ version: body.versions[0]!.version }) }), deps);
    if (restored.status !== 200 || readFileSync(join(mineDir, 'sim-history.yaml'), 'utf8') !== base) return simWorldFailure('oldest version was not restored');
    return { ok: true };
  },
}];
