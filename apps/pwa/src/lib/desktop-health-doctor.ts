// One recovery attempt per observed outage. A later healthy observation starts a new episode.
export type DoctorState = 'healthy' | 'checking' | 'recovered' | 'needs-you';

export class DesktopHealthDoctor {
  private attempted = false;
  private generation = 0;
  constructor(private readonly run: () => Promise<boolean>, private readonly report: (state: DoctorState) => void) {}

  healthy(): void {
    if (!this.attempted) return;
    this.attempted = false;
    this.generation++;
    this.report('healthy');
  }

  async unreachable(): Promise<void> {
    if (this.attempted) return;
    this.attempted = true;
    const generation = ++this.generation;
    this.report('checking');
    let recovered = false;
    try { recovered = await this.run(); } catch { /* an unavailable doctor is not a recovery */ }
    if (generation === this.generation) this.report(recovered ? 'recovered' : 'needs-you');
  }
}

/** Request the native desktop's fixed recovery action; a browser has no native doctor. */
export function requestDesktopDoctor(): Promise<boolean> {
  if (!navigator.userAgent.includes('Electron/')) return Promise.resolve(false);
  return new Promise((resolve) => {
    const finish = (ok: boolean) => { clearTimeout(timer); window.removeEventListener('elanous-desktop-doctor', onResult); resolve(ok); };
    const onResult = (event: Event) => finish((event as CustomEvent).detail === true);
    const timer = setTimeout(() => finish(false), 60_000);
    window.addEventListener('elanous-desktop-doctor', onResult, { once: true });
    window.open('elanous://health-doctor', '_blank');
  });
}
