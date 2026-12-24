import { describe, expect, test } from 'bun:test';
import { detectHumanWall, resolveBrowserWall } from './browser-human-stop.js';

describe('browser-human-stop', () => {
  test('returns null on a normal page with no wall', () => {
    expect(detectHumanWall({ url: 'https://example.com/dashboard', title: 'Dashboard' })).toBeNull();
  });

  test('an address with checkout stops until the browser measured a page without a payment', () => {
    const url = 'https://library.example.org/checkout';
    expect(detectHumanWall({ url })?.kind).toBe('payment');
    expect(detectHumanWall({ url, payment: false })).toBeNull();
    expect(detectHumanWall({ url, payment: false, paymentFields: 1 })?.kind).toBe('payment');
  });

  test('detects login wall and tries vault autofill first; continues when autofill succeeds', async () => {
    const wall = detectHumanWall({
      url: 'https://portal.example.com/login',
      signIn: { savedCredential: true, host: 'portal.example.com' },
      passwordFields: 1,
    });
    expect(wall).not.toBeNull();
    expect(wall?.kind).toBe('login');
    expect(wall?.canAutofill).toBe(true);

    const calls: string[] = [];
    const resolved = await resolveBrowserWall(wall!, {
      tryVaultAutofill: async (w) => {
        calls.push(`autofill:${w.host}`);
        return { ok: true };
      },
      handoffToHuman: async () => {
        calls.push('handoff');
        return { ok: true, handoffId: 'h-1' };
      },
    });

    expect(calls).toEqual(['autofill:portal.example.com']);
    expect(resolved).toEqual({
      outcome: 'continue',
      reason: 'vault-autofill-succeeded',
      autofillAttempted: true,
      autofillSucceeded: true,
    });
  });

  test('unresolved login wall after failed autofill hands off and exits needs-human', async () => {
    const wall = detectHumanWall({
      url: 'https://portal.example.com/signin',
      signIn: { savedCredential: true, host: 'portal.example.com' },
    });
    expect(wall?.kind).toBe('login');

    const calls: string[] = [];
    const resolved = await resolveBrowserWall(wall!, {
      tryVaultAutofill: async () => {
        calls.push('autofill');
        return { ok: false, reason: 'no-credential' };
      },
      handoffToHuman: async () => {
        calls.push('handoff');
        return { ok: true, handoffId: 'h-login', prompt: 'Sign in and press Done' };
      },
    });

    expect(calls).toEqual(['autofill', 'handoff']);
    expect(resolved.outcome).toBe('needs-human');
    if (resolved.outcome === 'needs-human') {
      expect(resolved.autofillAttempted).toBe(true);
      expect(resolved.autofillSucceeded).toBe(false);
      expect(resolved.personStep).toEqual({
        kind: 'person',
        wall: 'login',
        reason: 'no-credential',
        action: 'desktop_browser_handoff',
        resumeAction: 'desktop_browser_takeover',
      });
      expect(resolved.handoff.handoffId).toBe('h-login');
      expect(resolved.handoff.mode).toBe('handed-off');
    }
  });

  test('2FA wall skips autofill and exits needs-human with person step', async () => {
    const wall = detectHumanWall({
      url: 'https://portal.example.com/2fa',
      otpFields: 1,
    });
    expect(wall?.kind).toBe('2fa');
    expect(wall?.canAutofill).toBe(false);

    const calls: string[] = [];
    const resolved = await resolveBrowserWall(wall!, {
      tryVaultAutofill: async () => {
        calls.push('autofill');
        return { ok: true };
      },
      handoffToHuman: async () => {
        calls.push('handoff');
        return { ok: true, handoffId: 'h-2fa' };
      },
    });

    expect(calls).toEqual(['handoff']);
    expect(resolved.outcome).toBe('needs-human');
    if (resolved.outcome === 'needs-human') {
      expect(resolved.personStep.wall).toBe('2fa');
      expect(resolved.personStep.action).toBe('desktop_browser_handoff');
      expect(resolved.personStep.resumeAction).toBe('desktop_browser_takeover');
      expect(resolved.handoff.handoffId).toBe('h-2fa');
    }
  });

  test('payment wall never autofills and exits needs-human', async () => {
    const wall = detectHumanWall({
      url: 'https://shop.example.com/checkout',
      payment: { required: true, reason: 'card-payment' },
    });
    expect(wall?.kind).toBe('payment');
    expect(wall?.canAutofill).toBe(false);

    const calls: string[] = [];
    const resolved = await resolveBrowserWall(wall!, {
      tryVaultAutofill: async () => {
        calls.push('autofill');
        return { ok: true };
      },
      handoffToHuman: async () => {
        calls.push('handoff');
        return { ok: true, handoffId: 'h-pay' };
      },
    });

    expect(calls).toEqual(['handoff']);
    expect(resolved.outcome).toBe('needs-human');
    if (resolved.outcome === 'needs-human') {
      expect(resolved.personStep.wall).toBe('payment');
      expect(resolved.reason).toBe('card-payment');
      expect(resolved.handoff.handoffId).toBe('h-pay');
    }
  });

  test('the id beside a waiting handoff is kept', () => {
    expect(detectHumanWall({ handoffId: 'h-1', handoff: { mode: 'handed-off', reason: 'login' } })?.handoffId).toBe('h-1');
  });
});
