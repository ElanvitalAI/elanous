import { describe, expect, mock, test } from 'bun:test';
import type { JevAnswer, JevRequest } from '../../src/decide/jev.js';
import { jevSite, readJevSites, type JevDecideDeps } from '../../src/kit/jev-decide/index.js';
import { resolveAutoRoute } from '../../src/model-tier/auto-route.js';
import { lookupLlmTierSpec } from '../../src/model-tier/llm-tier-map.js';
import { classifyTierHeuristic, routeTierJev } from '../../src/model-tier/task-router.js';

const input = { text: 'Could you help put together an agenda for the team offsite next month?', kind: 'chat' } as const;
const siteId = 'model-tier.task-tier';
const endpoint = 'http://127.0.0.1:1234/jev';
const fallback = { ...classifyTierHeuristic(input), source: 'fallback' as const };
const access = { endpoint, endpointSource: 'config' as const, key: 'test-key', model: 'test-jev' };
const reply = (answer: Omit<JevAnswer, 'type'>) => ({
  model: access.model,
  answers: { tier: { type: 'choice' as const, ...answer } },
});

describe('Jev task-tier routing', () => {
  test('ambiguous chat uses the five-choice site and maps its probability and tier through auto-route', async () => {
    const fetchJev = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as JevRequest;
      expect(request.state).toEqual(input);
      expect(request.questions.tier).toMatchObject({ type: 'choice' });
      expect(Object.keys(request.questions.tier.criteria ?? {})).toEqual(['budget', 'balanced', 'better', 'best', 'loaded']);
      expect(init?.redirect).toBe('error');
      return Response.json(reply({ probabilities: { better: 0.08, loaded: 0.92 } }));
    });
    const route = await resolveAutoRoute(input, {
      provider: 'anthropic',
      useJev: true,
      jevDeps: {
        peekEndpoint: () => endpoint,
        resolveAccess: () => ({ ok: true, access }),
        fetch: fetchJev as unknown as typeof fetch,
        log: () => {},
      },
    }, { enabled: true });
    expect(fetchJev).toHaveBeenCalledTimes(1);
    expect(fetchJev.mock.calls[0][0]).toBe(endpoint);
    expect(route).toMatchObject({
      tier: 'loaded', source: 'llm', confidence: 0.92,
      model: lookupLlmTierSpec('anthropic', 'loaded').model,
    });
  });

  test('confident heuristics and disabled auto-route skip Jev', async () => {
    const transport = mock(async () => reply({ probabilities: { loaded: 1 } }));
    const confident = { text: 'Summarize this article' };
    expect(await routeTierJev(confident, { transport })).toEqual(classifyTierHeuristic(confident));
    expect(await resolveAutoRoute(input, {
      provider: 'anthropic', useJev: true, jevDeps: { transport },
    })).toBeNull();
    expect(transport).not.toHaveBeenCalled();
  });

  test('member egress blocks remote endpoints before resolving credentials, even with an HQ site override', async () => {
    const builtIn = readJevSites();
    const site = jevSite(siteId, builtIn);
    const resolveAccess = mock(() => ({ ok: true as const, access }));
    const callJev = mock(async () => reply({ probabilities: { loaded: 1 } }));
    const log = mock((_event: string, _data: Record<string, unknown>) => {});
    expect(await routeTierJev(input, {
      table: { ...builtIn, sites: { ...builtIn.sites, [siteId]: { ...site, audience: 'hq-seat' } } },
      peekEndpoint: () => 'https://example.com/jev',
      resolveAccess,
      callJev,
      log,
    })).toEqual(fallback);
    expect(resolveAccess).not.toHaveBeenCalled();
    expect(callJev).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('call', expect.objectContaining({
      usageSite: siteId, audience: 'member', reason: 'egress-not-allowed',
    }));
  });

  test('applies the site probability threshold and falls back on invalid or failed responses', async () => {
    const site = jevSite(siteId, readJevSites());
    const classify = (answer: Omit<JevAnswer, 'type'>) => routeTierJev(input, {
      transport: async () => reply(answer), log: () => {},
    });
    expect(await classify({ probabilities: { loaded: site.threshold } })).toMatchObject({
      tier: 'loaded', confidence: site.threshold, source: 'llm',
    });
    expect(await classify({ probabilities: { loaded: site.threshold - 0.01 } })).toEqual(fallback);
    expect(await classify({ choice: 'loaded' })).toEqual(fallback);
    expect(await classify({ probabilities: { unknown: 0.99 } })).toEqual(fallback);
    expect(await routeTierJev(input, {
      transport: async () => { throw new Error('offline'); }, log: () => {},
    })).toEqual(fallback);
  });

  test('aborts a stalled request at the four-second deadline and falls back', async () => {
    const site = jevSite(siteId, readJevSites());
    expect(site.timeoutMs).toBe(4000);
    let signal: AbortSignal | undefined;
    const log = mock((_event: string, _data: Record<string, unknown>) => {});
    const transport: JevDecideDeps['transport'] = (_request, requestSignal) => {
      signal = requestSignal;
      return new Promise(() => {});
    };
    const start = performance.now();
    expect(await routeTierJev(input, { transport, log })).toEqual(fallback);
    expect(performance.now() - start).toBeGreaterThanOrEqual(site.timeoutMs);
    expect(signal?.aborted).toBe(true);
    expect(log).toHaveBeenCalledWith('call', expect.objectContaining({ usageSite: siteId, reason: 'timeout' }));
  }, 7000);
});
