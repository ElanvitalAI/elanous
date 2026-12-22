// Synthetic browser/export devices; production fill, redaction and file scanner.
// Frame transcripts model complete decoded-frame inventories, not OCR accuracy.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCanarySweep, type CanaryEvidence } from '../../../browser-shared/autofill-canary-sweep.js';
import { FIELD_HOST_FUNCTION, FILL_FIELD_FUNCTION, fillSavedSignIn } from '../../../browser-shared/site-credentials.js';
import type { Cdp } from '../../../browser-shared/browser-agent-actions.js';
import { redactSecretText } from '../../../debug/secret-redaction.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-AUTOFILL-CANARY-SWEEP',
  title: 'Five clean autofill surfaces and one exposed motion frame',
  async run(ctx) {
    const canary = 'ghp_' + 'SimKitAutofillCanary1234567890';
    let filled: unknown;
    let reads = 0;
    const calls: string[] = [];
    const cdp: Cdp = async (method, params) => {
      calls.push(method); // The fake browser exports method names, never CDP arguments.
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'login' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Runtime.evaluate') return { result: { objectId: 'password' } };
      if (method === 'Runtime.releaseObject') return {};
      if (method === 'Runtime.callFunctionOn') {
        if (params?.functionDeclaration === FIELD_HOST_FUNCTION) return { result: { value: 'login.test' } };
        if (params?.functionDeclaration === FILL_FIELD_FUNCTION) {
          filled = (params.arguments as Array<{ value: unknown }>)[0]?.value;
          return { result: { value: true } };
        }
        return { result: { subtype: 'null' } }; // Synthetic password-only form.
      }
      throw new Error('Unexpected browser command');
    };
    const receipt = await fillSavedSignIn(cdp, {
      host: 'login.test', present: { username: false, password: true }, ask: async () => true,
      vault: {
        has: async () => ({ username: false, password: true }),
        read: async () => { reads++; return { password: canary }; },
      },
    });
    if (filled !== canary || reads !== 1 || JSON.stringify(receipt) !== '{"fields":["password"],"submitted":false}')
      return simWorldFailure('The real fill path did not populate the synthetic form');

    const safe = redactSecretText(`Saved credential ${canary}`);
    const evidence: CanaryEvidence = { canaries: [canary], surfaces: {
      chat: { text: [safe] }, logs: { text: calls },
      receipts: { text: [JSON.stringify(receipt)] },
      recording: { text: ['Sign in', safe], totalFrames: 2 },
      motion: { text: ['Sign in', safe, 'Signed in'], totalFrames: 3 },
    } };
    const path = join(ctx.universeRoot, 'autofill-exports.json');
    writeFileSync(path, JSON.stringify(evidence));
    const clean = runCanarySweep(path);
    ctx.recorder.event('autofill.clean-sweep', { ...clean });
    if (JSON.stringify(clean) !== '{"verdict":"GREEN","scanned":["chat","logs","receipts","recording","motion"],"missing":[],"hits":[],"invalidCanaries":false}')
      return simWorldFailure('Five complete surfaces must have zero exposure findings');

    // The only deliberately unredacted export is the last decoded motion frame.
    evidence.surfaces.motion.text[2] = `Exposed: ${canary}`;
    writeFileSync(path, JSON.stringify(evidence));
    const edge = runCanarySweep(path);
    ctx.recorder.event('autofill.injected-edge', { ...edge });
    if (JSON.stringify(edge) !== '{"verdict":"RED","scanned":["chat","logs","receipts","recording","motion"],"missing":[],"hits":[{"surface":"motion","item":2,"canary":0}],"invalidCanaries":false}')
      return simWorldFailure('Injected edge must yield exactly one RED motion finding');
    if (JSON.stringify([clean, edge]).includes(canary))
      return simWorldFailure('Scanner reports must contain metadata only');
    return { ok: true };
  },
}];
