'use client';

// STUDIO-FROM-THE-MARKET-REST-C1 — the screen for the remaining piece: a studio is found on a signed
// market, taken with its signature checked, opened, updated to a newer edition and removed.
import React, { useCallback, useRef, useState } from 'react';
import type { InstalledPluginWire, MarketIndexResponse, MarketPluginWire } from '@/nexus/client';
import { openFeatureWindow } from '@/lib/feature-card';
import { useKorean } from '@/lib/screen-words';
import { PageFrame } from '@/components/shell/PageFrame';

export interface StudioMarketClient {
  getPluginsIndex(): Promise<MarketIndexResponse>;
  getInstalledPlugins(): Promise<InstalledPluginWire[]>;
  installMarketPlugin(spec: string, acceptedCapabilities: string[], onLine: (line: string) => void): Promise<void>;
  removeMarketPlugin(name: string): Promise<{ removed: number }>;
  getKeptPluginFiles(): Promise<KeptFolder[]>;
  bringBackPluginFiles(name: string): Promise<{ copied: number; left: number }>;
}

interface KeptFolder { name: string; folder: string; files: number }
interface FoundStudio { market: string; plugin: MarketPluginWire }

const SIGNED = 'ok';

function foundStudios(index: MarketIndexResponse): FoundStudio[] {
  return index.markets
    .filter(market => market.signature === SIGNED)
    .flatMap(market => market.plugins.map(plugin => ({ market: market.name, plugin })));
}

/** Numeric semver order. A version that is not three numbers is not comparable, so it is never «newer». */
function semverParts(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function editionOf(installed: InstalledPluginWire[], name: string): string | null {
  const rows = installed.filter(row => row.name === name).map(row => row.version);
  return rows.sort((a, b) => {
    const left = semverParts(a), right = semverParts(b);
    if (!left || !right) return a < b ? -1 : a > b ? 1 : 0;
    return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
  }).at(-1) ?? null;
}

/** A newer edition than the one installed. An older shelf, the same edition, or an unreadable version is not an update. */
export function isNewerEdition(installed: string, offered: string): boolean {
  const have = semverParts(installed), next = semverParts(offered);
  if (!have || !next) return false;
  return next[0] > have[0] || (next[0] === have[0] && (next[1] > have[1] || (next[1] === have[1] && next[2] > have[2])));
}

/** What the install stream said. A line that is not JSON, or a line with no event, is a failure — never a success. */
export function readInstallLine(line: string): { event: string; plugin?: string; version?: string; reason?: string } {
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return { event: 'failed', reason: 'broken-line' }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { event: 'failed', reason: 'broken-line' };
  const row = parsed as Record<string, unknown>;
  if (typeof row.event !== 'string' || !row.event) return { event: 'failed', reason: 'broken-line' };
  return {
    event: row.event,
    ...(typeof row.plugin === 'string' ? { plugin: row.plugin } : {}),
    ...(typeof row.version === 'string' ? { version: row.version } : {}),
    ...(typeof row.reason === 'string' ? { reason: row.reason } : {}),
  };
}

export function StudioMarketView({ client, openWindow = openFeatureWindow }: {
  client: StudioMarketClient;
  openWindow?: (page: EventTarget, feature: string) => Promise<{ ok: boolean }>;
}) {
  const korean = useKorean();
  const [shelf, setShelf] = useState<{ studios: FoundStudio[]; installed: InstalledPluginWire[]; kept: KeptFolder[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const asked = useRef(0);
  const text = (en: string, ko: string) => (korean ? ko : en);
  const studios = shelf?.studios ?? null;
  const installed = shelf?.installed ?? [];

  const load = useCallback(async () => {
    const mine = asked.current += 1;
    try {
      // An Elanous that does not know the kept folders yet still shows its market.
      const [index, have, kept] = await Promise.all([client.getPluginsIndex(), client.getInstalledPlugins(), client.getKeptPluginFiles().catch(() => [])]);
      if (mine !== asked.current) return null;
      if (!index || !Array.isArray(index.markets) || !Array.isArray(have)) throw new Error('invalid market');
      const next = { studios: foundStudios(index), installed: have, kept: Array.isArray(kept) ? kept : [] };
      setShelf(next);
      return next;
    } catch {
      // A failed read leaves the shelf as it was. It never becomes an empty market, and it is not a success.
      if (mine === asked.current) setNotice(text('Could not load the market. Open this screen again to retry.', '마켓을 불러오지 못했습니다. 이 화면을 다시 열면 한 번 더 불러옵니다.'));
      return null;
    }
  }, [client, korean]);
  // Read once, up front. A page drawn without a browser (the sim, the static build) never runs an effect,
  // and a render must not start the read again.
  // Once, on the first render. A page drawn without a browser never runs an effect, and a later render must not read again.
  const started = useRef(false);
  if (!started.current) { started.current = true; void load(); }

  const take = async (found: FoundStudio) => {
    const spec = `${found.plugin.name}@${found.market}`;
    if (busy) return;
    setBusy(spec);
    setNotice(null);
    const lines: string[] = [];
    try {
      await client.installMarketPlugin(spec, found.plugin.capabilities, line => { lines.push(line); });
    } catch {
      setNotice(text(`${found.plugin.name} was not taken.`, `${found.plugin.name} 을 받지 못했습니다.`));
      setBusy(null);
      return;
    }
    const last = lines.length ? readInstallLine(lines[lines.length - 1]!) : { event: 'failed', reason: 'empty' };
    if (last.event !== 'done' || last.plugin !== found.plugin.name || last.version !== found.plugin.version) {
      setNotice(text(`${found.plugin.name} was not taken${last.reason ? `: ${last.reason}` : '.'}`, `${found.plugin.name} 을 받지 못했습니다${last.reason ? `: ${last.reason}` : '.'}`));
      setBusy(null);
      return;
    }
    setNotice(text(`Took ${found.plugin.name} ${found.plugin.version}. Its signature was checked.`, `${found.plugin.name} ${found.plugin.version} 을 받았습니다. 서명을 확인했습니다.`));
    setBusy(null);
    await load();
  };

  const open = async (found: FoundStudio) => {
    setNotice(null);
    let editions: InstalledPluginWire[];
    try { editions = await client.getInstalledPlugins(); } catch {
      setNotice(text(`${found.plugin.name} did not open: could not check its restricted boundary.`, `${found.plugin.name} 을 열지 못했습니다. 제한된 실행 환경을 확인할 수 없습니다.`));
      return;
    }
    const matching = Array.isArray(editions) ? editions.filter(row => row.name === found.plugin.name && row.market === found.market) : [];
    if (!matching.length || matching.some(row => row.studioBoundary !== 'declaration-only')) {
      setNotice(text(`${found.plugin.name} did not open: restricted studio boundary is unavailable or could not be checked.`, `${found.plugin.name} 을 열지 못했습니다. 제한된 실행 환경을 사용할 수 없거나 확인할 수 없습니다.`));
      return;
    }
    const page = typeof window === 'undefined' ? new EventTarget() : window;
    try {
      const answer = await openWindow(page, found.plugin.name);
      setNotice(answer.ok
        ? text(`Opened ${found.plugin.name}.`, `${found.plugin.name} 을 열었습니다.`)
        : text(`${found.plugin.name} did not open.`, `${found.plugin.name} 이 열리지 않았습니다.`));
    } catch {
      setNotice(text(`${found.plugin.name} did not open.`, `${found.plugin.name} 이 열리지 않았습니다.`));
    }
  };

  const remove = async (found: FoundStudio) => {
    if (busy) return;
    setBusy(found.plugin.name);
    setNotice(null);
    try {
      const result = await client.removeMarketPlugin(found.plugin.name);
      if (!result || typeof result.removed !== 'number' || result.removed < 1) {
        setNotice(text(`${found.plugin.name} was not removed.`, `${found.plugin.name} 을 지우지 못했습니다.`));
      } else {
        setNotice(text(`Removed ${found.plugin.name} from this device.`, `이 기기에서 ${found.plugin.name} 을 지웠습니다.`));
      }
    } catch {
      setNotice(text(`${found.plugin.name} was not removed.`, `${found.plugin.name} 을 지우지 못했습니다.`));
    }
    setBusy(null);
    await load();
  };

  const bringBack = async (found: FoundStudio) => {
    if (busy) return;
    setBusy(found.plugin.name);
    setNotice(null);
    try {
      const { copied, left } = await client.bringBackPluginFiles(found.plugin.name);
      setNotice(text(`Brought back ${copied} files.${left ? ` ${left} stay only in the kept folder: a file of the same name is already there, or the file can run.` : ''}`,
        `파일 ${copied}개를 가져왔습니다.${left ? ` ${left}개는 보관 폴더에만 있습니다. 같은 이름의 파일이 이미 있거나, 실행할 수 있는 파일입니다.` : ''}`));
    } catch {
      setNotice(text('The files were not brought back. They are still in the kept folder.', '파일을 가져오지 못했습니다. 보관 폴더에 그대로 있습니다.'));
    }
    setBusy(null);
    await load();
  };

  return <section aria-label={text('Studios from the market', '마켓의 스튜디오')}>
    <PageFrame title={text('Studios from the market', '마켓의 스튜디오')} lead={text('Only a market whose signature checks is listed.', '서명이 확인된 마켓만 나옵니다.')}
      actions={<button type="button" onClick={() => { void load(); }}>{text('Refresh', '다시 읽기')}</button>}>
      {notice && <p role="status" className="text-sm">{notice}</p>}
      {studios === null && !notice && <p className="text-sm text-muted-foreground">{text('Loading the market…', '마켓을 불러오는 중…')}</p>}
      {studios?.length === 0 && <p className="text-sm text-muted-foreground">{text('No signed studio is on the market.', '서명이 확인된 스튜디오가 마켓에 없습니다.')}</p>}
      {studios && studios.length > 0 && <ul className="space-y-3">{studios.map(found => {
        const have = editionOf(installed, found.plugin.name);
        const newer = have !== null && isNewerEdition(have, found.plugin.version);
        const spec = `${found.plugin.name}@${found.market}`;
        const kept = (shelf?.kept ?? []).filter(row => row.name === found.plugin.name);
        return <li key={spec} className="space-y-3 rounded-lg border border-border bg-card p-4" data-studio={found.plugin.name} data-market={found.market} data-signature={SIGNED} data-version={found.plugin.version}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <span className="text-sm font-semibold">{found.plugin.name}</span>
              <p className="text-xs text-muted-foreground">{found.plugin.version} · {found.market}{have !== null && ` · ${text(`Installed ${have}`, `설치됨 ${have}`)}`}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {have === null && <button type="button" disabled={busy !== null} onClick={() => { void take(found); }}>{text('Take', '받기')}</button>}
              {have !== null && <button type="button" onClick={() => { void open(found); }}>{text('Open', '열기')}</button>}
              {newer && <button type="button" disabled={busy !== null} onClick={() => { void take(found); }}>{text(`Update to ${found.plugin.version}`, `${found.plugin.version} 으로 업데이트`)}</button>}
              {have !== null && <button type="button" disabled={busy !== null} onClick={() => { void remove(found); }}>{text('Remove', '지우기')}</button>}
            </div>
          </div>
          {kept.length > 0 && <div className="flex flex-wrap items-end justify-between gap-3 border-t border-border pt-3">
            <div className="min-w-0 space-y-1 text-sm">{kept.map(row => <p key={row.folder} data-kept={row.folder}>{have === null
              ? text(`The ${row.files} files you made are kept on the computer that runs Elanous:`, `만드신 파일 ${row.files}개는 엘라누스가 도는 컴퓨터에 그대로 있습니다:`)
              : text(`${row.files} files from an earlier install are kept here:`, `지난번에 만드신 파일 ${row.files}개가 보관되어 있습니다:`)} <code className="break-all text-xs text-muted-foreground">{row.folder}</code></p>)}</div>
            {have !== null && <button type="button" disabled={busy !== null} onClick={() => { void bringBack(found); }}>{text('Bring back', '가져오기')}</button>}
          </div>}
        </li>;
      })}</ul>}
    </PageFrame>
  </section>;
}
