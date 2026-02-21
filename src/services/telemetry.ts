import type { TelemetryEvent, UtcISOString } from "../domain/types.js";

export class TelemetryService {
  private readonly events: TelemetryEvent[] = [];
  private sorted = true;

  capture(name: string, at: UtcISOString, payload: Record<string, unknown> = {}): void {
    const last = this.events[this.events.length - 1];
    if (last && at < last.at) {
      this.sorted = false;
    }
    this.events.push({ name, at, payload });
  }

  list(name?: string): TelemetryEvent[] {
    if (!this.sorted) {
      this.events.sort((a, b) => (a.at < b.at ? -1 : 1));
      this.sorted = true;
    }
    const all = [...this.events];
    return name ? all.filter((e) => e.name === name) : all;
  }

  flush(): TelemetryEvent[] {
    const snapshot = this.list();
    this.events.length = 0;
    this.sorted = true;
    return snapshot;
  }
}
