import type { RequirementStatus, Role, UtcISOString, WizardAnswers } from "./domain/types.js";
import { AuditLogService } from "./services/audit-log.js";
import { AuditPacketService } from "./services/audit-packet.js";
import { DeadlineBoardService } from "./services/deadline-board.js";
import { EvidenceCollectorService } from "./services/evidence-collector.js";
import { RequirementMapper } from "./services/requirement-mapper.js";
import type { PublishResult } from "./services/requirement-wizard.js";
import { RequirementWizardService } from "./services/requirement-wizard.js";
import { TelemetryService } from "./services/telemetry.js";

export class ComplyTrailApi {
  readonly audit = new AuditLogService();
  readonly telemetry = new TelemetryService();
  readonly mapper: RequirementMapper;
  readonly wizard: RequirementWizardService;
  readonly evidence: EvidenceCollectorService;
  readonly deadlines: DeadlineBoardService;
  readonly packet: AuditPacketService;

  constructor() {
    const templates = RequirementWizardService.defaultTemplates();
    const rules = RequirementWizardService.defaultRules(templates);
    this.mapper = new RequirementMapper(templates, rules);
    this.wizard = new RequirementWizardService(this.mapper, this.audit, this.telemetry);
    this.evidence = new EvidenceCollectorService(this.audit, this.telemetry);
    this.deadlines = new DeadlineBoardService(this.audit, this.telemetry);
    this.packet = new AuditPacketService(this.audit, this.telemetry);
  }

  /**
   * Convenience method: run the wizard start-to-finish accepting all suggestions.
   * Returns both the requirement IDs and any compliance warnings emitted.
   */
  runWizard(projectId: string, answers: WizardAnswers, actorId: string, role: Role, at: UtcISOString): PublishResult {
    const draft = this.wizard.startDraft(projectId, actorId, at);
    this.wizard.saveDraft(draft.id, answers, actorId, at);
    const updatedDraft = this.wizard.getDraft(draft.id);
    return this.wizard.publishDraft(
      draft.id,
      {
        acceptedRequirementIds: updatedDraft?.suggestions.map((item) => item.requirementId) ?? [],
        removedRequirementIds: [],
      },
      actorId,
      role,
      at,
    );
  }

  /**
   * Update the status of a requirement with state machine enforcement.
   * This is the preferred method for status transitions as it persists the change.
   */
  updateRequirementStatus(
    requirementId: string,
    newStatus: RequirementStatus,
    actorId: string,
    at: UtcISOString,
    reason?: string,
  ) {
    return this.wizard.updateRequirementStatus(requirementId, newStatus, actorId, at, reason);
  }
}
