import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { HASH_DIM, hashEmbed } from '../domains/knowledge-hash-embed.js';
import { ingestText, openKnowledgeDb } from '../domains/knowledge.js';
import { addEdge, ensureKgTables, upsertNode } from '../domains/kg-store.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { runGraph } from '../graph-runner/runner.js';
import { chunkSegment, extractKnowledgeSegments, isSupportedKnowledgeFile, loadProjectKnowledgePolicy } from '../project/project-knowledge.js';

const declaration = z.object({
  sources: z.array(z.union([
    z.object({ kind: z.enum(['document', 'folder', 'obsidian']), path: z.string().min(1) }).strict(),
    z.object({ kind: z.literal('url'), url: z.string().url() }).strict(),
  ])).min(1),
}).strict();

function scoped(root: string, path: string) {
  const file = resolve(root, path);
  if ((file !== root && !file.startsWith(root + sep)) || realpathSync(file) !== file) throw new Error('Outside bundle scope');
  return file;
}

function refuseGit(path: string) {
  for (let dir = path; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) throw new Error('Bundle storage inside Git is forbidden');
    if (dirname(dir) === dir) return;
  }
}

function sourcesIn(root: string) {
  const { sources } = declaration.parse(parse(readFileSync(scoped(root, 'bundle.yaml'), 'utf8')));
  const files = new Set<string>();
  const urls = new Set<string>();
  function walk(dir: string, vault: boolean) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const file = scoped(root, join(dir, entry.name));
      if (entry.isDirectory()) walk(file, vault);
      else if (entry.isFile() && (vault ? /\.md$/i.test(file) : isSupportedKnowledgeFile(file))) files.add(file);
    }
  }
  for (const source of sources) {
    if (source.kind === 'url') {
      const url = new URL(source.url);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid bundle URL');
      urls.add(url.href);
    } else {
      const file = scoped(root, source.path);
      if (source.kind === 'document') {
        if (!lstatSync(file).isFile() || !isSupportedKnowledgeFile(file)) throw new Error('Unsupported document');
        files.add(file);
      } else walk(file, source.kind === 'obsidian');
    }
  }
  return { files, urls };
}

type BundleDevices = { userRoot?: string; fetchUrl?: (url: string) => Promise<Response> };

async function indexBundle(root: string, domain: string, devices: BundleDevices) {
  const { files, urls } = sourcesIn(root);
  const policy = loadProjectKnowledgePolicy();
  const staging = mkdtempSync(join(root, '.refresh-'));
  const path = join(staging, 'knowledge.db');
  const ts = new Date().toISOString();
  let chunks = 0;
  try {
    const db = openKnowledgeDb(path);
    try {
      ensureKgTables(db);
      upsertNode(db, { id: domain, kind: 'group', name: domain, firstSeen: ts, lastSeen: ts });
      for (const file of [...files, ...urls]) {
        const remote = urls.has(file);
        const ref = remote ? file : relative(root, file);
        const id = domain + ':' + ref;
        if (!remote && lstatSync(scoped(root, file)).size > policy.maxFileBytes) throw new Error('Document too large');
        const segments = remote ? [{ text: await readUrl(file, devices, policy.maxFileBytes), locator: null }]
          : await extractKnowledgeSegments(file);
        upsertNode(db, { id, kind: 'theme', name: ref, firstSeen: ts, lastSeen: ts });
        addEdge(db, { src: id, dst: domain, relation: 'belongs_to', sourceRef: ref, validAt: ts });
        for (const segment of segments) {
          for (const chunk of chunkSegment(segment, policy.chunkChars)) {
            await ingestText(db, { id: id + '#' + chunks++, kind: 'reference', domain, ts, text: chunk.text,
              source_ref: ref, sector_tags: chunk.locator },
            async text => ({ vector: hashEmbed(text), model: `hash-ngram-${HASH_DIM}` }));
            for (const link of chunk.text.matchAll(/\[\[([^\]|#\n]+)(?:[|#][^\]\n]*)?\]\]/g)) {
              const name = link[1]!.trim();
              const dst = 'topic:' + name;
              upsertNode(db, { id: dst, kind: 'theme', name, firstSeen: ts, lastSeen: ts });
              addEdge(db, { src: id, dst, relation: 'references', sourceRef: ref, validAt: ts });
            }
          }
        }
      }
    } finally { db.close(); }
    renameSync(path, join(root, 'knowledge.db'));
    return { documents: files.size + urls.size, chunks };
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

async function readUrl(url: string, devices: BundleDevices, limit: number) {
  const response = await (devices.fetchUrl?.(url) ?? fetch(url, { redirect: 'error' }));
  if (!response.ok || !response.body) throw new Error('Bundle URL unavailable');
  const bytes: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw new Error('Bundle URL too large');
    bytes.push(chunk);
  }
  return Buffer.concat(bytes).toString('utf8');
}

/** Manual refresh trigger. Only the trusted instance supplies the root. The user's
 * knowledge-bundles/<name>/bundle.yaml lists paths relative to its own directory.
 * Graph receipts contain counts only. On failure retry against the last good snapshot. */
export async function refreshKnowledgeBundle(name: string, devices: BundleDevices = {}) {
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('Invalid bundle name');
  const root = scoped(realpathSync(devices.userRoot ?? effectiveInstanceRoot()), join('knowledge-bundles', name));
  refuseGit(root);
  let failure: unknown;
  let counts: { documents: number; chunks: number } | undefined;
  const graph = await runGraph(join(import.meta.dir, '../../graphs/apps/knowledge-bundle.yaml'), {
    quiet: true, deps: { root, inProcessHandlers: {
      'knowledge-bundle-index': async () => {
        try {
          counts = await indexBundle(root, 'bundle:' + name, devices);
          return { ok: true, outcome: 'ok', result: counts };
        } catch (error) {
          failure = error;
          return { ok: false, outcome: 'fail', result: 'Bundle refresh failed' };
        }
      },
    } },
  });
  if (failure) throw failure;
  if (graph.status !== 'done' || !counts) throw new Error('Bundle graph failed');
  return { ...counts, runId: graph.runId };
}
