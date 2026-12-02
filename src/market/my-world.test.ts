// MARKET-CORE-MY-WORLD (0.4.9 P1): unit tests for "My World" screen model
// (machines · agents · keys · costs) and proof-gated public savings metrics.
import { describe, expect, test } from 'bun:test';
import {
  buildMyWorldScreen,
  gateSavingsMetrics,
  renderMyWorldScreen,
} from './my-world.js';

const VALID_SHA = 'a'.repeat(64);

describe('MARKET-CORE-MY-WORLD ("My World" screen & proof-gated savings)', () => {
  test('hides savings numbers before verification proof and reveals them only with a verified receipt', () => {
    const unverified = gateSavingsMetrics({
      estimatedCostSavedUsd: 142.5,
      estimatedHoursSaved: 18.4,
      proof: null,
    });
    expect(unverified.proofStatus).toBe('unverified');
    expect(unverified.publishable).toBe(false);
    expect(unverified.costSavedUsd).toBeNull();
    expect(unverified.hoursSaved).toBeNull();
    expect(unverified.displayLine).not.toContain('142.5');
    expect(unverified.displayLine).toContain('pending verified measurement proof');

    const verified = gateSavingsMetrics({
      estimatedCostSavedUsd: 142.5,
      estimatedHoursSaved: 18.4,
      proof: {
        command: 'elanous cost proof --window 7d',
        measuredWindowDays: 7,
        sha256: VALID_SHA,
        verified: true,
      },
    });
    expect(verified.proofStatus).toBe('verified');
    expect(verified.publishable).toBe(true);
    expect(verified.costSavedUsd).toBe(142.5);
    expect(verified.hoursSaved).toBe(18.4);
    expect(verified.displayLine).toContain('$142.50 saved');
    expect(verified.displayLine).toContain('18.4h saved');
  });

  test('renders machines, agents, keys, costs, and proof-gated savings and rejects raw secrets in key slots', () => {
    const screen = buildMyWorldScreen({
      machines: [
        { id: 'studio-mac', platform: 'macos', status: 'ready' },
        { id: 'home-linux', platform: 'linux', status: 'ready' },
      ],
      agents: [
        { id: 'llm-cost-guardian', name: 'LLM Cost Guardian', kpiStatus: 'healthy', securityBadge: 'strict-4/4' },
        { id: 'task-butler', name: 'Task Butler', kpiStatus: 'healthy', securityBadge: 'strict-4/4' },
      ],
      keys: [
        { id: 'primary-sub', provider: 'subscription-a', billingMode: 'subscription', configured: true },
        { id: 'backup-api', provider: 'provider-b', billingMode: 'api-credit', configured: true },
      ],
      costs: { periodDays: 7, paidCreditUsd: 4.2, subscriptionUtilizationPct: 84 },
      savings: { estimatedCostSavedUsd: 38.0, estimatedHoursSaved: 6.5 },
    });

    const rendered = renderMyWorldScreen(screen);
    expect(rendered).toContain('Machines: 2/2 ready');
    expect(rendered).toContain('Agents: 2/2 healthy');
    expect(rendered).toContain('Keys: 2/2 configured');
    expect(rendered).toContain('$4.20 paid credits');
    expect(rendered).toContain('pending verified measurement proof');
    expect(rendered).not.toContain('38.00');

    expect(() =>
      buildMyWorldScreen({
        machines: [],
        agents: [],
        keys: [{ id: 'sk-1234567890abcdef', provider: 'x', billingMode: 'api-credit', configured: true }],
        costs: { periodDays: 7, paidCreditUsd: 0, subscriptionUtilizationPct: 0 },
        savings: { estimatedCostSavedUsd: 0, estimatedHoursSaved: 0 },
      }),
    ).toThrow('raw secret material');
  });
});
