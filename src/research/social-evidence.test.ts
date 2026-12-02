import { expect, test } from 'bun:test';
import type { ResearchEvidenceEnvelope } from '../auto-research/question-ladder-contract.js';
import {
  mergeSocialEvidencePreservingNotes,
  mergeSocialHitsPreservingNotes,
  socialEvidence,
} from './social-evidence.js';

test('Reddit search evidence is published before an X post body fetch settles', async () => {
  const controller = new AbortController();
  const redditUrl = 'https://www.reddit.com/r/stocks/comments/2027/market/';
  let redditPublished!: () => void;
  const ready = new Promise<void>(resolve => { redditPublished = resolve; });
  let postFetchStarted!: () => void;
  const postStarted = new Promise<void>(resolve => { postFetchStarted = resolve; });
  const published: string[] = [];
  const pending = socialEvidence('2027 market sentiment', 'q1', {
    signal: controller.signal,
    search: async ({ allow_domains }) => ({ hits: [{
      url: allow_domains[0] === 'reddit.com' ? redditUrl : 'https://x.com/market/post/27',
      title: 'investor view', snippet: 'cautious outlook', engine: 'grok',
    }] }),
    fetchPost: async (_url, signal) => new Promise((_resolve, reject) => {
      postFetchStarted();
      signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    }),
    onPlatformEvidence: (evidence, platform) => {
      published.push(...evidence.map(item => item.source));
      if (platform === 'reddit') redditPublished();
    },
  });
  await Promise.all([ready, postStarted]);
  expect(published).toContain(redditUrl);
  controller.abort();
  const result = await pending;
  expect(result.evidence.map(item => item.source)).toContain(redditUrl);
});

test('WEBCHAT-SOCIAL-NOTE-MERGE-FU: preserves distinct Grok notes sharing the same URL while deduplicating identical notes', async () => {
  const sharedUrl = 'https://x.com/analyst/status/9001';
  const result = await socialEvidence('semiconductor sentiment', 'q-notes', {
    search: async ({ allow_domains }) => {
      if (allow_domains[0] === 'reddit.com') return { hits: [] };
      return {
        hits: [
          { url: sharedUrl, title: 'Note A', snippet: 'HBM supply tight through Q3', engine: 'grok' },
          { url: sharedUrl, title: 'Note B', snippet: 'Foundry margins pressured by capex', engine: 'grok' },
          { url: sharedUrl, title: 'Note A', snippet: 'HBM   supply tight through Q3', engine: 'grok' },
        ],
      };
    },
  });

  const xEvidence = result.evidence.filter((e) => e.source === sharedUrl);
  expect(xEvidence.length).toBe(2);
  expect(xEvidence[0]?.content).toContain('HBM supply tight through Q3');
  expect(xEvidence[1]?.content).toContain('Foundry margins pressured by capex');
  expect(result.section).toContain('HBM supply tight through Q3');
  expect(result.section).toContain('Foundry margins pressured by capex');
});

test('WEBCHAT-SOCIAL-NOTE-MERGE-FU: deadline batch Map merge preserves all distinct notes for the same URL', () => {
  const url = 'https://x.com/macro/status/42';
  const observedAt = new Date(1_800_000_000_000).toISOString();
  const batchA: ResearchEvidenceEnvelope[] = [
    {
      questionId: 'q1',
      sourceKind: 'social-search:x:grok',
      source: url,
      observedAt,
      content: 'Note 1: rate cut odds rose after CPI print',
      outcome: 'complete',
      truncated: true,
    },
  ];
  const batchB: ResearchEvidenceEnvelope[] = [
    {
      questionId: 'q1',
      sourceKind: 'social-search:x:grok',
      source: url,
      observedAt,
      content: 'Note 2: yield curve steepening cited by bond desks',
      outcome: 'complete',
      truncated: true,
    },
    {
      questionId: 'q1',
      sourceKind: 'social-search:x:grok',
      source: url,
      observedAt,
      content: 'Note 1: rate cut odds rose after CPI print',
      outcome: 'complete',
      truncated: true,
    },
  ];

  const merged = mergeSocialEvidencePreservingNotes([batchA, batchB]);
  expect(merged.length).toBe(2);
  expect(merged.map((e) => e.content)).toEqual([
    'Note 1: rate cut odds rose after CPI print',
    'Note 2: yield curve steepening cited by bond desks',
  ]);

  const hitMerged = mergeSocialHitsPreservingNotes(
    [
      { url, title: 'T1', snippet: 'First note' },
      { url, title: 'T2', snippet: 'Second note' },
      { url: 'https://example.org/off-domain', title: 'Off', snippet: 'Ignored' },
    ],
    ['x.com'],
    2,
  );
  expect(hitMerged.length).toBe(2);
});
