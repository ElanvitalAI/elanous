// A scene's pretend program often waits until the scene writes a file. A scene that is killed never writes it, and a
// program in its own process group then waits for ever: on 12-28 one held a rented server that was told to leave.

/** Shell text that waits for `file`. It ends the program with 75 when the scene's process is gone, or after ten minutes.
 *  `file` and `scene` are put in as they are: a quoted path or number, or a shell variable in double quotes. */
export function waitWithScene(file: string, scene: string = String(process.pid)): string {
  return `_until=$(($(date +%s) + 600)); while [ ! -f ${file} ]; do kill -0 ${scene} 2>/dev/null && [ "$(date +%s)" -lt "$_until" ] || exit 75; sleep .05; done`;
}
