import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';
import { assertDesignDocsBuild, inspectDesignDocsBuild, readDesignDocsPolicy, type DesignDocsSizePolicy } from '../../../../scripts/ratchets/design-docs-chunks.js';

const productFiles = ['graphs/policies/design-docs-size.yaml', 'scripts/ratchets/design-docs-chunks.ts'] as const;
const VIEWERS = ['mermaid', 'pdf', 'excalidraw'] as const;

/** A made page of a few bytes, as `next build` leaves one: two design pages, a chat page and a chunk for each viewer. */
function makePage(root: string, shipped: DesignDocsSizePolicy, pageBytes: number, atStart?: string): void {
  const put = (path: string, text: string) => { const at = join(root, 'apps/pwa/out', path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); };
  const html = (...files: string[]) => files.map((file) => `<script src="/app/_next/static/chunks/${file}"></script>`).join('');
  put('_next/static/chunks/page.js', 'p'.repeat(pageBytes));
  for (const viewer of VIEWERS) put(`_next/static/chunks/${viewer}.js`, shipped.viewers[viewer].marker.padEnd(500, ' '));
  for (const page of ['design', 'design/docs']) put(`${page}/index.html`, html('page.js'));
  put('chat/index.html', html('page.js', ...(atStart ? [atStart] : [])));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-OFF-UNTIL-OPENED',
  title: 'Nothing of a document kind is loaded before a file of that kind is opened',
  brainPath: { door: 'scripted', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    for (const path of productFiles) ctx.readProduct(path);
    const shipped = readDesignDocsPolicy();
    const policy: DesignDocsSizePolicy = { ...shipped,
      routes: { '/design/docs': { measuredInitialLoadBytes: 1000 }, '/design': { measuredInitialLoadBytes: 1000 } },
      viewers: Object.fromEntries(VIEWERS.map((v) => [v, { ...shipped.viewers[v], measuredChunkBytes: 500 }])) as unknown as DesignDocsSizePolicy['viewers'] };
    let n = 0;
    const judge = (pageBytes: number, atStart?: string): string => {
      const root = join(ctx.universeRoot, `page-${n++}`);
      makePage(root, shipped, pageBytes, atStart);
      const report = inspectDesignDocsBuild(root, policy);
      if (!report) return 'not measured';
      try { assertDesignDocsBuild(report, policy); return 'green'; } catch (error) { return error instanceof Error ? error.message : String(error); }
    };
    // The promise: no page, whichever it is, loads a viewer at its start.
    for (const viewer of VIEWERS) {
      const said = judge(1000, `${viewer}.js`);
      if (said !== `initial pages load viewer chunks: chat/index.html (${viewer}.js)`) return simWorldFailure(`a page that loads the ${viewer} viewer at its start is refused`, said);
    }
    // New lines on a page are no viewer: a tenth more is room, more than that is asked about.
    const sizes = [judge(1000), judge(1100), judge(1101)];
    if (sizes[0] !== 'green' || sizes[1] !== 'green' || !sizes[2]!.includes('exceeds 1100')) return simWorldFailure('a page may grow by a tenth and no more', JSON.stringify(sizes));
    // No built page: nothing is measured and nothing is claimed.
    if (inspectDesignDocsBuild(join(ctx.universeRoot, 'no-page'), policy) !== null) return simWorldFailure('without a built page nothing is measured', 'a report');
    // The page built in this checkout, where there is one.
    const real = inspectDesignDocsBuild();
    if (real) try { assertDesignDocsBuild(real, shipped); } catch (error) { return simWorldFailure('the built page of this checkout keeps the promise', String(error)); }
    ctx.recorder.event('design-docs-build-checked', { builtPage: real ? 'measured' : 'not measured' });
    return { ok: true };
  },
}];
