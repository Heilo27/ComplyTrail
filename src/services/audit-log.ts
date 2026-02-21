import type { AuditEvent, UtcISOString } from "../domain/types.js";

export class AuditLogService {
  private readonly events: AuditEvent[] = [];
  private sorted = true;

  record(event: AuditEvent): void {
    const last = this.events[this.events.length - 1];
    if (last && event.at < last.at) {
      this.sorted = false;
    }
    this.events.push(event);
  }

  list(): AuditEvent[] {
    if (!this.sorted) {
      this.events.sort((a, b) => (a.at < b.at ? -1 : 1));
      this.sorted = true;
    }
    return [...this.events];
  }

  listByEntity(entityType: string, entityId: string): AuditEvent[] {
    return this.list().filter((e) => e.entityType === entityType && e.entityId === entityId);
  }

  listByProject(projectId: string, fromInclusive?: UtcISOString, toInclusive?: UtcISOString): AuditEvent[] {
    return this.list().filter((e) => {
      const matchesProject =
        e.projectId === projectId ||
        e.metadata["projectId"] === projectId ||
        (e.entityType === "project" && e.entityId === projectId);
      if (!matchesProject) return false;
      if (fromInclusive && e.at < fromInclusive) return false;
      if (toInclusive && e.at > toInclusive) return false;
      return true;
    });
  }

  summarize(fromInclusive?: UtcISOString, toInclusive?: UtcISOString): AuditEvent[] {
    return this.list().filter((e) => {
      if (fromInclusive && e.at < fromInclusive) return false;
      if (toInclusive && e.at > toInclusive) return false;
      return true;
    });
  }
}
