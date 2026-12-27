import type { EntityType } from "../../services/ipc/types";

export {
  type EntityRecord,
  type EntityType,
  type UpsertEntityInput,
} from "../../services/ipc/types";
export {
  deleteEntity,
  listEntities,
  upsertEntity,
} from "../../services/ipc/workspace";

export type BibleCategoryFilter =
  | "ALL"
  | "CHARACTER"
  | "LOCATION"
  | "FACTION"
  | "ITEM"
  | "SYSTEM";

export interface BibleAttrPair {
  id: string;
  key: string;
  value: string;
}

export const PINNED_TAG_MARKER = "__pinned__";

export const BIBLE_CATEGORY_FILTERS: ReadonlyArray<{
  id: BibleCategoryFilter;
  label: string;
}> = [
  { id: "ALL", label: "全部" },
  { id: "CHARACTER", label: "人物" },
  { id: "LOCATION", label: "地点" },
  { id: "FACTION", label: "势力/组织" },
  { id: "ITEM", label: "物品/道具" },
  { id: "SYSTEM", label: "设定/规则" },
];

export const ENTITY_TYPE_OPTIONS: ReadonlyArray<{
  value: EntityType;
  label: string;
}> = [
  { value: "CHARACTER", label: "人物" },
  { value: "LOCATION", label: "地点" },
  { value: "FACTION", label: "势力/组织" },
  { value: "ITEM", label: "物品/道具" },
  { value: "SYSTEM", label: "体系设定" },
  { value: "RULE", label: "世界规则" },
  { value: "OTHER", label: "其他" },
];

export function getEntityTypeLabel(entityType: string): string {
  const found = ENTITY_TYPE_OPTIONS.find((opt) => opt.value === entityType);
  return found ? found.label : "其他";
}

export function matchesCategoryFilter(
  entityType: string,
  filter: BibleCategoryFilter
): boolean {
  if (filter === "ALL") return true;
  if (filter === "SYSTEM") {
    return (
      entityType === "SYSTEM" ||
      entityType === "RULE" ||
      entityType === "OTHER"
    );
  }
  return entityType === filter;
}

export function parseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string")
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function isEntityPinned(tagsJson: string): boolean {
  return parseStringArray(tagsJson).includes(PINNED_TAG_MARKER);
}

export function getVisibleTags(tagsJson: string): string[] {
  return parseStringArray(tagsJson).filter((t) => t !== PINNED_TAG_MARKER);
}

export function serializeTagsWithPin(
  visibleTags: string[],
  isPinned: boolean
): string {
  const clean = visibleTags
    .map((t) => t.trim())
    .filter((t) => t && t !== PINNED_TAG_MARKER);
  const next = isPinned ? [PINNED_TAG_MARKER, ...clean] : clean;
  return JSON.stringify(Array.from(new Set(next)));
}

let attrSeq = 0;

export function makeAttrPairId(): string {
  attrSeq += 1;
  return `attr_${Date.now().toString(36)}_${attrSeq}`;
}

export function parseBaseAttrs(raw: string): BibleAttrPair[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return [];
    }
    return Object.entries(parsed as Record<string, unknown>).map(([k, v]) => ({
      id: makeAttrPairId(),
      key: k,
      value: typeof v === "string" ? v : v == null ? "" : String(v),
    }));
  } catch {
    return [];
  }
}

export function serializeBaseAttrs(pairs: BibleAttrPair[]): string {
  const obj: Record<string, string> = {};
  for (const pair of pairs) {
    const k = pair.key.trim();
    if (!k) continue;
    obj[k] = pair.value.trim();
  }
  return JSON.stringify(obj);
}
