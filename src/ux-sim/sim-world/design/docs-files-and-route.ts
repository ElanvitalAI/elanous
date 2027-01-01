// Exercise the shipped HTTP route with a project in the simulation universe.
import { mkdir, open, readFile, symlink, writeFile, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-FILES-AND-ROUTE', title: 'Project documents through the shipped route',
  async run(ctx) {
    try {
      const folder = join(ctx.universeRoot, 'project');
      await mkdir(folder, { recursive: true });
      const files = [ ['a.md', 'markdown', 'note'], ['b.excalidraw', 'excalidraw', '{}'], ['c.mmd', 'mermaid', 'graph'], ['d.canvas', 'canvas', '{}'], ['e.drawio', 'drawio', '<xml/>'], ['f.puml', 'plantuml', '@startuml'], ['g.pdf', 'pdf', '%PDF-'] ] as const;
      for (const [path, , text] of files) await writeFile(join(folder, path), text);
      await writeFile(join(ctx.universeRoot, 'outside.md'), 'outside');
      await writeFile(join(folder, 'mysecret.md'), 'secret');
      await symlink(join(ctx.universeRoot, 'outside.md'), join(folder, 'link.md'));
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' }), eventBus = new NexusEventBus();
      state.bus = eventBus;
      const deps = { state, eventBus, registry: new TabRegistry(state), metaApi: { bearerToken: 'test-owner', noAuth: false }, designBoards: { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }) } };
      const ask = async (query = '', init: RequestInit = {}) => routeRequest(new Request(`http://127.0.0.1/v1/design/docs${query}`, { ...init, headers: { authorization: 'Bearer test-owner' } }), deps as never, { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, createDevProxyRuntimeRef()) as Promise<Response>;
      const listed = await (await ask()).json() as { files: { path: string; kind: string; bytes: number; changedAt: string }[] };
      if (listed.files.length !== 7) throw new Error(`list expected seven files, saw ${JSON.stringify(listed.files)}`);
      let version = '';
      for (const [path, kind, text] of files) {
        const row = listed.files.find((f) => f.path === path);
        if (!row || row.kind !== kind || row.bytes !== Buffer.byteLength(text) || !Number.isFinite(Date.parse(row.changedAt))) throw new Error(`bad list row ${path}: ${JSON.stringify(row)}`);
        const seen = await (await ask(`?path=${encodeURIComponent(path)}`)).json() as { ok: boolean; kind: string; text?: string; version: string };
        if (!seen.ok || seen.kind !== kind || (kind !== 'pdf' && seen.text !== text)) throw new Error(`bad read ${path}: ${JSON.stringify(seen)}`);
        if (kind === 'pdf' && await (await ask(`?path=${path}&raw=1`)).text() !== '%PDF-') throw new Error('PDF bytes differ');
        if (path === 'a.md') version = seen.version;
      }
      const put = (path: string, v: string) => ask(`?path=${encodeURIComponent(path)}`, { method: 'PUT', body: JSON.stringify({ text: 'edited', version: v }) });
      const saved = await (await put('a.md', version)).json() as { ok: boolean };
      if (!saved.ok || await readFile(join(folder, 'a.md'), 'utf8') !== 'edited') throw new Error('markdown save did not persist');
      const stale = await (await put('a.md', version)).json() as { reason?: string };
      if (stale.reason !== 'changed') throw new Error(`stale write: ${JSON.stringify(stale)}`);
      for (const path of ['../outside.md', '/outside.md', 'link.md', 'mysecret.md']) {
        for (const response of [await ask(`?path=${encodeURIComponent(path)}`), await put(path, version)]) {
          const result = await response.json() as { reason?: string };
          if (result.reason !== 'outside' && result.reason !== 'not-a-document') throw new Error(`unsafe ${path}: ${JSON.stringify(result)}`);
        }
      }
      if (await readFile(join(ctx.universeRoot, 'outside.md'), 'utf8') !== 'outside' || await readFile(join(folder, 'mysecret.md'), 'utf8') !== 'secret') throw new Error('unsafe write changed a file');
      // source: src/design/docs/doc-files.ts TEXT_MOST
      await writeFile(join(folder, 'large.md'), ''); await truncate(join(folder, 'large.md'), 5 * 1024 * 1024 + 1);
      // Watch the actual FileHandle read boundary: a too-large response alone cannot prove no read occurred.
      const probe = await open(join(folder, 'large.md'), 'r');
      const prototype = Object.getPrototypeOf(probe) as { readFile: (...args: unknown[]) => Promise<unknown> };
      const originalRead = prototype.readFile;
      await probe.close();
      let reads = 0;
      prototype.readFile = async function (...args: unknown[]) { reads++; return originalRead.apply(this, args); };
      try {
        const large = await (await ask('?path=large.md')).json() as { reason?: string };
        if (large.reason !== 'too-large' || reads !== 0) throw new Error(`oversized read: ${JSON.stringify(large)}, readFile calls: ${reads}`);
        const normal = await (await ask('?path=b.excalidraw')).json() as { ok?: boolean };
        if (!normal.ok || Number(reads) !== 1) throw new Error(`read probe did not observe normal read: ${reads}`);
      } finally { prototype.readFile = originalRead; }
      ctx.recorder.event('documents-verified', { count: files.length });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'document route'); }
  },
}];
