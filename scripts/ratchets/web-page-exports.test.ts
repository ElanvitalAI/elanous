// A page file of the web app may export only the page and Next's own names. Anything else passes our tests and the root type
// check, and then stops the whole screen build (12-27: #60016 stopped main's; the bots page would have been the next).
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SPAWN_SYNC_MAX_BUFFER } from '../../src/util/spawn-sync-output.js';

const root = join(import.meta.dir, '../..');
const allowed = new Set(['default', 'metadata', 'viewport', 'generateMetadata', 'generateViewport', 'generateStaticParams',
  'dynamic', 'dynamicParams', 'revalidate', 'fetchCache', 'runtime', 'preferredRegion', 'maxDuration']);

/** The names a page file exports as values. Types leave no trace in the build and are fine. */
export function pageExports(source: string): string[] {
  return new Bun.Transpiler({ loader: 'tsx' }).scan(source).exports;
}
const extra = (source: string): string[] => pageExports(source).filter(name => !allowed.has(name));

test('the reader sees a second export, and leaves types alone', () => {
  expect(extra('export function Results() { return null; }\nexport default function Page() { return null; }')).toEqual(['Results']);
  expect(extra('export type Row = { a: 1 };\nexport const dynamic = "force-static";\nexport default () => null;')).toEqual([]);
});

test('no page of the web app exports anything but the page', () => {
  const listed = spawnSync('git', ['ls-files', '-z', '--', 'apps/pwa/src/app'], { maxBuffer: SPAWN_SYNC_MAX_BUFFER, cwd: root, encoding: 'utf8' });
  expect(listed.status).toBe(0);
  const pages = listed.stdout.split('\0').filter(path => /(^|\/)page\.tsx?$/.test(path));
  expect(pages).toContain("apps/pwa/src/app/chat/page.tsx");
  const wrong = pages.flatMap(path => extra(readFileSync(join(root, path), 'utf8')).map(name => `${path}: ${name} — move it to its own file`));
  expect(wrong).toEqual([]);
});
