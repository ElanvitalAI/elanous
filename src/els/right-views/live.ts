// ELS-RIGHT-SIDETAB — the live wiring of the right slot for bare `els` (src/cli/els-cli.ts): the first view from config
// `els.rightView` (shell | files | obsidian), the Obsidian vault (config obsidian.vault) and a remote tab's file reads through the popup browser's own cached ssh source
// (files-remote.ts — made only when a remote tab is browsed). Lives on the els side so the CLI adds no new els import
// (src/els/boundary.test.ts direction 2): els-cli reaches it through attach-app.ts, which it already imports.

import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { createRemoteFiles, sshRunner } from '../files-remote.js';
import { elsHostsPath, loadHostRegistry } from '../hosts.js';
import { elsJournalPath } from '../journal.js';
import type { RightViewDeps } from '../right-panel.js';
import { rightViewOf } from './index.js';

/** One `els.<key>` value of the user config (read once; unreadable = undefined). */
function configElsValue(key: string): unknown {
  try {
    const { userConfigPath } = require('../../user-config.js') as typeof import('../../user-config.js');
    const { readUserConfigObject } = require('../../user-config/read.js') as typeof import('../../user-config/read.js');
    const els = readUserConfigObject(userConfigPath())?.els;
    return els && typeof els === 'object' && !Array.isArray(els) ? (els as Record<string, unknown>)[key] : undefined;
  } catch { return undefined; }
}

export function liveRightPanelDeps(): { readonly rightView?: string; readonly remoteFiles: NonNullable<RightViewDeps['remoteFiles']>; readonly vault: () => string | undefined } {
  const rightView = rightViewOf(configElsValue('rightView'));
  return {
    ...(rightView ? { rightView } : {}),
    // The Obsidian view's fixed vault: config obsidian.vault (the popup's own key), read when the view loads.
    vault: () => { try { return (require('../../user-config.js') as typeof import('../../user-config.js')).getUserConfig().obsidian?.vault; } catch { return undefined; } },
    remoteFiles: (onReady) => createRemoteFiles({ run: sshRunner(join(dirname(elsJournalPath()), 'ssh')), onReady,
      registered: () => loadHostRegistry(elsHostsPath(elanousStateRoot())).hosts.filter((host) => host.attach || host.update).map((host) => host.name) }),
  };
}
