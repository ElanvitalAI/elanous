import type { SimWorldScenario } from '../types.js';
import { createOfficeJeaFeature } from '../../../../apps/desktop/src/features/office-jea/index.js';
import { createShellContext } from '../../../../apps/desktop/src/shell/shell-context.js';
import { APP_MENU_LAYOUT, buildAppMenuTemplate } from '../../../../apps/desktop/src/shell/app-menu.js';
import type { ElectronMainRuntime, ElectronMenuItemOption } from '../../../../apps/desktop/src/shell/shell.contract.js';
import type { JeaPort } from '../../../../apps/desktop/src/office-jea-onboarding.js';

// Synthetic W78 contract, not production permissions. No real member names, addresses or credentials.
const functions = ['Get-Fixture', 'Start-Fixture', 'Stop-Fixture'];
export const cases = ['happy', 'extra', 'http', 'missing', 'unsigned', 'lost', 'alias', 'downgrade', 'duplicate', 'kerberos'] as const;
type Case = typeof cases[number];
export async function desktopScene(kind: Case) {
  const dialogs: { message: string; detail?: string }[] = [];
  const calls: string[] = [];
  const connection = { transport: kind === 'http' || kind === 'kerberos' ? 'http' : 'https', authentication: kind === 'kerberos' ? 'kerberos' : 'certificate' };
  const port: JeaPort = {
    async selectedMember() { return { handle: 'fixture-member-handle', connection }; },
    async inventory() {
      calls.push('inventory');
      if (kind === 'lost') throw new Error('private transport detail');
      return { registered: kind !== 'missing' && kind !== 'unsigned',
        connection: kind === 'downgrade' ? { transport: 'http', authentication: 'basic' } : connection,
        commands: [...functions, ...(kind === 'extra' ? ['Invoke-Fixture'] : kind === 'duplicate' ? [functions[0]] : [])]
          .map(name => ({ name, kind: kind === 'alias' ? 'Alias' : 'Function' })) };
    },
    async verifySignedSetup() { calls.push('signature'); return kind === 'unsigned' ? null : 'fixture-artifact-handle'; },
    async handoffSignedSetup() { calls.push('handoff'); },
  };
  const electron = { app: {}, dialog: { async showMessageBox(options: { message: string; detail?: string }) {
    dialogs.push(options); return { response: 1 };
  } } } as unknown as ElectronMainRuntime;
  const runtime = createShellContext({ electron, platform: 'win32', paths: { distDir: '', appIconPath: '' } });
  createOfficeJeaFeature(port, { allowedFunctions: functions }).register(runtime.ctx);
  const layout = { ...APP_MENU_LAYOUT, menus: APP_MENU_LAYOUT.menus.filter(m => 'items' in m).map(m => ({ ...m, items: 'items' in m ? m.items.filter(i => i.kind === 'action' && i.action === 'office.jea.onboard') : [] })) };
  const { template } = buildAppMenuTemplate(layout, runtime.registry.menuActions, runtime.registry.menuSlots, 'win32');
  const flatten = (rows: ElectronMenuItemOption[]): ElectronMenuItemOption[] => rows.flatMap(r => [r, ...flatten(r.submenu ?? [])]);
  const entry = flatten(template).find(r => r.label === 'Windows office connection');
  if (!entry?.click) throw new Error('desktop menu entry missing');
  await entry.click({ checked: false });
  const expected = kind === 'happy' || kind === 'kerberos' ? 'GREEN' : kind === 'missing' || kind === 'unsigned' ? 'Not registered' : kind === 'lost' ? 'Verification unavailable' : 'RED';
  const ok = dialogs[0]?.message.startsWith(expected) &&
    (expected !== 'GREEN' || functions.every(name => dialogs[0].detail?.includes(`✓ ${name}`))) &&
    (kind !== 'http' || !calls.includes('inventory')) &&
    (kind !== 'missing' || calls.join() === 'inventory,signature,handoff') &&
    (kind !== 'unsigned' || calls.join() === 'inventory,signature') &&
    !JSON.stringify(dialogs).includes('private transport detail');
  return { ok, calls, dialogs };
}
const ids = {
  happy: 'GOAL-OFFICE-JEA-ENDPOINT-ONBOARD-CARD-PROOF', extra: 'OFFICE-JEA-EXTRA-COMMAND', http: 'OFFICE-JEA-INSECURE-HTTP',
} as const;
export const simWorldScenarios: readonly SimWorldScenario[] = (Object.keys(ids) as (keyof typeof ids)[]).map(kind => ({
  id: ids[kind], title: `Office JEA desktop entry: ${kind}`, async run(ctx) {
    const result = await desktopScene(kind);
    ctx.recorder.event('desktop.office-jea.verdict', { case: kind, ok: result.ok, calls: result.calls });
    return result.ok ? { ok: true } : { ok: false, diff: `Unexpected ${kind} card or transport use` };
  },
}));
