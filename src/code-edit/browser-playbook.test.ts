import { describe, expect, test } from 'bun:test';
import { distillSitePlaybook } from './browser-playbook.js';

describe('site playbook distillation', () => {
  test('human correction supersedes the same site without affecting another site', () => {
    const playbook = distillSitePlaybook([
      { site: 'https://a.example', task: 'search', selector: '#old', outcome: 'success' },
      { site: 'https://b.example', task: 'search', selector: '#other', outcome: 'success' },
      { site: 'https://a.example', task: 'search', selector: '#failed', outcome: 'failure' },
    ], [{ site: 'https://a.example', task: 'search', selector: '#correct' }]);
    expect(playbook['https://a.example'].search).toEqual({ selector: '#correct', source: 'human' });
    expect(playbook['https://b.example'].search).toEqual({ selector: '#other', source: 'trajectory' });
  });
});
