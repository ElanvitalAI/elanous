type WeaveResult = { name?: string; text?: string; film?: boolean; error?: string } | null;
type WeaveWindow = Window & { __elanousWeaveRequests?: Record<string, { payload: object; resolve: (result: WeaveResult) => void }> };

/** Desktop relays only requests for the file selected in its native dialog. */
export function weaveFileRequest(payload: object): Promise<WeaveResult> {
  const win = window as WeaveWindow;
  const id = crypto.randomUUID();
  const requests = win.__elanousWeaveRequests ??= {};
  return new Promise((resolve, reject) => {
    requests[id] = { payload, resolve(result) {
      delete requests[id];
      if (result?.error) reject(new Error(result.error));
      else resolve(result);
    } };
    console.info(`elanous-weave-file ${id}`);
  });
}
