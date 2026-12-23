export interface OpenThere {
  status: 'read' | 'not-opened' | 'needs-human';
  text: string;
  picture: string | null;
  why: string;
  guestBack: boolean;
}

type Ports = {
  cutNetwork(guest: string): Promise<void>;
  networkOff(guest: string): Promise<boolean | null>;
  copyIn(guest: string, path: string): Promise<void>;
  read(guest: string): Promise<{ text: string; pngBase64: string | null }>;
  back(guest: string): Promise<boolean>;
  guest: string;
};

function png(value: string | null): string | null {
  if (typeof value !== 'string' || value.length > Math.ceil(5 * 1024 * 1024 / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length <= 5 * 1024 * 1024 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? value : null;
}

export async function openThere(file: { path: string; sha256: string; bytes: number }, ports: Ports): Promise<OpenThere> {
  let result: OpenThere = { status: 'not-opened', text: '', picture: null, why: 'The file was not opened.', guestBack: false };
  let copyAttempted = false;
  try {
    await ports.cutNetwork(ports.guest);
    if (await ports.networkOff(ports.guest) !== true) {
      result.why = 'The guest network could not be confirmed off.';
    } else {
      copyAttempted = true;
      await ports.copyIn(ports.guest, file.path);
      const output = await ports.read(ports.guest);
      if (typeof output.text !== 'string') throw new Error('Invalid text');
      const picture = png(output.pngBase64);
      if (!picture) throw new Error('Invalid picture');
      result = { status: 'read', text: output.text.slice(0, 20000), picture, why: 'Here is what it shows. Text from the file.', guestBack: false };
    }
  } catch {
    result = { status: copyAttempted ? 'needs-human' : 'not-opened', text: '', picture: null, why: 'The guest could not read the file.', guestBack: false };
  }
  try {
    result.guestBack = await ports.back(ports.guest) === true;
  } catch {
    result.guestBack = false;
  }
  if (!result.guestBack) return { status: 'needs-human', text: '', picture: null, why: 'The guest did not return to its snapshot. Do not use it again.', guestBack: false };
  return result;
}
