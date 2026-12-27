import { parseUnionSpec, type UnionRow } from '../../../kit/union-spec/schema.js';
import type { SimWorldScenario } from '../types.js';

const base = `apiVersion: elanous/v1
kind: Union
metadata: { name: line-proof }
spec:
  goal: Check diagnostics
  scope: { paths: [src/kit/**], risk: low }
  bodies:
    editor:
      needs:
        verbs: [make]
        level: L2a
        brain: code
      only: [subagent]
  topology:
    pattern: teammates
    captain: { body: editor }
    roles:
      - name: make
        body: editor
      - name: verify
        body: editor
`;
const line = (text: string, needle: string) => text.split('\n').findIndex(s => s.includes(needle)) + 1;
const role = (key: string) => base + `        ${key}: missing\n`;
const wall = (verb: string, duration: string) => base.replace('verbs: [make]', `verbs: [${verb}]`).replace('  topology:', `  budgets:\n    wall: ${duration}\n  topology:`);
const compact = (r: UnionRow) => ({ path: r.path, line: r.line, code: r.code, first: r.fix?.[0] });
const expectedRole = (key: string): ReturnType<typeof compact> => ({ path: `/spec/topology/roles/1/${key}`, line: line(role(key), `${key}:`), code: 'lint', first: undefined });
const expectedVerb = (text: string): ReturnType<typeof compact> => ({ path: '/spec/bodies/editor/needs/verbs', line: line(text, 'verbs:'), code: 'lint', first: 'make' });
const expectedWall = (text: string): ReturnType<typeof compact> => ({ path: '/spec/budgets/wall', line: line(text, 'wall:'), code: 'schema', first: undefined });

function check(part: string): string[] {
  const failures: string[] = [];
  const compare = (name: string, actual: unknown, expected: unknown) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${part} ${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
  };
  const inspect = (name: string, text: string, expected: ReturnType<typeof compact>[]) => {
    const result = parseUnionSpec(text);
    compare(name, Array.isArray(result) ? result.map(compact) : 'parsed', expected);
  };
  const both = wall('mak', '0s'), verb = wall('mak', '1s'), zero = wall('make', '0s');
  inspect('handoffTo second role', role('handoffTo'), [expectedRole('handoffTo')]);
  inspect('independentOf second role', role('independentOf'), [expectedRole('independentOf')]);
  inspect('wall and verb', both, [expectedWall(both), expectedVerb(both)]);
  inspect('unknown verb', verb, [expectedVerb(verb)]);
  inspect('zero wall', zero, [expectedWall(zero)]);
  for (const [wrong, fix] of [['mak', 'make'], ['researh', 'research'], ['verif', 'verify'], ['watc', 'watch'], ['remembr', 'remember']]) {
    const text = wall(wrong!, '1s');
    inspect(`one wrong verb ${wrong}`, text, [{ ...expectedVerb(text), first: fix }]);
  }
  const empty = parseUnionSpec('');
  compare('empty rejected', empty, [{ path: '/', code: 'schema', line: 1, message: 'must be object' }]);
  const valid = parseUnionSpec(wall('make', '1s'));
  compare('ordinary valid spec parsed', !Array.isArray(valid), true);
  return failures;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50387', title: 'Union diagnostics name the affected field and report independent errors',
  async run() {
    const failures = ['C1', 'E1', 'U1'].flatMap(check);
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
