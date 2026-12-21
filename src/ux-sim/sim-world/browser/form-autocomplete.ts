// Done-when: six forms retain AX identity and secret values never enter observations.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { parseBindings } from '../../../../apps/desktop/src/browser-vault-handles.js';
import { snapshotAction, type Cdp } from '../../../browser-shared/browser-agent-actions.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { currentBackendId, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const forms = [
  ['Login', 'section-account USERNAME webauthn', 'username'],
  ['Password', 'current-password', 'current-password'],
  ['Password', 'new-password', 'new-password'],
  ['Challenge', 'one-time-code', 'one-time-code'],
  ['Email address', 'off', 'username'],
  ['인증 번호', '', 'one-time-code'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-FORM-AUTOCOMPLETE-UNDERSTAND',
  title: 'Identify credential fields by AX ref without exposing vault contents',
  async run(ctx) {
    const home = ctx.universeRoot;
    const host = `form-${ctx.seed}.invalid`;
    const url = `https://${host}/login`;
    const foreign = `https://frame.${host}/login`;
    const secretRef = `site:${host}:password`;
    const canary = `private-${ctx.seed}-field-canary`;
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const backend = currentBackendId(), hook = FakeWc.hook;
    const dom = new JSDOM('', { url, runScripts: 'outside-only' });
    const frame = new JSDOM('<input id="login" type="password">', { url: foreign, runScripts: 'outside-only' });
    try {
      setElanousConfigDir(home);
      useBackend('file');
      await setSecretAsync(secretRef, canary);
      const { pane, views, logs } = rig({ home });
      const policy = pane['policy'];
      const selector = '#login';
      const handles = parseBindings([{ url, operation: 'fill', name: secretRef, selector }]);
      Object.assign(pane, { policy: { ...policy, credentials: { ...policy.credentials, handles } } });
      let target = dom.window;
      const output: unknown[] = [];
      FakeWc.hook = (method, params) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
        if (method === 'Runtime.callFunctionOn') {
          const call = target.eval('(' + params!.functionDeclaration + ')');
          if (typeof call !== 'function') throw new Error('Invalid transfer function');
          return { result: { value: call(...(params!.arguments as { value: unknown }[]).map(a => a.value)) } };
        }
      };
      output.push(await pane.bridgeStep('open', { url }));
      const wc = views[1]!;
      const fill = () => pane.bridgeStep('fill', { selector, secretRef });
      let matched = 0;
      for (const [label, token, expected] of forms) {
        dom.window.document.body.innerHTML = '<form><input id="login"><input aria-label="Postal code"></form>';
        const input = dom.window.document.querySelector('input')!;
        input.type = expected.endsWith('password') ? 'password' : 'text';
        input.setAttribute('autocomplete', token);
        input.setAttribute('aria-label', label);
        if (token === 'current-password') {
          for (const [page, context] of [[foreign, dom.window], [url + '?other', dom.window], [url, frame.window]] as const) {
            wc.url = page;
            target = context;
            const refused = await fill().then(() => false, error => {
              output.push(String(error));
              return error.code === 'refused';
            });
            if (!refused || input.value || frame.window.document.querySelector('input')!.value) {
              return simWorldFailure('Unapproved document accepted a vault fill');
            }
          }
          target = dom.window;
          output.push(await fill());
          if (input.value !== canary) return simWorldFailure('Approved handle did not fill the password');
        }
        const ref = String(ctx.seed + matched);
        const child = ref + '-value';
        const fields = [...dom.window.document.querySelectorAll('input')];
        const cdp: Cdp = async (method, params) => {
          if (method === 'Accessibility.getFullAXTree') return { nodes: [
            ...fields.map((el, i) => ({
              nodeId: i ? 'other' : ref, backendDOMNodeId: fields.length - i,
              role: { value: 'textbox' }, name: { value: el.getAttribute('aria-label') },
              value: { value: el.value }, childIds: i ? [] : [child],
            })).reverse(),
            { nodeId: child, parentId: ref, role: { value: 'StaticText' }, name: { value: input.value } },
          ] };
          if (method === 'DOM.resolveNode') return { object: { objectId: String(params!.backendNodeId) } };
          if (method === 'Runtime.callFunctionOn') {
            const el = fields[fields.length - Number(params!.objectId)];
            const read = dom.window.eval('(' + params!.functionDeclaration + ')');
            if (typeof read !== 'function') throw new Error('Invalid attribute reader');
            return { result: { value: read.call(el) } };
          }
          return {};
        };
        const result = await snapshotAction(cdp, policy.agent);
        output.push(result);
        if (result.snapshot !== `textbox "Postal code"\n[ref=${ref} field=${expected}] textbox "${label}"`) {
          return simWorldFailure(`Unexpected role or ref on form ${matched + 1}`);
        }
        matched++;
      }
      const ledger = readFileSync(join(home, '.elanous/desktop/browser-vault.jsonl'), 'utf8');
      if (!ledger.includes(secretRef) || JSON.stringify({ output, logs, ledger }).includes(canary)) {
        return simWorldFailure('Missing handle audit or exposed vault value');
      }
      ctx.recorder.event('form-understanding', { matched, secretValues: 0 });
      return { ok: true };
    } finally {
      FakeWc.hook = hook;
      dom.window.close();
      frame.window.close();
      useBackend(backend);
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
