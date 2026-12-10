// DESKTOP-MAIN-BUNDLE-LOADS-1 — shared desktop bundle-load gate helper (clean vs poisoned isolated copies).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

const ELECTRON_STUB_CJS = `
const noop = () => {};
const win = () => ({ isDestroyed: () => false, isVisible: () => false, isMinimized: () => false, restore: noop, focus: noop, webContents: { send: noop, on: noop }, on: noop, loadURL: noop, setBounds: noop });
module.exports = {
  app: { getPath: () => process.cwd(), whenReady: () => new Promise(noop), requestSingleInstanceLock: () => false, on: noop, quit: noop, isPackaged: false, getVersion: () => '0.0.0', dock: { setIcon: noop }, setName: noop, setAsDefaultProtocolClient: noop },
  BrowserWindow: Object.assign(function BrowserWindow() { return win(); }, { getAllWindows: () => [] }),
  WebContentsView: function WebContentsView() { return { webContents: { send: noop, on: noop, loadURL: noop }, setBounds: noop }; },
  shell: { openExternal: noop, showItemInFolder: noop },
  dialog: { showMessageBox: async () => ({ response: 1 }), showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  ipcMain: { on: noop, handle: noop, removeHandler: noop },
  Menu: { setApplicationMenu: noop, buildFromTemplate: () => ({}) },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1280, height: 800 } }) },
  session: { defaultSession: {} },
  nativeImage: { createFromPath: () => ({}) },
};
`;

/** Production modules under apps/desktop/src reachable from main.ts. Tests stay out. */
export function desktopProductionFiles(root: string): string[] {
  const seen = new Set<string>();
  const stack = [join(root, 'apps/desktop/src/main.ts')];
  const specRe = /(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g;
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    if (!file.startsWith(join(root, 'apps/desktop/src/'))) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(specRe)) {
      const spec = match[1]!;
      const base = resolve(dirname(file), spec);
      const candidates = spec.endsWith('.js')
        ? [base.replace(/\.js$/, '.ts')]
        : spec.endsWith('.ts')
          ? [base]
          : [`${base}.ts`, join(base, 'index.ts')];
      for (const next of candidates) {
        if (next.startsWith(join(root, 'apps/desktop/src/')) && next.endsWith('.ts') && existsSync(next)) stack.push(next);
      }
    }
  }
  return [...seen];
}

/** Copies the reachable desktop source graph into an isolated temp directory with repo node_modules linked. */
export function copyDesktopImportGraph(repoRoot: string, tempRoot = tmpdir()): string {
  const copy = mkdtempSync(join(tempRoot, 'eln-desktop-copy-'));
  if (existsSync(join(repoRoot, 'node_modules'))) {
    symlinkSync(join(repoRoot, 'node_modules'), join(copy, 'node_modules'));
  }
  const copied = new Set<string>();
  const pending = desktopProductionFiles(repoRoot);
  const specRe = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;
  while (pending.length) {
    const file = pending.pop()!;
    if (copied.has(file) || !file.startsWith(repoRoot + '/')) continue;
    copied.add(file);
    const dest = join(copy, relative(repoRoot, file));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, readFileSync(file));
    if (!file.endsWith('.ts')) continue;
    for (const match of readFileSync(file, 'utf8').matchAll(specRe)) {
      const spec = match[1]!;
      if (!spec.startsWith('.')) continue;
      const base = resolve(dirname(file), spec);
      const candidates = [base, `${base}.ts`, join(base, 'index.ts'), base.replace(/\.js$/, '.ts')];
      for (const next of candidates) {
        if (next.startsWith(repoRoot + '/') && existsSync(next) && !copied.has(next)) pending.push(next);
      }
    }
  }
  return copy;
}

/** Bundles `entry` for Node with an Electron stub, neutralizes Bun's import.meta.dir, and executes it. */
export async function runBundleLoadGate(entry: string, tempRoot = tmpdir()): Promise<{ ok: boolean; reason: string }> {
  const outdir = mkdtempSync(join(tempRoot, 'eln-desktop-bundle-'));
  try {
    const stubDir = join(outdir, 'node_modules/electron');
    mkdirSync(stubDir, { recursive: true });
    writeFileSync(join(stubDir, 'package.json'), JSON.stringify({ name: 'electron', version: '0.0.0', main: 'index.cjs' }));
    writeFileSync(join(stubDir, 'index.cjs'), ELECTRON_STUB_CJS);
    const build = await Bun.build({
      entrypoints: [entry],
      outdir,
      target: 'node',
      format: 'esm',
      external: ['electron'],
    });
    if (!build.success) {
      return { ok: false, reason: build.logs.map((log) => log.message).join('\n') || 'bundle failed' };
    }
    const outfile = join(outdir, 'main.js');
    writeFileSync(outfile, readFileSync(outfile, 'utf8').replaceAll('import.meta.dir', '(void 0)'));
    const runner = Bun.which('node') ?? process.execPath;
    const proc = Bun.spawn([runner, outfile], {
      cwd: outdir,
      env: { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const reason = `${stderr}\n${stdout}`.trim();
    if (/import\.meta\.dir/.test(reason)) return { ok: false, reason };
    if (code === 0) return { ok: true, reason: reason || 'graph loaded' };
    return { ok: false, reason: reason || `exit ${code}` };
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
}
