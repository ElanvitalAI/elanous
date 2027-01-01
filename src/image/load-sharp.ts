/** The picture library has one native binary for each system. Loaded here, when a picture is worked on: a computer where that binary is missing
 *  or does not run starts all the same, and only the picture says why it cannot be made. */
export async function loadSharp(): Promise<typeof import('sharp')> {
  try {
    const loaded = await import('sharp') as { default?: typeof import('sharp') };
    return loaded.default ?? loaded as unknown as typeof import('sharp');
  } catch (cause) {
    const why = (cause instanceof Error ? cause.message : String(cause)).split('\n')[0]!;
    throw new Error(`Pictures cannot be worked on: the library sharp does not load on this computer (${why})`, { cause });
  }
}
