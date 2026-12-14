import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleGraphKindsGet } from '../../../nexus/api/graph-kinds.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NODE-DECL-V1',
  title: 'Installed Weave declarations reach the palette and credential values are rejected',
  engines: ['graph'],
  async run(ctx) {
    const root = ctx.universeRoot;
    const plugin = `sample-${ctx.seed}`;
    const ids = ['extract', 'summarize'].map(name => `${plugin}/${name}`);
    const install = async (name: string, keys: string[]) => {
      const source = join(root, name);
      mkdirSync(source);
      writeFileSync(join(source, 'plugin.json'), JSON.stringify({
        id: name, version: '1.0.0', license: 'MIT',
        extensions: { 'ai.elanous': { nodes: ids.map(id => ({
          schema: 'node-decl@1',
          node: { id, palette: 'skill', call: { kind: 'skill', ref: id }, keys },
        })) } },
      }));
      return installPlugin(source, { root, allowUnsigned: true, yes: true });
    };
    const read = async () => {
      const url = new URL('/v1/graph/kinds?graph=harness', 'http://localhost');
      const response = handleGraphKindsGet(new Request(url), { noAuth: true }, root);
      const data = await response.json() as { kinds: { kind: string; plugin: string | null }[] };
      return data.kinds.filter(entry => entry.plugin === plugin || entry.plugin === 'invalid').map(entry => entry.kind);
    };

    const empty = await read();
    await install(plugin, ['SAMPLE_API_KEY']);
    const before = await read();
    const value = `sample key value ${ctx.seed}`;
    const rejected = await install('invalid', [value]).then(
      () => false,
      (error: unknown) => error instanceof Error && /keys.*names only/.test(error.message) && !error.message.includes(value),
    );
    const after = await read();
    const actual = { empty, before, after, rejected };
    const ok = empty.length === 0 && JSON.stringify(before) === JSON.stringify(ids)
      && JSON.stringify(after) === JSON.stringify(ids) && rejected;
    ctx.recorder.event('graph.node-decl-v1', actual);
    return ok ? { ok: true } : { ok: false, reason: 'Unexpected palette or rejection', diff: JSON.stringify(actual) };
  },
}];
