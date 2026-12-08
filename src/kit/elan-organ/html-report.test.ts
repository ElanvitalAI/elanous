import { expect, test } from 'bun:test';
import { htmlFacts, narrativeFrom, renderReportTemplate } from './html-report.js';
import { parseAggregateSpec } from './aggregate-package.js';

test('ORGAN-HTML-REPORT template: escaped values · num/pct/label helpers · each with @number and else · if/unless', () => {
  const html = renderReportTemplate('{{t}}|{{num n}}|{{pct a b}}|{{pct a z}}|{{#each xs}}{{@number}}:{{label k}};{{else}}none{{/each}}|{{#each ys}}x{{else}}none{{/each}}|{{#if f}}Y{{else}}N{{/if}}{{#unless f}}U{{/unless}}|{{sub n a b}}|{{sub n t}}|{{xs.1.k}}|{{xs.length}}',
    { t: '<b>&"', n: 4500.5, a: 1, b: 3, z: 0, xs: [{ k: 'late' }, { k: 'other' }], ys: [], f: false }, { late: '지연' });
  expect(html).toBe('&lt;b&gt;&amp;&quot;|4,500.5|33.3|0|1:지연;2:other;|none|NU|4,496.5||other|2');
  expect(() => renderReportTemplate('{{#if a}}x', {})).toThrow('never closed');
  expect(() => renderReportTemplate('{{#each a}}x{{/if}}', {})).toThrow('closes');
});

test('ORGAN-HTML-REPORT read-back: a mark shown twice must agree · non-numbers and missing marks are problems', () => {
  const ok = htmlFacts('<b data-fact="n">1,200</b> <td data-fact="n"><i>1200</i></td> <span data-fact="m">x</span>', { n: 'n', m: 'm', k: 'k' });
  expect(ok.facts).toEqual({ n: 1200 });
  expect(ok.problems).toEqual(['m: data-fact="m" is not a number («x»)', 'k: no data-fact="k"']);
  expect(htmlFacts('<b data-fact="n">1</b><b data-fact="n">2</b>', { n: 'n' }).problems).toEqual(['n: data-fact="n" shows 1 ≠ 2']);
});

test('ORGAN-HTML-REPORT narrative: only string lines from an earlier node (JSON string or object) · capped · otherwise none', () => {
  expect(narrativeFrom('{"outcome":"ok","summary":"  one\\n line ","n":3}', 400)).toEqual({ summary: 'one line' });
  expect(narrativeFrom({ result: { narrative: { summary: 'x'.repeat(500) } } }, 400).summary!.length).toBe(400);
  expect(narrativeFrom('not json', 400)).toEqual({});
  expect(narrativeFrom(undefined, 400)).toEqual({});
});

test('ORGAN-HTML-REPORT spec: html read-back on a part · an each check names whole parts', () => {
  const base = { package: { id: 'p', title: 'P', parts: [
    { role: 'a', artifact: 'a.sheet', required: true }, { role: 'w', artifact: 'w.page', required: true, html: { facts: { n: 'n' } } }] },
  conflict: { site: 's', max_reassign: '$policies.one' } };
  const good = parseAggregateSpec({ ...base, checks: [{ id: 'c', label: 'L', left: 'w.page', op: 'eq', right: 'a.sheet', each: ['n'], owner: 'w' }] }, { one: 1 });
  expect(good.errors).toEqual([]);
  expect(good.spec!.package.parts[1]!.html).toEqual({ facts: { n: 'n' } });
  expect(good.spec!.checks[0]!.each).toEqual(['n']);
  const bad = parseAggregateSpec({ ...base, checks: [{ id: 'c', label: 'L', left: 'w.page.n', op: 'eq', right: 'x.sheet', each: ['n'], owner: 'w' }] }, { one: 1 });
  expect(bad.errors).toEqual(['aggregate.checks[0].left: expected a package part artifact (each)', 'aggregate.checks[0].right: expected a package part artifact (each)']);
});

test('nested marks and missing upstream bindings are explicit', async () => {
  const { bindData } = await import('./html-report.js');
  expect(htmlFacts('<div data-fact="outer"><span data-fact="inner">1,234</span></div>', { a: 'outer', b: 'inner' })).toEqual({ facts: { a: 1234, b: 1234 }, problems: [] });
  for (const binding of [{ facts: 'a.missing' }, { json: 'a.missing' }, { each: ['a.missing'] }])
    expect(() => bindData({ source: binding }, [])).toThrow('data.source: missing upstream artifact «a.missing»');
});

test('a part cannot declare both cells and html', () => {
  const raw = { package: { id: 'p', title: 'P', parts: [{ role: 'a', artifact: 'a.page', required: true, cells: { sheet: 's', key: 'k', row: 'r', facts: { n: 'n' } }, html: { facts: { n: 'n' } } }] }, checks: [], conflict: { site: 's', max_reassign: '$policies.one' } };
  expect(parseAggregateSpec(raw, { one: 1 }).errors).toEqual(['aggregate.package.parts[0]: cells and html cannot be combined']);
});

test('each comparison reports both values and declared operator', async () => {
  const { runAggregate } = await import('./aggregate-package.js');
  const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const raw = { package: { id: 'p', title: 'P', parts: [{ role: 'a', artifact: 'a.one', required: true }, { role: 'b', artifact: 'b.two', required: true }] }, checks: [{ id: 'c', label: 'C', left: 'a.one', right: 'b.two', op: 'lt', each: ['n'], owner: 'a' }], conflict: { site: 's', max_reassign: '$policies.one' } };
  const envelope = (id: string, role: string, n: number) => ({ apiVersion: 'elanous/elan-artifact@1' as const, id, kind: 'doc' as const, title: id, path: '/tmp/fake', producedBy: { elan: role, template: 't', role }, version: 1, facts: { n } });
  const r = await runAggregate({ spec: parseAggregateSpec(raw, { one: 1 }).spec!, parts: { a: [envelope('a.one', 'a', 1)], b: [envelope('b.two', 'b', 2)] }, root: mkdtempSync(join(tmpdir(), 'html-fu-')), runId: 'test' });
  expect(r.checks[0]!.detail).toBe('a.one lt b.two: n 1 lt 2');
});
