import { describe, expect, test } from 'bun:test';
import { parse } from 'yaml';
import { listTemplateCatalog } from './workflow-templates.js';

describe('find-the-cause-together template', () => {
  test('the shipped catalog exposes a manual union template with evidence and uncertainty instructions', () => {
    const entry = listTemplateCatalog().find((item) => item.id === 'find-the-cause-together');
    expect(entry).toBeDefined();
    expect(entry!.title).toBe('왜 이렇게 됐는지 같이 찾기');
    expect(entry!.description).toContain('Find the cause together');
    const workflow = parse(entry!.yaml);
    expect(workflow.name).toBe('find-the-cause-together');
    expect(workflow.nodes).toHaveLength(2);
    expect(workflow.nodes[0].manualTrigger.description).toContain('2~5');
    const investigate = workflow.nodes[1];
    expect(investigate.call).toBe('union:group-chat@^1');
    expect(investigate.depends_on).toEqual(['input']);
    expect(investigate.arguments).toContain('$ARGUMENTS');
    expect(investigate.arguments).toContain('서로 다른 자료 두 개 이상');
    expect(investigate.arguments).toContain('인용과 문서명 및 쪽·행');
    expect(investigate.arguments).toContain('반대되는 근거');
    expect(investigate.arguments).toContain('무엇이 부족한지');
    expect(investigate.arguments).toContain('외부로 전송하지 말고');
  });
});
