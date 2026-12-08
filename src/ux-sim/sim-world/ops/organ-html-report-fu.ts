// Exercise the delivered report and captain's actual aggregate graph in an isolated universe.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { organHtmlReportHandler } from '../../../kit/elan-organ/html-report.js';
import { parseAggregateSpec, runAggregate } from '../../../kit/elan-organ/aggregate-package.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORGAN-HTML-REPORT-FU', title: 'HTML report binding and read-back',
  async run(ctx) {
    const root = ctx.universeRoot; const pack = join(root, 'pack'); mkdirSync(pack, { recursive: true });
    writeFileSync(join(pack, 'page.html'), '<div data-fact="outer"><span data-fact="inner">{{num source.n}}</span></div>');
    const input = { artifact: 'w.page', path: 'page.html', template: 'page.html', data: { source: { facts: 'a.sheet' } }, facts: { n: 'outer', nested: 'inner' } };
    const context = { packRoot: pack, workdir: { runDir: root }, part: { role: 'w', upstream: [{ id: 'a.sheet', path: join(root, 'source.json'), facts: { n: 1234 } }] } };
    const invoke = (nodeInput: unknown, c: unknown) => organHtmlReportHandler({ nodeInput, input: { context: c }, outputs: {} } as never);
    const report = await invoke(input, context);
    const missing: string[] = [];
    for (const binding of [{ facts: 'a.absent' }, { json: 'a.absent' }, { each: ['a.absent'] }]) {
      const r = await invoke({ ...input, data: { source: binding } }, context);
      missing.push(String((r.result as { error?: string })?.error));
    }
    const file = join(root, 'bodies/html-report-1/artifacts/w.page.artifact.json');
    const envelope = JSON.parse(readFileSync(file, 'utf8')); envelope.path = join(root, 'bodies/html-report-1/artifacts/page.html');
    const raw = { package: { id: 'p', title: 'P', parts: [{ role: 'a', artifact: 'a.sheet', required: true }, { role: 'w', artifact: 'w.page', required: true, html: { facts: { n: 'outer', nested: 'inner' } } }] }, checks: [{ id: 'c', label: 'C', left: 'w.page', right: 'a.sheet', op: 'eq', each: ['n', 'nested'], owner: 'w' }], conflict: { site: 's', max_reassign: '$policies.one' } };
    const parsed = parseAggregateSpec(raw, { one: 1 });
    const combined = structuredClone(raw); Object.assign(combined.package.parts[1]!, { cells: { sheet: 's', key: 'k', row: 'r', facts: { n: 'n' } } });
    const errors = parseAggregateSpec(combined, { one: 1 }).errors;
    const source = { apiVersion: 'elanous/elan-artifact@1' as const, id: 'a.sheet', kind: 'doc' as const, title: 'sheet', path: join(root, 'source.json'), producedBy: { elan: 'a', template: 't', role: 'a' }, version: 1, facts: { n: 1234, nested: 1234 } };
    const result = await runAggregate({ spec: parsed.spec!, parts: { a: [source], w: [envelope] }, root, runId: 'html-fu' });
    const observed = { outcome: report.outcome, facts: { n: envelope.facts.n, nested: envelope.facts.nested }, missing, errors, aggregate: result.outcome, detail: result.checks[0]?.detail };
    const expected = { outcome: 'ok', facts: { n: 1234, nested: 1234 }, missing: ['data.source: missing upstream artifact «a.absent»', 'data.source: missing upstream artifact «a.absent»', 'data.source: missing upstream artifact «a.absent»'], errors: ['aggregate.package.parts[1]: cells and html cannot be combined'], aggregate: 'package-ok', detail: 'w.page eq a.sheet: n 1234 eq 1234 · nested 1234 eq 1234' };
    ctx.recorder.event('report-check', observed);
    const ok = JSON.stringify(observed) === JSON.stringify(expected);
    return ok ? { ok: true } : { ok: false, reason: 'Report verification mismatch', diff: JSON.stringify({ observed, expected }) };
  },
}];
