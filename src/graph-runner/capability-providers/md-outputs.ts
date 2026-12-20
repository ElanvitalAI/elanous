import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { reportTypst } from '../../kit/elan-organ/report-typst.js';
import { effectiveStateRoot } from '../../instance/resolve.js';
import {
  emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
} from '../capabilities.js';

type Policy = {
  render: { maxInputBytes: number; timeoutMs: number; pdfSource: string; webFile: string; pdfFile: string };
  publish: { timeoutMs: number; hostConfig: string; dnsSuffix: string };
};
const policy = parse(readFileSync(new URL('../../../plugins/weave-md-outputs/policy.yaml', import.meta.url), 'utf8')) as Policy;
const renderContract = 'document.render@1';
const publishContract = 'document.publish@1';
const object = { type: 'object' } as const;
const text = { type: 'string' } as const;

function renderWeb(title: string, markdown: string): string {
  const body = Bun.markdown.html(markdown, { noHtmlBlocks: true, noHtmlSpans: true });
  return `<!doctype html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${Bun.escapeHTML(title)}</title>
<style>
body { max-width: 48rem; margin: auto; padding: 2rem; font: 1rem/1.6 system-ui; overflow-wrap: anywhere; }
header { display: grid; place-items: center; min-height: 60vh; text-align: center; border-bottom: 1px solid currentColor; }
pre { white-space: pre-wrap; }
@media print { header { break-after: page; } }
</style></head>
<body><header><h1>${Bun.escapeHTML(title)}</h1></header><main>${body}</main></body></html>`;
}

type Publisher = (web: Uint8Array, signal: AbortSignal) => Promise<{ url: string }>;

function tailnetUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !url.hostname.endsWith(policy.publish.dnsSuffix) || url.username || url.password)
    throw new Error('HTTPS tailnet URL required');
  return url;
}

/** The host YAML supplies an HTTPS tailnet publisher. PUT accepts HTML and returns {url}. */
function hostPublisher(root: string): Publisher | undefined {
  try {
    const config = parse(readFileSync(join(root, policy.publish.hostConfig), 'utf8')) as { endpoint: string };
    const endpoint = tailnetUrl(config.endpoint);
    return async (web, signal) => {
      const response = await fetch(endpoint, {
        method: 'PUT', redirect: 'error', signal,
        headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from(web),
      });
      if (!response.ok) throw new Error('tailnet publication refused');
      const receipt = await response.json() as { url: string };
      return { url: tailnetUrl(receipt.url).href };
    };
  } catch {
    return undefined;
  }
}

export function createMdOutputsRegistry(graphRoot = effectiveStateRoot(), publish = hostPublisher(graphRoot)) {
  const root = resolve(graphRoot);
  let registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
    id: renderContract,
    input: { ...object, required: ['markdown', 'title'], properties: { markdown: text, title: text } },
    output: { ...object, required: ['pdf', 'web'], properties: { pdf: text, web: text } },
  });
  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'md-outputs-renderer', provides: [renderContract], tier: 'free',
    async invoke({ nodeInput, signal }) {
      const { markdown, title } = nodeInput as { markdown: string; title: string };
      if (!title.trim() || !markdown.trim() || Buffer.byteLength(markdown) + Buffer.byteLength(title) > policy.render.maxInputBytes)
        return { ok: false, outcome: 'failed', error: 'Markdown and cover title are required within the input limit' };
      const typst = Bun.which('typst');
      if (!typst) return { ok: false, outcome: 'failed', error: 'Typst is required for PDF rendering' };
      await mkdir(root, { recursive: true, mode: 0o700 });
      const directory = await mkdtemp(join(root, 'md-outputs-'));
      try {
        const web = join(directory, policy.render.webFile);
        const pdf = join(directory, policy.render.pdfFile);
        await writeFile(web, renderWeb(title, markdown), { mode: 0o600 });
        const deadline = AbortSignal.timeout(policy.render.timeoutMs);
        const source = join(directory, policy.render.pdfSource);
        await writeFile(source, reportTypst(title, markdown), { mode: 0o600 });
        const child = Bun.spawn([typst, 'compile', '--root', directory, source, pdf], {
          stdout: 'ignore', stderr: 'ignore', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        });
        if (await child.exited !== 0 || !(await readFile(pdf)).subarray(0, 5).equals(Buffer.from('%PDF-')))
          throw new Error('PDF rendering failed');
        await rm(source);
        return { ok: true, outcome: 'done', result: { pdf, web } };
      } catch {
        await rm(directory, { recursive: true, force: true });
        return { ok: false, outcome: 'failed', error: 'PDF rendering failed' };
      }
    },
  });
  registry = registerGraphCapabilityContract(registry, {
    id: publishContract,
    input: { ...object, required: ['web', 'visibility'], properties: { web: text, visibility: text } },
    output: { ...object, required: ['url'], properties: { url: text } },
  });
  if (!publish) return registry;
  return registerGraphCapabilityProviderDeclaration(registry, {
    id: 'md-outputs-tailnet', provides: [publishContract], tier: 'free',
    async invoke({ nodeInput, signal }) {
      const { web, visibility } = nodeInput as { web: string; visibility: string };
      const directory = dirname(web);
      if (visibility !== 'tailnet' || basename(web) !== policy.render.webFile || dirname(directory) !== root
        || !basename(directory).startsWith('md-outputs-'))
        return { ok: false, outcome: 'failed', error: 'S16 requires a rendered web artifact and tailnet visibility' };
      const deadline = AbortSignal.timeout(policy.publish.timeoutMs);
      const receipt = await publish(await readFile(web), signal ? AbortSignal.any([signal, deadline]) : deadline);
      return { ok: true, outcome: 'done', result: { url: tailnetUrl(receipt.url).href } };
    },
  });
}
