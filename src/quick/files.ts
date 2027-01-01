import { execFile } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { spawnWindowsPowerShell } from '../platform/win-powershell-child.cjs';

export interface QuickFile { path: string; name: string; modifiedAt: number }
/** The reader supplies names only; it must not read file contents. */
export type QuickFileReader = (query: string, signal: AbortSignal, sharedFolders: readonly string[]) => Promise<string[]>;
export interface QuickFileSearchOptions {
  /** Explicitly shared directories, including any desired application directories. */
  sharedFolders: string[];
  reader?: QuickFileReader;
  platform?: NodeJS.Platform;
}

const DEADLINE_MS = 300; // not-policy: quick search latency budget
const MAX_RESULTS = 8; // not-policy: quick search result limit
const secret = /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|kdbx)|(?:id_rsa|id_ed25519|credentials|secrets?)(?:\..*)?)$/iu;
function safeComponents(path: string): boolean {
  return path.split(/[\\/]+/u).every(part => !part.startsWith('.') && !secret.test(part));
}

function command(file: string, args: string[], signal: AbortSignal, env?: NodeJS.ProcessEnv): Promise<string[]> {
  return new Promise((resolveCommand, reject) => {
    execFile(file, args, { signal, timeout: DEADLINE_MS, maxBuffer: 1024 * 1024, windowsHide: true, env }, (error, stdout) => {
      if (error) return reject(error);
      resolveCommand(stdout.split(/\r?\n/u).filter(Boolean));
    });
  });
}

/** OS name indexes only. No shell interpolation and no content search. */
export function systemFileReader(platform: NodeJS.Platform = process.platform, run: typeof command = command): QuickFileReader {
  if (platform === 'darwin') return async (query, signal, roots) => {
    const results = await Promise.all(roots.map(root => run('/usr/bin/mdfind', ['-onlyin', root, '-name', query], signal)));
    return results.flat();
  };
  if (platform === 'win32') return (query, signal, roots) => {
    // Arguments are encoded as data, never interpolated into PowerShell source.
    const payload = Buffer.from(JSON.stringify({ query, roots }), 'utf8').toString('base64');
    const script = String.raw`$ErrorActionPreference='Stop'; $d=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json;
function Visible([string]$p) { try { $item=Get-Item -LiteralPath $p -Force -ErrorAction Stop; $owner=(Get-Acl -LiteralPath $p -ErrorAction Stop).GetOwner([Security.Principal.SecurityIdentifier]); if($owner.Value -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { return $false }; while($item) { if($item.Attributes -band ([IO.FileAttributes]::Hidden -bor [IO.FileAttributes]::System -bor [IO.FileAttributes]::ReparsePoint)) { return $false }; if($item -is [IO.FileInfo]) { $item=$item.Directory } else { $item=$item.Parent } }; return $true } catch { return $false } }
$term=$d.query.Replace("'", "''").Replace('[','[[]').Replace('%','[%]').Replace('_','[_]');
$c=New-Object -ComObject ADODB.Connection; $c.Open('Provider=Search.CollatorDSO;Extended Properties="Application=Windows"');
foreach($root in $d.roots) { $uri=([Uri]($root.TrimEnd('\')+'\')).AbsoluteUri.Replace("'", "''"); $sql="SELECT System.ItemPathDisplay FROM SYSTEMINDEX WHERE SCOPE='$uri' AND System.FileName LIKE '%$term%'"; $r=$c.Execute($sql); while(-not $r.EOF) { $p=$r.Fields.Item(0).Value; if($p -and (Visible $p)) { $p }; $r.MoveNext() }; $r.Close() }; $c.Close();
@($env:APPDATA,$env:ProgramData) | ForEach-Object { if($_) { $p=Join-Path $_ 'Microsoft\Windows\Start Menu\Programs'; foreach($root in $d.roots) { $prefix=$root.TrimEnd('\')+'\'; if(($p+'\').StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $p) -and (Visible $p)) { Get-ChildItem -LiteralPath $p -Recurse -File -ErrorAction SilentlyContinue | Where-Object { (Visible $_.FullName) -and $_.Name.IndexOf($d.query,[StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { $_.FullName } } } } }`;
    return spawnWindowsPowerShell(
      (file, args, env) => run(file, args, signal, env),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    );
  };
  return async () => [];
}

/** Fail closed outside the caller's shared folders; results are names, never file contents. */
export async function searchQuickFiles(query: string, options: QuickFileSearchOptions): Promise<QuickFile[]> {
  const normalizedQuery = query.trim();
  const needle = normalizedQuery.toLocaleLowerCase();
  if (!needle || !options.sharedFolders.length) return [];
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<QuickFile[]>(resolveDeadline => {
    timer = setTimeout(() => { controller.abort(); resolveDeadline([]); }, DEADLINE_MS); // wait-reason: bound OS search latency
  });
  const work = async (): Promise<QuickFile[]> => {
    const roots = (await Promise.all(options.sharedFolders.filter(isAbsolute).map(async root => {
      try { return await realpath(root); } catch { return null; }
    }))).filter((root): root is string => root !== null);
    if (!roots.length || controller.signal.aborted) return [];
    const candidates = await (options.reader ?? systemFileReader(options.platform))(normalizedQuery, controller.signal, roots);
    const rows = await Promise.all(candidates.map(async candidate => {
      if (controller.signal.aborted || !isAbsolute(candidate) || !safeComponents(candidate) || !basename(candidate).toLocaleLowerCase().includes(needle)) return null;
      try {
        const path = resolve(candidate);
        const actual = await realpath(path);
        if (actual !== path || !safeComponents(actual)) return null;
        if (!roots.some(root => { const rel = relative(root, actual); return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel); })) return null;
        const info = await lstat(actual);
        const appBundle = info.isDirectory() && /\.app$/iu.test(actual);
        if (!info.isFile() && !appBundle) return null;
        const uid = process.getuid?.();
        if (uid !== undefined && info.uid !== uid && !(appBundle && info.uid === 0)) return null;
        return { path: actual, name: basename(actual), modifiedAt: info.mtimeMs };
      } catch { return null; }
    }));
    const unique = new Map<string, QuickFile>();
    for (const row of rows) if (row) unique.set(row.path, row);
    return [...unique.values()].sort((a, b) => b.modifiedAt - a.modifiedAt || a.path.localeCompare(b.path)).slice(0, MAX_RESULTS);
  };
  try { return await Promise.race([work().catch(() => []), deadline]); }
  finally { if (timer) clearTimeout(timer); controller.abort(); }
}
