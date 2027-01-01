// TERMINAL-HAND — how the keyboard of one of our own terminals on Windows is set. A program of its own, `bun windows-keyboard.ts <shell pid>`:
// a program can be on one console only, so the reader leaves its own and joins the shell's for a moment. It opens the console for reading
// only and changes nothing. The shell has to be a child of the program that started this reader; any other window of the person is refused.
// Says «<mode> <file name of the shell>», or nothing with exit 1. Started as a file (front.ts), never imported.
import { dlopen, ptr } from 'bun:ffi';

if (process.platform === 'win32') {
  const { symbols: kernel } = dlopen('kernel32.dll', {
    OpenProcess: { args: ['u32', 'i32', 'u32'], returns: 'ptr' },
    QueryFullProcessImageNameW: { args: ['ptr', 'u32', 'ptr', 'ptr'], returns: 'i32' },
    FreeConsole: { args: [], returns: 'i32' },
    AttachConsole: { args: ['u32'], returns: 'i32' },
    CreateFileW: { args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'u32', 'ptr'], returns: 'ptr' },
    GetConsoleMode: { args: ['ptr', 'ptr'], returns: 'i32' },
  });
  const { symbols: nt } = dlopen('ntdll.dll', { NtQueryInformationProcess: { args: ['ptr', 'u32', 'ptr', 'u32', 'ptr'], returns: 'i32' } });
  const shell = Number(process.argv[2]);
  const answer = (): string | null => {
    // As long as this handle is open, the number stays with this program.
    const handle = Number.isSafeInteger(shell) && shell > 0 ? kernel.OpenProcess(0x1000, 0, shell) : null; // PROCESS_QUERY_LIMITED_INFORMATION
    if (!handle) return null;
    const basic = new BigUint64Array(6); // PROCESS_BASIC_INFORMATION on 64 bit; the last one is the parent
    if (nt.NtQueryInformationProcess(handle, 0, ptr(basic), basic.byteLength, null) !== 0 || Number(basic[5]) !== process.ppid) return null;
    const path = new Uint16Array(1_024), length = new Uint32Array([path.length]);
    if (!kernel.QueryFullProcessImageNameW(handle, 0, ptr(path), ptr(length))) return null;
    const name = Buffer.from(path.buffer, 0, length[0]! * 2).toString('utf16le').split('\\').at(-1);
    kernel.FreeConsole();
    if (!kernel.AttachConsole(shell)) return null;
    const keyboard = kernel.CreateFileW(ptr(Buffer.from('CONIN$\0', 'utf16le')), 0x80000000, 3, null, 3, 0, null); // GENERIC_READ, shared, existing
    const mode = new Uint32Array(1);
    return keyboard && kernel.GetConsoleMode(keyboard, ptr(mode)) ? `${mode[0]} ${name}` : null;
  };
  const said = answer();
  if (said) process.stdout.write(said);
  process.exit(said ? 0 : 1);
}
