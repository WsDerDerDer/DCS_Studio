// =============================================================================
// Phase 3 Right Inspector Drawer — Types & Pure Helpers
// Field names strictly mirror Rust DTOs in:
//   - crates/novel-core/src/workspace_crud.rs
//   - src-tauri/src/main.rs
// =============================================================================

export type InspectorTab = "ai" | "consistency";

export type AiQuickCommand = "continue" | "polish" | "condense";

export type {
  LintIssueRecord,
  ReviewHunkRecord,
  UsageRoleBucket,
  UsageSummary,
} from "../../services/ipc/types";

export interface InspectorContextSummary {
  items: readonly string[];
  detail?: string;
}

export interface AcceptHunkPayload {
  hunkId: string;
  humanVerified: boolean;
}

/**
 * Safely parse `guard_flags` JSON array string returned by Rust.
 */
export function parseGuardFlags(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    // Fallback for plain string values
    if (trimmed !== "[]" && trimmed !== "null") {
      return [trimmed];
    }
  }
  return [];
}

/**
 * Mirrors Rust guard check in `workspace_crud.rs::accept_review_hunk`:
 * `guard_flags.contains("FACT_DRIFT_BLOCKED") && !human_verified`
 */
export function requiresHumanVerification(guardFlagsRaw: string): boolean {
  const flags = parseGuardFlags(guardFlagsRaw);
  if (flags.some((f) => f === "FACT_DRIFT_BLOCKED")) {
    return true;
  }
  return guardFlagsRaw.includes("FACT_DRIFT_BLOCKED");
}

/**
 * Maps internal guard flags to calm, writer-friendly Chinese descriptions.
 * Never exposes raw internal flag identifiers to the UI.
 */
export function formatGuardNotice(guardFlagsRaw: string): string {
  const flags = parseGuardFlags(guardFlagsRaw);
  if (
    flags.includes("FACT_DRIFT_BLOCKED") ||
    guardFlagsRaw.includes("FACT_DRIFT_BLOCKED")
  ) {
    return "此建议涉及关键设定、数值或时间事实变动，请核对后再采纳。";
  }
  if (flags.length > 0) {
    return "此建议包含需要注意的内容调整，建议先确认原文语境。";
  }
  return "";
}

export function getSeverityRank(severity: string): number {
  const upper = severity.toUpperCase();
  if (upper === "ERROR") return 0;
  if (upper === "WARN") return 1;
  return 2;
}

export function getSeverityMeta(severity: string): {
  dotClass: "dcs-dot--red" | "dcs-dot--amber" | "dcs-dot--muted";
  label: string;
} {
  const upper = severity.toUpperCase();
  if (upper === "ERROR") {
    return { dotClass: "dcs-dot--red", label: "设定冲突" };
  }
  if (upper === "WARN") {
    return { dotClass: "dcs-dot--amber", label: "建议核对" };
  }
  return { dotClass: "dcs-dot--muted", label: "轻提醒" };
}

export function getDetectorLabel(detectorKind: string): string {
  if (detectorKind === "LLM_AUDITOR") return "智能审校";
  return "规则核查";
}

/**
 * Estimates human-readable character count from output usage for display
 * without exposing raw internal billing terminology.
 */
export function formatEstimatedOutputChars(outputUnits: number): string {
  if (outputUnits <= 0) return "0";
  const approxChars = Math.max(1, Math.round(outputUnits * 0.7));
  if (approxChars >= 10000) {
    return `${(approxChars / 10000).toFixed(1)} 万`;
  }
  return approxChars.toLocaleString("zh-CN");
}

export function formatEstimatedCost(costUsd: number): string {
  if (costUsd <= 0) return "$0.00";
  if (costUsd < 0.01) return "< $0.01";
  return `$${costUsd.toFixed(2)}`;
}
