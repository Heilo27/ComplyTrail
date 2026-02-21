import type {
  DeadlineEscalation,
  ProjectRequirement,
  ReminderEvent,
  RequirementStatus,
  UtcISOString,
} from "../domain/types.js";
import { AuditLogService } from "./audit-log.js";
import { TelemetryService } from "./telemetry.js";

type BoardView = "due_date" | "owner" | "status";

// Allowed transitions for the compliance status workflow
export const VALID_TRANSITIONS: Record<RequirementStatus, RequirementStatus[]> = {
  not_started: ["in_progress", "blocked"],
  in_progress: ["ready_for_review", "blocked"],
  ready_for_review: ["accepted", "in_progress"],
  accepted: ["ready_for_review"], // can reopen for re-assessment
  blocked: ["in_progress", "not_started"],
};

export class DeadlineBoardService {
  constructor(
    private readonly audit: AuditLogService,
    private readonly telemetry: TelemetryService,
  ) {}

  groupBoard(requirements: ProjectRequirement[], view: BoardView): Record<string, ProjectRequirement[]> {
    const grouped: Record<string, ProjectRequirement[]> = {};

    for (const requirement of requirements) {
      let key: string;
      if (view === "owner") {
        key = requirement.ownerId ?? "unassigned";
      } else if (view === "status") {
        key = requirement.status;
      } else {
        key = requirement.dueAt ? requirement.dueAt.slice(0, 10) : "no_due_date";
      }
      if (!grouped[key]) {
        grouped[key] = [];
      }
      grouped[key].push(requirement);
    }

    return grouped;
  }

  computeReminderCadence(requirement: ProjectRequirement, now: UtcISOString, timezone: string): ReminderEvent | undefined {
    if (!requirement.dueAt || !requirement.ownerId) {
      return undefined;
    }

    const daysUntilDue = this.dayDiffInTimezone(now, requirement.dueAt, timezone);
    const base = {
      requirementRecordId: requirement.id,
      ownerId: requirement.ownerId,
      dueAt: requirement.dueAt,
    };

    if (daysUntilDue < 0) {
      const event: ReminderEvent = { ...base, cadence: "overdue" };
      this.telemetry.capture("deadline_reminder_sent", now, {
        requirementRecordId: requirement.id,
        cadence: event.cadence,
      });
      return event;
    }

    // Range-based matching: fire the tightest applicable cadence window
    // Ordered most-urgent first so we don't miss a day due to scheduling jitter
    const thresholds: Array<[number, ReminderEvent["cadence"]]> = [
      [1, "T-1"],
      [7, "T-7"],
      [14, "T-14"],
      [30, "T-30"],
    ];

    for (const [maxDays, cadence] of thresholds) {
      if (daysUntilDue <= maxDays) {
        const event: ReminderEvent = { ...base, cadence };
        this.telemetry.capture("deadline_reminder_sent", now, {
          requirementRecordId: requirement.id,
          cadence,
        });
        return event;
      }
    }

    return undefined; // more than 30 days out
  }

  escalateIfOverdue(
    requirement: ProjectRequirement,
    ownerManagerId: string,
    thresholdDays: number,
    actorId: string,
    now: UtcISOString,
    timezone: string,
  ): DeadlineEscalation | undefined {
    if (!requirement.ownerId || !requirement.dueAt) {
      return undefined;
    }

    const diff = this.dayDiffInTimezone(now, requirement.dueAt, timezone);
    if (diff >= 0) {
      return undefined; // not yet overdue
    }

    const overdueDays = Math.abs(diff);
    if (overdueDays < thresholdDays) {
      return undefined;
    }

    const escalation: DeadlineEscalation = {
      requirementRecordId: requirement.id,
      ownerId: requirement.ownerId,
      managerId: ownerManagerId,
      overdueDays,
      escalatedAt: now,
    };

    this.audit.record({
      type: "deadline_escalated",
      actorId,
      at: now,
      entityType: "requirement_record",
      entityId: requirement.id,
      projectId: requirement.projectId,
      metadata: { managerId: ownerManagerId, thresholdDays, overdueDays },
    });
    this.telemetry.capture("deadline_escalated", now, {
      requirementRecordId: requirement.id,
      overdueDays,
      thresholdDays,
    });

    return escalation;
  }

  /**
   * Validates the status transition against the state machine and records the audit event.
   * NOTE: This method returns the updated requirement object but does NOT persist it.
   * Callers must use RequirementWizardService.updateRequirementStatus() for durable status
   * updates that are reflected in listBoard() calls.
   */
  transitionStatus(requirement: ProjectRequirement, status: RequirementStatus, actorId: string, at: UtcISOString): ProjectRequirement {
    const allowed = VALID_TRANSITIONS[requirement.status];
    if (!allowed.includes(status)) {
      throw new Error(
        `Invalid status transition: "${requirement.status}" → "${status}". Allowed: [${allowed.join(", ")}]`,
      );
    }

    const updated: ProjectRequirement = { ...requirement, status, updatedAt: at };
    this.audit.record({
      type: "requirement_status_updated",
      actorId,
      at,
      entityType: "requirement_record",
      entityId: requirement.id,
      projectId: requirement.projectId,
      metadata: { fromStatus: requirement.status, toStatus: status },
    });
    return updated;
  }

  private dayDiffInTimezone(fromIso: UtcISOString, toIso: UtcISOString, timeZone: string): number {
    const toKey = (iso: string): string => {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(new Date(iso));
      const y = parts.find((p) => p.type === "year")?.value;
      const m = parts.find((p) => p.type === "month")?.value;
      const d = parts.find((p) => p.type === "day")?.value;
      if (!y || !m || !d) {
        throw new Error("Could not resolve timezone date parts");
      }
      return `${y}-${m}-${d}`;
    };

    const dayIndex = (ymd: string): number => {
      const [y, m, d] = ymd.split("-").map((v) => Number.parseInt(v, 10));
      return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
    };

    return dayIndex(toKey(toIso)) - dayIndex(toKey(fromIso));
  }
}
