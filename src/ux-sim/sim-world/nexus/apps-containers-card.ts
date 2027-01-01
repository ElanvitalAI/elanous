import { deepStrictEqual, ok } from 'node:assert';
import { prepareContainersCard } from '../../../app-run/containers-button.js';
import { containerWorld } from '../cli/container-engine-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-CONTAINERS-CARD',
  title: 'The container card explains the checked plan before installation',
  async run() {
    // E1: WSL is there (Ubuntu) and the engine is not -> only the engine step is offered.
    const wslWorld = containerWorld();
    try {
      const card = await prepareContainersCard({ platform: 'wsl', run: wslWorld.run });
      deepStrictEqual(card.title, 'Install container engine');
      deepStrictEqual(card.status, 'needs-confirmation');
      deepStrictEqual(card.reason, 'This app needs a container engine to run.');
      deepStrictEqual(card.checks, 'Checked WSL system Ubuntu without installing anything (absent, systemd active).');
      deepStrictEqual(card.readOnlyChecks, {
        readOnly: true,
        platform: 'wsl',
        probeState: 'absent',
        distribution: 'Ubuntu',
        user: 'person',
        systemd: true,
        compose: false,
        version: null,
        source: null,
        summary: 'Checked WSL system Ubuntu without installing anything (absent, systemd active).',
      });
      deepStrictEqual(card.steps, ['engine']);
      deepStrictEqual(card.platformWarning, 'The engine runs inside a WSL Linux system, not Docker Desktop.');
      deepStrictEqual(card.warnings, [
        'The engine runs inside a WSL Linux system, not Docker Desktop.',
        'No Docker Desktop, no other tool, and no restart of Windows.',
        'The user person may then use the engine, which is as strong as administrator rights inside Ubuntu.',
      ]);
      deepStrictEqual(card.packages, ['docker-ce', 'docker-ce-cli', 'containerd.io', 'docker-buildx-plugin', 'docker-compose-plugin']);
      deepStrictEqual([card.downloadMb, card.diskMb, card.sizeLabel], [85, 340, '85 MB download, 340 MB on disk']);
      deepStrictEqual(card.choices, ['Install engine', 'Cancel']);
      deepStrictEqual(card.choiceItems, [
        { id: 'install-engine', label: 'Install engine', kind: 'primary' },
        { id: 'cancel', label: 'Cancel', kind: 'secondary' },
      ]);
      ok(card.message.includes('administrator rights'));
      deepStrictEqual(wslWorld.packages(), ['bash']);
      deepStrictEqual(wslWorld.has('var/lib/elanous'), false);
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally { wslWorld.close(); }

    // Linux platform warning and choices
    const linuxWorld = containerWorld();
    try {
      const linuxCard = await prepareContainersCard({ platform: 'linux', run: linuxWorld.run });
      deepStrictEqual(linuxCard.status, 'needs-confirmation');
      deepStrictEqual(linuxCard.platformWarning, 'The engine runs on this Linux system and may require administrator permission.');
      deepStrictEqual(linuxCard.steps, ['engine']);
      deepStrictEqual(linuxCard.choices, ['Install engine', 'Cancel']);
      deepStrictEqual(linuxWorld.packages(), ['bash']);
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally { linuxWorld.close(); }

    // Failure / silent WSL must never become ready or planned
    const silentWorld = containerWorld({ systems: ['Ubuntu'], list: ['silent'] });
    try {
      const silentCard = await prepareContainersCard({ platform: 'wsl', run: silentWorld.run });
      deepStrictEqual(silentCard.status, 'unavailable');
      deepStrictEqual(silentCard.packages, []);
      deepStrictEqual(silentCard.choices, ['Cancel']);
      deepStrictEqual(silentWorld.packages(), ['bash']);
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally { silentWorld.close(); }

    return { ok: true };
  },
}];
