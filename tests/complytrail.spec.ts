import { describe, expect, test } from "vitest";
import { ComplyTrailApi, RequirementMapper, RequirementWizardService } from "../src/index.js";

const NOW = "2026-02-12T18:00:00.000Z";

describe("FRD-001 requirement mapping wizard", () => {
  test("publish creates board with not_started status", () => {
    const api = new ComplyTrailApi();
    const draft = api.wizard.startDraft("project-1", "owner-1", NOW);
    api.wizard.saveDraft(
      draft.id,
      {
        handlesPii: true,
        highRiskDecisioning: false,
        modelProvider: "third_party",
        hasHumanOversight: true,
        markets: ["us"],
      },
      "owner-1",
      NOW,
    );

    const suggestions = api.wizard.getDraft(draft.id)?.suggestions ?? [];
    const { requirements: board } = api.wizard.publishDraft(
      draft.id,
      {
        acceptedRequirementIds: suggestions.map((item) => item.requirementId),
        removedRequirementIds: [],
      },
      "owner-1",
      "owner",
      NOW,
    );

    expect(board.length).toBeGreaterThan(0);
    expect(board.every((requirement) => requirement.status === "not_started")).toBe(true);
  });

  test("answer changes recalculate and emit delta", () => {
    const api = new ComplyTrailApi();
    const draft = api.wizard.startDraft("project-2", "editor-1", NOW);

    api.wizard.saveDraft(
      draft.id,
      {
        handlesPii: true,
        highRiskDecisioning: false,
        modelProvider: "internal",
        hasHumanOversight: true,
        markets: ["us"],
      },
      "editor-1",
      NOW,
    );

    const changed = api.wizard.saveDraft(
      draft.id,
      {
        handlesPii: false,
        highRiskDecisioning: false,
        modelProvider: "internal",
        hasHumanOversight: true,
        markets: ["us", "eu"],
      },
      "editor-1",
      "2026-02-12T18:05:00.000Z",
    );

    expect(changed.delta.added).toContain("eu-market-disclosure");
    expect(changed.delta.removed).toContain("data-inventory");
  });

  test("duplicate rule paths dedupe requirement suggestions", () => {
    const templates = RequirementWizardService.defaultTemplates();
    const mapper = new RequirementMapper(templates, RequirementWizardService.defaultRules(templates));
    const suggestions = mapper.map({
      handlesPii: false,
      highRiskDecisioning: true,
      modelProvider: "internal",
      hasHumanOversight: false,
      markets: ["us"],
    });

    const humanReviewSuggestions = suggestions.filter((item) => item.requirementId === "human-review");
    expect(humanReviewSuggestions).toHaveLength(1);
    expect(humanReviewSuggestions[0]?.sourceRuleIds.length).toBeGreaterThan(1);
  });

  test("removed suggestion is excluded and audit logged", () => {
    const api = new ComplyTrailApi();
    const draft = api.wizard.startDraft("project-3", "owner-1", NOW);
    api.wizard.saveDraft(
      draft.id,
      {
        handlesPii: true,
        highRiskDecisioning: false,
        modelProvider: "third_party",
        hasHumanOversight: true,
        markets: ["eu"],
      },
      "owner-1",
      NOW,
    );

    const suggestionIds = api.wizard.getDraft(draft.id)?.suggestions.map((item) => item.requirementId) ?? [];
    const removed = suggestionIds[0]!;

    const { requirements: board } = api.wizard.publishDraft(
      draft.id,
      {
        acceptedRequirementIds: suggestionIds,
        removedRequirementIds: [removed],
      },
      "owner-1",
      "owner",
      NOW,
    );

    expect(board.some((item) => item.requirementId === removed)).toBe(false);
    expect(api.audit.list().some((event) => event.type === "requirement_suggestion_removed" && event.metadata["requirementId"] === removed)).toBe(true);
  });

  test("incomplete questionnaire is rejected", () => {
    const api = new ComplyTrailApi();
    const draft = api.wizard.startDraft("project-4", "owner-1", NOW);
    api.wizard.saveDraft(
      draft.id,
      {
        handlesPii: true,
      },
      "owner-1",
      NOW,
    );

    expect(() =>
      api.wizard.publishDraft(
        draft.id,
        {
          acceptedRequirementIds: [],
          removedRequirementIds: [],
        },
        "owner-1",
        "owner",
        NOW,
      ),
    ).toThrowError(/incomplete questionnaire/i);
  });

  test("viewer cannot publish", () => {
    const api = new ComplyTrailApi();
    const draft = api.wizard.startDraft("project-5", "owner-1", NOW);
    api.wizard.saveDraft(
      draft.id,
      {
        handlesPii: false,
        highRiskDecisioning: false,
        modelProvider: "internal",
        hasHumanOversight: true,
        markets: ["us"],
      },
      "owner-1",
      NOW,
    );

    expect(() =>
      api.wizard.publishDraft(
        draft.id,
        {
          acceptedRequirementIds: [],
          removedRequirementIds: [],
        },
        "viewer-1",
        "viewer",
        NOW,
      ),
    ).toThrowError(/viewer role/i);
  });
});

describe("FRD-002 evidence collector", () => {
  test("upload and versioning preserves immutable metadata", () => {
    const api = new ComplyTrailApi();
    const v1 = api.evidence.upload({
      artifactKey: "policy",
      uploaderId: "editor-1",
      at: NOW,
      mimeType: "application/pdf",
      sizeBytes: 1000,
      content: "v1",
    });
    const v2 = api.evidence.upload({
      artifactKey: "policy",
      uploaderId: "editor-1",
      at: "2026-02-12T18:05:00.000Z",
      mimeType: "application/pdf",
      sizeBytes: 1100,
      content: "v2",
    });

    expect(v1.version).toBe(1);
    expect(v2.version).toBe(2);
    expect(v1.checksum).not.toBe(v2.checksum);
    expect(api.evidence.listVersions("policy")).toHaveLength(2);
  });

  test("one artifact can link to many requirements and be reviewed", () => {
    const api = new ComplyTrailApi();
    api.evidence.upload({
      artifactKey: "risk-register",
      uploaderId: "editor-1",
      at: NOW,
      mimeType: "text/markdown",
      sizeBytes: 120,
      content: "entry",
    });

    const l1 = api.evidence.linkToRequirement({
      requirementId: "req-1",
      artifactKey: "risk-register",
      linkedBy: "editor-1",
      at: NOW,
    });
    api.evidence.linkToRequirement({
      requirementId: "req-2",
      artifactKey: "risk-register",
      linkedBy: "editor-1",
      at: NOW,
    });

    const reviewed = api.evidence.reviewLink(l1.id, "accepted", "Looks good", "reviewer-1", "owner", NOW);
    expect(api.evidence.listLinksForRequirement("req-1")).toHaveLength(1);
    expect(api.evidence.listLinksForRequirement("req-2")).toHaveLength(1);
    expect(reviewed.reviewState).toBe("accepted");
  });

  test("oversized upload and unsupported types are rejected", () => {
    const api = new ComplyTrailApi();

    expect(() =>
      api.evidence.upload({
        artifactKey: "raw-video",
        uploaderId: "editor-1",
        at: NOW,
        mimeType: "video/mp4",
        sizeBytes: 500,
        content: "...",
      }),
    ).toThrowError(/unsupported file type/i);

    expect(() =>
      api.evidence.upload({
        artifactKey: "huge",
        uploaderId: "editor-1",
        at: NOW,
        mimeType: "application/pdf",
        sizeBytes: 50 * 1024 * 1024,
        content: "x",
      }),
    ).toThrowError(/upload too large/i);
  });

  test("broken external link is rejected", () => {
    const api = new ComplyTrailApi();
    expect(() =>
      api.evidence.upload({
        artifactKey: "link-1",
        uploaderId: "editor-1",
        at: NOW,
        mimeType: "text/plain",
        sizeBytes: 10,
        externalUrl: "http://insecure.example.com",
      }),
    ).toThrowError(/broken external link/i);
  });
});

describe("FRD-003 deadline board and packet export", () => {
  test("board supports views by due date, owner, and status", () => {
    const api = new ComplyTrailApi();
    const requirements = [
      {
        id: "req-a",
        projectId: "p1",
        requirementId: "data-inventory",
        title: "Data inventory",
        status: "in_progress" as const,
        ownerId: "owner-1",
        dueAt: "2026-03-15T00:00:00.000Z",
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: "req-b",
        projectId: "p1",
        requirementId: "human-review",
        title: "Human review",
        status: "not_started" as const,
        ownerId: "owner-2",
        dueAt: "2026-03-15T00:00:00.000Z",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    const byDue = api.deadlines.groupBoard(requirements, "due_date");
    const byOwner = api.deadlines.groupBoard(requirements, "owner");
    const byStatus = api.deadlines.groupBoard(requirements, "status");

    expect(byDue["2026-03-15"]).toHaveLength(2);
    expect(byOwner["owner-1"]).toHaveLength(1);
    expect(byStatus["not_started"]).toHaveLength(1);
  });

  test("timezone-aware reminder and escalation works", () => {
    const api = new ComplyTrailApi();
    const requirement = {
      id: "req-c",
      projectId: "p1",
      requirementId: "vendor-assurance",
      title: "Vendor assurance",
      status: "in_progress" as const,
      ownerId: "owner-1",
      dueAt: "2026-02-13T08:00:00.000Z",
      createdAt: NOW,
      updatedAt: NOW,
    };

    const reminder = api.deadlines.computeReminderCadence(requirement, "2026-02-12T08:00:00.000Z", "America/Los_Angeles");
    expect(reminder?.cadence).toBe("T-1");

    const escalation = api.deadlines.escalateIfOverdue(
      {
        ...requirement,
        dueAt: "2026-02-01T00:00:00.000Z",
      },
      "manager-1",
      7,
      "system-1",
      "2026-02-12T08:00:00.000Z",
      "America/New_York",
    );

    expect(escalation?.managerId).toBe("manager-1");
    expect(escalation?.overdueDays).toBeGreaterThanOrEqual(7);
  });

  test("export bundles summary, evidence index, and activity log", () => {
    const api = new ComplyTrailApi();
    const requirements = [
      {
        id: "req-1",
        projectId: "p1",
        requirementId: "human-review",
        title: "Human review",
        status: "accepted" as const,
        ownerId: "owner-1",
        dueAt: "2026-02-20T00:00:00.000Z",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    api.audit.record({
      type: "sample_event",
      actorId: "owner-1",
      at: NOW,
      entityType: "project",
      entityId: "p1",
      metadata: {},
    });

    const packet = api.packet.exportPacket({
      projectId: "p1",
      requirements,
      links: [],
      at: NOW,
    });

    expect(packet.requirementSummary).toHaveLength(1);
    expect(packet.evidenceIndex).toHaveLength(0);
    expect(packet.activityLog).toHaveLength(1);
    expect(packet.warnings[0]).toContain("no linked evidence");
  });

  test("export handles 500 artifacts under SLO", () => {
    const api = new ComplyTrailApi();
    const requirements = [
      {
        id: "req-1",
        projectId: "p1",
        requirementId: "data-inventory",
        title: "Data inventory",
        status: "ready_for_review" as const,
        ownerId: "owner-1",
        dueAt: "2026-02-25T00:00:00.000Z",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    const links = Array.from({ length: 500 }, (_, idx) => ({
      id: `link-${idx + 1}`,
      requirementId: "req-1",
      artifactKey: `artifact-${idx + 1}`,
      version: 1,
      reviewState: "pending" as const,
      linkedBy: "editor-1",
      linkedAt: NOW,
    }));

    const started = Date.now();
    const packet = api.packet.exportPacket({
      projectId: "p1",
      requirements,
      links,
      at: NOW,
    });
    const elapsed = Date.now() - started;

    expect(packet.evidenceIndex).toHaveLength(500);
    expect(elapsed).toBeLessThan(60_000);
  });

  test("export aborts when interrupted", () => {
    const api = new ComplyTrailApi();
    const controller = new AbortController();
    controller.abort();

    expect(() =>
      api.packet.exportPacket({
        projectId: "p1",
        requirements: [
          {
            id: "req-1",
            projectId: "p1",
            requirementId: "data-inventory",
            title: "Data inventory",
            status: "accepted",
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        links: [],
        at: NOW,
        abortSignal: controller.signal,
      }),
    ).toThrow();
  });
});
