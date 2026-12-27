export {
  type ForeshadowingRecord,
  type ForeshadowingStatus,
  type UpsertForeshadowingInput,
} from "../../services/ipc/types";
export {
  deleteForeshadowing,
  listForeshadowings,
  upsertForeshadowing,
} from "../../services/ipc/workspace";

export type ForeshadowingFilterTab = "ALL" | "OPEN" | "RESOLVED" | "ABANDONED";

export const FORESHADOWING_FILTER_OPTIONS: ReadonlyArray<{
  value: ForeshadowingFilterTab;
  label: string;
}> = [
  { value: "ALL", label: "全部" },
  { value: "OPEN", label: "待回收" },
  { value: "RESOLVED", label: "已回收" },
  { value: "ABANDONED", label: "已放弃" },
];

export const FORESHADOWING_QUICK_STATUSES: ReadonlyArray<{
  value: "OPEN" | "RESOLVED" | "ABANDONED";
  label: string;
}> = [
  { value: "OPEN", label: "待回收" },
  { value: "RESOLVED", label: "已回收" },
  { value: "ABANDONED", label: "已放弃" },
];

export function normalizeFilterBucket(
  status: string
): "OPEN" | "RESOLVED" | "ABANDONED" {
  const upper = status.toUpperCase();
  if (upper === "RESOLVED") return "RESOLVED";
  if (upper === "ABANDONED" || upper === "SUPPRESSED") return "ABANDONED";
  // OPEN, HINTED, BROKEN all stay visible under 待回收 so no records are hidden.
  return "OPEN";
}

export function getStatusLabel(status: string): string {
  const upper = status.toUpperCase();
  if (upper === "RESOLVED") return "已回收";
  if (upper === "ABANDONED" || upper === "SUPPRESSED") return "已放弃";
  if (upper === "HINTED") return "已暗示";
  if (upper === "BROKEN") return "待修补";
  return "待回收";
}
