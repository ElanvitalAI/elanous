// Export supported project content without modifying source files.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, posix, resolve } from 'node:path';
import JSZip from 'jszip';
import { listDocs, readDoc, readPicture, TEXT_MOST } from '../doc-files.js';
import { picturesOf } from '../../embeds/markdown-still.js';
import type { PackFile, PackManifest } from './pack-format.js';

// Only fixed paths may enter here. Refuse symlinks at every component, including the file itself.
async function readFixed(root: string, path: string): Promise<Buffer | null> {
  let at = root;
  try {
    const parts = path.split('/');
    for (const [index, part] of parts.entries()) {
      at = join(at, part);
      const seen = await lstat(at);
      if (seen.isSymbolicLink() || (index < parts.length - 1 && !seen.isDirectory())) throw new Error(`Unsafe project path: ${path}`);
    }
    const handle = await open(at, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const seen = await handle.stat();
      if (!seen.isFile() || seen.size > TEXT_MOST) throw new Error(`Cannot export ${path}`);
      const bytes = await handle.readFile();
      if (bytes.length > TEXT_MOST) throw new Error(`Cannot export ${path}`);
      return bytes;
    } finally { await handle.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function writePack(folder: string, options: { out: string }): Promise<string> {
  const { MANIFEST_NAME, PROJECT_FORMAT, PROJECT_FORMAT_VERSION, PROJECT_MIME, writeManifest } = await import('./pack-format.js');
  const root = await realpath(folder), output = resolve(options.out);
  if (!(await stat(root)).isDirectory()) throw new Error('Project is not a folder');
  const listing = await listDocs(root);
  if (listing.more) throw new Error('Too many documents to export safely');
  const zip = new JSZip();
  // ZIP timestamps start in 1980; a fixed local date gives stable bytes on each host.
  const date = new Date(1980, 0, 1); // not-policy: earliest ZIP timestamp
  zip.file('mimetype', PROJECT_MIME, { date, compression: 'STORE' });
  const files: PackFile[] = [];
  const documents: { path: string; bytes: Buffer }[] = [];
  const pictures = new Set<string>();
  const add = (path: string, kind: string, bytes: Buffer, sha256: string) => {
    files.push({ path, kind, bytes: bytes.length, sha256 });
    documents.push({ path, bytes });
  };
  for (const file of listing.files) {
    const read = await readDoc(root, file.path);
    if (!read.ok) throw new Error(`Cannot export ${file.path}: ${read.reason}`);
    add(read.path, read.kind, read.bytes, read.version);
    if (read.kind === 'markdown' && read.text !== undefined) {
      for (const url of picturesOf(read.text)) {
        if (/^[a-z][a-z0-9+.-]*:|^[/#]/iu.test(url)) continue;
        try {
          const name = decodeURIComponent(url.split(/[?#]/u, 1)[0]!);
          const path = posix.normalize(posix.join(posix.dirname(read.path), name));
          // Match the document walk: dependency and generated directories are not project content.
          if (!path.split('/').some((part) => ['node_modules', 'dist', 'build', 'out', 'target', 'vendor', '__pycache__', 'venv'].includes(part))) pictures.add(path);
        } catch { /* malformed addresses are not local pictures */ }
      }
    }
  }
  for (const path of [...pictures].sort()) {
    const read = await readPicture(root, path);
    if (read.ok) add(path, 'picture', read.bytes, read.version);
    else if (read.reason !== 'gone' && read.reason !== 'not-a-document' && read.reason !== 'outside') throw new Error(`Cannot export picture ${path}: ${read.reason}`);
  }
  const architecture = await readFixed(root, 'docs/architecture.json');
  if (architecture) {
    try { JSON.parse(architecture.toString('utf8')); } catch { throw new Error('Invalid docs/architecture.json'); }
    add('docs/architecture.json', 'structure', architecture, createHash('sha256').update(architecture).digest('hex'));
  }
  const manifest: PackManifest = { format: PROJECT_FORMAT, formatVersion: PROJECT_FORMAT_VERSION, needs: [],
    project: { id: basename(root), name: basename(root), madeAt: '1980-01-01T00:00:00Z' },
    files, map: files.some((file) => file.path === 'docs/architecture.canvas') ? 'docs/architecture.canvas' : null,
    boards: files.filter((file) => file.kind === 'board').map((file) => file.path),
    structure: architecture ? 'docs/architecture.json' : null, collaboration: [], state: {},
    'left out': ['Private working state and design boards are not yet exported'], thumbnail: null };
  zip.file(MANIFEST_NAME, writeManifest(manifest), { date });
  for (const doc of documents) zip.file(doc.path, doc.bytes, { date, createFolders: false });
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE', platform: 'DOS' });
  const temp = join(dirname(output), `.${basename(output)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, bytes, { flag: 'wx' });
    // A hard link publishes the complete file atomically and never replaces an existing name.
    await link(temp, output);
  } finally { await rm(temp, { force: true }); }
  return output;
}
