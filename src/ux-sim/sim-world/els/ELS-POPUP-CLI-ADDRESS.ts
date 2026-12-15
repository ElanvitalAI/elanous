import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { Command } from 'commander';
import { registerPopupTerminalCommands } from '../../../cli/els-popup-terminal-cli.js';
import { createFederation } from '../../../els/federation.js';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { operatePopupTerminal, type PopupTerminalRequest } from '../../../els/popup-terminal.js';
import { elsHostName, elsSocketPath } from '../../../els/protocol.js';
import { handleElsPopupTerminal } from '../../../nexus/api/els-popup-terminal-route.js';
import { ELS_POPUP_TERMINAL_PATH } from '../../../nexus/api/rest-route-paths.js';
import { POPUP_WS } from '../../../els/popup-workspace.js';
import { createPopupTerm } from '../../../els/popup-term-client.js';
import { term } from '../../../els/elements/term.js';
import type { SimWorldScenario } from '../types.js';

const pack = parse(readFileSync(new URL('../../worlds/packs/els/ELS-POPUP-CLI-ADDRESS.yaml', import.meta.url), 'utf8')) as {
  scenarios: { id: string }[];
  fixture: { host: string; otherHost: string; principal: string; text: string; controller: string; shell: string; ordinaryWorkspace: string; overlayId: string; cols: number; rows: number; hitlTimeoutMs: number };
};

export const popupAddressScenario: SimWorldScenario = {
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
      const host = elsHostName();
      const pane = `${host}:${address}`;
      const context = { host, stateDir: universeRoot, principal: { id: f.principal, kind: 'eln' as const },
        owner: false, rules: () => [], hide: () => {} };
      const fed = createFederation({ localHost: host, registry: { hosts: [], rejected: [] },
        fetchJson: async () => { throw new Error('unexpected remote request'); },
        askLocal: request => operatePopupTerminal(core, request as PopupTerminalRequest, context),
      });
      const runCli = async (args: string[]) => {
        const results: { exitCode: number; message: string }[] = [];
        const cli = new Command('side');
        registerPopupTerminalCommands(cli, { federation: () => fed, emit: result => results.push(result), hitlTimeoutMs: f.hitlTimeoutMs });
        await cli.parseAsync(['term', ...args], { from: 'user' });
        return results;
      };
      const read = await runCli(['read', pane]);
      const denied = await runCli(['send', `${f.otherHost}:${address}`, f.text, '--no-enter']);
      const prepared = await runCli(['send', pane, f.text, '--no-enter']);
      const preparedBytes = [...writes];
      const unauthorized = await operatePopupTerminal(core, { op: 'popup-terminal', action: 'send', pane, text: f.text, enter: true }, context);

      const ownerRequests: PopupTerminalRequest[] = [];
      const mobile = async (action: 'take' | 'type', owner = true) => {
        const response = await handleElsPopupTerminal(new Request(new URL(ELS_POPUP_TERMINAL_PATH, `http://${f.host}`), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pane, controller: f.controller, action, ...(action === 'type' ? { text: '', enter: true } : {}) }),
        }), universeRoot, async (socket, request) => {
          if (socket !== elsSocketPath(universeRoot)) throw new Error('Wrong owner socket');
          ownerRequests.push(request);
          return operatePopupTerminal(core, request, { ...context, owner });
        });
        return { status: response.status, body: await response.json() };
      };
      const beforeTake = await mobile('type');
      const refused = await mobile('take', false);
      const taken = await mobile('take');
      const bytesAfterTake = [...writes];
      const submitted = await mobile('type');
      const paste = `\x1b[200~${f.text}\x1b[201~`;
      const pass = attaches === 0 &&
        read.length === 1 && read[0]?.exitCode === 0 && read[0]?.message === f.text &&
        denied.length === 1 && denied[0]?.exitCode === 1 &&
        prepared.length === 1 && prepared[0]?.exitCode === 0 && unauthorized.exitCode === 1 &&
        beforeTake.status === 409 && refused.status === 409 && taken.status === 200 && submitted.status === 200 &&
        ownerRequests.length === 4 && ownerRequests.every(request =>
          (request.action === 'take' || request.action === 'type') && request.pane === address && request.controller === `Mobile:${f.controller}`) &&
        preparedBytes.length === 1 && preparedBytes[0] === paste &&
        bytesAfterTake.length === 1 && bytesAfterTake[0] === paste &&
        writes.length === 2 && writes[0] === paste && writes[1] === '\r';
      const evidence = { pass, attaches, read, denied, prepared, unauthorized, beforeTake, refused, taken,
        submitted, ownerRequests, preparedBytes, bytesAfterTake, writes };
      recorder.event('done-when', evidence);
      return pass ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
    } finally { core.stopAll(); }
  },
};

export const simWorldScenarios = [popupAddressScenario] as const;
