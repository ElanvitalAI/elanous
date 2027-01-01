// The page build refuses these, and nothing at the gate builds the pages (12-31: an import above 'use client' stopped main's for half an hour).
// Every fault below was refused by the page's own Next.js, every pass was built by it, one at a time in a small app.
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { directives, pageBuildFaults, routeFaults, said, walkPages } from './web-page-build.js';

const ROOT = join(import.meta.dir, '../..');
const lines = (text: string, file = 'a.tsx'): string[] => directives(file, text).faults.map(({ line, why }) => `${line} ${why}`);

test('the tree has nothing the page build refuses', () => {
  const { files, faults } = pageBuildFaults(ROOT);
  expect(files.size).toBeGreaterThan(200); // it did look
  expect([...files].some((file) => file.startsWith('src/'))).toBe(true); // and at the parts outside apps/pwa too
  expect(said(faults)).toEqual([]);
});

test('a directive below other code is refused with its line and the way out', () => {
  expect(lines("import { moreParts } from './more';\n'use client';\n\n// EVENT-RULES\nexport const a = moreParts;\n")).toEqual([
    "2 'use client' stands below other code, and Next.js refuses that: write it as the first statement of the file, above every import."]);
  expect(lines("import type { A } from './a';\n'use client';\n")).toHaveLength(1);
  expect(lines("export const a = 1;\n'use client';\n'use server';\n").map((line) => line.slice(0, 14))).toEqual(["2 'use client'", "3 'use server'"]);
  expect(lines("('use client');\nexport const a = 1;\n")).toEqual([expect.stringContaining('stands in parentheses')]);
  expect(lines("'use client';\n'use server';\n")).toEqual([expect.stringContaining('keep one of them')]);
  expect(lines("export async function go() {\n  const a = 1;\n  'use server';\n  return a;\n}\n")).toEqual([expect.stringMatching(/^3 'use server'.*first statement of the function/)]);
  expect(lines("#!/usr/bin/env bun\n'use client';\n")).toEqual([expect.stringContaining("a '#!' line stands above")]);
});

test('comments, another directive, and the same words inside a text are allowed', () => {
  const client = ["'use client';\n", '"use client"\nexport const a = 1;\n', "// why\n/* and\n more */\n'use client';\n", "'use strict';\n'use client';\n", "'use client';\n// 'use client' stands first\nexport const a = \"'use client'\";\n"];
  for (const text of client) expect({ text, ...directives('a.tsx', text) }).toEqual({ text, client: true, server: false, faults: [] });
  const none = ["// 'use client';\nexport const a = 1;\n", "import a from './a';\nexport const b = `\n'use client';\n${a}`;\n", "const a = ['use client', 'use server'];\nsay('use client');\n", '`use client`;\n', "export function P() { 'use client'; return null; }\n", '#!/usr/bin/env bun\nexport const a = 1;\n'];
  for (const text of none) expect({ text, ...directives('a.tsx', text) }).toEqual({ text, client: false, server: false, faults: [] });
});

const APP = 'apps/pwa/src/app/', PAGE = 'export default function P() { return null; }\n', PARAMS = "export const generateStaticParams = () => [{ id: '1' }];\n";
const routes = (files: Record<string, string>): string[] => routeFaults(new Map(Object.entries(files).map(([file, text]) => [APP + file, text]))).map(({ file, line, why }) => `${file.slice(APP.length)}:${line} ${why}`);

test('a layout, a route and a client page with an export Next does not take', () => {
  expect(routes({ 'layout.tsx': `export const metadata = {};\nexport const Extra = 1;\nexport type Fine = 1;\n${PAGE}`, 'r/route.ts': "export const dynamic = 'force-static';\nexport const GET = () => new Response('a');\nexport const helper = 1;\n" })).toEqual([
    'layout.tsx:2 a layout file may not export «Extra»: move it to its own file.', 'r/route.ts:3 a route file may not export «helper»: move it to its own file.']);
  expect(routes({ 'page.tsx': `'use client';\nexport const metadata = {};\n${PAGE}` })).toEqual([expect.stringMatching(/^page.tsx:2 «metadata» cannot be exported beside 'use client'/)]);
  expect(routes({ 'page.tsx': `'use client';\nexport const dynamic = 'force-static';\n${PAGE}` })).toEqual([]);
  expect(routes({ 'page.tsx': `export const metadata = {};\nexport const generateMetadata = () => ({});\n${PAGE}` })).toHaveLength(1);
  expect(routes({ 'page.tsx': 'export {};\n', 'error.tsx': PAGE })).toEqual(['page.tsx:1 the file has no default export: export its component as default.', "error.tsx:1 Next.js takes this file only as a client part: write 'use client' as its first statement."]);
});

test('what needs a server behind the page, and two pages at one address', () => {
  expect(routes({ 'page.tsx': `export const dynamic = 'force-dynamic';\n${PAGE}`, 'r/route.ts': 'export function GET() { return new Response(); }\n' })).toEqual([expect.stringMatching(/^page.tsx:1 .*«force-dynamic»/), expect.stringMatching(/^r\/route.ts:1 .*force-static/)]);
  expect(routes({ '[id]/page.tsx': PAGE })).toEqual([expect.stringContaining('«generateStaticParams»')]);
  expect(routes({ '[id]/page.tsx': PARAMS + PAGE, 'b/[id]/page.tsx': `'use client';\n${PAGE}`, 'b/[id]/layout.tsx': PARAMS + PAGE })).toEqual([]);
  expect(routes({ '(a)/z/page.tsx': PAGE, '(b)/z/page.tsx': PAGE })).toEqual([expect.stringContaining(`already belongs to ${APP}(a)/z/page.tsx`)]);
});

const walk = (files: Record<string, string>): string[] => {
  const all = new Map(Object.entries(files).map(([file, text]) => [file.startsWith('src/') ? file : `apps/pwa/src/${file}`, text]));
  return walkPages(['apps/pwa/src/app/page.tsx'], new Set(all.keys()), new Set(['react', 'react-dom', 'next', 'server-only']), (file) => all.get(file)!).faults.map(({ file, line, why }) => `${file.replace('apps/pwa/src/', '')}:${line} ${why}`);
};
const HOOK = "import { useMemo,\n  useState } from 'react';\nexport const C = () => { useMemo(() => 1, []); return useState(1)[0]; };\n";

test('a hook in a server part, and a server module in a client part, wherever it lies', () => {
  const page = "import { C } from '@/c';\nexport default C;\n";
  expect(walk({ 'app/page.tsx': page, 'c.tsx': HOOK })).toEqual(["c.tsx:2 «useState» works in the browser only, and the page takes this file as a server part: write 'use client' as its first statement."]);
  expect(walk({ 'app/page.tsx': `'use client';\n${page}`, 'c.tsx': HOOK })).toEqual([]);
  expect(walk({ 'app/page.tsx': page, 'c.tsx': `'use client';\n${HOOK}` })).toEqual([]);
  expect(walk({ 'app/page.tsx': page, 'c.tsx': "import { useState, type Component } from 'react';\nexport const C = (p: { a?: Component }) => p && null;\n" })).toEqual([]);
  const deep = { 'c.tsx': "'use client';\nexport { C } from '../../../src/d.js';\n", 'src/d.ts': "import { cookies } from 'next/headers';\nexport const C = () => cookies();\n" };
  expect(walk({ 'app/page.tsx': page, ...deep })).toEqual([expect.stringMatching(/^src\/d.ts:1 «next\/headers» works on a server only/)]);
  expect(walk({ 'app/page.tsx': "import dynamic from 'next/dynamic';\nexport default dynamic(() => import('@/c'),\n  { ssr: false });\n", 'c.tsx': `'use client';\n${PAGE}` })).toEqual([expect.stringMatching(/^app\/page.tsx:3 «ssr: false»/)]);
  expect(walk({ 'app/page.tsx': page, 'c.tsx': "'use server';\nexport async function C() { return null; }\n" })).toEqual([expect.stringContaining("'use server' is refused")]);
});

test('an import that leads nowhere', () => {
  expect(walk({ 'app/page.tsx': `import { a } from '@/Gone';\nimport b from 'left-pad/x';\nimport type { T } from './types-only';\nimport 'node:fs';\nexport default (p: T) => [a, b, p];\n`, 'gone.ts': 'export const a = 1;\n' })).toEqual([
    'app/page.tsx:1 there is no file «@/Gone», with exactly these letters, in the tree: add it or correct the import.', 'app/page.tsx:2 the package «left-pad» is not installed with the page: add it to apps/pwa/package.json and its bun.lock.']);
});
