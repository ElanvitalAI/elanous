'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { debugLog } from '@/lib/debug';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';

export const THEMES = [
  'catppuccin-mocha',
  'mocha-pastel-accent',
  'catppuccin-latte',
  'rose-pine-dawn',
  'nord-light',
  'elanous-pastel-default',
] as const;

export type RegistryThemeName = (typeof THEMES)[number];

/** DESKTOP-THEME-BRAND-POLISH — the Elanous brand themes (globals.css `[data-theme='elanous-dark'|'elanous-light']`).
 *  PWA-only: the shared registry (`dashboard.theme.active`, TUI) does not know them, so they stay in localStorage.
 *  The light theme is the default (2026-12-03); `elanous` = «Match system» follows the OS. */
export const BRAND_THEMES = ['elanous-light', 'elanous-dark', 'elanous'] as const;
export type BrandThemeName = (typeof BRAND_THEMES)[number];
export type ThemeName = BrandThemeName | RegistryThemeName;
export const PWA_THEMES: readonly ThemeName[] = [...BRAND_THEMES, ...THEMES];
export const THEME_LABELS: Readonly<Record<ThemeName, string>> = {
  elanous: 'Match system',
  'elanous-dark': 'Dark',
  'elanous-light': 'Light',
  'catppuccin-mocha': 'Catppuccin Mocha',
  'mocha-pastel-accent': 'Mocha Pastel',
  'catppuccin-latte': 'Catppuccin Latte',
  'rose-pine-dawn': 'Rosé Pine Dawn',
  'nord-light': 'Nord Light',
  'elanous-pastel-default': 'Pastel',
};

const STORAGE_KEY = 'elanous.pwa.theme';
const EXPLICIT_KEY = 'elanous.pwa.theme.explicit';
const SWITCH_ID = 'dashboard.theme.active';
const DEFAULT_THEME: ThemeName = 'elanous-light';
/** The old registry default is ambiguous when saved without a scope or explicit selection tag. */
const LEGACY_DEFAULT: RegistryThemeName = 'catppuccin-mocha';
// Keep the choice and its provenance in one write. The layout boot script decodes the same value.
const EXPLICIT_MOCHA = 'selected:catppuccin-mocha';

function isRegistryTheme(value: unknown): value is RegistryThemeName {
  return typeof value === 'string' && THEMES.includes(value as RegistryThemeName);
}

function isBrandTheme(value: unknown): value is BrandThemeName {
  return typeof value === 'string' && BRAND_THEMES.includes(value as BrandThemeName);
}

function isThemeName(value: unknown): value is ThemeName {
  return isRegistryTheme(value) || isBrandTheme(value);
}

function readUnscopedTheme(saved: string | null): ThemeName {
  if (saved === EXPLICIT_MOCHA) return LEGACY_DEFAULT;
  return isThemeName(saved) && saved !== LEGACY_DEFAULT ? saved : DEFAULT_THEME;
}

function prefersDark(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : true;
}

/** The `data-theme` value a choice paints with — `elanous` resolves to the OS light/dark variant. */
export function resolveThemeAttribute(theme: ThemeName, dark = prefersDark()): string {
  if (theme === 'elanous') return dark ? 'elanous-dark' : 'elanous-light';
  return theme;
}

export interface ThemeScope {
  kind: 'user' | 'project' | 'organization';
  id: string;
}

interface ThemeContextValue {
  theme: ThemeName;
  setTheme: (next: ThemeName) => void;
  themes: readonly ThemeName[];
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children, scope }: { children: React.ReactNode; scope?: ThemeScope }) {
  const client = useOptionalNexusClient();
  const [theme, setThemeState] = useState<ThemeName>(DEFAULT_THEME);
  const daemonThemeGeneration = useRef(0);
  const scopeKind = scope?.kind;
  const scopeId = scope?.id;
  const storageKey = scopeKind && scopeId ? `${STORAGE_KEY}.${scopeKind}.${encodeURIComponent(scopeId)}` : STORAGE_KEY;

  const applyTheme = useCallback((next: ThemeName): void => {
    setThemeState(next);
    if (typeof window !== 'undefined') {
      document.documentElement.dataset.theme = resolveThemeAttribute(next);
      if (scopeKind && scopeId && typeof CustomEvent === 'function') {
        document.dispatchEvent(new CustomEvent('design.theme.applied', {
          detail: { theme: next, scope: { kind: scopeKind, id: scopeId } },
        }));
      }
    }
  }, [scopeKind, scopeId]);

  useEffect(() => {
    daemonThemeGeneration.current += 1;
    const saved = typeof window !== 'undefined' ? localStorage.getItem(storageKey) : null;
    const scopedChoice = storageKey !== STORAGE_KEY && isThemeName(saved) ? saved : undefined;
    const unscopedChoice = storageKey !== STORAGE_KEY && typeof window !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : saved;
    const legacyExplicit = typeof window !== 'undefined' && localStorage.getItem(EXPLICIT_KEY) === LEGACY_DEFAULT;
    const next = scopedChoice ?? (unscopedChoice === LEGACY_DEFAULT && legacyExplicit ? LEGACY_DEFAULT : readUnscopedTheme(unscopedChoice));
    applyTheme(next);
    debugLog('webterm.provider.theme.init', { theme: next });
  }, [applyTheme, storageKey]);

  // `elanous` follows the OS: repaint when the system switches between light and dark.
  useEffect(() => {
    if (theme !== 'elanous' || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const repaint = (): void => { document.documentElement.dataset.theme = resolveThemeAttribute('elanous', query.matches); };
    query.addEventListener?.('change', repaint);
    return () => query.removeEventListener?.('change', repaint);
  }, [theme]);

  useEffect(() => {
    if (!client || storageKey !== STORAGE_KEY) return;
    // Keep a saved Mocha selection even if the daemon still reports an older choice.
    // Other registry choices continue following the shared switch.
    const saved = typeof window !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    if (!isRegistryTheme(saved) || saved === LEGACY_DEFAULT) return;
    let active = true;
    const generation = daemonThemeGeneration.current;

    void client.getSwitch(SWITCH_ID)
      .then(({ switch: themeSwitch }) => {
        if (!active || generation !== daemonThemeGeneration.current || !isRegistryTheme(themeSwitch.value)) return;
        if (themeSwitch.value === LEGACY_DEFAULT) return;
        applyTheme(themeSwitch.value);
        localStorage.setItem(STORAGE_KEY, themeSwitch.value);
        localStorage.setItem(EXPLICIT_KEY, themeSwitch.value);
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, [applyTheme, client, storageKey]);

  const setTheme = useCallback((next: ThemeName): void => {
    if (!isThemeName(next)) return;
    daemonThemeGeneration.current += 1;
    applyTheme(next);
    if (typeof window !== 'undefined') {
      localStorage.setItem(storageKey, next);
      if (storageKey === STORAGE_KEY) localStorage.setItem(EXPLICIT_KEY, next);
    }
    debugLog('webterm.provider.theme.set', { theme: next });
    if (storageKey === STORAGE_KEY && isRegistryTheme(next)) void client?.putSwitch(SWITCH_ID, { value: next }).catch(() => undefined);
  }, [applyTheme, client, storageKey]);

  return (
    <ThemeContext.Provider value={{ theme, setTheme, themes: PWA_THEMES }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>');
  return ctx;
}
