// DESKTOP-NOTICED-CROSS-PROJECT — Home scene: project A (invoice) work, project B (payroll) open → the Noticed panel the person
// sees (rendered from the real component), the lines the client helpers say, and what Use / Ignore send to the daemon.
import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { NoticedPanel } from '@/components/home/NoticedPanel';
import { actOnNoticed, failedSources, homePath, noticedEvidence, noticedHeadline, type HomeBody, type HomeNoticed } from './desktop-home';

const item: HomeNoticed = {
  id: 'cp-1',
  title: '[invoice → payroll] 선행 결정 제안',
  proposal: 'invoice 프로젝트(codex)의 선행 결정을 payroll 맥락(excel, payroll, csv)에 적용 검토',
  category: 'decision',
  matchedTerms: ['excel', 'payroll', 'csv', 'export'],
  sourceProject: { name: 'invoice' },
  targetProject: { name: 'payroll', id: 'proj-payroll' },
  evidence: { source: 'codex', excerpt: 'Decision: Excel payroll CSV export requires UTF-8 BOM to prevent corruption.' },
};
const panel = (over: Partial<Parameters<typeof NoticedPanel>[0]> = {}) => renderToStaticMarkup(
  <NoticedPanel items={[item]} source="cross-project-memory" ok busy={null} error={null} onUse={() => undefined} onIgnore={() => undefined} {...over} />,
);

test('Noticed scene: one suggestion names source → target, shows an evidence line, and offers Use / Show / Ignore', () => {
  const html = panel();
  expect(html).toContain('Noticed across your projects');
  expect(html).toContain('invoice → payroll · An earlier decision');
  expect(html).toContain('Codex in invoice · matches excel, payroll, csv, export');
  expect(html).toContain('Use in payroll');
  expect(html).toContain('>Show<');
  expect(html).toContain('>Ignore<');
  expect(html).not.toContain('UTF-8 BOM'); // the excerpt opens with Show
  const opened = panel({ initiallyShown: new Set(['cp-1']) });
  expect(opened).toContain('UTF-8 BOM to prevent corruption');
  expect(opened).toContain('>Hide<');
  expect(noticedHeadline(item)).toBe('invoice → payroll · An earlier decision');
  expect(noticedEvidence(item)).toBe('Codex in invoice · matches excel, payroll, csv, export');
  // Optional: PNG scene capture input for the evidence folder (HAND_SCENE_DIR=<dir> bun test …).
  const dir = process.env.HAND_SCENE_DIR;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    const css = 'body{font-family:-apple-system,sans-serif;max-width:720px;margin:32px auto;color:#111}section{margin:0}h2{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#666}ul{list-style:none;padding:0}li{border:1px solid #ddd;border-radius:10px;padding:12px;margin:8px 0}button{margin-right:8px;padding:4px 10px;border:1px solid #ccc;border-radius:6px;background:#fff}p{margin:2px 0}blockquote{border-left:2px solid #ccc;margin:8px 0;padding-left:8px;color:#555}';
    writeFileSync(join(dir, 'noticed-before.html'), `<meta charset="utf-8"><style>${css}</style>${html}`);
    writeFileSync(join(dir, 'noticed-show.html'), `<meta charset="utf-8"><style>${css}</style>${opened}`);
    writeFileSync(join(dir, 'noticed-used.html'), `<meta charset="utf-8"><style>${css}</style>${panel({ used: new Set(['cp-1']) })}`);
    writeFileSync(join(dir, 'noticed-empty.html'), `<meta charset="utf-8"><style>${css}</style>${panel({ items: [] })}`);
  }
});

test('Noticed scene: Use needs an open target project; after Use the card says where it went; empty and failed panels are honest', () => {
  expect(panel({ items: [{ ...item, targetProject: { ...item.targetProject, id: null } }] })).toContain('disabled=""');
  expect(panel({ used: new Set(['cp-1']) })).toContain('Added to payroll');
  expect(panel({ items: [] })).toContain('Nothing noticed yet.');
  expect(panel({ items: [], source: null })).toContain('does not look across projects');
  expect(panel({ items: [], ok: false })).toContain('Suggestions could not load.');
  expect(panel({ error: 'payroll is not an open project' })).toContain('payroll is not an open project');
  const home = { noticed: { source: 'cross-project-memory', ok: false, items: [], total: 0, error: 'x' }, needsYou: { source: 'decisions', ok: true, items: [], total: 0 },
    working: { workers: { source: 'w', ok: true, items: [], total: 0 }, elans: { source: 'e', ok: true, items: [], total: 0 } } } as unknown as HomeBody;
  expect(failedSources(home)).toEqual(['cross-project-memory']);
});

test('Noticed scene: Use and Ignore POST the id and action to the daemon; a refusal surfaces its one-line reason', async () => {
  const calls: Array<{ path: string; body: unknown }> = [];
  const ok = async (path: string, init?: RequestInit) => { calls.push({ path, body: JSON.parse(String(init?.body)) }); return new Response('{}', { status: 200 }); };
  await actOnNoticed(ok, 'cp-1', 'use', 'proj-payroll');
  await actOnNoticed(ok, 'cp-1', 'ignore');
  expect(homePath('proj payroll')).toBe('/v1/desktop/home?project=proj%20payroll');
  expect(homePath(null)).toBe('/v1/desktop/home');
  expect(calls).toEqual([
    { path: '/v1/desktop/noticed', body: { id: 'cp-1', action: 'use', projectId: 'proj-payroll' } },
    { path: '/v1/desktop/noticed', body: { id: 'cp-1', action: 'ignore' } },
  ]);
  const refuse = async () => new Response(JSON.stringify({ error: 'payroll is not an open project' }), { status: 409 });
  await expect(actOnNoticed(refuse, 'cp-1', 'use')).rejects.toThrow('payroll is not an open project');
  await expect(actOnNoticed(async () => new Response('x', { status: 500 }), 'cp-1', 'use')).rejects.toThrow('Could not use this suggestion (500).');
});
