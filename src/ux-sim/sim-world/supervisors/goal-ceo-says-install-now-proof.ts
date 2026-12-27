import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendTriggerEvent } from '../../../loops/trigger-events.js';
import { prepareInstallNowEvent } from '../../../loops/trigger-cli.js';
import { askedNow, isVerifiedCeoInstallNow } from '../../../loops/rail-landing.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-CEO-SAYS-INSTALL-NOW-PROOF';
const GREEN = 'b'.repeat(40);
const AT = Date.parse('2026-12-25T08:10:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'A verified CEO install-now message names the newest green commit and starts inside the spacing window', async run(ctx) {
  const root = join(ctx.universeRoot, id);
  try {
    mkdirSync(join(root, 'land-rail'), { recursive: true });
    writeFileSync(join(root, 'land-rail', 'installable-main.json'), JSON.stringify({ head: GREEN, passed: [GREEN] }));
    mkdirSync(join(root, 'graphs', 'policies'), { recursive: true });
    writeFileSync(join(root, 'graphs', 'policies', 'rail-on-landing.yaml'), readFileSync(join(process.cwd(), 'graphs/policies/rail-on-landing.yaml')));

    const prepared = prepareInstallNowEvent(root, 'telegram.message', { source: 'telegram', actor: 'CEO', verified: true, message: 'install now' });
    assert.equal(prepared?.topic, 'rail.now');
    assert.equal(prepared?.fields.expected_sha, GREEN);
    assert.equal(isVerifiedCeoInstallNow(prepared!.fields), true);
    appendTriggerEvent(join(root, 'loops', 'trigger-events.jsonl'), prepared!.topic, prepared!.fields, new Date(AT));
    const ask = askedNow(root, 'main', AT, new Date(AT - 10 * 60_000).toISOString());
    assert.equal(ask?.sha, GREEN);
    assert.equal(ask?.at, AT);

    const unverified = prepareInstallNowEvent(root, 'chat.message', { source: 'chat', actor: 'CEO', verified: false, message: 'install now' });
    const crown = prepareInstallNowEvent(root, 'telegram.message', { source: 'telegram', actor: 'CROWN', verified: true, message: 'install now' });
    assert.equal(unverified?.topic, 'chat.message');
    assert.equal(crown?.topic, 'telegram.message');
    assert.equal(isVerifiedCeoInstallNow({ source: 'telegram', actor: 'CROWN', verified: true }), false);

    writeFileSync(join(root, 'land-rail', 'installable-main.json'), JSON.stringify({ passed: [] }));
    assert.equal(prepareInstallNowEvent(root, 'telegram.message', { source: 'telegram', actor: 'CEO', verified: true, message: 'install now' }), null);
    ctx.recorder.event('ceo.install-now', { expected_sha: GREEN, within_spacing_minutes: 10, unverified: 'not-enqueued', crown: 'not-enqueued', no_green: 'not-enqueued' });
    return { ok: true };
  } catch (error) { return simWorldFailure('verified CEO install-now proof failed', String(error)); }
} }];
