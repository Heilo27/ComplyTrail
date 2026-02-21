import type { AuditPacket, ProjectRequirement, RequirementArtifactLink, UtcISOString } from "../domain/types.js";
import { AuditLogService } from "./audit-log.js";
import { TelemetryService } from "./telemetry.js";

interface ExportInput {
  projectId: string;
  requirements: ProjectRequirement[];
  links: RequirementArtifactLink[];
  from?: UtcISOString;
  to?: UtcISOString;
  at: UtcISOString;
  abortSignal?: AbortSignal;
}

const SLO_MS = 60_000;

export class AuditPacketService {
  constructor(
    private readonly audit: AuditLogService,
    private readonly telemetry: TelemetryService,
  ) {}

  exportPacket(input: ExportInput): AuditPacket {
    const started = Date.now();
    this.telemetry.capture("packet_export_started", input.at, {
      projectId: input.projectId,
      requirementCount: input.requirements.length,
      artifactLinkCount: input.links.length,
    });

    // Index links by requirementId for O(1) lookup in the warning loop
    const linksByRequirementId = new Map<string, RequirementArtifactLink[]>();
    for (const link of input.links) {
      const current = linksByRequirementId.get(link.requirementId) ?? [];
      linksByRequirementId.set(link.requirementId, [...current, link]);
    }

    const warnings: string[] = [];
    for (const requirement of input.requirements) {
      input.abortSignal?.throwIfAborted();

      if (requirement.status === "accepted") {
        const attached = linksByRequirementId.get(requirement.id) ?? [];
        if (attached.length === 0) {
          warnings.push(`Accepted requirement ${requirement.id} has no linked evidence`);
        }
      }
    }

    // Use project-scoped audit events so the packet doesn't leak cross-project activity
    const activityLog = this.audit.listByProject(input.projectId, input.from, input.to);

    const packet: AuditPacket = {
      generatedAt: input.at,
      requirementSummary: input.requirements.map((item) => ({
        requirementRecordId: item.id,
        requirementId: item.requirementId,
        title: item.title,
        status: item.status,
        ownerId: item.ownerId,
        dueAt: item.dueAt,
      })),
      evidenceIndex: input.links.map((link) => ({
        requirementRecordId: link.requirementId,
        artifactKey: link.artifactKey,
        version: link.version,
        reviewState: link.reviewState,
      })),
      activityLog: activityLog.map((event) => ({
        type: event.type,
        actorId: event.actorId,
        at: event.at,
      })),
      warnings,
    };

    const elapsedMs = Date.now() - started;

    // SLO breach: warn inside the packet rather than discarding completed work.
    // The packet is valid data — throw it away only on caller's explicit decision.
    if (elapsedMs > SLO_MS) {
      packet.warnings.push(
        `Export exceeded ${SLO_MS / 1000}s SLO (took ${elapsedMs}ms). Packet is complete but performance may be degraded.`,
      );
      this.telemetry.capture("packet_export_slo_breach", input.at, {
        projectId: input.projectId,
        elapsedMs,
        requirementCount: input.requirements.length,
        linkCount: input.links.length,
      });
    }

    this.telemetry.capture("packet_export_completed", input.at, {
      projectId: input.projectId,
      elapsedMs,
      artifactLinkCount: input.links.length,
      warningCount: packet.warnings.length,
    });

    return packet;
  }
}
