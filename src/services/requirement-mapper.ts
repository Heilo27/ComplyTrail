import type { MappingDelta, MappingRule, RequirementSuggestion, RequirementTemplate, WizardAnswers } from "../domain/types.js";

const MAX_EXPLANATION_SOURCES = 5;

export class RequirementMapper {
  private readonly templateMap: Map<string, RequirementTemplate>;

  constructor(
    private readonly templates: RequirementTemplate[],
    private readonly rules: MappingRule[],
  ) {
    this.templateMap = new Map(templates.map((t) => [t.id, t]));
  }

  map(answers: WizardAnswers): RequirementSuggestion[] {
    const hitRules = this.rules.filter((rule) => {
      try {
        return rule.when(answers);
      } catch {
        return false;
      }
    });

    const byRequirement = new Map<string, RequirementSuggestion>();

    for (const rule of hitRules) {
      const existing = byRequirement.get(rule.requirementId);
      if (!existing) {
        byRequirement.set(rule.requirementId, {
          requirementId: rule.requirementId,
          confidence: rule.confidence,
          explanation: rule.explanation,
          sourceRuleIds: [rule.id],
        });
        continue;
      }

      const maxConfidence = Math.max(existing.confidence, rule.confidence);
      const sources = existing.sourceRuleIds.length < MAX_EXPLANATION_SOURCES
        ? [...existing.sourceRuleIds, rule.id]
        : existing.sourceRuleIds;
      const explanation = existing.sourceRuleIds.length < MAX_EXPLANATION_SOURCES
        ? `${existing.explanation}; ${rule.explanation}`
        : existing.explanation;

      byRequirement.set(rule.requirementId, {
        requirementId: rule.requirementId,
        confidence: maxConfidence,
        explanation,
        sourceRuleIds: sources,
      });
    }

    return [...byRequirement.values()].sort((a, b) => (a.confidence < b.confidence ? 1 : -1));
  }

  static buildDelta(previous: RequirementSuggestion[], next: RequirementSuggestion[]): MappingDelta {
    const prevIds = new Set(previous.map((item) => item.requirementId));
    const nextIds = new Set(next.map((item) => item.requirementId));
    const added = [...nextIds].filter((id) => !prevIds.has(id));
    const removed = [...prevIds].filter((id) => !nextIds.has(id));
    return { added, removed };
  }

  templateById(id: string): RequirementTemplate | undefined {
    return this.templateMap.get(id);
  }

  allTemplates(): RequirementTemplate[] {
    return [...this.templates];
  }
}
