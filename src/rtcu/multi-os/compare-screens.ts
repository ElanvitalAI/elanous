export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ObservedElement {
  id: string;
  text: string;
  box: Box;
  clipped: boolean | null;
}

export interface ScreenObservation {
  image: string;
  content: Box;
  elements: readonly ObservedElement[] | null;
}

export interface Mark {
  number: number;
  box: Box;
  estimated: boolean;
}

export interface Difference {
  number: number;
  kind: 'missing' | 'clipped' | 'size';
  description: string;
}

export interface ComparedScreen {
  image: string;
  content: Box;
  marks: Mark[];
}

export interface Comparison {
  differences: Difference[];
  windows: ComparedScreen;
  mac: ComparedScreen;
  notObserved: string[];
}

export interface ScreenObservationSources {
  windows: () => ScreenObservation | Promise<ScreenObservation>;
  mac: () => ScreenObservation | Promise<ScreenObservation>;
  sizeThreshold: number;
}

function validBox(box: Box): boolean {
  return [box.x, box.y, box.width, box.height].every(Number.isFinite)
    && box.width > 0 && box.height > 0;
}

function inside(box: Box, content: Box): boolean {
  return box.x >= content.x && box.y >= content.y
    && box.x + box.width <= content.x + content.width
    && box.y + box.height <= content.y + content.height;
}

function project(box: Box, from: Box, to: Box): Box {
  return {
    x: to.x + ((box.x - from.x) / from.width) * to.width,
    y: to.y + ((box.y - from.y) / from.height) * to.height,
    width: (box.width / from.width) * to.width,
    height: (box.height / from.height) * to.height,
  };
}

function missingWords(shorter: string, longer: string): string[] | null {
  const shortWords = shorter.trim().split(/\s+/u).filter(Boolean);
  const longWords = longer.trim().split(/\s+/u).filter(Boolean);
  if (shortWords.length >= longWords.length) return null;
  let shortIndex = 0;
  const missing: string[] = [];
  for (const word of longWords) {
    if (shortIndex < shortWords.length && shortWords[shortIndex] === word) shortIndex += 1;
    else missing.push(word);
  }
  if (shortIndex !== shortWords.length || missing.some(word => shortWords.includes(word))) return null;
  return missing;
}

function validateObservation(name: 'Windows' | 'Mac', screen: ScreenObservation): void {
  if (!screen || typeof screen.image !== 'string' || !screen.image.trim()
    || !screen.content || !validBox(screen.content)) {
    throw new Error(`Invalid ${name} screen observation`);
  }
  if (screen.elements !== null && !Array.isArray(screen.elements)) {
    throw new Error('Invalid element observations');
  }
  if (screen.elements === null) return;
  const ids = new Set<string>();
  for (const element of screen.elements) {
    if (!element || typeof element.id !== 'string' || !element.id || ids.has(element.id)
      || typeof element.text !== 'string' || !element.box || !validBox(element.box)
      || !inside(element.box, screen.content)
      || ![true, false, null].includes(element.clipped)) {
      throw new Error(`Invalid ${name} element`);
    }
    ids.add(element.id);
  }
}

/** Compare two app-provided observations. The threshold is always explicit and strict. */
export function compareScreens(
  windows: ScreenObservation,
  mac: ScreenObservation,
  sizeThreshold: number,
): Comparison {
  if (!Number.isFinite(sizeThreshold) || sizeThreshold < 0) {
    throw new Error('Invalid content bounds or size threshold');
  }
  validateObservation('Windows', windows);
  validateObservation('Mac', mac);

  const result: Comparison = {
    differences: [],
    windows: { image: windows.image, content: windows.content, marks: [] },
    mac: { image: mac.image, content: mac.content, marks: [] },
    notObserved: [],
  };
  for (const [name, screen] of [['Windows', windows], ['Mac', mac]] as const) {
    if (screen.elements === null) {
      result.notObserved.push(`${name} text and controls not observed`);
      continue;
    }
    for (const element of screen.elements) {
      if (element.clipped === null) result.notObserved.push(`${name}: clipping of ${element.id} not observed`);
    }
  }
  if (windows.elements === null || mac.elements === null) return result;

  const windowsById = new Map(windows.elements.map(element => [element.id, element]));
  const macById = new Map(mac.elements.map(element => [element.id, element]));
  const addDifference = (
    kind: Difference['kind'],
    description: string,
    windowsElement: ObservedElement | undefined,
    macElement: ObservedElement | undefined,
  ): void => {
    const number = result.differences.length + 1;
    result.differences.push({ number, kind, description });
    result.windows.marks.push({
      number,
      box: windowsElement ? windowsElement.box : project(macElement!.box, mac.content, windows.content),
      estimated: !windowsElement,
    });
    result.mac.marks.push({
      number,
      box: macElement ? macElement.box : project(windowsElement!.box, windows.content, mac.content),
      estimated: !macElement,
    });
  };

  const ids = [...new Set([...windowsById.keys(), ...macById.keys()])].sort();
  for (const id of ids) {
    const windowsElement = windowsById.get(id);
    const macElement = macById.get(id);
    if (!windowsElement || !macElement) {
      const element = windowsElement ?? macElement!;
      addDifference(
        'missing',
        `${element.text} is missing on ${windowsElement ? 'Mac' : 'Windows'}.`,
        windowsElement,
        macElement,
      );
      continue;
    }

    if (windowsElement.text !== macElement.text && windowsElement.clipped !== null && macElement.clipped !== null
      && !windowsElement.clipped && !macElement.clipped) {
      const missingOnWindows = missingWords(windowsElement.text, macElement.text);
      const missingOnMac = missingWords(macElement.text, windowsElement.text);
      const missing = missingOnWindows ?? missingOnMac;
      if (missing) {
        for (const word of missing) {
          addDifference('missing', `${word} is missing on ${missingOnWindows ? 'Windows' : 'Mac'}.`, windowsElement, macElement);
        }
      } else {
        result.notObserved.push(`Text mismatch for ${id} could not be classified`);
      }
    } else if (windowsElement.text !== macElement.text && (windowsElement.clipped === null || macElement.clipped === null)) {
      result.notObserved.push(`Text mismatch for ${id} could not be classified`);
    }

    if (windowsElement.clipped === true || macElement.clipped === true) {
      addDifference(
        'clipped',
        `${windowsElement.text} is clipped on ${windowsElement.clipped && macElement.clipped
          ? 'Windows and Mac' : windowsElement.clipped ? 'Windows' : 'Mac'}.`,
        windowsElement,
        macElement,
      );
    }

    const windowsWidth = windowsElement.box.width / windows.content.width;
    const macWidth = macElement.box.width / mac.content.width;
    const windowsHeight = windowsElement.box.height / windows.content.height;
    const macHeight = macElement.box.height / mac.content.height;
    const widthDiff = Math.max(windowsWidth, macWidth) / Math.min(windowsWidth, macWidth) - 1;
    const heightDiff = Math.max(windowsHeight, macHeight) / Math.min(windowsHeight, macHeight) - 1;
    if (widthDiff > sizeThreshold || heightDiff > sizeThreshold) {
      addDifference('size', `${windowsElement.text} differs in size by more than the configured threshold.`, windowsElement, macElement);
    }
  }
  return result;
}

/** Obtain both app observations through their adapters before comparing them. */
export async function compareObservedScreens(sources: ScreenObservationSources): Promise<Comparison> {
  const [windows, mac] = await Promise.all([sources.windows(), sources.mac()]);
  return compareScreens(windows, mac, sources.sizeThreshold);
}
