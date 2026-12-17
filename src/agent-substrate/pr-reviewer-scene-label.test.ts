// JUDGE-LANDED-HEAD-REVIEW-CARRY (b): a «world/SCENE» scene label is parsed — the scene survives as its bare id and the tag leaves
// the finding text (12-17: `[core scene=desktop/WIN-DIR-FSYNC-REST-relay-registration]` lost its scene on #46915 #46656 #46673 #46441).
import { describe, expect, it } from 'bun:test';
import { parseReviewResult } from './pr-reviewer.js';

describe('review finding scene label', () => {
  it('keeps a world-prefixed scene as its bare id and strips the tag', () => {
    const r = parseReviewResult('VERDICT: WARN\nMUST-FIX:\n- [core scene=desktop/WIN-DIR-FSYNC-REST-relay-registration] relay registration skips fsync\n');
    const f = r.findings?.find(x => x.text === 'relay registration skips fsync');
    expect(f?.class).toBe('core');
    expect(f?.scene).toBe('WIN-DIR-FSYNC-REST-relay-registration');
    expect(r.findings?.some(x => x.text.includes('[core scene='))).toBe(false);
  });
  it('still reads a bare scene id', () => {
    const r = parseReviewResult('VERDICT: WARN\nSHOULD-FIX:\n- [edge scene=win-git-autocrlf] keeps autocrlf\n');
    expect(r.findings?.find(x => x.text === 'keeps autocrlf')?.scene).toBe('win-git-autocrlf');
  });
});
