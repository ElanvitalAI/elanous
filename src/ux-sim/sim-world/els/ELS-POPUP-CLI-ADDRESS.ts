import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { Command } from 'commander';
import { registerPopupTerminalCommands } from '../../../cli/els-popup-terminal-cli.js';
import { createFederation } from '../../../els/federation.js';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { operatePopupTerminal, type PopupTerminalRequest } from '../../../els/popup-terminal.js';
import { popupBrowserInput } from '../../../els/popup-owner-client.js';
import { POPUP_WS } from '../../../els/popup-workspace.js';
import { createPopupTerm } from '../../../els/popup-term-client.js';
import { term } from '../../../els/elements/term.js';
import type { SimWorldScenario } from '../types.js';

const pack = parse(readFileSync(new URL('../../worlds/packs/els/ELS-POPUP-CLI-ADDRESS.yaml', import.meta.url), 'utf8')) as {
  scenarios: { id: string }[];
  fixture: { host: string; otherHost: string; principal: string; text: string; controller: string; shell: string; ordinaryWorkspace: string; overlayId: string; cols: number; rows: number };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: pack.scenarios[0]!.id,
  title: 'Addressed popup preparation and mobile takeover',
  async run({ universeRoot, recorder }) {
    const f = pack.fixture;
    const writes: string[] = [];
    const core = createElsCore({
      load: emptyJournal, save() {},
      spawn: () => ({ id: f.principal, isAlive: () => true, bracketedPasteEnabled: () => true,
        write: bytes => writes.push(bytes), renderScreen: async () => f.text, onExit() {}, kill() {} }),
    });
    try {
      const made = core.newPane({ ws: POPUP_WS, cwd: universeRoot, command: [f.shell] });
      if (made.exitCode !== 0) return { ok: false, diff: made.message };
      const { address, pane: paneId } = JSON.parse(made.message) as { address: string; pane: string };
      let attaches = 0;
      const popup = createPopupTerm({
        attach: () => { attaches++; return { input() {}, resize() {}, scroll() {}, detach() {} }; },
        request: async () => ({ exitCode: 0, message: '' }), render() {},
        popupRows: () => [{ pane: paneId, workspace: f.ordinaryWorkspace, state: 'idle' }],
        act() {}, layerPane: () => undefined, create: async () => undefined, note() {},
      });
      popup.sync({ id: f.overlayId, kind: 'term', key: 'default', band: 'popup', seq: 1,
        rect: term.rect({}, 0), focus: 'owns', pin: 'all', props: { pane: paneId } }, { w: f.cols, h: f.rows });
      popup.dispose();
      const pane = `${f.host}:${address}`;
      const context = { host: f.host, stateDir: universeRoot, principal: { id: f.principal, kind: 'eln' as const },
        owner: false, rules: () => [], hide: () => {} };
      const fed = createFederation({ localHost: f.host, registry: { hosts: [], rejected: [] },
        fetchJson: async () => { throw new Error('unexpected remote request'); },
        askLocal: request => operatePopupTerminal(core, request as PopupTerminalRequest, context),
      });
      const cliResults: { exitCode: number; message: string }[] = [];
      const cli = new Command('side');
      registerPopupTerminalCommands(cli, { federation: () => fed, emit: result => cliResults.push(result), hitlTimeoutMs: 0 });
      await cli.parseAsync(['term', 'read', pane], { from: 'user' });
      const send: PopupTerminalRequest = { op: 'popup-terminal', action: 'send', pane, text: f.text, enter: false };
      const denied = await operatePopupTerminal(core, { ...send, pane: `${f.otherHost}:${address}` }, context);
      const prepared = await operatePopupTerminal(core, send, context);
      const unauthorized = await operatePopupTerminal(core, { ...send, enter: true }, context);
      const take = popupBrowserInput({ pane, controller: f.controller, action: 'take' });
      const type = popupBrowserInput({ pane, controller: f.controller, action: 'type', text: '', enter: true });
      if (!take || !type) return { ok: false, diff: 'Invalid mobile fixture' };
      const refused = await operatePopupTerminal(core, take, context);
      const taken = await operatePopupTerminal(core, take, { ...context, owner: true });
      const submitted = await operatePopupTerminal(core, type, { ...context, owner: true });
      const pass = attaches === 0 && cliResults.length === 1 && cliResults[0]?.exitCode === 0 && cliResults[0]?.message === f.text && denied.exitCode === 1 && prepared.exitCode === 0 && unauthorized.exitCode === 1 &&
        refused.exitCode === 1 && taken.exitCode === 0 && submitted.exitCode === 0 &&
        writes.length === 2 && writes[0] === `\x1b[200~${f.text}\x1b[201~` && writes[1] === '\r';
      recorder.event('done-when', { pass, attaches, cliResults, denied: denied.exitCode, prepared: prepared.exitCode,
        unauthorized: unauthorized.exitCode, refused: refused.exitCode, taken: taken.exitCode, submitted: submitted.exitCode, writes });
      return pass ? { ok: true } : { ok: false, diff: JSON.stringify({ denied, prepared, unauthorized, refused, taken, submitted, writes }) };
    } finally { core.stopAll(); }
  },
}];
