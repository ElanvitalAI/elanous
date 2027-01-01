// The person uses the documents route against a disposable project, not the writer helpers.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'parse5';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';

type Element = { nodeName: string; attrs?: { name: string; value: string }[]; childNodes?: Element[] };
const files = {
  'docs/01-requirements.md': '# Requirements\n\n## REQ-3 Booking\nA person books a room.\n\n```mermaid\nflowchart TD\n  A[Choose] --> B[Book]\n```\n',
  'docs/02-ux.md': '# UX\n\nA screen uses REQ-3.\n',
  'docs/04-backend.md': '# Backend\n\nThe backend serves bookings.\n',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-OUT-FOR-DEVELOPERS',
  title: 'A person exports the project documents for a developer',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.developer-export', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'booking');
    const client = madeUp(folder, files);
    const response = await client.fetchResponse('/v1/design/docs?action=export', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ audience: 'developer' }),
    });
    check('developer export succeeds', response.ok, true);
    const markdownPath = join(folder, 'docs/export/booking.md');
    const htmlPath = join(folder, 'docs/export/booking.html');
    check('one markdown is made', existsSync(markdownPath), true);
    check('one HTML file is made', existsSync(htmlPath), true);
    if (existsSync(markdownPath)) {
      const markdown = readFileSync(markdownPath, 'utf8');
      const headings = [...markdown.matchAll(/^## (Requirements|UX|Backend)$/gmu)].map(match => match[1]);
      check('documents appear once in lane order', headings, ['Requirements', 'UX', 'Backend']);
      check('one requirement definition', [...markdown.matchAll(/^### REQ-3 Booking$/gmu)].length, 1); // not-policy: the fixture defines one requirement
      check('Mermaid fence remains source', markdown.includes('```mermaid\nflowchart TD\n  A[Choose] --> B[Book]\n```'), true);
    }
    if (existsSync(htmlPath)) {
      const html = readFileSync(htmlPath, 'utf8');
      const root = parse(html) as unknown as Element;
      const elements: Element[] = [];
      const visit = (node: Element) => { elements.push(node); node.childNodes?.forEach(visit); };
      visit(root);
      check('HTML contains a contents list', elements.some(e => e.nodeName === 'nav'), true);
      check('HTML shows the diagram as SVG', elements.some(e => e.nodeName === 'svg'), true);
      const external = elements.flatMap(e => (e.attrs ?? []).filter(a => ['href', 'src', 'xlink:href', 'action'].includes(a.name) && !a.value.startsWith('#')).map(a => a.value));
      check('HTML references no external address or file', external, []);
      check('HTML contains no executable scripts', elements.some(e => e.nodeName === 'script'), false);
    }
    for (const [path, text] of Object.entries(files)) check(`${path} stays source`, readFileSync(join(folder, path), 'utf8'), text);
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
