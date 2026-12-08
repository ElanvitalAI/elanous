import { describe, expect, test } from 'bun:test';
import { BrowserContract, parseContractPolicy, type ContractPorts } from '../../browser-contract/contract.js';

function scene() {
  const visits: string[] = [];
  const calls: string[] = [];
  const ports: ContractPorts = {
    now: () => 1000,
    configDir: () => null,
    shotPath: () => '/tmp/browser-tier-test.png',
    present: () => true,
    runTool: async (tool) => {
      calls.push(tool);
      if (tool === 'companion_browser_state') return { ok: true, paired: true, shared: [{ id: 1 }] };
      return { ok: true, tabId: 1 };
    },
    visitDriver: async (provider) => ({
      probe: async () => ({ ok: true }),
      visit: async (req) => {
        visits.push(provider);
        return { url: req.url, title: 'page', text: 'text', screenshotPath: null, session: {} };
      },
    }),
  };
  return { contract: new BrowserContract(parseContractPolicy(), ports), calls, visits };
}

describe('apart browser isolation', () => {
  test('explicit Aside cannot override apart', async () => {
    const { contract, visits } = scene();
    const result = await contract.act({ action: 'visit', need: 'apart', body: 'aside', args: { url: 'https://example.test' } });
    expect(result.ok).toBe(false);
    expect(visits).toEqual([]);
  });

  test('a sticky human page cannot override apart', async () => {
    const { contract, calls } = scene();
    const opened = await contract.act({ action: 'open', need: 'signed-in', args: { url: 'https://example.test' } });
    expect(opened.body).toBe('companion');
    calls.length = 0;
    const result = await contract.act({ action: 'snapshot', need: 'apart' });
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  test('explicit Aside remains available for non-apart visits', async () => {
    const { contract, visits } = scene();
    const result = await contract.act({ action: 'visit', need: 'any', body: 'aside', args: { url: 'https://example.test' } });
    expect(result).toMatchObject({ ok: true, body: 'aside' });
    expect(visits).toEqual(['aside']);
  });
});
