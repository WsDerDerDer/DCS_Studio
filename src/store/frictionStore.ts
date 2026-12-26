/**
 * DCS v1.2 — Friction Mode State Machine & Shadow Buffer Hunk Review Store
 *
 * Hard invariant:
 * Whenever ANY staged hunk carries `FACT_DRIFT_BLOCKED`, one-click Accept All
 * (`Cmd/Ctrl+Enter`) is globally disabled — INCLUDING in `Flow` mode.
 * Each blocked hunk must be individually verified and approved by the human author.
 */

import { create } from "zustand";

export type FrictionMode = "Flow" | "Balanced" | "Strict";

export type HunkStatus =
  | "STAGED"
  | "ACCEPTED"
  | "REJECTED"
  | "STALE"
  | "DISCARDED";

export type GuardFlag = "FACT_DRIFT_BLOCKED" | string;

export interface ReviewHunk {
  id: string;
  beat_id: string;
  base_hash: string;
  start_cp: number;
  end_cp: number;
  old_text_hash: string;
  prefix_ctx: string;
  suffix_ctx: string;
  old_text: string;
  new_text: string;
  guard_flags: GuardFlag[];
  hunk_status: HunkStatus;
  drift_reason?: string;
}

export interface FrictionModePolicy {
  label: string;
  requireBeatFields: boolean;
  showPreRunModal: boolean;
  allowAcceptAllWhenClean: boolean;
  autoQueueSettlement: boolean;
}

export const FRICTION_MODE_POLICIES: Record<FrictionMode, FrictionModePolicy> = {
  Flow: {
    label: "Flow · 赶稿心流",
    requireBeatFields: false,
    showPreRunModal: false,
    allowAcceptAllWhenClean: true,
    autoQueueSettlement: true,
  },
  Balanced: {
    label: "Balanced · 协同默认",
    requireBeatFields: true,
    showPreRunModal: false,
    allowAcceptAllWhenClean: true,
    autoQueueSettlement: false,
  },
  Strict: {
    label: "Strict · 精修审校",
    requireBeatFields: true,
    showPreRunModal: true,
    allowAcceptAllWhenClean: false,
    autoQueueSettlement: false,
  },
};

export interface AcceptAllResult {
  accepted: number;
  blocked: boolean;
  reason?: "FACT_DRIFT_BLOCKED" | "STRICT_MODE_REQUIRES_PER_HUNK" | "NO_STAGED_HUNKS";
}

export interface AcceptSingleResult {
  accepted: boolean;
  reason?: "NOT_FOUND" | "NOT_STAGED" | "HUMAN_VERIFICATION_REQUIRED";
}

/**
 * Pure check: returns true if any STAGED hunk carries `FACT_DRIFT_BLOCKED`.
 */
export function hasFactDriftBlockedHunk(hunks: readonly ReviewHunk[]): boolean {
  return hunks.some(
    (h) =>
      h.hunk_status === "STAGED" && h.guard_flags.includes("FACT_DRIFT_BLOCKED")
  );
}

/**
 * Pure eligibility check for `Cmd/Ctrl+Enter` one-click Accept All.
 * ALWAYS returns `{ allowed: false, reason: 'FACT_DRIFT_BLOCKED' }` if any staged
 * hunk is flagged, even when `mode === 'Flow'`.
 */
export function computeAcceptAllEligibility(
  mode: FrictionMode,
  hunks: readonly ReviewHunk[]
): { allowed: boolean; blockedCount: number; stagedCount: number; reason?: AcceptAllResult["reason"] } {
  const staged = hunks.filter((h) => h.hunk_status === "STAGED");
  const blocked = staged.filter((h) =>
    h.guard_flags.includes("FACT_DRIFT_BLOCKED")
  );

  if (blocked.length > 0) {
    return {
      allowed: false,
      blockedCount: blocked.length,
      stagedCount: staged.length,
      reason: "FACT_DRIFT_BLOCKED",
    };
  }
  if (staged.length === 0) {
    return {
      allowed: false,
      blockedCount: 0,
      stagedCount: 0,
      reason: "NO_STAGED_HUNKS",
    };
  }
  if (!FRICTION_MODE_POLICIES[mode].allowAcceptAllWhenClean) {
    return {
      allowed: false,
      blockedCount: 0,
      stagedCount: staged.length,
      reason: "STRICT_MODE_REQUIRES_PER_HUNK",
    };
  }
  return {
    allowed: true,
    blockedCount: 0,
    stagedCount: staged.length,
  };
}

export interface FrictionStoreState {
  mode: FrictionMode;
  hunks: ReviewHunk[];
  lastToast: string | null;

  setMode: (mode: FrictionMode) => void;
  setHunks: (hunks: ReviewHunk[]) => void;
  upsertHunk: (hunk: ReviewHunk) => void;
  clearToast: () => void;

  /** Derived guardrail check used by keyboard shortcuts & UI button disabled state. */
  canAcceptAll: () => boolean;
  hasFactDriftBlocked: () => boolean;

  /** One-click Accept All (`Cmd/Ctrl+Enter`). Hard-blocked on FACT_DRIFT_BLOCKED. */
  acceptAllHunks: () => AcceptAllResult;

  /**
   * Individual hunk approval. Hunks flagged with `FACT_DRIFT_BLOCKED` require
   * explicit `{ humanVerified: true }`.
   */
  acceptSingleHunk: (
    hunkId: string,
    options?: { humanVerified?: boolean }
  ) => AcceptSingleResult;

  rejectHunk: (hunkId: string) => void;

  /** Marks all staged hunks for a beat as STALE (called from ImeCommandQueue.onStale). */
  markBeatHunksStale: (beatId: string) => number;
}

export const useFrictionStore = create<FrictionStoreState>((set, get) => ({
  mode: "Balanced",
  hunks: [],
  lastToast: null,

  setMode: (mode) => set({ mode }),

  setHunks: (hunks) => set({ hunks }),

  upsertHunk: (hunk) =>
    set((state) => {
      const idx = state.hunks.findIndex((h) => h.id === hunk.id);
      if (idx === -1) {
        return { hunks: [...state.hunks, hunk] };
      }
      const next = [...state.hunks];
      next[idx] = hunk;
      return { hunks: next };
    }),

  clearToast: () => set({ lastToast: null }),

  hasFactDriftBlocked: () => hasFactDriftBlockedHunk(get().hunks),

  canAcceptAll: () =>
    computeAcceptAllEligibility(get().mode, get().hunks).allowed,

  acceptAllHunks: () => {
    const { mode, hunks } = get();
    const eligibility = computeAcceptAllEligibility(mode, hunks);
    if (!eligibility.allowed) {
      const msg =
        eligibility.reason === "FACT_DRIFT_BLOCKED"
          ? `已拦截一键全部接受：存在 ${eligibility.blockedCount} 处保真阻断（FACT_DRIFT_BLOCKED），请逐项核实放行。`
          : eligibility.reason === "STRICT_MODE_REQUIRES_PER_HUNK"
            ? "Strict 精修模式下禁用一键全部接受，请逐项审阅。"
            : null;
      if (msg) {
        set({ lastToast: msg });
      }
      return {
        accepted: 0,
        blocked: true,
        reason: eligibility.reason,
      };
    }

    let acceptedCount = 0;
    const nextHunks = hunks.map((h) => {
      if (h.hunk_status === "STAGED") {
        acceptedCount += 1;
        return { ...h, hunk_status: "ACCEPTED" as HunkStatus };
      }
      return h;
    });
    set({
      hunks: nextHunks,
      lastToast: `已接受 ${acceptedCount} 处变更`,
    });
    return { accepted: acceptedCount, blocked: false };
  },

  acceptSingleHunk: (hunkId, options) => {
    const { hunks } = get();
    const target = hunks.find((h) => h.id === hunkId);
    if (!target) {
      return { accepted: false, reason: "NOT_FOUND" };
    }
    if (target.hunk_status !== "STAGED") {
      return { accepted: false, reason: "NOT_STAGED" };
    }
    if (
      target.guard_flags.includes("FACT_DRIFT_BLOCKED") &&
      !options?.humanVerified
    ) {
      set({
        lastToast:
          "该修改触发保真阻断（FACT_DRIFT_BLOCKED），必须点击「我已核实，人工放行」。",
      });
      return { accepted: false, reason: "HUMAN_VERIFICATION_REQUIRED" };
    }
    set({
      hunks: hunks.map((h) =>
        h.id === hunkId ? { ...h, hunk_status: "ACCEPTED" as HunkStatus } : h
      ),
      lastToast: null,
    });
    return { accepted: true };
  },

  rejectHunk: (hunkId) =>
    set((state) => ({
      hunks: state.hunks.map((h) =>
        h.id === hunkId && h.hunk_status === "STAGED"
          ? { ...h, hunk_status: "REJECTED" as HunkStatus }
          : h
      ),
    })),

  markBeatHunksStale: (beatId) => {
    let staleCount = 0;
    set((state) => ({
      hunks: state.hunks.map((h) => {
        if (h.beat_id === beatId && h.hunk_status === "STAGED") {
          staleCount += 1;
          return { ...h, hunk_status: "STALE" as HunkStatus };
        }
        return h;
      }),
      lastToast:
        staleCount > 0
          ? `检测到正文已变更，已将 ${staleCount} 处旧建议标为 STALE 并安全丢弃。`
          : state.lastToast,
    }));
    return staleCount;
  },
}));
