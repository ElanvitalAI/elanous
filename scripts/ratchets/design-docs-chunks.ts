import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export type DesignDocsViewer = 'mermaid' | 'pdf' | 'excalidraw';
export type DesignDocsSizePolicy = {
  readonly version: 1;
  readonly routes: {
    readonly '/design/docs': { readonly measuredInitialLoadBytes: number };
    readonly '/design': { readonly measuredInitialLoadBytes: number };
  };
  readonly viewers: Readonly<Record<DesignDocsViewer, { readonly marker: string; readonly measuredChunkBytes: number }>>;
  /** how far a size may grow over the measured one, in percent: a page gets new lines, it does not get a viewer */
  readonly roomPercent: number;
};
type ViewerChunk = { readonly file: string; readonly bytes: number };

export type DesignDocsBuildReport = {
  readonly routes: Readonly<Record<'/design/docs' | '/design', { readonly initialLoadBytes: number; readonly scripts: readonly string[] }>>;
  readonly viewerChunks: Readonly<Record<DesignDocsViewer, readonly ViewerChunk[]>>;
  readonly pagesWithViewerChunks: Readonly<Record<string, readonly string[]>>;
};

const viewers: readonly DesignDocsViewer[] = ['mermaid', 'pdf', 'excalidraw'];
const scriptPattern = /<script[^>]+src="([^"]+)"/g;

function localPath(outDir: string, url: string): string {
  const path = url.split('?', 1)[0];
  const withoutBase = path.startsWith('/app/') ? path.slice('/app/'.length) : path.replace(/^\//, '');
  return join(outDir, withoutBase);
}

function pageScripts(outDir: string, html: string): readonly { readonly url: string; readonly file: string }[] {
  const scripts: { readonly url: string; readonly file: string }[] = [];
  for (const match of html.matchAll(scriptPattern)) {
    const url = match[1];
    if (!url.includes('/_next/')) continue;
    const file = localPath(outDir, url);
    if (!statSync(file, { throwIfNoEntry: false })) throw new Error(`missing script from built page: ${url}`);
    scripts.push({ url, file });
  }
  if (scripts.length === 0) throw new Error('built page contains no script tags');
  return scripts;
}

function loadPolicy(repoRoot: string): DesignDocsSizePolicy {
  const raw = readFileSync(join(repoRoot, 'graphs/policies/design-docs-size.yaml'), 'utf8');
  const policy = JSON.parse(raw) as DesignDocsSizePolicy;
  if (policy.version !== 1 || !policy.routes || !policy.viewers || !(policy.roomPercent >= 0)) throw new Error('design-docs-size policy is malformed');
  return policy;
}

function findViewerChunks(outDir: string, policy: DesignDocsSizePolicy): DesignDocsBuildReport['viewerChunks'] {
  const chunkDir = join(outDir, '_next/static/chunks');
  const files = readdirSync(chunkDir).filter((file) => file.endsWith('.js')).sort();
  const found = {} as Record<DesignDocsViewer, readonly ViewerChunk[]>;
  for (const viewer of viewers) {
    const marker = policy.viewers[viewer].marker;
    const matches = files.filter((file) => readFileSync(join(chunkDir, file), 'utf8').includes(marker));
    if (matches.length === 0) throw new Error(`${viewer} viewer marker matched no chunks`);
    found[viewer] = matches.map((file) => ({ file, bytes: statSync(join(chunkDir, file)).size }));
  }
  return found;
}

/** What the built page loads · null = there is no built page in this checkout, so nothing was measured. */
export function inspectDesignDocsBuild(repoRoot = process.cwd(), policy = loadPolicy(repoRoot)): DesignDocsBuildReport | null {
  const outDir = join(repoRoot, 'apps/pwa/out');
  if (!statSync(join(outDir, 'design/index.html'), { throwIfNoEntry: false })) return null;
  const routes = {} as Record<'/design/docs' | '/design', { initialLoadBytes: number; scripts: readonly string[] }>;
  for (const route of ['/design/docs', '/design'] as const) {
    const scripts = pageScripts(outDir, readFileSync(join(outDir, route.slice(1), 'index.html'), 'utf8'));
    routes[route] = {
      initialLoadBytes: scripts.reduce((total, item) => total + statSync(item.file).size, 0),
      scripts: scripts.map((item) => item.url),
    };
  }
  const viewerChunks = findViewerChunks(outDir, policy);
  const viewerFiles = new Set(Object.values(viewerChunks).flat().map((item) => item.file));
  const pagesWithViewerChunks: Record<string, readonly string[]> = {};
  for (const html of readdirSync(outDir, { recursive: true }).filter((file) => String(file).endsWith('/index.html') || String(file) === 'index.html')) {
    const page = String(html);
    const htmlText = readFileSync(join(outDir, page), 'utf8');
    if (!htmlText.includes('/_next/')) continue;
    const scripts = pageScripts(outDir, htmlText);
    const hits = scripts.map((item) => relative(join(outDir, '_next/static/chunks'), item.file)).filter((file) => viewerFiles.has(file));
    if (hits.length > 0) pagesWithViewerChunks[page] = hits;
  }
  return { routes, viewerChunks, pagesWithViewerChunks };
}

export function assertDesignDocsBuild(report: DesignDocsBuildReport, policy: DesignDocsSizePolicy): void {
  const badPages = Object.entries(report.pagesWithViewerChunks);
  if (badPages.length > 0) throw new Error(`initial pages load viewer chunks: ${badPages.map(([page, chunks]) => `${page} (${chunks.join(', ')})`).join('; ')}`);
  const limit = (measured: number) => Math.floor(measured * (100 + policy.roomPercent) / 100);
  for (const route of ['/design/docs', '/design'] as const) {
    const bytes = report.routes[route].initialLoadBytes, max = limit(policy.routes[route].measuredInitialLoadBytes);
    if (bytes > max) throw new Error(`${route} initial load ${bytes} exceeds ${max}`);
  }
  for (const viewer of viewers) {
    const max = limit(policy.viewers[viewer].measuredChunkBytes);
    for (const chunk of report.viewerChunks[viewer]) if (chunk.bytes > max) throw new Error(`${viewer} viewer chunk ${chunk.file} is ${chunk.bytes}, limit ${max}`);
  }
}

export function readDesignDocsPolicy(repoRoot = process.cwd()): DesignDocsSizePolicy {
  return loadPolicy(repoRoot);
}
