import { createHash, randomUUID } from "node:crypto";
import type { ArtifactVersion, RequirementArtifactLink, Role, UtcISOString } from "../domain/types.js";
import { AuditLogService } from "./audit-log.js";
import { TelemetryService } from "./telemetry.js";

interface UploadInput {
  artifactKey: string;
  uploaderId: string;
  at: UtcISOString;
  mimeType: string;
  sizeBytes: number;
  content?: string;
  externalUrl?: string;
  projectId?: string;
}

interface LinkInput {
  requirementId: string;
  artifactKey: string;
  version?: number;
  linkedBy: string;
  at: UtcISOString;
  projectId?: string;
}

export class EvidenceCollectorService {
  private readonly versionsByKey = new Map<string, ArtifactVersion[]>();
  private readonly links = new Map<string, RequirementArtifactLink>();

  constructor(
    private readonly audit: AuditLogService,
    private readonly telemetry: TelemetryService,
    private readonly maxUploadBytes = 25 * 1024 * 1024,
    private readonly allowedMimeTypes = new Set([
      "application/pdf",
      "image/png",
      "image/jpeg",
      "text/plain",
      "text/markdown",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ]),
  ) {}

  upload(input: UploadInput): ArtifactVersion {
    this.assertUploadIsValid(input);

    const prior = this.versionsByKey.get(input.artifactKey) ?? [];
    const version = prior.length + 1;

    // Checksum: use actual content if available, URL if external link, otherwise a random nonce
    // Never use predictable keys as the sole entropy source
    const checksumSeed = input.content ?? input.externalUrl ?? randomUUID();
    const checksum = createHash("sha256").update(checksumSeed).digest("hex");

    const record: ArtifactVersion = {
      artifactKey: input.artifactKey,
      version,
      uploaderId: input.uploaderId,
      uploadedAt: input.at,
      checksum,
      sizeBytes: input.sizeBytes,
      mimeType: input.mimeType,
      sourceType: input.externalUrl ? "external_link" : "upload",
      externalUrl: input.externalUrl,
    };

    this.versionsByKey.set(input.artifactKey, [...prior, record]);
    this.audit.record({
      type: version === 1 ? "artifact_uploaded" : "artifact_versioned",
      actorId: input.uploaderId,
      at: input.at,
      entityType: "artifact",
      entityId: input.artifactKey,
      projectId: input.projectId,
      metadata: { version, checksum, projectId: input.projectId },
    });
    this.telemetry.capture(version === 1 ? "artifact_uploaded" : "artifact_versioned", input.at, {
      artifactKey: input.artifactKey,
      version,
    });
    return { ...record };
  }

  linkToRequirement(input: LinkInput): RequirementArtifactLink {
    const versions = this.versionsByKey.get(input.artifactKey);
    if (!versions || versions.length === 0) {
      throw new Error(`No artifact found for key ${input.artifactKey}`);
    }
    const version = input.version ?? versions[versions.length - 1]!.version;
    const found = versions.find((item) => item.version === version);
    if (!found) {
      throw new Error(`Artifact version not found: ${input.artifactKey}@v${version}`);
    }

    const link: RequirementArtifactLink = {
      id: `link-${randomUUID()}`,
      requirementId: input.requirementId,
      artifactKey: input.artifactKey,
      version,
      reviewState: "pending",
      linkedBy: input.linkedBy,
      linkedAt: input.at,
    };

    this.links.set(link.id, link);
    this.audit.record({
      type: "artifact_linked",
      actorId: input.linkedBy,
      at: input.at,
      entityType: "requirement",
      entityId: input.requirementId,
      projectId: input.projectId,
      metadata: { linkId: link.id, artifactKey: link.artifactKey, version: link.version },
    });
    this.telemetry.capture("artifact_linked", input.at, {
      linkId: link.id,
      requirementId: input.requirementId,
    });
    return { ...link };
  }

  reviewLink(
    linkId: string,
    state: "accepted" | "rejected",
    comment: string,
    reviewerId: string,
    role: Role,
    at: UtcISOString,
  ): RequirementArtifactLink {
    if (role === "viewer") {
      throw new Error("Viewer role cannot review evidence");
    }
    const link = this.links.get(linkId);
    if (!link) {
      throw new Error(`Unknown link id ${linkId}`);
    }
    if (link.reviewState !== "pending") {
      throw new Error(`Link ${linkId} is already ${link.reviewState} and cannot be re-reviewed`);
    }
    if (reviewerId === link.linkedBy) {
      throw new Error("Reviewer cannot be the same person who linked the evidence (separation of duties)");
    }

    const updated: RequirementArtifactLink = {
      ...link,
      reviewState: state,
      reviewComment: comment,
      reviewerId,
      reviewedAt: at,
    };
    this.links.set(linkId, updated);

    this.audit.record({
      type: "artifact_reviewed",
      actorId: reviewerId,
      at,
      entityType: "artifact_link",
      entityId: linkId,
      metadata: { state, linkId },
    });
    this.telemetry.capture("artifact_reviewed", at, { linkId, state });
    return { ...updated };
  }

  listVersions(artifactKey: string): ArtifactVersion[] {
    return [...(this.versionsByKey.get(artifactKey) ?? [])];
  }

  listLinksForRequirement(requirementId: string): RequirementArtifactLink[] {
    return [...this.links.values()].filter((item) => item.requirementId === requirementId);
  }

  listAllLinks(): RequirementArtifactLink[] {
    return [...this.links.values()];
  }

  private assertUploadIsValid(input: UploadInput): void {
    if (input.sizeBytes > this.maxUploadBytes) {
      throw new Error(`Upload too large: max ${this.maxUploadBytes} bytes`);
    }

    if (!this.allowedMimeTypes.has(input.mimeType)) {
      throw new Error(`Unsupported file type: ${input.mimeType}`);
    }

    if (input.externalUrl && input.content) {
      throw new Error("Provide either content or externalUrl, not both");
    }

    if (input.externalUrl) {
      try {
        const parsed = new URL(input.externalUrl);
        if (parsed.protocol !== "https:") {
          throw new Error("Broken external link evidence: URL must be HTTPS");
        }
      } catch (err) {
        if (err instanceof Error && err.message === "URL must use HTTPS") throw err;
        throw new Error("Broken external link evidence: invalid URL");
      }
    }

    if (!input.externalUrl && !input.content) {
      throw new Error("Upload content is required for non-link artifacts");
    }
  }
}
