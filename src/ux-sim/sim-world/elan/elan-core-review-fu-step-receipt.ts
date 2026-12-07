// ELAN-CORE-REVIEW-FU — the HQ mover accepts the guardian's signature for the current bundle of step receipts.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultDoneWhenJudge } from '../../../loop-agent/v5/elan-life.js';
import { parseElanPack } from '../../../loop-agent/v5/elan-pack.js';
import type { StepReceiptBundle } from '../../../loop-agent/v5/step-receipt.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-CORE-REVIEW-FU-STEP-RECEIPT',
  title: 'The HQ mover verifies the guardian signature against the current step receipts',
  async run(ctx) {
    const path = join(import.meta.dir, '../../../../graphs/loop-agents/_templates/hq-mover/pack.yaml');
    const { pack, errors } = parseElanPack(readFileSync(path, 'utf8'), 'hq-mover');
    if (!pack) throw new Error(errors.join('\n'));
    const guardian = generateKeyPairSync('ed25519');
    const other = generateKeyPairSync('ed25519');
    const publicKey = guardian.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const base = minimalWorld({ stateRoot: ctx.universeRoot, cwd: ctx.universeRoot, localOrgan: 'hand', universe: 'sim', envKeep: [] });
    const world = { ...base, locations: { ...base.locations, guardian_public_key: publicKey } };
    const receipt = 'receipt: frozen · undo: unfreeze';
    const bundle: StepReceiptBundle = { nonce: 'sim-activation-one', steps: [{ unit: 'freeze', summary: receipt }] };
    // The guardian signs the wire contract without invoking the judge's digest function.
    const digest = createHash('sha256').update(JSON.stringify(['hq-mover-step-receipts/v1', 'sim-activation-one', [['freeze', receipt]]])).digest('hex');
    const payload = Buffer.from(`hq-mover-guardian-signature/v1:${digest}`);
    const signature = (key: typeof guardian.privateKey) => `signature: ${sign(null, payload, key).toString('base64')}`;
    const signed = signature(guardian.privateKey);
    const check = async (label: string, expected: boolean, summary: string, options: { unit?: string; bundle?: StepReceiptBundle; trusted?: boolean } = {}) => {
      const result = await defaultDoneWhenJudge('probe:step-receipt', {
        unit: options.unit ?? 'guardian-sign', result: { ok: true, summary }, pack,
        world: options.trusted === false ? base : world, stepReceiptBundle: options.bundle ?? bundle,
      });
      ctx.recorder.event('receipt.judged', { label, ok: result.ok, evidence: result.evidence });
      return result.ok === expected ? [] : [`${label}: expected ${expected}, got ${result.ok} (${result.evidence})`];
    };
    const failures = [
      ...await check('ordinary step', true, receipt, { unit: 'freeze' }),
      ...await check('ordinary step missing undo', false, 'receipt: frozen', { unit: 'freeze' }),
      ...await check('guardian receipt without signature', false, 'receipt: signed · undo: none'),
      ...await check('other key', false, signature(other.privateKey)),
      ...await check('changed receipt', false, signed, { bundle: { ...bundle, steps: [{ unit: 'freeze', summary: 'receipt: changed · undo: unfreeze' }] } }),
      ...await check('replayed signature', false, signed, { bundle: { ...bundle, nonce: 'sim-activation-two' } }),
      ...await check('no trusted key', false, signed, { trusted: false }),
      ...await check('valid signature', true, signed),
    ];
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
