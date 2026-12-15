import type { SimWorldScenario } from '../types.js';

// CUSTOMER-A-REHEARSAL-1208 — rehearsal 2 in the real desktop app on mbpo (13:12): when the Elan stage bloomed and the right panel
// opened, the chat cell narrowed below the compact width and the PWA drew the PHONE bottom tab bar (Chat · Rooms · Runs ·
// Build · More) inside the desktop window — on camera. The desktop has its own left rail; the phone tabs belong to phones.
const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Elanous/0.4.8-dev.0 Chrome/156.0.0.0 Electron/45.6.1 Safari/537.36';
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DESKTOP-NO-PHONE-TABS', title: 'A narrow chat cell inside the desktop app never shows the phone bottom tab bar; a phone still does',
    async run(ctx) {
      const shell = await import(new URL('../../../../apps/pwa/src/components/shell/mobile-tabs-rule.ts', import.meta.url).href).catch(() => null) as null | Record<string, unknown>;
      const rule = shell?.showMobileBottomTabs as undefined | ((o: { compact: boolean; bareWebChat: boolean; userAgent: string }) => boolean);
      if (typeof rule !== 'function') {
        ctx.recorder.event('desktop.no-phone-tabs.check', { ok: false, rule: 'missing' });
        return { ok: false, diff: 'no rule — AppShell draws the phone tabs whenever the cell is compact, inside the desktop app too' };
      }
      const desktopNarrow = rule({ compact: true, bareWebChat: false, userAgent: DESKTOP_UA });
      const phone = rule({ compact: true, bareWebChat: false, userAgent: PHONE_UA });
      const wide = rule({ compact: false, bareWebChat: false, userAgent: PHONE_UA });
      const ok = desktopNarrow === false && phone === true && wide === false;
      ctx.recorder.event('desktop.no-phone-tabs.check', { ok, desktopNarrow, phone, wide });
      return ok ? { ok: true } : { ok: false, diff: `desktopNarrow=${desktopNarrow} phone=${phone} wide=${wide}` };
    } },
];
