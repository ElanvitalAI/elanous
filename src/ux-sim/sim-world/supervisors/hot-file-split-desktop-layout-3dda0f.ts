import { deepStrictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { conductorPolicy, chatViewFor } from '../../../../apps/pwa/src/lib/conductor-view.js';
import { desktopSpacePolicy, loadDesktopSpace, saveDesktopSpace } from '../../../../apps/pwa/src/lib/desktop-space.js';
import { effectiveUiScale, readUiScale, uiScalePolicy } from '../../../../apps/pwa/src/lib/ui-scale.js';
import { defaultCellState, parseDesktopCellLayout } from '../../../maturity/desktop-cell-layout.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-DESKTOP-LAYOUT-3DDA0F',
  title: 'Desktop mode and scale policies load independently of cell layout',
  async run({ universeRoot, recorder, seed }) {
    const source = readFileSync(new URL('../../../../graphs/policies/desktop-layout.yaml', import.meta.url), 'utf8');
    const raw = parse(source);
    const layout = parseDesktopCellLayout(raw);
    const cells = defaultCellState(layout, kind => kind);
    const scale = uiScalePolicy();
    const saved = new Map<string, string>();
    const storage = {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { saved.set(key, value); },
    };
    const projectId = `${universeRoot}/project-${seed}`;
    const initialMode = loadDesktopSpace(storage, projectId);
    saveDesktopSpace(storage, projectId, 'terminal');
    const restoredMode = loadDesktopSpace(storage, projectId);
    storage.setItem(scale.storageKey, 'invalid scale');
    const observations = {
      inlineSections: ['modes', 'ui_scale'].filter(section => Object.hasOwn(raw, section)),
      cellKinds: cells.cells.map(cell => cell.kind),
      initialMode,
      restoredMode,
      otherProjectMode: loadDesktopSpace(storage, null),
      chatView: chatViewFor(initialMode),
      terminalView: chatViewFor(restoredMode),
      scaleFallsBack: readUiScale(storage, scale) === scale.defaultScale,
      narrowScaleCapped: effectiveUiScale(scale.max, scale.narrowWindowPx - 1, scale) === scale.narrowMax,
      conductorFitsLayout: conductorPolicy().maxCells <= layout.cells.maxCells,
      savedModeKey: saved.has(`${desktopSpacePolicy.storageKey}:${projectId}`),
    };
    recorder.event('desktop.policy-split', observations);
    try {
      deepStrictEqual(observations, {
        inlineSections: [],
        cellKinds: ['chat'],
        initialMode: 'chat',
        restoredMode: 'terminal',
        otherProjectMode: 'chat',
        chatView: 'plain',
        terminalView: 'conductor',
        scaleFallsBack: true,
        narrowScaleCapped: true,
        conductorFitsLayout: true,
        savedModeKey: true,
      });
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
    return { ok: true };
  },
}];
