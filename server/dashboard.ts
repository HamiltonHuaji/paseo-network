import type { DashboardEvent, DashboardState, Snapshot } from "../shared/contracts";
import { SourceFiles } from "./files";
import { NoticeQueue } from "./notices";

function diff(previous: DashboardState, current: DashboardState): DashboardEvent | null {
  const remaining = new Map(previous.sources.map((source) => [source.id, source]));
  const upsert: Snapshot[] = [];
  for (const source of current.sources) {
    if (remaining.get(source.id) !== source) upsert.push(source);
    remaining.delete(source.id);
  }
  const remove = [...remaining.keys()];
  const problems = current.problems;
  const problemsChanged = JSON.stringify(previous.problems) !== JSON.stringify(problems);
  if (upsert.length === 0 && remove.length === 0 && !problemsChanged) return null;
  return { type: "change", upsert, remove, problems };
}

export class Dashboard {
  private readonly lifetime = new AbortController();
  private readonly listeners = new Set<() => void>();
  private latest: DashboardState | null = null;
  private reading: Promise<DashboardState> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private polling = false;
  private notificationDemand: AbortController | null = null;

  constructor(
    private readonly sources: SourceFiles,
    private readonly notices: NoticeQueue,
  ) {}

  read(): Promise<DashboardState> {
    this.reading ??= this.refresh().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  async publish(snapshot: Snapshot) {
    await this.sources.publish(snapshot);
    await this.reading;
    await this.read();
  }

  enableNotifications(enabled: boolean) {
    if (this.lifetime.signal.aborted) return;
    if (enabled) {
      this.notificationDemand ??= new AbortController();
    } else {
      this.notificationDemand?.abort();
      this.notificationDemand = null;
    }
    this.schedule();
  }

  async *events(signal: AbortSignal): AsyncGenerator<DashboardEvent> {
    let previous: DashboardState | null = null;
    let wake: (() => void) | undefined;
    const ready = () => wake?.();
    this.listeners.add(ready);
    signal.addEventListener("abort", ready, { once: true });
    this.schedule();
    try {
      await this.read();
      while (!signal.aborted && !this.lifetime.signal.aborted) {
        const state = this.latest;
        if (!state || previous === state) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
          continue;
        }
        const event = previous ? diff(previous, state) : { type: "snapshot" as const, ...state };
        previous = state;
        if (event) yield event;
      }
    } finally {
      signal.removeEventListener("abort", ready);
      this.listeners.delete(ready);
      this.schedule();
    }
  }

  close() {
    this.lifetime.abort();
    this.notificationDemand?.abort();
    for (const listener of this.listeners) listener();
    this.schedule();
  }

  private async refresh(): Promise<DashboardState> {
    const state = await this.sources.read().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      return {
        sources: this.latest?.sources ?? [],
        problems: [{ id: "storage", message: message.slice(0, 1024) }],
      };
    });
    if (!this.latest || diff(this.latest, state)) {
      this.latest = state;
      for (const listener of this.listeners) listener();
    }
    return this.latest;
  }

  private schedule() {
    const hasDemand = this.notificationDemand !== null || this.listeners.size > 0;
    if (this.lifetime.signal.aborted || !hasDemand) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
    } else if (!this.timer && !this.polling) {
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.poll();
      }, 5000);
    }
  }

  private async poll() {
    this.polling = true;
    try {
      if (this.listeners.size > 0) await this.read();
      if (this.notificationDemand) await this.notices.deliver(this.notificationDemand.signal);
    } catch (error) {
      console.warn("Dashboard polling failed", error);
    } finally {
      this.polling = false;
      this.schedule();
    }
  }
}
