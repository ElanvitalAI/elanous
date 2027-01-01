import { screenWords } from '../../../../apps/pwa/src/lib/screen-words.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64325-PROOF',
  title: 'Document search and the first-document door keep their words',
  async run(ctx) {
    const actual = [
      screenWords('Search all documents', true),
      screenWords('Document search failed.', true),
      screenWords('Make the first document', true),
      screenWords('Search all documents', false),
      screenWords('Make the first document', false),
    ];
    const expected = ['모든 문서 검색', '문서 검색을 하지 못했습니다.', '첫 문서 만들기', 'Search all documents', 'Make the first document'];
    ctx.recorder.event('design.document.words', { actual, expected });
    return JSON.stringify(actual) === JSON.stringify(expected)
      ? { ok: true }
      : simWorldFailure(`document words: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  },
}];
