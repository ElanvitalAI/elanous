// The command is the shipped entry; the project is made up and all links remain inert.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const command = new URL('../../../design/docs/out/doc-tree.ts', import.meta.url).pathname;
type Node = { type: string; value?: string; source?: string; sourceKind?: string; url?: string; checked?: boolean; colspan?: number; children?: Node[] };
type Answer = { tree: { title: string; children: Node[]; notes: { text: string }[] }; lost: Record<string, number> };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-OUT-NEUTRAL-TREE',
  title: 'A requirements document takes one neutral road to an export',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.out', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project');
    mkdirSync(join(folder, 'docs'), { recursive: true });
    const path = 'docs/requirements.md';
    const markdown = '# REQ-3 예약\n\n| 항목 | 설명 |\n| --- | --- |\n| 예약 | < |\n\n- [x] 확인\n\n주의[^one]\n\n[^one]: 사람에게 묻기\n\n![화면](screen.png)\n\n```mermaid\ngraph TD\n A-->B\n```\n';
    writeFileSync(join(folder, path), markdown);
    const form = ['tables', 'task lists', 'footnotes', 'pictures', 'diagrams', 'links', 'page breaks', 'folded sections', 'html fragments'];
    const run = async (file: string, notes: { text: string }[] = []): Promise<Answer | null> => {
      const child = Bun.spawn([process.execPath, command], { cwd: folder, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
      child.stdin.write(JSON.stringify({ folder, path: file, options: { notes }, form }));
      child.stdin.end();
      const [out, err, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (status !== 0) { failures.push(`command success: expected exit 0, saw ${status}: ${err}`); return null; }
      try { return JSON.parse(out) as Answer; } catch { failures.push(`JSON answer: expected object, saw ${out}`); return null; }
    };
    const answer = await run(path, [{ text: '첫 메모' }, { text: '둘째 메모' }]);
    if (answer) {
      const nodes = answer.tree.children;
      check('blocks in document order', nodes.map(n => n.type), ['heading', 'table', 'list', 'paragraph', 'footnote', 'paragraph', 'diagram']);
      check('heading and marked requirement', [answer.tree.title, nodes[0]?.children], ['REQ-3 예약', [{ type: 'id', value: 'REQ-3' }, { type: 'text', value: ' 예약' }]]);
      check('merged cell once', nodes[1]?.children?.[1]?.children?.map(c => c.colspan), [2, 1]);
      check('one checked task', nodes[2]?.children?.map(c => c.checked), [true]);
      check('one picture', nodes[5]?.children?.map(c => [c.type, c.url]), [['picture', 'screen.png']]);
      check('one diagram and source', [nodes[6]?.type, nodes[6]?.sourceKind, nodes[6]?.source], ['diagram', 'mermaid', 'graph TD\n A-->B']);
      check('two notes in order', answer.tree.notes, [{ text: '첫 메모' }, { text: '둘째 메모' }]);
      const all: Node[] = [];
      const visit = (node: Node) => { all.push(node); node.children?.forEach(visit); };
      nodes.forEach(visit);
      check('each requested document feature occurs once', ['heading', 'table', 'listItem', 'footnote', 'picture', 'diagram'].map(type => all.filter(node => node.type === type).length), [1, 1, 1, 1, 1, 1]); // not-policy: the fixture contains one of each
      check('only notes and merged cells lost', answer.lost, { notes: 2, 'merged cells': 1 });
    }
    check('document is unchanged', readFileSync(join(folder, path), 'utf8'), markdown);
    const edge = 'docs/edge.md';
    writeFileSync(join(folder, edge), '<table><thead><tr><th>제목</th></tr></thead><tbody><tr><td>첫 줄<br>둘째 | 셋째</td></tr></tbody></table>\n\n<div>안전한 글</div>\n');
    const other = await run(edge);
    if (other) {
      check('line break and pipe in cell', other.tree.children[0]?.children?.[1]?.children?.[0]?.children, [{ type: 'text', value: '첫 줄\n둘째 | 셋째' }]);
      check('HTML becomes text', other.tree.children[1], { type: 'htmlFragment', value: '안전한 글' });
      // This form does not carry raw HTML.
      const unsupported = Bun.spawn([process.execPath, command], { cwd: folder, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
      unsupported.stdin.write(JSON.stringify({ folder, path: edge, form: ['tables'] })); unsupported.stdin.end();
      const [output, err, status] = await Promise.all([new Response(unsupported.stdout).text(), new Response(unsupported.stderr).text(), unsupported.exited]);
      if (status !== 0) failures.push(`HTML loss command: expected exit 0, saw ${status}: ${err}`);
      else { try { check('HTML fragment count', (JSON.parse(output) as Answer).lost, { 'html fragments': 1 }); } catch { failures.push(`HTML loss answer: expected JSON, saw ${output}`); } }
    }
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
