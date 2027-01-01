export interface LineJob {
  readonly id: string;
  readonly sessionId: string;
  readonly computers: readonly string[];
}

interface WaitingJob {
  readonly job: LineJob;
  readonly resolve: (release: (() => void) | null) => void;
  readonly progress?: (position: number, before: string) => void;
}

/** A service-local line. Each reservation owns all its computers until released. */
export class JobLine {
  private readonly active = new Map<string, LineJob>();
  private readonly waiting: WaitingJob[] = [];

  constructor(private readonly maxWaiting: number) {
    if (!Number.isSafeInteger(maxWaiting) || maxWaiting < 0) throw new Error('Invalid screen job line capacity');
  }

  private conflicts(a: LineJob, b: LineJob): boolean {
    return a.computers.some(computer => b.computers.includes(computer));
  }

  private start(job: LineJob): () => void {
    for (const computer of job.computers) this.active.set(computer, job);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const computer of job.computers) if (this.active.get(computer) === job) this.active.delete(computer);
      this.drain();
    };
  }

  private available(job: LineJob): boolean {
    return job.computers.every(computer => !this.active.has(computer));
  }

  private announce(): void {
    for (let i = 0; i < this.waiting.length; i++) {
      const row = this.waiting[i]!;
      const previous = this.waiting.slice(0, i).reverse().find(other => this.conflicts(row.job, other.job))?.job
        ?? row.job.computers.map(computer => this.active.get(computer)).find(Boolean);
      if (previous && row.progress) {
        try { row.progress(i + 1, previous.id); } catch { /* A disconnected progress listener must not hold a computer. */ }
      }
    }
  }

  private drain(): void {
    for (let i = 0; i < this.waiting.length;) {
      const row = this.waiting[i]!;
      if (this.available(row.job) && !this.waiting.slice(0, i).some(other => this.conflicts(row.job, other.job))) {
        this.waiting.splice(i, 1);
        row.resolve(this.start(row.job));
      } else i++;
    }
    this.announce();
  }

  acquire(job: LineJob, progress?: (position: number, before: string) => void): Promise<(() => void) | null> {
    if (!job.computers.length || new Set(job.computers).size !== job.computers.length) throw new Error('Invalid screen job computers');
    if (this.available(job) && !this.waiting.some(other => this.conflicts(job, other.job))) return Promise.resolve(this.start(job));
    if (this.waiting.length >= this.maxWaiting) return Promise.resolve(null);
    return new Promise(resolve => {
      this.waiting.push({ job, resolve, progress });
      this.announce();
    });
  }

  cancelSession(sessionId: string): void {
    for (let i = this.waiting.length - 1; i >= 0; i--) {
      const row = this.waiting[i]!;
      if (row.job.sessionId === sessionId) {
        this.waiting.splice(i, 1);
        row.resolve(null);
      }
    }
    this.drain();
  }
}
