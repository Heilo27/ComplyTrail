import { randomUUID } from "node:crypto";
import type {
  MappingDelta,
  ProjectRequirement,
  RequirementStatus,
  RequirementTemplate,
  Role,
  UtcISOString,
  WizardAnswers,
  WizardDraft,
} from "../domain/types.js";
import { AuditLogService } from "./audit-log.js";
import { RequirementMapper } from "./requirement-mapper.js";
import { TelemetryService } from "./telemetry.js";

// Valid status transitions for compliance workflow integrity
const VALID_TRANSITIONS: Record<RequirementStatus, RequirementStatus[]> = {
  not_started: ["in_progress", "blocked"],
  in_progress: ["ready_for_review", "blocked"],
  ready_for_review: ["accepted", "in_progress"],
  accepted: ["ready_for_review"], // can reopen for re-assessment
  blocked: ["in_progress", "not_started"],
};

interface PublishDecision {
  acceptedRequirementIds: string[];
  removedRequirementIds: string[];
  ownerByRequirementId?: Record<string, string>;
  dueAtByRequirementId?: Record<string, UtcISOString>;
}

export interface PublishResult {
  requirements: ProjectRequirement[];
  warnings: string[];
}

export class RequirementWizardService {
  private readonly drafts = new Map<string, WizardDraft>();
  private readonly boardsByProject = new Map<string, ProjectRequirement[]>();
  // Fast lookup: requirementRecordId -> projectId
  private readonly requirementIndex = new Map<string, string>();

  constructor(
    private readonly mapper: RequirementMapper,
    private readonly audit: AuditLogService,
    private readonly telemetry: TelemetryService,
  ) {}

  startDraft(projectId: string, actorId: string, at: UtcISOString): WizardDraft {
    const id = `draft-${randomUUID()}`;
    const draft: WizardDraft = {
      id,
      projectId,
      answers: {},
      suggestions: [],
      warnings: [],
      status: "draft",
      createdBy: actorId,
      createdAt: at,
      updatedAt: at,
    };
    this.drafts.set(id, draft);
    this.audit.record({
      type: "wizard_started",
      actorId,
      at,
      entityType: "wizard_draft",
      entityId: id,
      projectId,
      metadata: { projectId },
    });
    this.telemetry.capture("wizard_started", at, { projectId, draftId: id });
    return structuredClone(draft);
  }

  getDraft(draftId: string): WizardDraft | undefined {
    const draft = this.drafts.get(draftId);
    return draft ? structuredClone(draft) : undefined;
  }

  saveDraft(draftId: string, answers: WizardAnswers, actorId: string, at: UtcISOString): { draft: WizardDraft; delta: MappingDelta } {
    const draft = this.drafts.get(draftId);
    if (!draft) {
      throw new Error(`Unknown draft: ${draftId}`);
    }

    const previousSuggestions = draft.suggestions;
    const nextSuggestions = this.mapper.map(answers);
    const delta = RequirementMapper.buildDelta(previousSuggestions, nextSuggestions);

    draft.answers = structuredClone(answers);
    draft.suggestions = nextSuggestions;
    draft.warnings = this.getComplianceWarnings(answers);
    draft.updatedAt = at;

    this.audit.record({
      type: "wizard_saved",
      actorId,
      at,
      entityType: "wizard_draft",
      entityId: draft.id,
      projectId: draft.projectId,
      metadata: { projectId: draft.projectId, delta },
    });

    return { draft: structuredClone(draft), delta };
  }

  publishDraft(draftId: string, decision: PublishDecision, actorId: string, role: Role, at: UtcISOString): PublishResult {
    if (role === "viewer") {
      throw new Error("Viewer role cannot publish requirements");
    }

    const draft = this.drafts.get(draftId);
    if (!draft) {
      throw new Error(`Unknown draft: ${draftId}`);
    }

    this.assertComplete(draft.answers);

    const warnings = this.getComplianceWarnings(draft.answers);
    const removed = new Set(decision.removedRequirementIds);

    for (const removedId of removed) {
      this.audit.record({
        type: "requirement_suggestion_removed",
        actorId,
        at,
        entityType: "wizard_draft",
        entityId: draft.id,
        projectId: draft.projectId,
        metadata: { requirementId: removedId },
      });
    }

    // Merge with existing board — preserve prior requirements, add new ones, apply removals
    const existing = this.boardsByProject.get(draft.projectId) ?? [];
    const existingByReqId = new Map(existing.map((r) => [r.requirementId, r]));

    // Remove explicitly removed requirements
    const retained = existing.filter((r) => !removed.has(r.requirementId));

    const accepted = new Set(decision.acceptedRequirementIds.filter((id) => !removed.has(id)));
    const newItems: ProjectRequirement[] = [];

    for (const suggestion of draft.suggestions) {
      if (!accepted.has(suggestion.requirementId)) continue;
      if (existingByReqId.has(suggestion.requirementId)) continue; // already on board

      const template = this.mapper.templateById(suggestion.requirementId);
      if (!template) {
        throw new Error(`Requirement template not found: ${suggestion.requirementId}`);
      }

      const req: ProjectRequirement = {
        id: `req-${randomUUID()}`,
        projectId: draft.projectId,
        requirementId: suggestion.requirementId,
        title: template.title,
        status: "not_started",
        ownerId: decision.ownerByRequirementId?.[suggestion.requirementId],
        dueAt: decision.dueAtByRequirementId?.[suggestion.requirementId],
        createdAt: at,
        updatedAt: at,
      };
      newItems.push(req);
    }

    const board = [...retained, ...newItems];
    this.boardsByProject.set(draft.projectId, board);

    // Update requirement index
    for (const req of board) {
      this.requirementIndex.set(req.id, req.projectId);
    }

    draft.status = "published";
    draft.updatedAt = at;

    this.audit.record({
      type: "requirements_published",
      actorId,
      at,
      entityType: "project",
      entityId: draft.projectId,
      projectId: draft.projectId,
      metadata: {
        draftId,
        added: newItems.length,
        removed: removed.size,
        total: board.length,
      },
    });
    this.telemetry.capture("wizard_completed", at, { projectId: draft.projectId, draftId });
    this.telemetry.capture("requirements_published", at, {
      projectId: draft.projectId,
      added: newItems.length,
      removed: removed.size,
      mapping_override_count: decision.removedRequirementIds.length,
    });

    return { requirements: [...board], warnings };
  }

  listBoard(projectId: string): ProjectRequirement[] {
    return structuredClone(this.boardsByProject.get(projectId) ?? []);
  }

  updateRequirementStatus(
    requirementId: string,
    newStatus: RequirementStatus,
    actorId: string,
    at: UtcISOString,
    reason?: string,
  ): ProjectRequirement {
    // Find the requirement across all boards using the index
    const projectId = this.requirementIndex.get(requirementId);
    if (!projectId) {
      throw new Error(`Requirement not found: ${requirementId}`);
    }

    const board = this.boardsByProject.get(projectId);
    if (!board) {
      throw new Error(`No board found for project ${projectId}`);
    }

    const idx = board.findIndex((r) => r.id === requirementId);
    if (idx === -1) {
      throw new Error(`Requirement ${requirementId} not found on board`);
    }

    const current = board[idx]!;
    const allowed = VALID_TRANSITIONS[current.status];
    if (!allowed.includes(newStatus)) {
      throw new Error(
        `Invalid status transition: "${current.status}" → "${newStatus}". Allowed: [${allowed.join(", ")}]`,
      );
    }

    const updated: ProjectRequirement = { ...current, status: newStatus, updatedAt: at };
    board[idx] = updated;

    this.audit.record({
      type: "requirement_status_updated",
      actorId,
      at,
      entityType: "requirement_record",
      entityId: requirementId,
      projectId,
      metadata: { fromStatus: current.status, toStatus: newStatus, reason },
    });

    return structuredClone(updated);
  }

  private getComplianceWarnings(answers: WizardAnswers): string[] {
    const warnings: string[] = [];
    if (answers.highRiskDecisioning === true && answers.hasHumanOversight === false) {
      warnings.push(
        "High-risk decisioning without human oversight detected. " +
          "A human-review requirement will be added automatically (rule r-risk-dup-path, confidence 0.99).",
      );
    }
    if (answers.euAiActRiskTier === "high" && !answers.adversarialTestingPerformed) {
      warnings.push("High-risk EU AI Act systems should complete adversarial robustness testing.");
    }
    if (answers.makesAutomatedDecisions && !answers.modelExplainabilityLevel) {
      warnings.push("Systems making automated decisions should specify explainability level for GDPR Article 22 compliance.");
    }
    return warnings;
  }

  private assertComplete(answers: WizardAnswers): void {
    const requiredFields: Array<keyof WizardAnswers> = [
      "handlesPii",
      "highRiskDecisioning",
      "modelProvider",
      "hasHumanOversight",
      "markets",
    ];
    const missing = requiredFields.filter((field) => answers[field] === undefined);
    if (missing.length > 0) {
      throw new Error(`Incomplete questionnaire: missing ${missing.join(", ")}`);
    }
  }

  static defaultTemplates(): RequirementTemplate[] {
    return [
      // --- Original 4 ---
      {
        id: "data-inventory",
        title: "Data inventory and retention control",
        description: "Track personal data sources, categories, and retention windows.",
        riskTags: ["privacy", "pii"],
        regulatoryFrameworks: ["GDPR", "CCPA", "ISO-42001"],
      },
      {
        id: "human-review",
        title: "Human review checkpoint",
        description: "Require a qualified human reviewer for high-impact AI outputs before action is taken.",
        riskTags: ["high-risk", "oversight"],
        regulatoryFrameworks: ["EU-AI-Act", "NIST-RMF"],
      },
      {
        id: "vendor-assurance",
        title: "Model vendor assurance file",
        description: "Collect provider contracts, SOC reports, DPA records, and model cards from third-party AI providers.",
        riskTags: ["third-party", "supply-chain"],
        regulatoryFrameworks: ["EU-AI-Act", "SOC2", "ISO-42001"],
      },
      {
        id: "eu-market-disclosure",
        title: "EU market transparency disclosure",
        description: "Prepare and publish transparency disclosures for EU-facing AI system deployments.",
        riskTags: ["eu", "transparency"],
        regulatoryFrameworks: ["EU-AI-Act"],
      },

      // --- EU AI Act (High Risk) ---
      {
        id: "eu-ai-act-conformity-assessment",
        title: "EU AI Act conformity assessment",
        description: "Complete mandatory conformity assessment for high-risk AI systems per Article 43. Third-party notified body required for certain Annex III systems.",
        riskTags: ["eu", "high-risk", "conformity"],
        regulatoryFrameworks: ["EU-AI-Act"],
      },
      {
        id: "technical-documentation-annex-iv",
        title: "Technical documentation (Annex IV)",
        description: "Prepare and maintain Annex IV technical documentation covering system description, design, development process, testing, and monitoring.",
        riskTags: ["eu", "high-risk", "documentation"],
        regulatoryFrameworks: ["EU-AI-Act"],
      },
      {
        id: "post-market-monitoring-plan",
        title: "Post-market monitoring plan",
        description: "Establish and execute a post-market monitoring plan per Article 72 including performance tracking, incident collection, and corrective action procedures.",
        riskTags: ["eu", "high-risk", "monitoring"],
        regulatoryFrameworks: ["EU-AI-Act"],
      },

      // --- Model cards & documentation ---
      {
        id: "model-card",
        title: "Model card / AI system fact sheet",
        description: "Publish a model card documenting system purpose, intended users, training data summary, performance metrics, known limitations, and version history.",
        riskTags: ["transparency", "documentation"],
        regulatoryFrameworks: ["EU-AI-Act", "NIST-RMF"],
      },

      // --- Privacy & data ---
      {
        id: "dpia",
        title: "Data Protection Impact Assessment (DPIA)",
        description: "Conduct a DPIA per GDPR Article 35 for AI systems processing personal data that are likely to result in high risk to individuals.",
        riskTags: ["privacy", "gdpr", "high-risk"],
        regulatoryFrameworks: ["GDPR"],
      },
      {
        id: "data-lineage-provenance",
        title: "Training data lineage and provenance",
        description: "Document training data sources, provenance chain, data collection practices, consent basis, and any third-party dataset licenses.",
        riskTags: ["data", "privacy", "gpai"],
        regulatoryFrameworks: ["EU-AI-Act", "NIST-RMF"],
      },
      {
        id: "automated-decision-opt-out",
        title: "Automated decision-making rights notice",
        description: "Implement notice and opt-out mechanisms for individuals subject to automated decision-making per GDPR Article 22 and CCPA/CPRA.",
        riskTags: ["automated-decisions", "gdpr", "ccpa"],
        regulatoryFrameworks: ["GDPR", "CCPA"],
      },

      // --- Fairness & robustness ---
      {
        id: "bias-fairness-testing",
        title: "Bias and fairness testing report",
        description: "Conduct and document bias testing using established metrics (Equalized Odds, Demographic Parity, etc.) across protected population segments.",
        riskTags: ["fairness", "bias", "high-risk"],
        regulatoryFrameworks: ["EU-AI-Act", "NIST-RMF", "FCRA"],
      },
      {
        id: "adversarial-robustness-testing",
        title: "Adversarial / red team testing report",
        description: "Document adversarial testing methodology, attack surface, findings, and remediations for high-risk AI systems.",
        riskTags: ["security", "robustness", "high-risk"],
        regulatoryFrameworks: ["EU-AI-Act", "NIST-RMF"],
      },

      // --- Healthcare ---
      {
        id: "hipaa-baa",
        title: "Business Associate Agreement for AI vendor",
        description: "Execute a HIPAA-compliant Business Associate Agreement with every third-party AI vendor that processes Protected Health Information.",
        riskTags: ["healthcare", "hipaa", "third-party"],
        regulatoryFrameworks: ["HIPAA"],
      },

      // --- Incident & response ---
      {
        id: "incident-response-plan",
        title: "AI incident response plan",
        description: "Document procedures for detecting, classifying, reporting, and remediating AI-related incidents including model failures, bias events, and data breaches.",
        riskTags: ["incident", "high-risk", "healthcare"],
        regulatoryFrameworks: ["EU-AI-Act", "HIPAA", "NIST-RMF"],
      },

      // --- Training & literacy ---
      {
        id: "ai-literacy-training",
        title: "AI literacy training records",
        description: "Maintain records of AI literacy training completed by staff who deploy or oversee AI systems, mandatory under EU AI Act Article 4 (effective February 2025).",
        riskTags: ["training", "eu", "literacy"],
        regulatoryFrameworks: ["EU-AI-Act"],
      },

      // --- GPAI ---
      {
        id: "gpai-transparency-report",
        title: "GPAI model transparency report",
        description: "Prepare transparency report for General-Purpose AI models per EU AI Act Articles 53–55 (in effect August 2025), covering training data, compute, capabilities, and limitations.",
        riskTags: ["gpai", "eu", "transparency"],
        regulatoryFrameworks: ["EU-AI-Act"],
      },

      // --- NIST RMF ---
      {
        id: "nist-rmf-profile",
        title: "NIST AI RMF organizational profile",
        description: "Document organizational AI risk management profile aligned to NIST AI RMF 1.0 GOVERN function, covering policies, roles, and risk tolerance.",
        riskTags: ["nist", "governance"],
        regulatoryFrameworks: ["NIST-RMF"],
      },
    ];
  }

  static defaultRules(templates: RequirementTemplate[]) {
    const knownIds = new Set(templates.map((item) => item.id));
    const ensureTemplate = (id: string): string => {
      if (!knownIds.has(id)) throw new Error(`Rule points to unknown template id: ${id}`);
      return id;
    };

    return [
      // --- Original rules ---
      {
        id: "r-pii-1",
        when: (a: WizardAnswers) => a.handlesPii === true,
        requirementId: ensureTemplate("data-inventory"),
        confidence: 0.95,
        explanation: "PII handling requires formal inventory and retention controls",
      },
      {
        id: "r-risk-1",
        when: (a: WizardAnswers) => a.highRiskDecisioning === true,
        requirementId: ensureTemplate("human-review"),
        confidence: 0.97,
        explanation: "High-risk decisions require human oversight gates",
      },
      {
        id: "r-provider-1",
        when: (a: WizardAnswers) => a.modelProvider === "third_party",
        requirementId: ensureTemplate("vendor-assurance"),
        confidence: 0.9,
        explanation: "Third-party models require vendor assurance evidence",
      },
      {
        id: "r-eu-1",
        when: (a: WizardAnswers) => (a.markets ?? []).includes("eu"),
        requirementId: ensureTemplate("eu-market-disclosure"),
        confidence: 0.88,
        explanation: "EU market deployments require transparency disclosures",
      },
      {
        id: "r-risk-dup-path",
        when: (a: WizardAnswers) => a.highRiskDecisioning === true && a.hasHumanOversight === false,
        requirementId: ensureTemplate("human-review"),
        confidence: 0.99,
        explanation: "No existing oversight increases urgency of human review checkpoint",
      },

      // --- EU AI Act high-risk rules ---
      {
        id: "r-eu-high-risk-conformity",
        when: (a: WizardAnswers) => a.euAiActRiskTier === "high",
        requirementId: ensureTemplate("eu-ai-act-conformity-assessment"),
        confidence: 0.99,
        explanation: "High-risk AI systems under EU AI Act require mandatory conformity assessment",
      },
      {
        id: "r-eu-high-risk-annex-iv",
        when: (a: WizardAnswers) => a.euAiActRiskTier === "high",
        requirementId: ensureTemplate("technical-documentation-annex-iv"),
        confidence: 0.99,
        explanation: "High-risk AI systems require Annex IV technical documentation",
      },
      {
        id: "r-eu-high-risk-pms",
        when: (a: WizardAnswers) => a.euAiActRiskTier === "high",
        requirementId: ensureTemplate("post-market-monitoring-plan"),
        confidence: 0.97,
        explanation: "High-risk AI systems require post-market monitoring per Article 72",
      },
      {
        id: "r-eu-high-risk-bias",
        when: (a: WizardAnswers) => a.euAiActRiskTier === "high" || a.highRiskDecisioning === true,
        requirementId: ensureTemplate("bias-fairness-testing"),
        confidence: 0.93,
        explanation: "High-risk AI systems must demonstrate bias testing and fairness evaluation",
      },
      {
        id: "r-eu-high-risk-robustness",
        when: (a: WizardAnswers) =>
          a.euAiActRiskTier === "high" || (a.highRiskDecisioning === true && a.adversarialTestingPerformed === false),
        requirementId: ensureTemplate("adversarial-robustness-testing"),
        confidence: 0.91,
        explanation: "High-risk AI systems require adversarial robustness testing per Article 9",
      },

      // --- EU AI Act literacy (all EU deployments) ---
      {
        id: "r-eu-literacy",
        when: (a: WizardAnswers) => (a.markets ?? []).includes("eu"),
        requirementId: ensureTemplate("ai-literacy-training"),
        confidence: 0.92,
        explanation: "EU AI Act Article 4 requires AI literacy training for staff (effective Feb 2025)",
      },

      // --- GPAI ---
      {
        id: "r-gpai-transparency",
        when: (a: WizardAnswers) => a.hasGpaiComponent === true && a.modelProvider === "internal",
        requirementId: ensureTemplate("gpai-transparency-report"),
        confidence: 0.96,
        explanation: "Internal GPAI model providers must publish transparency report per EU AI Act Articles 53-55",
      },

      // --- Model card (broadly applicable) ---
      {
        id: "r-model-card-1",
        when: (a: WizardAnswers) => a.euAiActRiskTier === "high" || a.euAiActRiskTier === "limited" || (a.markets ?? []).includes("eu"),
        requirementId: ensureTemplate("model-card"),
        confidence: 0.85,
        explanation: "EU-facing AI systems should publish a model card per Article 13 transparency requirements",
      },

      // --- DPIA ---
      {
        id: "r-dpia-1",
        when: (a: WizardAnswers) => a.handlesPii === true && a.euAiActRiskTier === "high",
        requirementId: ensureTemplate("dpia"),
        confidence: 0.99,
        explanation: "High-risk AI systems processing personal data require DPIA under GDPR Article 35",
      },
      {
        id: "r-dpia-2",
        when: (a: WizardAnswers) => a.handlesPii === true && a.makesAutomatedDecisions === true,
        requirementId: ensureTemplate("dpia"),
        confidence: 0.95,
        explanation: "Automated decision-making with PII triggers GDPR Article 35 DPIA requirement",
      },

      // --- Data lineage ---
      {
        id: "r-lineage-pii",
        when: (a: WizardAnswers) => a.trainingDataContainsPii === true,
        requirementId: ensureTemplate("data-lineage-provenance"),
        confidence: 0.93,
        explanation: "Training data containing PII requires documented lineage, consent basis, and provenance",
      },
      {
        id: "r-lineage-gpai",
        when: (a: WizardAnswers) => a.hasGpaiComponent === true,
        requirementId: ensureTemplate("data-lineage-provenance"),
        confidence: 0.88,
        explanation: "GPAI components require training data provenance documentation per EU AI Act Annex IV",
      },

      // --- Automated decisions ---
      {
        id: "r-auto-decision-eu",
        when: (a: WizardAnswers) => a.makesAutomatedDecisions === true && (a.markets ?? []).includes("eu"),
        requirementId: ensureTemplate("automated-decision-opt-out"),
        confidence: 0.96,
        explanation: "Automated decisions affecting EU subjects require GDPR Article 22 rights notice",
      },
      {
        id: "r-auto-decision-ca",
        when: (a: WizardAnswers) => a.makesAutomatedDecisions === true && (a.markets ?? []).includes("us-ca"),
        requirementId: ensureTemplate("automated-decision-opt-out"),
        confidence: 0.9,
        explanation: "Automated decisions affecting California residents require CCPA/CPRA opt-out",
      },

      // --- Healthcare ---
      {
        id: "r-hipaa-baa",
        when: (a: WizardAnswers) =>
          (a.deploymentSector ?? []).includes("healthcare") && a.modelProvider === "third_party",
        requirementId: ensureTemplate("hipaa-baa"),
        confidence: 0.98,
        explanation: "Third-party AI vendors processing PHI in healthcare require a signed BAA",
      },

      // --- Incident response ---
      {
        id: "r-incident-high-risk",
        when: (a: WizardAnswers) => a.highRiskDecisioning === true || a.euAiActRiskTier === "high",
        requirementId: ensureTemplate("incident-response-plan"),
        confidence: 0.93,
        explanation: "High-risk AI systems require documented incident response procedures",
      },
      {
        id: "r-incident-healthcare",
        when: (a: WizardAnswers) => (a.deploymentSector ?? []).includes("healthcare"),
        requirementId: ensureTemplate("incident-response-plan"),
        confidence: 0.95,
        explanation: "Healthcare AI deployments require incident response plan for HIPAA breach notification compliance",
      },

      // --- NIST RMF ---
      {
        id: "r-nist-rmf",
        when: (a: WizardAnswers) => (a.markets ?? []).includes("us") && (a.euAiActRiskTier === "high" || a.highRiskDecisioning === true),
        requirementId: ensureTemplate("nist-rmf-profile"),
        confidence: 0.78,
        explanation: "US-deployed high-risk AI systems benefit from NIST AI RMF organizational profile",
      },
    ];
  }
}
