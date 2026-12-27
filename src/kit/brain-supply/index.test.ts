// BRAIN-SUPPLY-RECEIPT scenes — the one launch ticket: seed ⊕ one-tool ping → receipt · the next brain on a failed ping ·
// refusal with every reason · the paid path never tried. Expectations are literals, not product constants.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { brainLadder, issueBrainReceipt, parseSupplyContract, receiptLive, supplyContractsPath, type BrainEntry, type PingResult, type Requisition, type SupplyContract } from './index';
import { resolveBrain } from './live';

const CONTRACT = `
version: 1
shapes:
  code: { brain: { needs: [tools], ladder: [r-opus, r-gem, r-codex] }, receipt_ttl_min: 20 }
  paid: { brain: { needs: [tools], ladder: [r-credits] }, receipt_ttl_min: 20 }
ping_timeout_s: 5
default_shape: code
`;
// a fake route table (the live resolver reads the LLM catalog)
const ROUTES: Record<string, BrainEntry> = {
  'r-opus': { name: 'r-opus', model: 'agy:opus-x', billing: 'subscription' },
  'r-gem': { name: 'r-gem', model: 'agy:gem-x', billing: 'subscription' },
  'r-codex': { name: 'r-codex', model: 'codex-x', provider: 'openai-codex', billing: 'subscription' },
  'r-credits': { name: 'r-credits', model: 'codex-x', provider: 'openai-codex', billing: 'credit' },
};
const contract = (): SupplyContract => { const r = parseSupplyContract(CONTRACT); expect(r.errors).toEqual([]); return r.contract!; };
const NOW = Date.parse('2026-12-09T01:00:00Z');
function port(results: Record<string, PingResult>) {
  const pinged: string[] = [];
  return { pinged, port: {
    resolve: (name: string) => ROUTES[name] ?? (/^agy:/.test(name) ? { name, model: name, billing: 'subscription' } : null),
    seed: (b: BrainEntry) => ({ ELANOUS_LLM_MODEL: b.model, ...(b.provider ? { ELANOUS_LLM_PROVIDER: b.provider } : {}) }),
    ping: async (b: BrainEntry) => { pinged.push(b.model); return results[b.model] ?? { ok: false, toolCalls: 0, reason: 'not signed in' }; },
    now: () => NOW,
  } };
}
const req = (over: Partial<Requisition> = {}): Requisition => ({ who: 'fleet-batch@msb1#1', what: 'g1', shape: 'code', how_many: 1, ...over });

describe('brain supply receipt', () => {
  test('preferred agy brain reaches a tool call → receipt with its seed env, short-lived', async () => {
    const p = port({ 'agy:opus-x': { ok: true, toolCalls: 1 } });
    const r = await issueBrainReceipt(req({ brain: 'agy:opus-x' }), contract(), p.port);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect([r.receipt.brain.model, r.receipt.env, r.receipt.expiresAt, p.pinged]).toEqual(['agy:opus-x', { ELANOUS_LLM_MODEL: 'agy:opus-x' }, '2026-12-09T01:20:00.000Z', ['agy:opus-x']]);
    expect([receiptLive(r.receipt, NOW + 19 * 60_000), receiptLive(r.receipt, NOW + 21 * 60_000)]).toEqual([true, false]);
  });

  test('12-09 scene: agy answers text but calls no tool → next brain in the same launch, every reason kept', async () => {
    const p = port({ 'agy:opus-x': { ok: true, toolCalls: 0 }, 'agy:gem-x': { ok: false, toolCalls: 0, reason: 'weekly limit' }, 'codex-x': { ok: true, toolCalls: 1 } });
    const r = await issueBrainReceipt(req(), contract(), p.port);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.receipt.env).toEqual({ ELANOUS_LLM_MODEL: 'codex-x', ELANOUS_LLM_PROVIDER: 'openai-codex' });
    expect(r.receipt.attempts.map((a) => [a.model, a.ok, a.reason])).toEqual([
      ['agy:opus-x', false, 'tool calls 0 — the brain answered but never called a tool'],
      ['agy:gem-x', false, 'weekly limit'],
      ['codex-x', true, 'ping reached a tool call'],
    ]);
  });

  test('no brain reaches a tool → refused with every attempt (the launch does not start)', async () => {
    const r = await issueBrainReceipt(req(), contract(), port({}).port);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.attempts.map((a) => [a.model, a.reason])).toEqual([
      ['agy:opus-x', 'not signed in'], ['agy:gem-x', 'not signed in'], ['codex-x', 'not signed in'],
    ]);
    expect(r.refused).toContain('no brain supplied for code');
    expect(r.requisitionId).toMatch(/^req-[0-9a-f]{12}$/);
  });

  test('the paid path is never taken — a credit brain is not pinged even when it is the only one', async () => {
    const p = port({ 'codex-x': { ok: true, toolCalls: 1 } });
    const r = await issueBrainReceipt(req({ shape: 'paid' }), contract(), p.port);
    expect([r.ok, p.pinged]).toEqual([false, []]);
  });

  test('12-22 scene: the asked brain cannot run there → refused with its reason, never another brain · only the brain door’s own order goes on', async () => {
    const p = port({ 'agy:opus-x': { ok: false, toolCalls: 0, reason: 'no relay token' }, 'codex-x': { ok: true, toolCalls: 1 } });
    const r = await issueBrainReceipt(req({ brain: 'r-opus' }), contract(), p.port);
    expect([r.ok, p.pinged]).toEqual([false, ['agy:opus-x']]);
    expect(!r.ok && r.refused).toContain('no relay token');
    const door = await issueBrainReceipt(req({ brain: 'r-opus', tierLadder: ['r-codex'] }), contract(), p.port);
    expect(door.ok && door.receipt.brain.name).toBe('r-codex');
  });

  test('ladder: the asked brain alone · none asked = the shape’s ladder · unknown shape → default', () => {
    expect(brainLadder(req({ shape: 'nope', brain: 'r-gem' }), contract()).names).toEqual(['r-gem']);
    expect(brainLadder(req({ shape: 'nope' }), contract()).names).toEqual(['r-opus', 'r-gem', 'r-codex']);
  });

  test('the shipped contract parses and every ladder route resolves in the LLM catalog, first rung on a subscription', () => {
    const r = parseSupplyContract(readFileSync(supplyContractsPath(), 'utf8'));
    expect(r.errors).toEqual([]);
    for (const s of Object.values(r.contract!.shapes)) {
      const brains = s.ladder.map((n) => resolveBrain(n));
      expect(brains.every((b) => b !== null)).toBe(true);
      expect(brains[0]!.billing).toBe('subscription');
    }
  });

  test('resolver: an ACP catalog route rides as its ACP ref · a cli route as model ⊕ provider', () => {
    const acp = resolveBrain('agy-claude-opus')!;
    expect([acp.model.startsWith('agy:'), acp.provider, acp.billing]).toEqual([true, undefined, 'subscription']);
    const codex = resolveBrain('terra')!;
    expect([codex.provider, codex.billing]).toEqual(['openai-codex', 'subscription']);
    expect(resolveBrain('no-such-route')).toBeNull();
  });

  test('FLEET-REPAIR-NO-COMMIT: a catalog model id rides its first subscription route (--brain gpt-6.1-terra = terra)', () => {
    expect(resolveBrain('gpt-6.1-terra')).toEqual(resolveBrain('terra'));
  });

  test('FLEET-REPAIR-NO-COMMIT: an unknown requested brain is refused, the ladder never stands in for it', async () => {
    const p = port({ 'agy:opus-x': { ok: true, toolCalls: 1 } });
    const r = await issueBrainReceipt(req({ brain: 'no-such-brain' }), contract(), p.port);
    expect(r.ok).toBe(false);
    expect(p.pinged).toEqual([]);
    expect(r.ok ? '' : r.refused).toContain('no-such-brain');
  });

  test('FLEET-BRAIN-ROUTE-REF-RESOLVE: route, provider:route, provider:model id and provider:catalog model name one pooled brain', () => {
    const medium = { model: 'agy:gemini-4-hydrogen-medium', billing: 'subscription', poolKey: 'agy:Gemini Models' };
    for (const name of ['gemini-acp-medium', 'agy:gemini-acp-medium', 'agy:gemini-4-hydrogen-medium']) expect(resolveBrain(name)).toEqual({ name, ...medium });
    const opus = { model: 'agy:claude-opus-5-5-high', billing: 'subscription', poolKey: 'agy:Claude and GPT models' };
    for (const name of ['agy-claude-opus', 'agy:agy-claude-opus', 'agy:claude-opus-5-5-high', 'agy:claude-opus-5-5', 'agy:opus']) expect(resolveBrain(name)).toEqual({ name, ...opus });
    // a provider without pools: its route name resolves, any other id still goes to its CLI as written
    expect([resolveBrain('claude:claude-acp')?.model, resolveBrain('claude:claude-opus-5-5')?.model]).toEqual(['claude:opus', 'claude:claude-opus-5-5']);
  });

  test('ad-hoc ACP model reaches the actual receipt entry with the live resolver', async () => {
    const name = 'agy:future-vendor-model';
    const p = port({ [name]: { ok: true, toolCalls: 1 } });
    const r = await issueBrainReceipt(req({ brain: name }), contract(), { ...p.port, resolve: resolveBrain, payerCurve: () => 1 });
    expect(r.ok).toBe(true);
    expect(p.pinged).toEqual([name]);
    if (r.ok) expect(r.receipt.brain).toEqual({ name, model: name, billing: 'subscription' });
  });

  test('FLEET-BRAIN-ROUTE-REF-RESOLVE: another provider\'s route and a bare pool key stay refused', () => {
    for (const name of ['agy:terra', 'agy:claude-acp', 'agy:or-hydrogen', 'agy:Gemini Models', 'agy:']) expect([name, resolveBrain(name)]).toEqual([name, null]);
  });

  test('poolFactor: omitted poolFactor leaves pooled brains open; explicit poolFactor <= 0 blocks them at cap', async () => {
    const pooled: BrainEntry = { name: 'r-pooled', model: 'agy:opus-x', billing: 'subscription', poolKey: 'agy:Claude and GPT models' };
    const p = port({ 'agy:opus-x': { ok: true, toolCalls: 1 } });
    const basePort = { ...p.port, resolve: (name: string) => name === 'r-pooled' ? pooled : p.port.resolve(name) };
    const open = await issueBrainReceipt(req({ brain: 'r-pooled' }), contract(), basePort);
    expect(open.ok).toBe(true);
    const capped = await issueBrainReceipt(req({ brain: 'r-pooled' }), contract(), { ...basePort, poolFactor: () => 0 });
    expect(capped.ok).toBe(false);
    expect(capped.ok ? [] : capped.attempts.map(a => a.reason)).toEqual(['pool at cap']);
  });
});
