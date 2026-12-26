import type { Chapter, Section } from "../types";
import { emptyCounts, idFromLabel, sectionsIn, slugify } from "./parse";

export function mergePlanAndProse(plan: Chapter, prose: Chapter, takenIds: Set<string>): Chapter {
  const labelled = new Map([...sectionsIn(plan.sections)].filter((section) => section.label !== null).map((section) => [section.label!, section]));
  const matched = new Set<Section>();
  plan.prose = plan.label === prose.label ? prose.prose : [];
  plan.proseLocation = plan.label === prose.label ? prose.proseLocation : null;
  for (const section of sectionsIn(plan.sections)) {
    section.prose = [];
    section.proseLocation = null;
  }

  const claimId = (source: Section, parentId: string) => {
    const labelId = idFromLabel(source.label);
    if (labelId && !takenIds.has(labelId)) {
      takenIds.add(labelId);
      return labelId;
    }
    const base = `${parentId}/${slugify(source.title)}`;
    let id = base;
    for (let n = 2; takenIds.has(id); n++) id = `${base}-${n}`;
    takenIds.add(id);
    return id;
  };

  const mergeSections = (sources: Section[], targets: Section[], parentId: string) => {
    for (const source of sources) {
      const counterpart = source.label !== null
        ? labelled.get(source.label)
        : targets.find((target) => target.label === null && target.title === source.title && target.level === source.level && !matched.has(target));
      let target: Section;
      if (counterpart && counterpart.level === source.level && !matched.has(counterpart)) {
        target = counterpart;
        matched.add(target);
        target.prose = source.prose;
        target.proseLocation = source.proseLocation;
      } else {
        target = { ...source, id: claimId(source, parentId), items: [], children: [], counts: emptyCounts() };
        targets.push(target);
      }
      mergeSections(source.children, target.children, target.id);
    }
  };

  mergeSections(prose.sections, plan.sections, plan.id);
  return plan;
}
