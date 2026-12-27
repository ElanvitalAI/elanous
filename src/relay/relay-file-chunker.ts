/** Bounded binary coalescing; emit resolves before its buffer can be reused. */
export class RelayFileChunker {
  readonly #buffer: Uint8Array;
  #used = 0;
  #busy = false;
  #finished = false;

  constructor(size: number) {
    if (!Number.isSafeInteger(size) || size < 1 || size > 64 * 1024) throw new RangeError('invalid relay file chunk size');
    this.#buffer = new Uint8Array(size);
  }

  async write(input: Uint8Array, emit: (piece: Uint8Array) => Promise<void>): Promise<void> {
    if (this.#finished || this.#busy) throw new Error('relay file chunker is not writable');
    this.#busy = true;
    try {
      for (let offset = 0; offset < input.byteLength;) {
        const size = Math.min(this.#buffer.byteLength - this.#used, input.byteLength - offset);
        this.#buffer.set(input.subarray(offset, offset + size), this.#used);
        this.#used += size;
        offset += size;
        if (this.#used === this.#buffer.byteLength) {
          await emit(this.#buffer);
          this.#used = 0;
        }
      }
    } catch (error) {
      this.#finished = true;
      throw error;
    } finally { this.#busy = false; }
  }

  async finish(emit: (piece: Uint8Array) => Promise<void>): Promise<void> {
    if (this.#finished || this.#busy) throw new Error('relay file chunker is not writable');
    this.#finished = true;
    if (this.#used) await emit(this.#buffer.subarray(0, this.#used));
    this.#used = 0;
  }
}
