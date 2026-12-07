import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './relay-drive.js';
import { BrowserContract, parseContractPolicy } from '../../../browser-contract/contract.js';

test('ELANOUS-BROWSER-EXT-ACCOUNT-4 requests relay consent only for signed-in companion operations', async () => {
  const home = mkdtempSync(join(tmpdir(), 'relay-drive-'));
  try {
    const requests: Record<string, unknown>[] = [];
    const contract = new BrowserContract(parseContractPolicy(), {
      present: (body) => body === 'companion',
      async runTool(tool, args) {
        if (tool === 'companion_browser_state') return { ok: true, paired: true, shared: [{ id: 7 }] };
        requests.push(args);
        return { ok: true };
      },
      visitDriver: async () => null,
      shotPath: () => join(home, 'shot.png'),
      configDir: () => home,
      now: Date.now,
    });
    const args = { tabId: 7, selector: '#next' };
    await contract.act({ action: 'click', need: 'signed-in', args });
    await contract.act({ action: 'click', need: 'any', args });
    expect(requests).toEqual([{ ...args, relayDrive: true }, args]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('relay-drive done-when scene passes through the real browser_act and phone decisions route', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'relay-drive-scene-'));
  try {
    const events: unknown[] = [];
    const outcome = await simWorldScenarios[0]!.run({
      universeRoot, recorder: { event: (_name: string, event: unknown) => events.push(event) },
    } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events).toContainEqual({ name: 'raw relay operation frames omit the browser field value', pass: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
