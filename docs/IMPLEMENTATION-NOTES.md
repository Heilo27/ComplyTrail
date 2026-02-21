# ComplyTrail Implementation Notes

## Architecture

TypeScript library (no runtime framework, ESM). Pure domain model with in-memory persistence (intentional for library consumers to layer their own storage). All services are injectable for testing.

## FRD Coverage

### FRD-001 Requirement Mapping Wizard

- Save/resume drafts (`startDraft`, `saveDraft`, `getDraft`)
- Rule-based recalculation + delta (`RequirementMapper.buildDelta`)
- Confidence + explanation per suggestion (max confidence deduplication, capped at 5 merged explanations)
- Publish flow with remove overrides and full audit trail
- **Board merge**: re-publishing adds new requirements and applies removals without wiping prior state
- **State machine**: `updateRequirementStatus` enforces valid transitions — `not_started → in_progress → ready_for_review → accepted` with `blocked` as a side state
- UUID-based requirement record IDs (not sequential counters)
- `structuredClone` for draft copies (deep immutability)
- Compliance warnings surfaced without blocking publish (high-risk + no oversight adds `human-review` via rule, not throws)

### FRD-002 Evidence Collector

- Immutable artifact metadata (uploader, timestamp, checksum, version)
- Multi-requirement linking and reviewer decisions
- Version history by artifact key
- Upload validation: size, MIME type, HTTPS-only URLs (via `URL` constructor), mutual exclusion of content/externalUrl
- Separation of duties: reviewer cannot be the same actor who linked the evidence
- Immutable reviews: once accepted/rejected, link cannot be re-reviewed
- UUID-based link IDs

### FRD-003 Deadline Board + Audit Packet Export

- Board grouping by due date, owner, status
- **Range-based** reminder cadence (T-30/T-14/T-7/T-1/overdue) — fires within the window, not exact-day match only
- Overdue escalation by threshold days (boundary-inclusive)
- Packet export with requirement summary, evidence index, project-scoped activity log, and missing-evidence warnings
- **SLO breach**: adds warning to packet and emits telemetry, does NOT discard the completed packet

## Framework Coverage

19 requirement templates covering:

| Framework | Templates |
|-----------|-----------|
| EU AI Act (full) | conformity-assessment, technical-documentation-annex-iv, post-market-monitoring-plan, eu-market-disclosure, model-card, ai-literacy-training, gpai-transparency-report |
| GDPR | data-inventory, dpia, automated-decision-opt-out |
| CCPA/CPRA | automated-decision-opt-out |
| HIPAA | hipaa-baa, incident-response-plan |
| NIST AI RMF | nist-rmf-profile, adversarial-robustness-testing, model-card |
| ISO 42001 | data-inventory, vendor-assurance |
| General | human-review, bias-fairness-testing, data-lineage-provenance |

## Wizard Questionnaire Fields

**Required at publish** (5 core):
- `handlesPii`, `highRiskDecisioning`, `modelProvider`, `hasHumanOversight`, `markets`

**Optional (enable expanded framework routing)** (18 fields):
- Risk: `euAiActRiskTier`, `deploymentSector`, `affectedPopulation`
- Automation: `makesAutomatedDecisions`, `trainingDataContainsPii`, `sensitiveDataCategories`, `dataResidencyRegions`
- Model: `aiSystemPurpose`, `modelType`, `hasGpaiComponent`, `operatesInRealtime`, `modelUpdateFrequency`
- Oversight: `humanOversightType`, `modelExplainabilityLevel`, `adversarialTestingPerformed`, `hasIncidentResponsePlan`
- Procurement: `existingCertifications`, `procuresAiFromMarketplace`

## Known Architectural Limitations (by design for library MVP)

- **Persistence**: All state is in-memory. Consumers must implement a repository layer (SQLite/Postgres/etc.) and inject via the service constructors or wrap the API.
- **Authentication**: `actorId` and `role` are trusted caller inputs. Authentication is the consumer's responsibility.
- **Multi-tenancy**: No org/tenant scoping at this layer. Consumers should namespace `projectId` values or wrap per-tenant instances.
- **MappingRule.when**: Function-based rules are not serializable. A declarative rule DSL is planned for a future version.
- **Reminder delivery**: `computeReminderCadence` returns events but does not deliver them. Consumers must implement the notification dispatch (email, webhook, etc.).

## Bug History

| Bug | Status | Fix |
|-----|--------|-----|
| `assertNoConflicts` blocked valid high-risk scenarios | Fixed | Converted to `getComplianceWarnings()` — warns without blocking |
| `publishDraft` replaced entire board | Fixed | Merge strategy: retain existing, add new, apply removals |
| Non-unique requirement IDs on re-publish | Fixed | UUID-based IDs |
| `transitionStatus` didn't persist | Fixed | `updateRequirementStatus` on `RequirementWizardService` persists to board |
| No state machine enforcement | Fixed | `VALID_TRANSITIONS` map + validation in both services |
| `computeReminderCadence` exact-day only | Fixed | Range-based threshold matching |
| `exportPacket` threw on SLO breach discarding completed packet | Fixed | SLO breach adds warning to packet, returns packet |
| Predictable checksum fallback seed | Fixed | Random UUID nonce for external links with no content |
| `templateById` linear scan | Fixed | `Map<string, RequirementTemplate>` in constructor |
| Sort on every `audit.list()` call | Fixed | Dirty flag — only sorts when out-of-order insert detected |
| Self-review allowed in `reviewLink` | Fixed | `reviewerId !== link.linkedBy` check |
| Re-reviewing finalized links | Fixed | Immutability guard on accepted/rejected state |
| Both content + externalUrl accepted | Fixed | Mutual exclusion validation |
| URL validation via regex (weak) | Fixed | `URL` constructor with protocol check |
