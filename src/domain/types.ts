export type UtcISOString = string;

export type Role = "owner" | "editor" | "viewer";
export type RequirementStatus = "not_started" | "in_progress" | "ready_for_review" | "accepted" | "blocked";
export type EuAiActRiskTier = "unacceptable" | "high" | "limited" | "minimal" | "unknown";
export type ModelType = "generative" | "discriminative" | "predictive_analytics" | "nlp" | "computer_vision" | "other";
export type HumanOversightType = "pre_decision" | "post_decision" | "audit_sample" | "none";
export type ModelUpdateFrequency = "continuous" | "monthly" | "quarterly" | "annual" | "ad_hoc";
export type ExplainabilityLevel = "full" | "partial" | "none";

export interface RequirementTemplate {
  id: string;
  title: string;
  description: string;
  riskTags: string[];
  regulatoryFrameworks?: string[];
}

export interface DeclarativeMappingCondition {
  field: keyof WizardAnswers;
  operator: "equals" | "includes" | "not_equals" | "defined";
  value?: unknown;
}

export interface MappingRule {
  id: string;
  when: (answers: WizardAnswers) => boolean;
  requirementId: string;
  confidence: number;
  explanation: string;
}

export interface WizardAnswers {
  // Core (required at publish)
  handlesPii?: boolean;
  highRiskDecisioning?: boolean;
  modelProvider?: "internal" | "third_party";
  hasHumanOversight?: boolean;
  markets?: string[];

  // Risk classification
  euAiActRiskTier?: EuAiActRiskTier;
  deploymentSector?: string[];
  affectedPopulation?: string[];

  // Automation & data
  makesAutomatedDecisions?: boolean;
  trainingDataContainsPii?: boolean;
  sensitiveDataCategories?: string[];
  dataResidencyRegions?: string[];

  // Model characteristics
  aiSystemPurpose?: string;
  modelType?: ModelType;
  hasGpaiComponent?: boolean;
  operatesInRealtime?: boolean;
  modelUpdateFrequency?: ModelUpdateFrequency;

  // Oversight & controls
  humanOversightType?: HumanOversightType;
  modelExplainabilityLevel?: ExplainabilityLevel;
  adversarialTestingPerformed?: boolean;
  hasIncidentResponsePlan?: boolean;

  // Existing certifications & procurement
  existingCertifications?: string[];
  procuresAiFromMarketplace?: boolean;
}

export interface WizardDraft {
  id: string;
  projectId: string;
  answers: WizardAnswers;
  suggestions: RequirementSuggestion[];
  warnings: string[];
  status: "draft" | "published";
  createdBy: string;
  createdAt: UtcISOString;
  updatedAt: UtcISOString;
}

export interface RequirementSuggestion {
  requirementId: string;
  confidence: number;
  explanation: string;
  sourceRuleIds: string[];
}

export interface MappingDelta {
  added: string[];
  removed: string[];
}

export interface ProjectRequirement {
  id: string;
  projectId: string;
  requirementId: string;
  title: string;
  status: RequirementStatus;
  ownerId?: string;
  dueAt?: UtcISOString;
  createdAt: UtcISOString;
  updatedAt: UtcISOString;
}

export interface StatusTransition {
  id: string;
  requirementId: string;
  fromStatus: RequirementStatus;
  toStatus: RequirementStatus;
  actorId: string;
  at: UtcISOString;
  reason?: string;
}

export interface ArtifactVersion {
  artifactKey: string;
  version: number;
  uploaderId: string;
  uploadedAt: UtcISOString;
  checksum: string;
  sizeBytes: number;
  mimeType: string;
  sourceType: "upload" | "external_link";
  externalUrl?: string;
}

export interface RequirementArtifactLink {
  id: string;
  requirementId: string;
  artifactKey: string;
  version: number;
  reviewState: "pending" | "accepted" | "rejected";
  reviewerId?: string;
  reviewComment?: string;
  reviewedAt?: UtcISOString;
  linkedBy: string;
  linkedAt: UtcISOString;
}

export interface DeadlineEscalation {
  requirementRecordId: string;
  ownerId: string;
  managerId: string;
  overdueDays: number;
  escalatedAt: UtcISOString;
}

export interface ReminderEvent {
  requirementRecordId: string;
  ownerId: string;
  cadence: "T-30" | "T-14" | "T-7" | "T-1" | "overdue";
  dueAt: UtcISOString;
}

export interface AuditPacket {
  generatedAt: UtcISOString;
  requirementSummary: Array<{
    requirementRecordId: string;
    requirementId: string;
    title: string;
    status: RequirementStatus;
    ownerId?: string;
    dueAt?: UtcISOString;
  }>;
  evidenceIndex: Array<{
    requirementRecordId: string;
    artifactKey: string;
    version: number;
    reviewState: "pending" | "accepted" | "rejected";
  }>;
  activityLog: Array<{
    type: string;
    actorId: string;
    at: UtcISOString;
  }>;
  warnings: string[];
}

export interface TelemetryEvent {
  name: string;
  at: UtcISOString;
  payload: Record<string, unknown>;
}

export interface AuditEvent {
  type: string;
  actorId: string;
  at: UtcISOString;
  entityType: string;
  entityId: string;
  projectId?: string;
  metadata: Record<string, unknown>;
}
