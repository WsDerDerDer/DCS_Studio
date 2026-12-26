/**
 * DCS v1.2 — Unified Desktop IDE Workspace Store
 *
 * Manages:
 * - Volumes / Chapters / Beats + read-only `v_chapter_status_summary`
 * - Entity catalog (aliases with `match_mode` + permanent ignore dictionary)
 * - Foreshadowing ledger (🟢 normal / 🟡 due <=5 chapters / 🔴 overdue)
 * - Lint issues (Layer A / Layer B, Error/Warn/Info, `Suppress`)
 * - Commit staging area with `modality` + **Undo-linked `INVALIDATED_BY_UNDO`**
 * - `resolveAutoContinuityMode(prevBeat, currBeat)`
 * - 2-layer entity preview bar partition (`requiredEntities` vs Top-8 `autoCandidateEntities`)
 * - Legacy novel 3-step Cold Start Wizard state machine
 */

import { create } from "zustand";
import type {
  BeatContentStatus,
  BeatContinuityMode,
} from "../editor/beatSchema";

// ---------------------------------------------------------------------------
// Core Domain Types
// ---------------------------------------------------------------------------

export interface ChapterSummary {
  chapter_id: string;
  active_beat_count: number;
  total_word_count: number;
  dirty_beat_count: number;
  blocked_by_pin_count: number;
  truncated_pending_count: number;
  committed_beat_count: number;
  conflict_copy_count: number;
}

export type ReviewStatus = "NONE" | "STREAMING" | "IN_REVIEW" | "STALE";
export type SettlementStatus = "UNSETTLED" | "STAGING" | "COMMITTED" | "SKIPPED";
export type ConflictState = "NONE" | "NEEDS_MERGE" | "CONFLICT_COPY";

export interface VolumeItem {
  id: string;
  title: string;
}

export interface ChapterItem {
  id: string;
  volume_id: string;
  chapter_num: number;
  title: string;
  legacy_status?: "LEGACY_UNEXTRACTED" | "INDEXED" | null;
  summary: ChapterSummary;
}

export interface BeatItem {
  beat_id: string;
  chapter_id: string;
  title: string;
  intent: string;
  content: string;
  content_status: BeatContentStatus;
  review_status: ReviewStatus;
  settlement_status: SettlementStatus;
  dirty_flags: number;
  conflict_state: ConflictState;
  continuity_mode: BeatContinuityMode;
  autoSwitched: boolean;
  autoSwitchReason?: "POV_CHANGED" | "LOCATION_CHANGED" | null;
  is_flashback: boolean;
  location: string;
  pov: string;
  is_pinned: boolean;
  requiredEntityIds: string[];
  ignoredOnceEntityIds: string[];
  latest_tx_id?: string | null;
  is_legacy_unextracted?: boolean;
}

export type AliasMatchMode = "EXACT_ONLY" | "CONTEXT_REQUIRED" | "DISABLED";

export interface EntityAlias {
  alias: string;
  match_mode: AliasMatchMode;
}

export interface EntityItem {
  id: string;
  name: string;
  kind: "CHARACTER" | "ITEM" | "LOCATION" | "FACTION";
  realm_or_tag: string;
  aliases: EntityAlias[];
  is_pinned: boolean;
  snapshot_chapter_num: number;
}

export type ForeshadowingStatus = "OPEN" | "RESOLVED" | "ABANDONED";
export type ForeshadowingLight = "GREEN" | "YELLOW" | "RED";

export interface ForeshadowingItem {
  id: string;
  title: string;
  planted_chapter: number;
  target_chapter: number;
  status: ForeshadowingStatus;
  note: string;
}

export type LintSeverity = "ERROR" | "WARN" | "INFO";

export interface LintIssue {
  id: string;
  chapter_id: string;
  beat_id: string;
  severity: LintSeverity;
  layer: "LAYER_A" | "LAYER_B";
  code: string;
  message: string;
  evidence_left: string;
  evidence_right: string;
  suppressed: boolean;
}

export type StateEventModality =
  | "FACT"
  | "DIALOGUE_CLAIM"
  | "HYPOTHETICAL"
  | "DREAM_OR_ILLUSION"
  | "NEGATED";

export type CommitEventStatus =
  | "PROPOSED"
  | "STAGING"
  | "COMMITTED"
  | "SKIPPED"
  | "INVALIDATED_BY_UNDO";

export interface CommitEventItem {
  id: string;
  beat_id: string;
  tx_id: string;
  entity_id: string;
  entity_name: string;
  field: string;
  old_value: string;
  new_value: string;
  modality: StateEventModality;
  status: CommitEventStatus;
  selected: boolean;
}

export type ViewMode = "outline" | "split" | "prose";
export type LeftTab = "outline" | "lore" | "foreshadow";
export type RightTab = "commit" | "lint" | "shadow";

export type BubblePriority =
  | "CONFLICT_COPY"
  | "BLOCKED_BY_PIN"
  | "TRUNCATED_PENDING"
  | "DIRTY"
  | "NONE";

export interface ColdStartState {
  open: boolean;
  step: 1 | 2 | 3;
  rawText: string;
  importedChapters: number;
  importedWords: number;
  legacyStatus: "NONE" | "LEGACY_UNEXTRACTED" | "ANCHORED";
  candidateEntities: Array<{ id: string; name: string; freq: number; kind: string }>;
  selectedWhitelistIds: string[];
  anchorMode: "MANUAL_CARD" | "LAST_3_CHAPTERS";
  anchorProtagonistLocation: string;
  anchorProtagonistRealm: string;
  anchorInjuryLevel: "NONE" | "LIGHT" | "MODERATE" | "SEVERE" | "CRITICAL" | "DEAD";
  anchorCoreItems: string;
  completed: boolean;
}

// ---------------------------------------------------------------------------
// Pure Helpers (mirrored in tests/frontend_unit.mjs)
// ---------------------------------------------------------------------------

export function settlementBadgeText(summary: ChapterSummary): string {
  if (summary.active_beat_count === 0) return "空章";
  if (summary.committed_beat_count === 0) return "未结";
  if (summary.committed_beat_count >= summary.active_beat_count) {
    return "已结";
  }
  return `部分已结 ${summary.committed_beat_count}/${summary.active_beat_count}`;
}

export function getChapterBubbleBadge(summary: ChapterSummary): {
  priority: BubblePriority;
  label: string | null;
} {
  if (summary.conflict_copy_count > 0) {
    return {
      priority: "CONFLICT_COPY",
      label: `冲突副本 ${summary.conflict_copy_count}`,
    };
  }
  if (summary.blocked_by_pin_count > 0) {
    return {
      priority: "BLOCKED_BY_PIN",
      label: `Pin阻断 ${summary.blocked_by_pin_count}`,
    };
  }
  if (summary.truncated_pending_count > 0) {
    return {
      priority: "TRUNCATED_PENDING",
      label: `待续算 ${summary.truncated_pending_count}`,
    };
  }
  if (summary.dirty_beat_count > 0) {
    return {
      priority: "DIRTY",
      label: `脏标 ${summary.dirty_beat_count}`,
    };
  }
  return { priority: "NONE", label: null };
}

export function getForeshadowingLight(
  item: ForeshadowingItem,
  currentChapterNum: number
): ForeshadowingLight {
  if (item.status !== "OPEN") return "GREEN";
  const remaining = item.target_chapter - currentChapterNum;
  if (remaining < 0) return "RED";
  if (remaining <= 5) return "YELLOW";
  return "GREEN";
}

export interface AutoContinuityResolution {
  mode: BeatContinuityMode;
  autoSwitched: boolean;
  reason: "POV_CHANGED" | "LOCATION_CHANGED" | null;
}

/**
 * Automatically pre-selects `POV_SWITCH` when POV changes, or `HARD_CUT`
 * when location changes relative to the previous beat.
 */
export function resolveAutoContinuityMode(
  prevBeat: Pick<BeatItem, "location" | "pov"> | null | undefined,
  currBeat: Pick<BeatItem, "location" | "pov" | "continuity_mode">
): AutoContinuityResolution {
  if (!prevBeat) {
    return { mode: currBeat.continuity_mode, autoSwitched: false, reason: null };
  }
  const prevPov = prevBeat.pov.trim();
  const currPov = currBeat.pov.trim();
  if (prevPov && currPov && prevPov !== currPov) {
    return { mode: "POV_SWITCH", autoSwitched: true, reason: "POV_CHANGED" };
  }
  const prevLoc = prevBeat.location.trim();
  const currLoc = currBeat.location.trim();
  if (prevLoc && currLoc && prevLoc !== currLoc) {
    return { mode: "HARD_CUT", autoSwitched: true, reason: "LOCATION_CHANGED" };
  }
  return { mode: currBeat.continuity_mode, autoSwitched: false, reason: null };
}

export interface PartitionedPreviewEntities {
  requiredEntities: EntityItem[];
  autoCandidateEntities: EntityItem[];
  totalAutoMatches: number;
  overflowCount: number;
}

/**
 * Splits entities into:
 * - `requiredEntities`: explicitly checked for this beat or globally pinned
 * - `autoCandidateEntities`: Top-8 matched candidates excluding `ignoreOnce`
 *   and project-level `permanentIgnoredAliases`.
 */
export function partitionPreviewEntities(
  entities: readonly EntityItem[],
  beat: Pick<BeatItem, "title" | "content" | "requiredEntityIds" | "ignoredOnceEntityIds">,
  permanentIgnoredAliases: readonly string[],
  maxAutoCandidates = 8
): PartitionedPreviewEntities {
  const requiredSet = new Set(beat.requiredEntityIds);
  const ignoredOnceSet = new Set(beat.ignoredOnceEntityIds);
  const permanentSet = new Set(
    permanentIgnoredAliases.map((a) => a.trim().toLowerCase()).filter(Boolean)
  );
  const haystack = `${beat.title}\n${beat.content}`.toLowerCase();

  const requiredEntities: EntityItem[] = [];
  const autoMatches: EntityItem[] = [];

  for (const entity of entities) {
    if (requiredSet.has(entity.id) || entity.is_pinned) {
      requiredEntities.push(entity);
      continue;
    }
    if (ignoredOnceSet.has(entity.id)) {
      continue;
    }
    const entityNameLower = entity.name.toLowerCase();
    const isNamePermanentlyIgnored = permanentSet.has(entityNameLower);
    const matchesName =
      !isNamePermanentlyIgnored && haystack.includes(entityNameLower);

    const matchesAlias = entity.aliases.some((a) => {
      if (a.match_mode === "DISABLED") return false;
      const aliasLower = a.alias.trim().toLowerCase();
      if (!aliasLower || permanentSet.has(aliasLower)) return false;
      return haystack.includes(aliasLower);
    });

    if (matchesName || matchesAlias) {
      autoMatches.push(entity);
    }
  }

  const autoCandidateEntities = autoMatches.slice(0, maxAutoCandidates);
  return {
    requiredEntities,
    autoCandidateEntities,
    totalAutoMatches: autoMatches.length,
    overflowCount: Math.max(0, autoMatches.length - maxAutoCandidates),
  };
}

/**
 * Marks uncommitted (`PROPOSED` / `STAGING`) commit events matching `(beatId, txId)`
 * as `INVALIDATED_BY_UNDO`. Already `COMMITTED` events remain untouched.
 */
export function invalidateCommitEventsByUndo(
  events: readonly CommitEventItem[],
  beatId: string,
  txId: string
): { nextEvents: CommitEventItem[]; invalidatedCount: number } {
  let invalidatedCount = 0;
  const nextEvents = events.map((ev) => {
    if (
      ev.beat_id === beatId &&
      ev.tx_id === txId &&
      (ev.status === "PROPOSED" || ev.status === "STAGING")
    ) {
      invalidatedCount += 1;
      return {
        ...ev,
        status: "INVALIDATED_BY_UNDO" as CommitEventStatus,
        selected: false,
      };
    }
    return ev;
  });
  return { nextEvents, invalidatedCount };
}

export function estimateWorstCaseCostCny(
  charCount: number,
  inputRatePer1kTokens = 0.014
): string {
  const estTokens = Math.max(300, Math.round(charCount * 1.4));
  const cny = (estTokens / 1000) * inputRatePer1kTokens;
  return `¥${cny.toFixed(4)} (${estTokens} tok · 0% Cache)`;
}

// ---------------------------------------------------------------------------
// Initial Seed Data (Offline Demo Mode)
// ---------------------------------------------------------------------------

const INITIAL_VOLUMES: VolumeItem[] = [
  { id: "vol-1", title: "第一卷 · 寒渊剑起" },
];

const INITIAL_CHAPTERS: ChapterItem[] = [
  {
    id: "chap-001",
    volume_id: "vol-1",
    chapter_num: 1,
    title: "第1章 · 剑冢初醒",
    summary: {
      chapter_id: "chap-001",
      active_beat_count: 2,
      total_word_count: 142,
      dirty_beat_count: 1,
      blocked_by_pin_count: 0,
      truncated_pending_count: 3,
      committed_beat_count: 1,
      conflict_copy_count: 0,
    },
  },
  {
    id: "chap-002",
    volume_id: "vol-1",
    chapter_num: 2,
    title: "第2章 · 寒铁试锋",
    summary: {
      chapter_id: "chap-002",
      active_beat_count: 3,
      total_word_count: 3280,
      dirty_beat_count: 0,
      blocked_by_pin_count: 1,
      truncated_pending_count: 0,
      committed_beat_count: 2,
      conflict_copy_count: 1,
    },
  },
];

const INITIAL_BEATS: BeatItem[] = [
  {
    beat_id: "beat-0192b100-0001",
    chapter_id: "chap-001",
    title: "林渊苏醒",
    intent: "交代主角在寒石苏醒，确立伤势与残剑线索",
    content:
      "林渊自寒石上睁眼，玄铁剑在侧，指尖仍残留着三日血战的余烬。苏清浅留在石壁的玉简尚有微温，寒渊矿洞深处传来青铜铃轻响。",
    content_status: "MANUAL_EDITED",
    review_status: "NONE",
    settlement_status: "COMMITTED",
    dirty_flags: 0x00,
    conflict_state: "NONE",
    continuity_mode: "CONTINUE_SCENE",
    autoSwitched: false,
    autoSwitchReason: null,
    is_flashback: false,
    location: "剑冢石窟",
    pov: "林渊",
    is_pinned: true,
    requiredEntityIds: ["ent-linyuan"],
    ignoredOnceEntityIds: [],
    latest_tx_id: "tx-001",
  },
  {
    beat_id: "beat-0192b100-0002",
    chapter_id: "chap-001",
    title: "玄铁剑鸣",
    intent: "切换地点至剑冢祭坛，触发玄铁剑共鸣与三日之约",
    content:
      "剑冢祭坛深处忽起低鸣，玄铁剑身微颤，似有旧主残魂回应。林渊握紧断锋，想起苏清浅与楚长老提及的三日之约，以及北境赤霄宗、黑铁卫、血月阁、玄霜镜、星陨石的暗流。",
    content_status: "DRAFT",
    review_status: "IN_REVIEW",
    settlement_status: "STAGING",
    dirty_flags: 0x21,
    conflict_state: "NONE",
    continuity_mode: "HARD_CUT",
    autoSwitched: true,
    autoSwitchReason: "LOCATION_CHANGED",
    is_flashback: false,
    location: "剑冢祭坛",
    pov: "林渊",
    is_pinned: false,
    requiredEntityIds: ["ent-linyuan", "ent-sword"],
    ignoredOnceEntityIds: [],
    latest_tx_id: "tx-002",
  },
  {
    beat_id: "beat-0192b100-0003",
    chapter_id: "chap-002",
    title: "祭坛试锋",
    intent: "楚长老视角观察林渊出剑",
    content: "楚长老负手立于石阶之上，冷眼望着寒铁剑气劈开雾霭。",
    content_status: "FINALIZED",
    review_status: "NONE",
    settlement_status: "COMMITTED",
    dirty_flags: 0x10,
    conflict_state: "NONE",
    continuity_mode: "POV_SWITCH",
    autoSwitched: true,
    autoSwitchReason: "POV_CHANGED",
    is_flashback: false,
    location: "剑冢祭坛",
    pov: "楚长老",
    is_pinned: true,
    requiredEntityIds: ["ent-chu"],
    ignoredOnceEntityIds: [],
    latest_tx_id: "tx-003",
  },
];

const INITIAL_ENTITIES: EntityItem[] = [
  {
    id: "ent-linyuan",
    name: "林渊",
    kind: "CHARACTER",
    realm_or_tag: "筑基中期",
    aliases: [{ alias: "渊儿", match_mode: "EXACT_ONLY" }],
    is_pinned: true,
    snapshot_chapter_num: 1,
  },
  {
    id: "ent-sword",
    name: "玄铁剑",
    kind: "ITEM",
    realm_or_tag: "残损灵器",
    aliases: [{ alias: "断锋", match_mode: "EXACT_ONLY" }],
    is_pinned: false,
    snapshot_chapter_num: 1,
  },
  {
    id: "ent-su",
    name: "苏清浅",
    kind: "CHARACTER",
    realm_or_tag: "金丹初期",
    aliases: [{ alias: "清浅", match_mode: "EXACT_ONLY" }],
    is_pinned: false,
    snapshot_chapter_num: 1,
  },
  {
    id: "ent-chu",
    name: "楚长老",
    kind: "CHARACTER",
    realm_or_tag: "元婴初期",
    aliases: [{ alias: "楚寒", match_mode: "CONTEXT_REQUIRED" }],
    is_pinned: false,
    snapshot_chapter_num: 1,
  },
  {
    id: "ent-jade",
    name: "玉简",
    kind: "ITEM",
    realm_or_tag: "传讯信物",
    aliases: [],
    is_pinned: false,
    snapshot_chapter_num: 1,
  },
  {
    id: "ent-bell",
    name: "青铜铃",
    kind: "ITEM",
    realm_or_tag: "预警法器",
    aliases: [],
    is_pinned: false,
    snapshot_chapter_num: 1,
  },
  {
    id: "ent-chixiao",
    name: "赤霄宗",
    kind: "FACTION",
    realm_or_tag: "北境大宗",
    aliases: [],
    is_pinned: false,
    snapshot_chapter_num: 1,
  },
  {
    id: "ent-heite",
    name: "黑铁卫",
    kind: "FACTION",
    realm_or_tag: "执法队",
    aliases: [],
    is_pinned: false,
    snapshot_chapter_num: 1,
  },
  {
    id: "ent-xueyue",
    name: "血月阁",
    kind: "FACTION",
    realm_or_tag: "隐世魔宗",
    aliases: [],
    is_pinned: false,
    snapshot_chapter_num: 1,
  },
  {
    id: "ent-xuanshuang",
    name: "玄霜镜",
    kind: "ITEM",
    realm_or_tag: "极品灵宝",
    aliases: [],
    is_pinned: false,
    snapshot_chapter_num: 1,
  },
  {
    id: "ent-xingyun",
    name: "星陨石",
    kind: "ITEM",
    realm_or_tag: "炼器主材",
    aliases: [],
    is_pinned: false,
    snapshot_chapter_num: 1,
  },
];

const INITIAL_FORESHADOWINGS: ForeshadowingItem[] = [
  {
    id: "fs-01",
    title: "苏清浅所留玉简内的加密坐标",
    planted_chapter: 1,
    target_chapter: 12,
    status: "OPEN",
    note: "需在中州篇回收",
  },
  {
    id: "fs-02",
    title: "玄铁剑旧主残魂的三日之约",
    planted_chapter: 1,
    target_chapter: 4,
    status: "OPEN",
    note: "临期预警：距第1章仅差3章",
  },
  {
    id: "fs-03",
    title: "寒渊矿洞底部的青铜铃来源",
    planted_chapter: 1,
    target_chapter: 1,
    status: "OPEN",
    note: "第2章查看时自动触发超期红灯",
  },
];

const INITIAL_LINT_ISSUES: LintIssue[] = [
  {
    id: "lint-01",
    chapter_id: "chap-001",
    beat_id: "beat-0192b100-0002",
    severity: "ERROR",
    layer: "LAYER_A",
    code: "OVERDUE_FORESHADOW",
    message: "存在即将超期的伏笔「玄铁剑旧主残魂的三日之约」",
    evidence_left: "target_chapter = 4",
    evidence_right: "current = Ch.1",
    suppressed: false,
  },
  {
    id: "lint-02",
    chapter_id: "chap-001",
    beat_id: "beat-0192b100-0002",
    severity: "WARN",
    layer: "LAYER_B",
    code: "SPATIAL_JUMP",
    message: "林渊自「剑冢石窟」切至「剑冢祭坛」，建议开启硬切隔离",
    evidence_left: "Beat 1: 剑冢石窟",
    evidence_right: "Beat 2: 剑冢祭坛",
    suppressed: false,
  },
  {
    id: "lint-03",
    chapter_id: "chap-001",
    beat_id: "beat-0192b100-0001",
    severity: "INFO",
    layer: "LAYER_A",
    code: "ENTITY_ALIAS_HINT",
    message: "检测到实体别名「断锋」指向「玄铁剑」",
    evidence_left: "match_mode = EXACT_ONLY",
    evidence_right: "玄铁剑",
    suppressed: false,
  },
];

const INITIAL_COMMIT_EVENTS: CommitEventItem[] = [
  {
    id: "cev-01",
    beat_id: "beat-0192b100-0002",
    tx_id: "tx-002",
    entity_id: "ent-linyuan",
    entity_name: "林渊",
    field: "location",
    old_value: "剑冢石窟",
    new_value: "剑冢祭坛",
    modality: "FACT",
    status: "STAGING",
    selected: true,
  },
  {
    id: "cev-02",
    beat_id: "beat-0192b100-0002",
    tx_id: "tx-002",
    entity_id: "ent-sword",
    entity_name: "玄铁剑",
    field: "status",
    old_value: "沉寂",
    new_value: "低鸣共鸣",
    modality: "DIALOGUE_CLAIM",
    status: "PROPOSED",
    selected: false,
  },
  {
    id: "cev-03",
    beat_id: "beat-0192b100-0001",
    tx_id: "tx-001",
    entity_id: "ent-linyuan",
    entity_name: "林渊",
    field: "injury_level",
    old_value: "NONE",
    new_value: "LIGHT",
    modality: "FACT",
    status: "COMMITTED",
    selected: false,
  },
];

// ---------------------------------------------------------------------------
// Zustand Workspace Store
// ---------------------------------------------------------------------------

export interface WorkspaceStoreState {
  projectName: string;
  volumes: VolumeItem[];
  chapters: ChapterItem[];
  beats: BeatItem[];
  entities: EntityItem[];
  permanentIgnoredAliases: string[];
  foreshadowings: ForeshadowingItem[];
  lintIssues: LintIssue[];
  commitEvents: CommitEventItem[];

  activeChapterId: string;
  activeBeatId: string;
  viewMode: ViewMode;
  leftTab: LeftTab;
  rightTab: RightTab;
  zenMode: boolean;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  ipcStatus: string;

  // Shadow buffer streaming
  streamBufferText: string;
  isStreaming: boolean;
  dailyBatchQueueCount: number;

  // Cold Start Wizard
  coldStart: ColdStartState;

  // Navigation & layout actions
  setActiveChapter: (chapterId: string) => void;
  setActiveBeat: (beatId: string) => void;
  setViewMode: (mode: ViewMode) => void;
  setLeftTab: (tab: LeftTab) => void;
  setRightTab: (tab: RightTab) => void;
  toggleZenMode: () => void;
  setZenMode: (enabled: boolean) => void;
  toggleLeftCollapsed: () => void;
  toggleRightCollapsed: () => void;
  setIpcStatus: (status: string) => void;

  // Chapters & Beats
  setChapterSummary: (chapterId: string, summary: ChapterSummary) => void;
  updateBeatContent: (beatId: string, content: string) => void;
  updateBeatLocationOrPov: (
    beatId: string,
    patch: { location?: string; pov?: string }
  ) => void;
  setBeatContinuityMode: (beatId: string, mode: BeatContinuityMode) => void;
  toggleHardCut: (beatId: string) => void;
  toggleFlashback: (beatId: string) => void;
  addBeatAfterSplit: (beatId: string, title: string) => void;

  // Entity preview bar actions
  toggleRequiredEntity: (beatId: string, entityId: string) => void;
  ignoreOnce: (beatId: string, entityId: string) => void;
  ignorePermanently: (alias: string) => void;
  updateEntityAliasMode: (
    entityId: string,
    aliasIndex: number,
    matchMode: AliasMatchMode
  ) => void;

  // Foreshadowing
  toggleForeshadowResolved: (id: string) => void;

  // Lint
  suppressLintIssue: (id: string) => void;
  restoreLintIssue: (id: string) => void;

  // Commit + Undo linkage
  updateCommitEventValue: (id: string, newValue: string) => void;
  toggleCommitEventSelected: (id: string) => void;
  commitSelectedEvents: () => number;
  invalidateByUndo: (beatId: string, txId: string) => number;
  triggerManualContinueCascade: (chapterId: string) => void;
  runDailyBatchSettlement: () => void;

  // Shadow buffer streaming
  resetStreamBuffer: () => void;
  appendStreamChunk: (chunk: string) => void;
  setStreaming: (streaming: boolean) => void;

  // Cold start 3-step wizard
  openColdStartWizard: () => void;
  closeColdStartWizard: () => void;
  setColdStartStep: (step: 1 | 2 | 3) => void;
  setColdStartRawText: (rawText: string) => void;
  executeColdStartStep1: (importedChapters?: number, importedWords?: number) => void;
  toggleColdStartWhitelist: (entityId: string) => void;
  setColdStartAnchorMode: (mode: "MANUAL_CARD" | "LAST_3_CHAPTERS") => void;
  updateColdStartAnchor: (
    patch: Partial<
      Pick<
        ColdStartState,
        | "anchorProtagonistLocation"
        | "anchorProtagonistRealm"
        | "anchorInjuryLevel"
        | "anchorCoreItems"
      >
    >
  ) => void;
  completeColdStartWizard: () => void;
}

const INITIAL_COLD_START: ColdStartState = {
  open: false,
  step: 1,
  rawText: "第1章 旧稿序幕\n林渊踏入寒渊矿洞，手中玄铁剑隐隐发烫。\n\n第2章 暗流初起\n苏清浅留下玉简后便消失于雾霭之中。",
  importedChapters: 0,
  importedWords: 0,
  legacyStatus: "NONE",
  candidateEntities: [
    { id: "cand-1", name: "林渊", freq: 128, kind: "CHARACTER" },
    { id: "cand-2", name: "玄铁剑", freq: 84, kind: "ITEM" },
    { id: "cand-3", name: "苏清浅", freq: 63, kind: "CHARACTER" },
    { id: "cand-4", name: "寒渊矿洞", freq: 41, kind: "LOCATION" },
  ],
  selectedWhitelistIds: ["cand-1", "cand-2", "cand-3"],
  anchorMode: "MANUAL_CARD",
  anchorProtagonistLocation: "剑冢祭坛",
  anchorProtagonistRealm: "筑基中期",
  anchorInjuryLevel: "LIGHT",
  anchorCoreItems: "玄铁剑, 玉简",
  completed: false,
};

export const useWorkspaceStore = create<WorkspaceStoreState>((set, get) => ({
  projectName: "寒渊剑纪 · Longform",
  volumes: INITIAL_VOLUMES,
  chapters: INITIAL_CHAPTERS,
  beats: INITIAL_BEATS,
  entities: INITIAL_ENTITIES,
  permanentIgnoredAliases: [],
  foreshadowings: INITIAL_FORESHADOWINGS,
  lintIssues: INITIAL_LINT_ISSUES,
  commitEvents: INITIAL_COMMIT_EVENTS,

  activeChapterId: "chap-001",
  activeBeatId: "beat-0192b100-0002",
  viewMode: "split",
  leftTab: "outline",
  rightTab: "shadow",
  zenMode: false,
  leftCollapsed: false,
  rightCollapsed: false,
  ipcStatus: "离线就绪",

  streamBufferText: "",
  isStreaming: false,
  dailyBatchQueueCount: 2,

  coldStart: INITIAL_COLD_START,

  setActiveChapter: (chapterId) => {
    const firstBeat = get().beats.find((b) => b.chapter_id === chapterId);
    set({
      activeChapterId: chapterId,
      activeBeatId: firstBeat ? firstBeat.beat_id : get().activeBeatId,
    });
  },
  setActiveBeat: (beatId) => set({ activeBeatId: beatId }),
  setViewMode: (viewMode) => set({ viewMode }),
  setLeftTab: (leftTab) => set({ leftTab }),
  setRightTab: (rightTab) => set({ rightTab }),
  toggleZenMode: () => set((s) => ({ zenMode: !s.zenMode })),
  setZenMode: (zenMode) => set({ zenMode }),
  toggleLeftCollapsed: () => set((s) => ({ leftCollapsed: !s.leftCollapsed })),
  toggleRightCollapsed: () =>
    set((s) => ({ rightCollapsed: !s.rightCollapsed })),
  setIpcStatus: (ipcStatus) => set({ ipcStatus }),

  setChapterSummary: (chapterId, summary) =>
    set((s) => ({
      chapters: s.chapters.map((c) =>
        c.id === chapterId ? { ...c, summary } : c
      ),
    })),

  updateBeatContent: (beatId, content) =>
    set((s) => ({
      beats: s.beats.map((b) => (b.beat_id === beatId ? { ...b, content } : b)),
    })),

  updateBeatLocationOrPov: (beatId, patch) =>
    set((s) => {
      const idx = s.beats.findIndex((b) => b.beat_id === beatId);
      if (idx === -1) return s;
      const curr = s.beats[idx];
      const prev =
        idx > 0 && s.beats[idx - 1].chapter_id === curr.chapter_id
          ? s.beats[idx - 1]
          : null;
      const merged = { ...curr, ...patch };
      const auto = resolveAutoContinuityMode(prev, merged);
      const nextBeats = [...s.beats];
      nextBeats[idx] = {
        ...merged,
        continuity_mode: auto.mode,
        autoSwitched: auto.autoSwitched,
        autoSwitchReason: auto.reason,
      };
      return { beats: nextBeats };
    }),

  setBeatContinuityMode: (beatId, mode) =>
    set((s) => ({
      beats: s.beats.map((b) =>
        b.beat_id === beatId
          ? {
              ...b,
              continuity_mode: mode,
              autoSwitched: false,
              autoSwitchReason: null,
            }
          : b
      ),
    })),

  toggleHardCut: (beatId) =>
    set((s) => ({
      beats: s.beats.map((b) =>
        b.beat_id === beatId
          ? {
              ...b,
              continuity_mode:
                b.continuity_mode === "HARD_CUT"
                  ? "CONTINUE_SCENE"
                  : "HARD_CUT",
              autoSwitched: false,
              autoSwitchReason: null,
            }
          : b
      ),
    })),

  toggleFlashback: (beatId) =>
    set((s) => ({
      beats: s.beats.map((b) =>
        b.beat_id === beatId ? { ...b, is_flashback: !b.is_flashback } : b
      ),
    })),

  addBeatAfterSplit: (beatId, title) =>
    set((s) => {
      const activeChap = s.activeChapterId;
      const newBeat: BeatItem = {
        beat_id: beatId,
        chapter_id: activeChap,
        title,
        intent: "新增分镜",
        content: "",
        content_status: "OUTLINE_ONLY",
        review_status: "NONE",
        settlement_status: "UNSETTLED",
        dirty_flags: 0x00,
        conflict_state: "NONE",
        continuity_mode: "CONTINUE_SCENE",
        autoSwitched: false,
        autoSwitchReason: null,
        is_flashback: false,
        location: "",
        pov: "林渊",
        is_pinned: false,
        requiredEntityIds: [],
        ignoredOnceEntityIds: [],
        latest_tx_id: null,
      };
      return {
        beats: [...s.beats, newBeat],
        activeBeatId: beatId,
        chapters: s.chapters.map((c) =>
          c.id === activeChap
            ? {
                ...c,
                summary: {
                  ...c.summary,
                  active_beat_count: c.summary.active_beat_count + 1,
                },
              }
            : c
        ),
      };
    }),

  toggleRequiredEntity: (beatId, entityId) =>
    set((s) => ({
      beats: s.beats.map((b) => {
        if (b.beat_id !== beatId) return b;
        const exists = b.requiredEntityIds.includes(entityId);
        return {
          ...b,
          requiredEntityIds: exists
            ? b.requiredEntityIds.filter((id) => id !== entityId)
            : [...b.requiredEntityIds, entityId],
        };
      }),
    })),

  ignoreOnce: (beatId, entityId) =>
    set((s) => ({
      beats: s.beats.map((b) =>
        b.beat_id === beatId && !b.ignoredOnceEntityIds.includes(entityId)
          ? {
              ...b,
              ignoredOnceEntityIds: [...b.ignoredOnceEntityIds, entityId],
            }
          : b
      ),
    })),

  ignorePermanently: (alias) =>
    set((s) => {
      const normalized = alias.trim();
      if (!normalized || s.permanentIgnoredAliases.includes(normalized)) {
        return s;
      }
      return {
        permanentIgnoredAliases: [...s.permanentIgnoredAliases, normalized],
        ipcStatus: `已永久忽略词条「${normalized}」`,
      };
    }),

  updateEntityAliasMode: (entityId, aliasIndex, matchMode) =>
    set((s) => ({
      entities: s.entities.map((ent) => {
        if (ent.id !== entityId) return ent;
        const nextAliases = ent.aliases.map((al, i) =>
          i === aliasIndex ? { ...al, match_mode: matchMode } : al
        );
        return { ...ent, aliases: nextAliases };
      }),
    })),

  toggleForeshadowResolved: (id) =>
    set((s) => ({
      foreshadowings: s.foreshadowings.map((f) =>
        f.id === id
          ? { ...f, status: f.status === "RESOLVED" ? "OPEN" : "RESOLVED" }
          : f
      ),
    })),

  suppressLintIssue: (id) =>
    set((s) => ({
      lintIssues: s.lintIssues.map((l) =>
        l.id === id ? { ...l, suppressed: true } : l
      ),
    })),

  restoreLintIssue: (id) =>
    set((s) => ({
      lintIssues: s.lintIssues.map((l) =>
        l.id === id ? { ...l, suppressed: false } : l
      ),
    })),

  updateCommitEventValue: (id, newValue) =>
    set((s) => ({
      commitEvents: s.commitEvents.map((ev) =>
        ev.id === id ? { ...ev, new_value: newValue } : ev
      ),
    })),

  toggleCommitEventSelected: (id) =>
    set((s) => ({
      commitEvents: s.commitEvents.map((ev) =>
        ev.id === id && ev.status !== "INVALIDATED_BY_UNDO" && ev.status !== "COMMITTED"
          ? { ...ev, selected: !ev.selected }
          : ev
      ),
    })),

  commitSelectedEvents: () => {
    let committed = 0;
    set((s) => {
      const nextEvents = s.commitEvents.map((ev) => {
        if (
          ev.selected &&
          (ev.status === "PROPOSED" || ev.status === "STAGING")
        ) {
          committed += 1;
          return {
            ...ev,
            status: "COMMITTED" as CommitEventStatus,
            selected: false,
          };
        }
        return ev;
      });
      return {
        commitEvents: nextEvents,
        ipcStatus:
          committed > 0
            ? `已原子提交 ${committed} 条状态事件`
            : "当前无选中的待提交状态变更",
      };
    });
    return committed;
  },

  invalidateByUndo: (beatId, txId) => {
    let count = 0;
    set((s) => {
      const { nextEvents, invalidatedCount } = invalidateCommitEventsByUndo(
        s.commitEvents,
        beatId,
        txId
      );
      count = invalidatedCount;
      return {
        commitEvents: nextEvents,
        ipcStatus:
          invalidatedCount > 0
            ? `Undo 联动：已将 ${invalidatedCount} 条未提交暂存置为 INVALIDATED_BY_UNDO`
            : s.ipcStatus,
      };
    });
    return count;
  },

  triggerManualContinueCascade: (chapterId) =>
    set((s) => ({
      chapters: s.chapters.map((c) =>
        c.id === chapterId
          ? {
              ...c,
              summary: {
                ...c.summary,
                truncated_pending_count: 0,
                dirty_beat_count: Math.max(0, c.summary.dirty_beat_count - 1),
              },
            }
          : c
      ),
      ipcStatus: "已手动续算下游被截断 Beat（TRUNCATED_PENDING 清零）",
    })),

  runDailyBatchSettlement: () =>
    set(() => ({
      dailyBatchQueueCount: 0,
      rightTab: "commit",
      ipcStatus: "已触发「今日收工一键补账」，请核对暂存区",
    })),

  resetStreamBuffer: () => set({ streamBufferText: "" }),
  appendStreamChunk: (chunk) =>
    set((s) => ({ streamBufferText: s.streamBufferText + chunk })),
  setStreaming: (isStreaming) => set({ isStreaming }),

  openColdStartWizard: () =>
    set((s) => ({ coldStart: { ...s.coldStart, open: true, step: 1 } })),
  closeColdStartWizard: () =>
    set((s) => ({ coldStart: { ...s.coldStart, open: false } })),
  setColdStartStep: (step) =>
    set((s) => ({ coldStart: { ...s.coldStart, step } })),
  setColdStartRawText: (rawText) =>
    set((s) => ({ coldStart: { ...s.coldStart, rawText } })),
  executeColdStartStep1: (importedChapters, importedWords) =>
    set((s) => {
      const now = Date.now();
      const legacyChapterId = `chap-legacy-${now}`;
      const chapters =
        importedChapters ??
        Math.max(1, s.coldStart.rawText.split(/第\d+章/).length - 1);
      const words = importedWords ?? s.coldStart.rawText.replace(/\s+/g, "").length;
      const legacyChap: ChapterItem = {
        id: legacyChapterId,
        volume_id: "vol-1",
        chapter_num: s.chapters.length + 1,
        title: `导入存量（${chapters}章 · LEGACY_UNEXTRACTED）`,
        legacy_status: "LEGACY_UNEXTRACTED",
        summary: {
          chapter_id: legacyChapterId,
          active_beat_count: chapters,
          total_word_count: words,
          dirty_beat_count: 0,
          blocked_by_pin_count: 0,
          truncated_pending_count: 0,
          committed_beat_count: 0,
          conflict_copy_count: 0,
        },
      };
      return {
        chapters: [...s.chapters, legacyChap],
        coldStart: {
          ...s.coldStart,
          step: 2,
          importedChapters: chapters,
          importedWords: words,
          legacyStatus: "LEGACY_UNEXTRACTED",
        },
        ipcStatus: `Step 1 导入 ${chapters} 章（0 Token · LEGACY_UNEXTRACTED）`,
      };
    }),
  toggleColdStartWhitelist: (entityId) =>
    set((s) => {
      const exists = s.coldStart.selectedWhitelistIds.includes(entityId);
      return {
        coldStart: {
          ...s.coldStart,
          selectedWhitelistIds: exists
            ? s.coldStart.selectedWhitelistIds.filter((id) => id !== entityId)
            : [...s.coldStart.selectedWhitelistIds, entityId],
        },
      };
    }),
  setColdStartAnchorMode: (anchorMode) =>
    set((s) => ({ coldStart: { ...s.coldStart, anchorMode } })),
  updateColdStartAnchor: (patch) =>
    set((s) => ({ coldStart: { ...s.coldStart, ...patch } })),
  completeColdStartWizard: () =>
    set((s) => ({
      coldStart: {
        ...s.coldStart,
        open: false,
        completed: true,
        legacyStatus: "ANCHORED",
      },
      ipcStatus: "冷启动 3 步向导完成，基准快照已就绪",
    })),
}));
