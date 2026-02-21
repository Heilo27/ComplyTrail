/**
 * Gap coverage and regression tests for ComplyTrail.
 *
 * Covers behaviours not exercised by the original complytrail.spec.ts:
 * - Edge cases and boundary conditions
 * - Previously known bugs (now fixed)
 * - State machine enforcement
 * - New service features and templates
 */

import { describe, expect, test } from "vitest";
import {
  ComplyTrailApi,
  RequirementMapper,
  RequirementWizardService,
} from "../src/index.js";
import { VALID_TRANSITIONS } from "../src/services/deadline-board.js";

const NOW = "2026-02-12T18:00:00.000Z";
const LATER = "2026-02-12T19:00:00.000Z";

// ─── FRD-001: High-risk + no oversight (was BUG-001) ─────────────────────────

describe("FRD-001 wizard: high-risk + no oversight", () => {
  test("publishDraft succeeds and adds human-review requirement", () => {
    const api = new ComplyTrailApi();
    const draft = api.wizard.startDraft("p1", "owner-1", NOW);
    api.wizard.saveDraft(
      draft.id,
      {
        handlesPii: false,
        highRiskDecisioning: true,
        modelProvider: "internal",
        hasHumanOversight: false,
        markets: ["us"],
      },
      "owner-1",
      NOW,
    );

    const result = api.wizard.publishDraft(
      draft.id,
      {
        acceptedRequirementIds: api.wizard.getDraft(draft.id)?.suggestions.map((s) => s.requirementId) ?? [],
        removedRequirementIds: [],
      },
      "owner-1",
      "owner",
      NOW,
    );

    expect(result.requirements.some((r) => r.requirementId === "human-review")).toBe(true);
    expect(result.warnings.some((w) => w.toLowerCase().includes("human oversight"))).toBe(true);
  });

  test("runWizard does not throw for high-risk + no oversight", () => {
    const api = new ComplyTrailApi();
    expect(() =>
      api.runWizard(
        "p1",
        {
          handlesPii: false,
          highRiskDecisioning: true,
          modelProvider: "internal",
          hasHumanOversight: false,
          markets: ["us"],
        },
        "owner-1",
        "owner",
        NOW,
      ),
    ).not.toThrow();
  });
});

// ─── FRD-001: Board merge (was BUG-002) ──────────────────────────────────────

describe("FRD-001 wizard: board merge", () => {
  test("second publishDraft merges with existing board rather than replacing it", () => {
    const api = new ComplyTrailApi();
    const projectId = "shared-project";

    const d1 = api.wizard.startDraft(projectId, "owner-1", NOW);
    api.wizard.saveDraft(
      d1.id,
      { handlesPii: true, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["us"] },
      "owner-1",
      NOW,
    );
    api.wizard.publishDraft(
      d1.id,
      { acceptedRequirementIds: ["data-inventory"], removedRequirementIds: [] },
      "owner-1",
      "owner",
      NOW,
    );

    const d2 = api.wizard.startDraft(projectId, "owner-1", LATER);
    api.wizard.saveDraft(
      d2.id,
      { handlesPii: false, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["eu"] },
      "owner-1",
      LATER,
    );
    const r2 = api.wizard.publishDraft(
      d2.id,
      { acceptedRequirementIds: ["eu-market-disclosure"], removedRequirementIds: [] },
      "owner-1",
      "owner",
      LATER,
    );

    expect(r2.requirements.some((r) => r.requirementId === "data-inventory")).toBe(true);
    expect(r2.requirements.some((r) => r.requirementId === "eu-market-disclosure")).toBe(true);
  });

  test("removedRequirementIds removes requirements from existing board", () => {
    const api = new ComplyTrailApi();
    const projectId = "remove-test";

    const d1 = api.wizard.startDraft(projectId, "owner-1", NOW);
    api.wizard.saveDraft(
      d1.id,
      { handlesPii: true, highRiskDecisioning: false, modelProvider: "third_party", hasHumanOversight: true, markets: ["us"] },
      "owner-1",
      NOW,
    );
    api.wizard.publishDraft(
      d1.id,
      { acceptedRequirementIds: ["data-inventory", "vendor-assurance"], removedRequirementIds: [] },
      "owner-1",
      "owner",
      NOW,
    );

    const d2 = api.wizard.startDraft(projectId, "owner-1", LATER);
    api.wizard.saveDraft(
      d2.id,
      { handlesPii: true, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["us"] },
      "owner-1",
      LATER,
    );
    const r2 = api.wizard.publishDraft(
      d2.id,
      { acceptedRequirementIds: [], removedRequirementIds: ["vendor-assurance"] },
      "owner-1",
      "owner",
      LATER,
    );

    expect(r2.requirements.some((r) => r.requirementId === "vendor-assurance")).toBe(false);
    expect(r2.requirements.some((r) => r.requirementId === "data-inventory")).toBe(true);
  });
});

// ─── FRD-001: Unique requirement IDs ─────────────────────────────────────────

describe("FRD-001 wizard: unique requirement IDs", () => {
  test("each newly created requirement gets a UUID-based ID", () => {
    const api = new ComplyTrailApi();

    // Two separate projects: requirements created independently must have unique IDs
    const r1 = api.runWizard(
      "project-x",
      { handlesPii: true, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["us"] },
      "owner-1",
      "owner",
      NOW,
    );
    const r2 = api.runWizard(
      "project-y",
      { handlesPii: true, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["us"] },
      "owner-1",
      "owner",
      NOW,
    );

    const allIds = [...r1.requirements, ...r2.requirements].map((r) => r.id);
    const unique = new Set(allIds);
    // All IDs across both projects must be unique
    expect(unique.size).toBe(allIds.length);
    // IDs should be UUID-prefixed, not sequential integers
    for (const id of allIds) {
      expect(id).toMatch(/^req-[0-9a-f-]{36}$/);
    }
  });

  test("existing requirement keeps its ID across board merges", () => {
    const api = new ComplyTrailApi();
    const projectId = "merge-id-test";

    const d1 = api.wizard.startDraft(projectId, "owner-1", NOW);
    api.wizard.saveDraft(
      d1.id,
      { handlesPii: true, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["us"] },
      "owner-1",
      NOW,
    );
    const r1 = api.wizard.publishDraft(
      d1.id,
      { acceptedRequirementIds: ["data-inventory"], removedRequirementIds: [] },
      "owner-1",
      "owner",
      NOW,
    );
    const originalId = r1.requirements.find((r) => r.requirementId === "data-inventory")!.id;

    const d2 = api.wizard.startDraft(projectId, "owner-1", LATER);
    api.wizard.saveDraft(
      d2.id,
      { handlesPii: false, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["eu"] },
      "owner-1",
      LATER,
    );
    const r2 = api.wizard.publishDraft(
      d2.id,
      { acceptedRequirementIds: ["eu-market-disclosure"], removedRequirementIds: [] },
      "owner-1",
      "owner",
      LATER,
    );

    // data-inventory should still have its original ID
    const still = r2.requirements.find((r) => r.requirementId === "data-inventory");
    expect(still?.id).toBe(originalId);
  });
});

// ─── FRD-001: Draft lookups ───────────────────────────────────────────────────

describe("FRD-001 wizard: draft lookups", () => {
  test("getDraft returns undefined for unknown draft ID", () => {
    const api = new ComplyTrailApi();
    expect(api.wizard.getDraft("does-not-exist")).toBeUndefined();
  });

  test("saveDraft throws for unknown draft ID", () => {
    const api = new ComplyTrailApi();
    expect(() => api.wizard.saveDraft("does-not-exist", { handlesPii: true }, "owner-1", NOW)).toThrowError(/Unknown draft/i);
  });

  test("getDraft returns a deep clone (mutations do not affect internal state)", () => {
    const api = new ComplyTrailApi();
    const draft = api.wizard.startDraft("p1", "owner-1", NOW);
    const snapshot = api.wizard.getDraft(draft.id)!;
    snapshot.answers.handlesPii = true;
    const again = api.wizard.getDraft(draft.id)!;
    expect(again.answers.handlesPii).toBeUndefined();
  });
});

// ─── FRD-001: Publish with owner and due date ─────────────────────────────────

describe("FRD-001 wizard: owner and due date assignment", () => {
  test("ownerByRequirementId and dueAtByRequirementId are applied to new requirements", () => {
    const api = new ComplyTrailApi();
    const draft = api.wizard.startDraft("p1", "owner-1", NOW);
    api.wizard.saveDraft(
      draft.id,
      { handlesPii: true, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["us"] },
      "owner-1",
      NOW,
    );

    const result = api.wizard.publishDraft(
      draft.id,
      {
        acceptedRequirementIds: ["data-inventory"],
        removedRequirementIds: [],
        ownerByRequirementId: { "data-inventory": "alice" },
        dueAtByRequirementId: { "data-inventory": "2026-06-01T00:00:00.000Z" },
      },
      "owner-1",
      "owner",
      NOW,
    );

    const req = result.requirements.find((r) => r.requirementId === "data-inventory");
    expect(req?.ownerId).toBe("alice");
    expect(req?.dueAt).toBe("2026-06-01T00:00:00.000Z");
  });
});

// ─── FRD-001: Project isolation ──────────────────────────────────────────────

describe("FRD-001 wizard: project isolation", () => {
  test("boards are isolated by project", () => {
    const api = new ComplyTrailApi();

    api.runWizard(
      "project-a",
      { handlesPii: true, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["us"] },
      "owner-1",
      "owner",
      NOW,
    );
    api.runWizard(
      "project-b",
      { handlesPii: false, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["eu"] },
      "owner-1",
      "owner",
      NOW,
    );

    const boardA = api.wizard.listBoard("project-a");
    const boardB = api.wizard.listBoard("project-b");

    expect(boardA.some((r) => r.requirementId === "data-inventory")).toBe(true);
    expect(boardA.some((r) => r.requirementId === "eu-market-disclosure")).toBe(false);
    expect(boardB.some((r) => r.requirementId === "eu-market-disclosure")).toBe(true);
    expect(boardB.some((r) => r.requirementId === "data-inventory")).toBe(false);
  });
});

// ─── FRD-001: Status transitions ─────────────────────────────────────────────

describe("FRD-001 status transitions: state machine", () => {
  function setupRequirement() {
    const api = new ComplyTrailApi();
    const result = api.runWizard(
      "p1",
      { handlesPii: true, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["us"] },
      "owner-1",
      "owner",
      NOW,
    );
    const req = result.requirements[0]!;
    return { api, req };
  }

  test("valid transition not_started → in_progress succeeds", () => {
    const { api, req } = setupRequirement();
    const updated = api.updateRequirementStatus(req.id, "in_progress", "owner-1", LATER);
    expect(updated.status).toBe("in_progress");
    expect(updated.updatedAt).toBe(LATER);
  });

  test("invalid transition not_started → accepted throws", () => {
    const { api, req } = setupRequirement();
    expect(() => api.updateRequirementStatus(req.id, "accepted", "owner-1", LATER)).toThrowError(/invalid status transition/i);
  });

  test("invalid transition not_started → ready_for_review throws", () => {
    const { api, req } = setupRequirement();
    expect(() => api.updateRequirementStatus(req.id, "ready_for_review", "owner-1", LATER)).toThrowError(/invalid status transition/i);
  });

  test("full workflow: not_started → in_progress → ready_for_review → accepted", () => {
    const { api, req } = setupRequirement();
    api.updateRequirementStatus(req.id, "in_progress", "owner-1", NOW);
    api.updateRequirementStatus(req.id, "ready_for_review", "owner-1", NOW);
    const accepted = api.updateRequirementStatus(req.id, "accepted", "owner-1", NOW);
    expect(accepted.status).toBe("accepted");
  });

  test("status change persists to listBoard", () => {
    const { api, req } = setupRequirement();
    api.updateRequirementStatus(req.id, "in_progress", "owner-1", LATER);

    const board = api.wizard.listBoard(req.projectId);
    const found = board.find((r) => r.id === req.id);
    expect(found?.status).toBe("in_progress");
  });

  test("status change records audit event", () => {
    const { api, req } = setupRequirement();
    api.updateRequirementStatus(req.id, "in_progress", "owner-1", LATER);

    const events = api.audit.list();
    expect(events.some((e) => e.type === "requirement_status_updated" && e.entityId === req.id)).toBe(true);
  });

  test("updateRequirementStatus throws for unknown requirement ID", () => {
    const api = new ComplyTrailApi();
    expect(() => api.updateRequirementStatus("does-not-exist", "in_progress", "owner-1", NOW)).toThrowError(/not found/i);
  });

  test("VALID_TRANSITIONS export is complete for all statuses", () => {
    const statuses = ["not_started", "in_progress", "ready_for_review", "accepted", "blocked"] as const;
    for (const s of statuses) {
      expect(VALID_TRANSITIONS[s]).toBeDefined();
    }
  });

  test("DeadlineBoardService.transitionStatus enforces state machine", () => {
    const api = new ComplyTrailApi();
    const req = {
      id: "req-standalone",
      projectId: "p1",
      requirementId: "data-inventory",
      title: "Data inventory",
      status: "not_started" as const,
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(() => api.deadlines.transitionStatus(req, "accepted", "owner-1", NOW)).toThrowError(/invalid status transition/i);
  });
});

// ─── FRD-001: Mapper edge cases ───────────────────────────────────────────────

describe("FRD-001 mapper: edge cases", () => {
  test("map with no matching rules returns empty array", () => {
    const templates = RequirementWizardService.defaultTemplates();
    const mapper = new RequirementMapper(templates, RequirementWizardService.defaultRules(templates));
    const suggestions = mapper.map({
      handlesPii: false,
      highRiskDecisioning: false,
      modelProvider: "internal",
      hasHumanOversight: true,
      markets: [],
    });
    expect(suggestions).toHaveLength(0);
  });

  test("buildDelta with empty sets returns empty arrays", () => {
    const delta = RequirementMapper.buildDelta([], []);
    expect(delta.added).toHaveLength(0);
    expect(delta.removed).toHaveLength(0);
  });

  test("buildDelta with identical sets returns empty added and removed", () => {
    const suggestions = [{ requirementId: "data-inventory", confidence: 0.9, explanation: "e", sourceRuleIds: ["r1"] }];
    const delta = RequirementMapper.buildDelta(suggestions, suggestions);
    expect(delta.added).toHaveLength(0);
    expect(delta.removed).toHaveLength(0);
  });

  test("buildDelta with empty previous: all next are added", () => {
    const next = [
      { requirementId: "data-inventory", confidence: 0.9, explanation: "e", sourceRuleIds: ["r1"] },
      { requirementId: "human-review", confidence: 0.97, explanation: "e", sourceRuleIds: ["r2"] },
    ];
    const delta = RequirementMapper.buildDelta([], next);
    expect(delta.added).toContain("data-inventory");
    expect(delta.added).toContain("human-review");
    expect(delta.removed).toHaveLength(0);
  });

  test("templateById uses Map and returns correct template", () => {
    const templates = RequirementWizardService.defaultTemplates();
    const mapper = new RequirementMapper(templates, []);
    const t = mapper.templateById("data-inventory");
    expect(t?.title).toContain("Data inventory");
  });
});

// ─── FRD-001: New templates and rules ────────────────────────────────────────

describe("FRD-001 new templates and rules", () => {
  test("EU high-risk tier triggers conformity assessment, Annex IV, post-market monitoring", () => {
    const api = new ComplyTrailApi();
    const result = api.runWizard(
      "p1",
      {
        handlesPii: false,
        highRiskDecisioning: false,
        modelProvider: "internal",
        hasHumanOversight: true,
        markets: [],
        euAiActRiskTier: "high",
      },
      "owner-1",
      "owner",
      NOW,
    );
    const reqIds = result.requirements.map((r) => r.requirementId);
    expect(reqIds).toContain("eu-ai-act-conformity-assessment");
    expect(reqIds).toContain("technical-documentation-annex-iv");
    expect(reqIds).toContain("post-market-monitoring-plan");
  });

  test("EU market triggers ai-literacy-training", () => {
    const api = new ComplyTrailApi();
    const result = api.runWizard(
      "p1",
      { handlesPii: false, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["eu"] },
      "owner-1",
      "owner",
      NOW,
    );
    expect(result.requirements.map((r) => r.requirementId)).toContain("ai-literacy-training");
  });

  test("PII + automated decisions triggers DPIA", () => {
    const api = new ComplyTrailApi();
    const result = api.runWizard(
      "p1",
      {
        handlesPii: true,
        highRiskDecisioning: false,
        modelProvider: "internal",
        hasHumanOversight: true,
        markets: ["us"],
        makesAutomatedDecisions: true,
      },
      "owner-1",
      "owner",
      NOW,
    );
    expect(result.requirements.map((r) => r.requirementId)).toContain("dpia");
  });

  test("healthcare + third_party triggers HIPAA BAA", () => {
    const api = new ComplyTrailApi();
    const result = api.runWizard(
      "p1",
      {
        handlesPii: false,
        highRiskDecisioning: false,
        modelProvider: "third_party",
        hasHumanOversight: true,
        markets: ["us"],
        deploymentSector: ["healthcare"],
      },
      "owner-1",
      "owner",
      NOW,
    );
    expect(result.requirements.map((r) => r.requirementId)).toContain("hipaa-baa");
  });

  test("internal GPAI triggers gpai-transparency-report and data-lineage-provenance", () => {
    const api = new ComplyTrailApi();
    const result = api.runWizard(
      "p1",
      {
        handlesPii: false,
        highRiskDecisioning: false,
        modelProvider: "internal",
        hasHumanOversight: true,
        markets: ["eu"],
        hasGpaiComponent: true,
      },
      "owner-1",
      "owner",
      NOW,
    );
    const reqIds = result.requirements.map((r) => r.requirementId);
    expect(reqIds).toContain("gpai-transparency-report");
    expect(reqIds).toContain("data-lineage-provenance");
  });

  test("automated decisions in EU triggers automated-decision-opt-out", () => {
    const api = new ComplyTrailApi();
    const result = api.runWizard(
      "p1",
      {
        handlesPii: false,
        highRiskDecisioning: false,
        modelProvider: "internal",
        hasHumanOversight: true,
        markets: ["eu"],
        makesAutomatedDecisions: true,
      },
      "owner-1",
      "owner",
      NOW,
    );
    expect(result.requirements.map((r) => r.requirementId)).toContain("automated-decision-opt-out");
  });

  test("training data with PII triggers data-lineage-provenance", () => {
    const api = new ComplyTrailApi();
    const result = api.runWizard(
      "p1",
      {
        handlesPii: false,
        highRiskDecisioning: false,
        modelProvider: "internal",
        hasHumanOversight: true,
        markets: ["us"],
        trainingDataContainsPii: true,
      },
      "owner-1",
      "owner",
      NOW,
    );
    expect(result.requirements.map((r) => r.requirementId)).toContain("data-lineage-provenance");
  });

  test("all templates have unique IDs", () => {
    const templates = RequirementWizardService.defaultTemplates();
    const ids = templates.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("all rules point to existing template IDs", () => {
    expect(() => {
      const templates = RequirementWizardService.defaultTemplates();
      RequirementWizardService.defaultRules(templates);
    }).not.toThrow();
  });
});

// ─── FRD-002: Evidence edge cases ─────────────────────────────────────────────

describe("FRD-002 evidence: upload edge cases", () => {
  test("upload with no content AND no externalUrl throws", () => {
    const api = new ComplyTrailApi();
    expect(() =>
      api.evidence.upload({ artifactKey: "missing", uploaderId: "u1", at: NOW, mimeType: "text/plain", sizeBytes: 10 }),
    ).toThrowError(/content is required/i);
  });

  test("upload with both content AND externalUrl throws", () => {
    const api = new ComplyTrailApi();
    expect(() =>
      api.evidence.upload({
        artifactKey: "both",
        uploaderId: "u1",
        at: NOW,
        mimeType: "text/plain",
        sizeBytes: 10,
        content: "some text",
        externalUrl: "https://example.com/doc",
      }),
    ).toThrowError(/either content or externalUrl/i);
  });

  test("upload with HTTP (not HTTPS) URL throws", () => {
    const api = new ComplyTrailApi();
    expect(() =>
      api.evidence.upload({
        artifactKey: "link",
        uploaderId: "u1",
        at: NOW,
        mimeType: "text/plain",
        sizeBytes: 10,
        externalUrl: "http://insecure.example.com",
      }),
    ).toThrowError(/broken external link|https/i);
  });

  test("upload with malformed URL throws", () => {
    const api = new ComplyTrailApi();
    expect(() =>
      api.evidence.upload({
        artifactKey: "link",
        uploaderId: "u1",
        at: NOW,
        mimeType: "text/plain",
        sizeBytes: 10,
        externalUrl: "not-a-url",
      }),
    ).toThrowError(/invalid url/i);
  });

  test("listVersions returns empty array for unknown key", () => {
    const api = new ComplyTrailApi();
    expect(api.evidence.listVersions("never-uploaded")).toHaveLength(0);
  });

  test("link to non-existent artifact throws", () => {
    const api = new ComplyTrailApi();
    expect(() =>
      api.evidence.linkToRequirement({ requirementId: "req-1", artifactKey: "does-not-exist", linkedBy: "u1", at: NOW }),
    ).toThrowError(/No artifact found/i);
  });

  test("explicit version pinning links to correct version", () => {
    const api = new ComplyTrailApi();
    api.evidence.upload({ artifactKey: "doc", uploaderId: "u1", at: NOW, mimeType: "application/pdf", sizeBytes: 100, content: "v1" });
    api.evidence.upload({ artifactKey: "doc", uploaderId: "u1", at: LATER, mimeType: "application/pdf", sizeBytes: 110, content: "v2" });

    const link = api.evidence.linkToRequirement({ requirementId: "req-1", artifactKey: "doc", version: 1, linkedBy: "u1", at: NOW });
    expect(link.version).toBe(1);
  });

  test("non-existent version throws on link", () => {
    const api = new ComplyTrailApi();
    api.evidence.upload({ artifactKey: "doc", uploaderId: "u1", at: NOW, mimeType: "application/pdf", sizeBytes: 100, content: "v1" });
    expect(() =>
      api.evidence.linkToRequirement({ requirementId: "req-1", artifactKey: "doc", version: 99, linkedBy: "u1", at: NOW }),
    ).toThrowError(/version not found/i);
  });

  test("link IDs are unique (UUID-based, not counter-based)", () => {
    const api = new ComplyTrailApi();
    api.evidence.upload({ artifactKey: "doc", uploaderId: "u1", at: NOW, mimeType: "text/plain", sizeBytes: 10, content: "x" });
    const l1 = api.evidence.linkToRequirement({ requirementId: "req-1", artifactKey: "doc", linkedBy: "u1", at: NOW });
    const l2 = api.evidence.linkToRequirement({ requirementId: "req-2", artifactKey: "doc", linkedBy: "u1", at: NOW });
    expect(l1.id).not.toBe(l2.id);
    expect(l1.id).toMatch(/^link-/);
  });
});

describe("FRD-002 evidence: review constraints", () => {
  test("reviewer cannot be the same person who linked the evidence (separation of duties)", () => {
    const api = new ComplyTrailApi();
    api.evidence.upload({ artifactKey: "doc", uploaderId: "u1", at: NOW, mimeType: "text/plain", sizeBytes: 10, content: "x" });
    const link = api.evidence.linkToRequirement({ requirementId: "req-1", artifactKey: "doc", linkedBy: "u1", at: NOW });

    expect(() => api.evidence.reviewLink(link.id, "accepted", "Looks good", "u1", "owner", NOW)).toThrowError(/separation of duties/i);
  });

  test("re-reviewing an already-accepted link throws", () => {
    const api = new ComplyTrailApi();
    api.evidence.upload({ artifactKey: "doc", uploaderId: "u1", at: NOW, mimeType: "text/plain", sizeBytes: 10, content: "x" });
    const link = api.evidence.linkToRequirement({ requirementId: "req-1", artifactKey: "doc", linkedBy: "u1", at: NOW });

    api.evidence.reviewLink(link.id, "accepted", "Approved", "reviewer-2", "owner", NOW);

    expect(() =>
      api.evidence.reviewLink(link.id, "rejected", "Changed my mind", "reviewer-2", "owner", LATER),
    ).toThrowError(/already accepted/i);
  });

  test("viewer cannot review evidence", () => {
    const api = new ComplyTrailApi();
    api.evidence.upload({ artifactKey: "doc", uploaderId: "u1", at: NOW, mimeType: "text/plain", sizeBytes: 10, content: "x" });
    const link = api.evidence.linkToRequirement({ requirementId: "req-1", artifactKey: "doc", linkedBy: "u1", at: NOW });

    expect(() => api.evidence.reviewLink(link.id, "accepted", "Looks good", "viewer-1", "viewer", NOW)).toThrowError(/viewer role/i);
  });
});

// ─── FRD-003: Deadline board edge cases ──────────────────────────────────────

describe("FRD-003 deadline board: groupBoard edge cases", () => {
  test("groupBoard with empty requirements returns empty object", () => {
    const api = new ComplyTrailApi();
    expect(api.deadlines.groupBoard([], "due_date")).toEqual({});
    expect(api.deadlines.groupBoard([], "owner")).toEqual({});
    expect(api.deadlines.groupBoard([], "status")).toEqual({});
  });

  test("groupBoard by owner puts requirements with no ownerId under 'unassigned'", () => {
    const api = new ComplyTrailApi();
    const req = {
      id: "req-1",
      projectId: "p1",
      requirementId: "data-inventory",
      title: "Data inventory",
      status: "not_started" as const,
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(api.deadlines.groupBoard([req], "owner")["unassigned"]).toHaveLength(1);
  });

  test("groupBoard by due_date puts requirements with no dueAt under 'no_due_date'", () => {
    const api = new ComplyTrailApi();
    const req = {
      id: "req-1",
      projectId: "p1",
      requirementId: "data-inventory",
      title: "Data inventory",
      status: "not_started" as const,
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(api.deadlines.groupBoard([req], "due_date")["no_due_date"]).toHaveLength(1);
  });
});

describe("FRD-003 deadline board: reminder cadence (range-based)", () => {
  const base = {
    id: "req-1",
    projectId: "p1",
    requirementId: "data-inventory",
    title: "Data inventory",
    status: "in_progress" as const,
    ownerId: "owner-1",
    createdAt: NOW,
    updatedAt: NOW,
  };

  test("T-30 fires when exactly 30 days out", () => {
    const api = new ComplyTrailApi();
    const req = { ...base, dueAt: "2026-03-14T00:00:00.000Z" };
    const reminder = api.deadlines.computeReminderCadence(req, "2026-02-12T00:00:00.000Z", "UTC");
    expect(reminder?.cadence).toBe("T-30");
  });

  test("T-30 fires when 29 days out (range-based, no longer exact-match only)", () => {
    const api = new ComplyTrailApi();
    const req = { ...base, dueAt: "2026-03-13T00:00:00.000Z" };
    const reminder = api.deadlines.computeReminderCadence(req, "2026-02-12T00:00:00.000Z", "UTC");
    expect(reminder?.cadence).toBe("T-30");
  });

  test("T-14 fires when 14 days out", () => {
    const api = new ComplyTrailApi();
    const req = { ...base, dueAt: "2026-02-26T00:00:00.000Z" };
    const reminder = api.deadlines.computeReminderCadence(req, "2026-02-12T00:00:00.000Z", "UTC");
    expect(reminder?.cadence).toBe("T-14");
  });

  test("T-7 fires when 7 days out", () => {
    const api = new ComplyTrailApi();
    const req = { ...base, dueAt: "2026-02-19T00:00:00.000Z" };
    const reminder = api.deadlines.computeReminderCadence(req, "2026-02-12T00:00:00.000Z", "UTC");
    expect(reminder?.cadence).toBe("T-7");
  });

  test("T-1 fires when 1 day out", () => {
    const api = new ComplyTrailApi();
    const req = { ...base, dueAt: "2026-02-13T00:00:00.000Z" };
    const reminder = api.deadlines.computeReminderCadence(req, "2026-02-12T00:00:00.000Z", "UTC");
    expect(reminder?.cadence).toBe("T-1");
  });

  test("overdue fires when past due", () => {
    const api = new ComplyTrailApi();
    const req = { ...base, dueAt: "2026-02-11T00:00:00.000Z" };
    const reminder = api.deadlines.computeReminderCadence(req, "2026-02-12T00:00:00.000Z", "UTC");
    expect(reminder?.cadence).toBe("overdue");
  });

  test("daysUntilDue = 0 (due today) fires T-1", () => {
    const api = new ComplyTrailApi();
    const req = { ...base, dueAt: "2026-02-12T23:59:00.000Z" };
    const reminder = api.deadlines.computeReminderCadence(req, "2026-02-12T00:00:00.000Z", "UTC");
    expect(reminder?.cadence).toBe("T-1");
  });

  test("no reminder when more than 30 days out", () => {
    const api = new ComplyTrailApi();
    const req = { ...base, dueAt: "2026-06-01T00:00:00.000Z" };
    const reminder = api.deadlines.computeReminderCadence(req, "2026-02-12T00:00:00.000Z", "UTC");
    expect(reminder).toBeUndefined();
  });

  test("returns undefined if no ownerId", () => {
    const api = new ComplyTrailApi();
    const req = { ...base, ownerId: undefined, dueAt: "2026-02-13T00:00:00.000Z" };
    expect(api.deadlines.computeReminderCadence(req, "2026-02-12T00:00:00.000Z", "UTC")).toBeUndefined();
  });

  test("returns undefined if no dueAt", () => {
    const api = new ComplyTrailApi();
    expect(api.deadlines.computeReminderCadence(base, "2026-02-12T00:00:00.000Z", "UTC")).toBeUndefined();
  });
});

describe("FRD-003 deadline board: escalation boundary conditions", () => {
  const base = {
    id: "req-1",
    projectId: "p1",
    requirementId: "data-inventory",
    title: "Data inventory",
    status: "in_progress" as const,
    ownerId: "owner-1",
    dueAt: "2026-02-01T00:00:00.000Z",
    createdAt: NOW,
    updatedAt: NOW,
  };

  test("escalates when overdue days equals threshold exactly", () => {
    const api = new ComplyTrailApi();
    const escalation = api.deadlines.escalateIfOverdue(base, "manager-1", 7, "system", "2026-02-08T00:00:00.000Z", "UTC");
    expect(escalation).toBeDefined();
    expect(escalation?.overdueDays).toBe(7);
  });

  test("does not escalate when one day short of threshold", () => {
    const api = new ComplyTrailApi();
    const escalation = api.deadlines.escalateIfOverdue(base, "manager-1", 7, "system", "2026-02-07T00:00:00.000Z", "UTC");
    expect(escalation).toBeUndefined();
  });

  test("does not escalate if no ownerId", () => {
    const api = new ComplyTrailApi();
    const req = { ...base, ownerId: undefined };
    expect(api.deadlines.escalateIfOverdue(req, "manager-1", 1, "system", "2026-02-12T00:00:00.000Z", "UTC")).toBeUndefined();
  });

  test("does not escalate if no dueAt", () => {
    const api = new ComplyTrailApi();
    const req = { ...base, dueAt: undefined };
    expect(api.deadlines.escalateIfOverdue(req, "manager-1", 1, "system", "2026-02-12T00:00:00.000Z", "UTC")).toBeUndefined();
  });
});

// ─── FRD-003: Audit packet ────────────────────────────────────────────────────

describe("FRD-003 audit packet: project-scoped activity log", () => {
  test("exported packet only includes audit events for the specified project", () => {
    const api = new ComplyTrailApi();

    api.runWizard(
      "project-alpha",
      { handlesPii: true, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["us"] },
      "actor-a",
      "owner",
      NOW,
    );
    api.runWizard(
      "project-beta",
      { handlesPii: false, highRiskDecisioning: false, modelProvider: "internal", hasHumanOversight: true, markets: ["eu"] },
      "actor-b",
      "owner",
      LATER,
    );

    const packet = api.packet.exportPacket({
      projectId: "project-alpha",
      requirements: api.wizard.listBoard("project-alpha"),
      links: [],
      at: NOW,
    });

    // actor-b only worked on project-beta — should not appear in project-alpha packet
    for (const entry of packet.activityLog) {
      expect(entry.actorId).not.toBe("actor-b");
    }
  });

  test("packet returns valid result and has warnings array", () => {
    const api = new ComplyTrailApi();
    const packet = api.packet.exportPacket({ projectId: "p1", requirements: [], links: [], at: NOW });
    expect(packet).toBeDefined();
    expect(Array.isArray(packet.warnings)).toBe(true);
  });
});

// ─── Audit log ───────────────────────────────────────────────────────────────

describe("AuditLogService", () => {
  test("summarize with no bounds returns all events", () => {
    const api = new ComplyTrailApi();
    api.audit.record({ type: "e1", actorId: "a", at: "2026-01-01T00:00:00.000Z", entityType: "x", entityId: "1", metadata: {} });
    api.audit.record({ type: "e2", actorId: "a", at: "2026-06-01T00:00:00.000Z", entityType: "x", entityId: "2", metadata: {} });
    expect(api.audit.summarize()).toHaveLength(2);
  });

  test("summarize with lower bound filters correctly", () => {
    const api = new ComplyTrailApi();
    api.audit.record({ type: "e1", actorId: "a", at: "2026-01-01T00:00:00.000Z", entityType: "x", entityId: "1", metadata: {} });
    api.audit.record({ type: "e2", actorId: "a", at: "2026-06-01T00:00:00.000Z", entityType: "x", entityId: "2", metadata: {} });
    const filtered = api.audit.summarize("2026-03-01T00:00:00.000Z");
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.type).toBe("e2");
  });

  test("listByEntity returns only matching events", () => {
    const api = new ComplyTrailApi();
    api.audit.record({ type: "e1", actorId: "a", at: NOW, entityType: "project", entityId: "p1", metadata: {} });
    api.audit.record({ type: "e2", actorId: "a", at: NOW, entityType: "project", entityId: "p2", metadata: {} });
    api.audit.record({ type: "e3", actorId: "a", at: NOW, entityType: "wizard_draft", entityId: "p1", metadata: {} });

    const results = api.audit.listByEntity("project", "p1");
    expect(results).toHaveLength(1);
    expect(results[0]?.type).toBe("e1");
  });

  test("list() maintains sorted order across out-of-order inserts", () => {
    const api = new ComplyTrailApi();
    api.audit.record({ type: "e3", actorId: "a", at: "2026-03-01T00:00:00.000Z", entityType: "x", entityId: "1", metadata: {} });
    api.audit.record({ type: "e1", actorId: "a", at: "2026-01-01T00:00:00.000Z", entityType: "x", entityId: "1", metadata: {} });
    api.audit.record({ type: "e2", actorId: "a", at: "2026-02-01T00:00:00.000Z", entityType: "x", entityId: "1", metadata: {} });

    expect(api.audit.list().map((e) => e.type)).toEqual(["e1", "e2", "e3"]);
  });

  test("audit.list() performance: 10K events under 100ms (two calls)", () => {
    const api = new ComplyTrailApi();
    for (let i = 0; i < 10_000; i++) {
      api.audit.record({
        type: `event-${i}`,
        actorId: "perf-actor",
        at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
        entityType: "project",
        entityId: "p1",
        metadata: {},
      });
    }
    const t0 = Date.now();
    api.audit.list();
    api.audit.list();
    expect(Date.now() - t0).toBeLessThan(100);
  });
});

// ─── TelemetryService ─────────────────────────────────────────────────────────

describe("TelemetryService", () => {
  test("flush returns all events and clears the store", () => {
    const api = new ComplyTrailApi();
    api.telemetry.capture("e1", NOW, {});
    api.telemetry.capture("e2", LATER, {});

    const flushed = api.telemetry.flush();
    expect(flushed).toHaveLength(2);
    expect(api.telemetry.list()).toHaveLength(0);
  });

  test("list with name filter returns only matching events", () => {
    const api = new ComplyTrailApi();
    api.telemetry.capture("wizard_started", NOW, {});
    api.telemetry.capture("artifact_uploaded", NOW, {});
    expect(api.telemetry.list("wizard_started")).toHaveLength(1);
  });
});
