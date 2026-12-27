import { invokeIpc, isTauriRuntime } from "./client";
import {
  DEFAULT_SCENE_CONTINUITY,
  type BeatAssemblyInput,
  type BeatDraftRecord,
  type BeatRecord,
  type BeatRevisionRecord,
  type BeatWriteOutcome,
  type ChapterRecord,
  type CoverTone,
  type CreateBeatInput,
  type CreateChapterInput,
  type CreateProjectInput,
  type DailyWordStatRecord,
  type EntityRecord,
  type ExportProjectOptions,
  type ForeshadowingRecord,
  type FtsSearchHit,
  type LinkedResearchNoteRecord,
  type LintIssueRecord,
  type MergeBeatResult,
  type ModelEndpointConfig,
  type OrganizedResearchDraft,
  type PolishDriftViolation,
  type ProbeResult,
  type ProjectRecord,
  type ProjectSettings,
  type ProjectStatus,
  type PublicRefHit,
  type ResearchCredibility,
  type ResearchLinkRecord,
  type ResearchLinkTargetKind,
  type ResearchNoteRecord,
  type ResearchScope,
  type ResearchSearchHit,
  type ResearchSourceKind,
  type ReviewHunkRecord,
  type RustProjectStatus,
  type SavedFileResult,
  type SceneContinuity,
  type SplitBeatResult,
  type StreamBatch,
  type UpdateBeatMetaInput,
  type UpdateChapterInput,
  type UpdateProjectInput,
  type UpsertEntityInput,
  type UpsertForeshadowingInput,
  type UpsertResearchNoteInput,
  type UsageSummary,
  type WebExtractResult,
  type WorkspaceBeatRecord,
  type WorkspaceChapterRecord,
  type WorkspaceProjectRecord,
} from "./types";

function makeHlcTs(nowMs = Date.now()): string {
  return `${nowMs.toString(16).padStart(16, "0")}-0000-local`;
}

function parseProjectSettings(raw: string): ProjectSettings {
  try {
    return JSON.parse(raw) as ProjectSettings;
  } catch {
    return {};
  }
}

function toUiProjectStatus(status: string): ProjectStatus {
  const upper = status.toUpperCase();
  if (upper === "COMPLETED") return "completed";
  if (upper === "ARCHIVED") return "archived";
  return "ongoing";
}

function toRustProjectStatus(status: ProjectStatus): RustProjectStatus {
  if (status === "completed") return "COMPLETED";
  if (status === "archived") return "ARCHIVED";
  return "ACTIVE";
}

function toUiProject(raw: WorkspaceProjectRecord): ProjectRecord {
  const settings = parseProjectSettings(raw.settings_json);
  const tone = settings.cover_tone;
  const cover_tone: CoverTone =
    tone === "chalk" || tone === "stone" || tone === "ink" ? tone : "paper";
  return {
    id: raw.id,
    title: raw.title,
    genre: raw.genre,
    summary: raw.description,
    pov: settings.pov ?? "第三人称有限",
    status: toUiProjectStatus(raw.status),
    target_chapter_words: settings.target_chapter_words ?? 3000,
    cover_tone,
    chapter_count: raw.chapter_count,
    word_count: raw.total_word_count,
    settings_json: raw.settings_json,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
    deleted_at: raw.deleted_at,
  };
}

function toUiChapters(rows: WorkspaceChapterRecord[]): ChapterRecord[] {
  const volumeMap = new Map<string, string>();
  for (const r of rows) {
    if (r.node_type === "VOLUME") {
      volumeMap.set(r.id, r.title);
    }
  }
  return rows
    .filter((r) => r.node_type === "CHAPTER")
    .map((r) => ({
      id: r.id,
      project_id: r.project_id,
      parent_id: r.parent_id,
      node_type: "CHAPTER" as const,
      volume_name: (r.parent_id ? volumeMap.get(r.parent_id) : undefined) ?? "第一卷",
      title: r.title,
      sort_key: r.sort_key,
      target_word_count: r.target_word_count ?? 3000,
      word_count: r.word_count,
      created_at: r.created_at,
      updated_at: r.updated_at,
      deleted_at: r.deleted_at,
    }))
    .sort((a, b) => a.sort_key.localeCompare(b.sort_key));
}

function toUiBeat(raw: WorkspaceBeatRecord): BeatRecord {
  const validModes: SceneContinuity[] = [
    "CONTINUE_SCENE",
    "SOFT_TIME_SKIP",
    "HARD_CUT",
    "POV_SWITCH",
  ];
  const continuity_mode = validModes.includes(raw.continuity_mode as SceneContinuity)
    ? (raw.continuity_mode as SceneContinuity)
    : DEFAULT_SCENE_CONTINUITY;

  return {
    id: raw.id,
    project_id: raw.project_id,
    chapter_id: raw.chapter_id,
    title: raw.title,
    intent: raw.outline,
    content: raw.content,
    content_hash: raw.content_hash,
    word_count: raw.word_count,
    sort_key: raw.sort_key,
    continuity_mode,
    is_flashback: raw.is_flashback,
    pov_entity_id: raw.pov_entity_id,
    location_entity_id: raw.location_entity_id,
    updated_at: raw.updated_at,
    deleted_at: raw.deleted_at,
  };
}

// --- Projects ---
export async function listProjects(
  includeDeleted = false
): Promise<ProjectRecord[]> {
  const rows = await invokeIpc<WorkspaceProjectRecord[]>("list_projects", {
    includeDeleted,
  });
  return rows.map(toUiProject);
}

export async function createProject(
  input: CreateProjectInput
): Promise<ProjectRecord> {
  const nowMs = Date.now();
  const settingsJson = JSON.stringify({
    pov: input.pov ?? "第三人称有限",
    target_chapter_words: Math.max(500, input.target_chapter_words ?? 3000),
    cover_tone: input.cover_tone ?? "paper",
  } satisfies ProjectSettings);

  const created = await invokeIpc<WorkspaceProjectRecord>("create_project", {
    title: input.title,
    genre: input.genre ?? "长篇小说",
    description: input.summary ?? "",
    settingsJson,
    initFirstChapter: input.init_first_chapter !== false,
    nowMs,
  });
  return toUiProject(created);
}

export async function updateProject(
  input: UpdateProjectInput
): Promise<ProjectRecord> {
  const nowMs = Date.now();
  const settingsPatch: ProjectSettings = {};
  if (input.pov !== undefined) settingsPatch.pov = input.pov;
  if (input.target_chapter_words !== undefined) {
    settingsPatch.target_chapter_words = Math.max(
      500,
      input.target_chapter_words
    );
  }
  if (input.cover_tone !== undefined) settingsPatch.cover_tone = input.cover_tone;
  const hasSettings = Object.keys(settingsPatch).length > 0;

  const updated = await invokeIpc<WorkspaceProjectRecord>("update_project", {
    projectId: input.id,
    title: input.title ?? null,
    genre: input.genre ?? null,
    description: input.summary ?? null,
    status: input.status ? toRustProjectStatus(input.status) : null,
    settingsJson: hasSettings ? JSON.stringify(settingsPatch) : null,
    nowMs,
  });
  return toUiProject(updated);
}

export function softDeleteProject(projectId: string): Promise<void> {
  return invokeIpc<void>("soft_delete_project", {
    projectId,
    nowMs: Date.now(),
  });
}

export function restoreProject(projectId: string): Promise<void> {
  return invokeIpc<void>("restore_project", {
    projectId,
    nowMs: Date.now(),
  });
}

// --- Chapters & Volumes ---
export async function listChapterNodes(
  projectId: string,
  includeDeleted = false
): Promise<WorkspaceChapterRecord[]> {
  return invokeIpc<WorkspaceChapterRecord[]>("list_chapters", {
    projectId,
    includeDeleted,
  });
}

export async function listChapters(
  projectId: string,
  includeDeleted = false
): Promise<ChapterRecord[]> {
  const rows = await listChapterNodes(projectId, includeDeleted);
  return toUiChapters(rows);
}

export async function createChapter(
  input: CreateChapterInput
): Promise<ChapterRecord> {
  const nowMs = Date.now();
  const nodeType = input.node_type ?? "CHAPTER";
  let parentId = input.parent_id ?? null;
  let volumeName = input.volume_name ?? "第一卷";

  if (nodeType === "CHAPTER" && !parentId) {
    const existing = await listChapterNodes(input.project_id, false);
    const matchingVol = existing.find(
      (n) => n.node_type === "VOLUME" && n.title === volumeName
    );
    if (matchingVol) {
      parentId = matchingVol.id;
    } else if (volumeName.trim()) {
      const vol = await invokeIpc<WorkspaceChapterRecord>("create_chapter", {
        projectId: input.project_id,
        parentId: null,
        nodeType: "VOLUME",
        title: volumeName.trim(),
        sortKey: null,
        targetWordCount: null,
        nowMs,
      });
      parentId = vol.id;
      volumeName = vol.title;
    }
  }

  const created = await invokeIpc<WorkspaceChapterRecord>("create_chapter", {
    projectId: input.project_id,
    parentId,
    nodeType,
    title: input.title,
    sortKey: input.sort_key ?? null,
    targetWordCount:
      nodeType === "CHAPTER" ? input.target_word_count ?? 3000 : null,
    nowMs,
  });

  return {
    id: created.id,
    project_id: created.project_id,
    parent_id: created.parent_id,
    node_type: nodeType,
    volume_name: volumeName,
    title: created.title,
    sort_key: created.sort_key,
    target_word_count: created.target_word_count ?? 3000,
    word_count: created.word_count,
    created_at: created.created_at,
    updated_at: created.updated_at,
    deleted_at: created.deleted_at,
  };
}

export async function updateChapter(
  input: UpdateChapterInput
): Promise<WorkspaceChapterRecord> {
  return invokeIpc<WorkspaceChapterRecord>("update_chapter", {
    chapterId: input.id,
    title: input.title ?? null,
    targetWordCount: input.target_word_count ?? null,
    nowMs: Date.now(),
  });
}

export function reorderChapter(
  chapterId: string,
  newParentId: string | null,
  newSortKey: string
): Promise<void> {
  return invokeIpc<void>("reorder_chapter", {
    chapterId,
    newParentId,
    newSortKey,
    nowMs: Date.now(),
  });
}

export function softDeleteChapter(chapterId: string): Promise<void> {
  return invokeIpc<void>("soft_delete_chapter", {
    chapterId,
    nowMs: Date.now(),
  });
}

export function restoreChapter(chapterId: string): Promise<void> {
  return invokeIpc<void>("restore_chapter", {
    chapterId,
    nowMs: Date.now(),
  });
}

// --- Beats (Scenes) ---
export async function listBeatsByChapter(
  chapterId: string
): Promise<BeatRecord[]> {
  const rows = await invokeIpc<WorkspaceBeatRecord[]>("list_beats_by_chapter", {
    chapterId,
  });
  return rows.map(toUiBeat);
}

export async function listAllProjectBeats(
  projectId: string
): Promise<BeatRecord[]> {
  const rows = await invokeIpc<WorkspaceBeatRecord[]>("list_all_project_beats", {
    projectId,
  });
  return rows.map(toUiBeat);
}

export function cancelActiveStream(): Promise<boolean> {
  return invokeIpc<boolean>("cancel_active_stream", {});
}

export function saveTextFile(
  defaultName: string,
  content: string
): Promise<SavedFileResult> {
  return invokeIpc<SavedFileResult>("save_text_file", {
    defaultName,
    content,
  });
}

export async function createBeat(input: CreateBeatInput): Promise<BeatRecord> {
  const created = await invokeIpc<WorkspaceBeatRecord>("create_beat", {
    chapterId: input.chapter_id,
    title: input.title ?? "新场景",
    outline: input.intent ?? "",
    sortKey: input.sort_key ?? null,
    continuityMode: input.continuity_mode ?? null,
    isFlashback: Boolean(input.is_flashback),
    nowMs: Date.now(),
  });
  return toUiBeat(created);
}

export async function updateBeatMeta(
  input: UpdateBeatMetaInput
): Promise<BeatRecord> {
  const updated = await invokeIpc<WorkspaceBeatRecord>("update_beat_meta", {
    beatId: input.beat_id,
    title: input.title ?? null,
    outline: input.intent ?? null,
    povEntityId: input.pov_entity_id ?? null,
    locationEntityId: input.location_entity_id ?? null,
    continuityMode: input.continuity_mode ?? null,
    isFlashback: input.is_flashback ?? null,
    nowMs: Date.now(),
  });
  return toUiBeat(updated);
}

export function saveBeatDraft(
  beatId: string,
  rawContent: string,
  baseBeatHash: string
): Promise<string> {
  return invokeIpc<string>("save_beat_draft", {
    beatId,
    rawContent,
    baseBeatHash,
    nowMs: Date.now(),
  });
}

export function getBeatDraft(beatId: string): Promise<BeatDraftRecord | null> {
  return invokeIpc<BeatDraftRecord | null>("get_beat_draft", { beatId });
}

export function commitBeatContent(
  beatId: string,
  rawContent: string,
  expectedBaseHash?: string
): Promise<string> {
  const nowMs = Date.now();
  return invokeIpc<string>("commit_beat_content", {
    beatId,
    rawContent,
    expectedBaseHash: expectedBaseHash ?? null,
    hlcTs: makeHlcTs(nowMs),
    nowMs,
  });
}

export function splitBeat(
  beatId: string,
  splitCp: number
): Promise<SplitBeatResult> {
  const nowMs = Date.now();
  return invokeIpc<SplitBeatResult>("split_beat", {
    beatId,
    splitCp,
    hlcTs: makeHlcTs(nowMs),
    nowMs,
  });
}

export function mergeBeat(
  leftBeatId: string,
  rightBeatId: string,
  separator = "\n"
): Promise<MergeBeatResult> {
  const nowMs = Date.now();
  return invokeIpc<MergeBeatResult>("merge_beat", {
    leftBeatId,
    rightBeatId,
    separator,
    hlcTs: makeHlcTs(nowMs),
    nowMs,
  });
}

export function softDeleteBeat(beatId: string): Promise<void> {
  const nowMs = Date.now();
  return invokeIpc<void>("soft_delete_beat", {
    beatId,
    hlcTs: makeHlcTs(nowMs),
    nowMs,
  });
}

// --- Import / Export ---
export function importLegacyNovel(
  projectId: string,
  rawText: string
): Promise<[number, number]> {
  const nowMs = Date.now();
  return invokeIpc<[number, number]>("import_legacy_novel", {
    projectId,
    rawText,
    hlcTs: makeHlcTs(nowMs),
    nowMs,
  });
}

export function exportChapterMarkdown(chapterId: string): Promise<string> {
  return invokeIpc<string>("export_chapter_markdown", {
    chapterId,
    exportedAtIso8601: new Date().toISOString(),
  });
}

export function exportProjectText(
  options: ExportProjectOptions
): Promise<string> {
  return invokeIpc<string>("export_project_text", {
    projectId: options.projectId,
    scopeChapterId: options.scopeChapterId ?? null,
    scopeVolumeId: options.scopeVolumeId ?? null,
    format: options.format ?? "markdown",
    includeTitles: options.includeTitles !== false,
    indentParagraphs: Boolean(options.indentParagraphs),
    sceneBreak: options.sceneBreak ?? "\n\n* * *\n\n",
  });
}

// --- Secure Key Vault & Probe ---
export function saveApiKey(slotId: string, apiKey: string): Promise<void> {
  return invokeIpc<void>("save_api_key", { slotId, apiKey });
}

export function hasApiKey(slotId: string): Promise<boolean> {
  return invokeIpc<boolean>("has_api_key", { slotId });
}

export function deleteApiKey(slotId: string): Promise<void> {
  return invokeIpc<void>("delete_api_key", { slotId });
}

export function runCapabilityProbe(
  cfg: ModelEndpointConfig,
  slotId: string
): Promise<ProbeResult> {
  return invokeIpc<ProbeResult>("run_capability_probe", { cfg, slotId });
}

// --- Search & Daily Stats ---
export function searchBeatsFts(
  projectId: string,
  query: string,
  limit = 20
): Promise<FtsSearchHit[]> {
  return invokeIpc<FtsSearchHit[]>("search_beats_fts", {
    projectId,
    query,
    limit,
  });
}

export function getDailyWordStats(
  projectId: string,
  days = 30
): Promise<DailyWordStatRecord[]> {
  return invokeIpc<DailyWordStatRecord[]>("get_daily_word_stats", {
    projectId,
    days,
  });
}

export function recordDailyWordDelta(
  projectId: string,
  statDate: string,
  netDelta: number,
  grossAdded = Math.max(0, netDelta),
  writingSeconds = 0
): Promise<DailyWordStatRecord> {
  return invokeIpc<DailyWordStatRecord>("record_daily_word_delta", {
    projectId,
    statDate,
    netDelta,
    grossAdded,
    writingSeconds,
    nowMs: Date.now(),
  });
}

// --- Phase 2: Outline Reorder, Story Bible Entities & Foreshadowing ---
export function reorderBeat(
  beatId: string,
  newChapterId: string | null,
  newSortKey: string
): Promise<void> {
  return invokeIpc<void>("reorder_beat", {
    beatId,
    newChapterId,
    newSortKey,
    nowMs: Date.now(),
  });
}

export function listEntities(projectId: string): Promise<EntityRecord[]> {
  return invokeIpc<EntityRecord[]>("list_entities", { projectId });
}

export function upsertEntity(input: UpsertEntityInput): Promise<EntityRecord> {
  return invokeIpc<EntityRecord>("upsert_entity", {
    input: {
      id: input.id ?? null,
      project_id: input.project_id,
      entity_type: input.entity_type,
      name: input.name,
      aliases_json: input.aliases_json ?? "[]",
      summary: input.summary,
      base_attrs_json: input.base_attrs_json ?? "{}",
      tags_json: input.tags_json ?? "[]",
    },
    nowMs: Date.now(),
  });
}

export function deleteEntity(entityId: string): Promise<void> {
  return invokeIpc<void>("delete_entity", {
    entityId,
    nowMs: Date.now(),
  });
}

export function listForeshadowings(
  projectId: string
): Promise<ForeshadowingRecord[]> {
  return invokeIpc<ForeshadowingRecord[]>("list_foreshadowings", { projectId });
}

export function upsertForeshadowing(
  input: UpsertForeshadowingInput
): Promise<ForeshadowingRecord> {
  return invokeIpc<ForeshadowingRecord>("upsert_foreshadowing", {
    input: {
      id: input.id ?? null,
      project_id: input.project_id,
      title: input.title,
      description: input.description,
      planted_chapter_id: input.planted_chapter_id ?? null,
      planted_beat_id: input.planted_beat_id ?? null,
      target_chapter_id: input.target_chapter_id ?? null,
      resolved_chapter_id: input.resolved_chapter_id ?? null,
      resolved_beat_id: input.resolved_beat_id ?? null,
      entity_ids_json: input.entity_ids_json ?? "[]",
      status: input.status ?? "OPEN",
      suppress_reason: input.suppress_reason ?? null,
      priority: input.priority ?? 2,
    },
    nowMs: Date.now(),
  });
}

export function deleteForeshadowing(foreshadowingId: string): Promise<void> {
  return invokeIpc<void>("delete_foreshadowing", {
    foreshadowingId,
    nowMs: Date.now(),
  });
}

// --- Phase 3: Beat Revisions ---
export function listBeatRevisions(
  beatId: string,
  limit = 40
): Promise<BeatRevisionRecord[]> {
  return invokeIpc<BeatRevisionRecord[]>("list_beat_revisions", {
    beatId,
    limit,
  });
}

export function createBeatRevision(
  beatId: string,
  sourceKind: "BEFORE_AI" | "MANUAL" | "AUTO_SNAPSHOT" | string,
  content: string,
  label?: string | null
): Promise<BeatRevisionRecord> {
  return invokeIpc<BeatRevisionRecord>("create_beat_revision", {
    beatId,
    sourceKind,
    label: label ?? null,
    content,
    nowMs: Date.now(),
  });
}

export async function restoreBeatRevision(
  revisionId: string
): Promise<BeatRecord> {
  const row = await invokeIpc<WorkspaceBeatRecord>("restore_beat_revision", {
    revisionId,
    nowMs: Date.now(),
  });
  return toUiBeat(row);
}

// --- Phase 3: Post-Polish Guard & Streaming Writer ---
export function checkPostPolishGuard(
  original: string,
  polished: string,
  canonicalEntities: string[],
  realmKeywords: string[]
): Promise<PolishDriftViolation[]> {
  return invokeIpc<PolishDriftViolation[]>("check_post_polish_guard", {
    original,
    polished,
    canonicalEntities,
    realmKeywords,
  });
}

export interface RunBeatWriterStreamParams {
  writerCfg?: ModelEndpointConfig;
  writerSlotId?: string;
  utilityCfg?: ModelEndpointConfig;
  utilitySlotId?: string;
  input?: BeatAssemblyInput;
  /** Used for graceful preview-mode simulation when running outside Tauri desktop. */
  previewSourceText: string;
  previewAction: "polish" | "expand" | "condense" | "rewrite_tone" | "continue";
  previewInstruction?: string;
  signal?: AbortSignal;
  onChunk: (batch: StreamBatch) => void;
}

export async function runBeatWriterStream(
  params: RunBeatWriterStreamParams
): Promise<BeatWriteOutcome> {
  if (
    isTauriRuntime() &&
    params.writerCfg &&
    params.writerSlotId &&
    params.utilityCfg &&
    params.utilitySlotId &&
    params.input
  ) {
    const { Channel, invoke } = await import("@tauri-apps/api/core");
    const onChunkChannel = new Channel<StreamBatch>();
    onChunkChannel.onmessage = (batch) => {
      if (!params.signal?.aborted) {
        params.onChunk(batch);
      }
    };
    const onAbort = () => {
      void cancelActiveStream().catch(() => {});
    };
    if (params.signal?.aborted) {
      onAbort();
      throw new DOMException("已中止生成", "AbortError");
    }
    params.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await invoke<BeatWriteOutcome>("run_beat_writer_with_async_hook", {
        writerCfg: params.writerCfg,
        writerSlotId: params.writerSlotId,
        utilityCfg: params.utilityCfg,
        utilitySlotId: params.utilitySlotId,
        input: params.input,
        onChunk: onChunkChannel,
      });
    } finally {
      params.signal?.removeEventListener("abort", onAbort);
    }
  }

  // Browser preview or unconfigured key fallback: deterministic AbortSignal-aware stream.
  const src = params.previewSourceText.trim();
  let candidate = "";
  if (params.previewAction === "polish") {
    candidate = src
      ? `${src.replace(/。$/, "")}，风声掠过石阶时带来一阵冷冽气息，空气仿佛骤然凝滞。`
      : "风雪压低了檐角，林渊按住腰间玄铁剑，目光穿透薄雾望向寒渊深处。";
  } else if (params.previewAction === "expand") {
    candidate = src
      ? `${src}\n\n寒意顺着石壁缓缓渗入指尖，远处祭坛隐约传来极低的共鸣，似有旧日残魂在静默注视。`
      : "寒渊北麓积雪未融，石阶上落着一层细碎霜花。林渊缓步上前，指节因用力而微微发白。";
  } else if (params.previewAction === "condense") {
    const clauses = src.split(/[，。；]/).filter((s) => s.trim().length > 0);
    candidate =
      clauses.length >= 2
        ? `${clauses.slice(0, Math.max(1, Math.ceil(clauses.length * 0.6))).join("，")}。`
        : src || "风雪渐急，他握紧玄铁剑，步入寒渊。";
  } else if (params.previewAction === "rewrite_tone") {
    candidate = src
      ? `${src.replace(/。$/, "")}。字句之间沉稳克制，更显山雨欲来的压迫感。`
      : "夜色沉如墨玉。他未再多言，只提剑跨入寒渊风雪之中。";
  } else {
    candidate =
      "石阶尽头，寒雾悄然向两侧散开。剑身轻颤了一瞬，仿佛辨认出了久违的气息。林渊眸色微沉，放慢呼吸，将神识一点点探向祭坛深处。";
  }

  if (params.previewInstruction?.trim()) {
    candidate = `${candidate}`;
  }

  const chars = Array.from(candidate);
  const chunkSize = 4;
  let seq = 0;
  let assembled = "";
  for (let i = 0; i < chars.length; i += chunkSize) {
    if (params.signal?.aborted) {
      throw new DOMException("已中止生成", "AbortError");
    }
    const piece = chars.slice(i, i + chunkSize).join("");
    assembled += piece;
    const isFinal = i + chunkSize >= chars.length;
    params.onChunk({ seq, text: piece, is_final: isFinal });
    seq += 1;
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 35);
      params.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true }
      );
    });
  }

  return {
    prose: assembled,
    writer_usage: {
      input_tokens: Math.max(60, src.length),
      output_tokens: Math.max(24, assembled.length),
      cached_tokens: null,
    },
    hook_candidate: null,
    meta_status: "READY",
  };
}

// --- Phase 3: Review Hunks, Lint Issues & Usage Summary ---
export function listReviewHunks(beatId: string): Promise<ReviewHunkRecord[]> {
  return invokeIpc<ReviewHunkRecord[]>("list_review_hunks", { beatId });
}

export function acceptReviewHunk(
  hunkId: string,
  humanVerified: boolean
): Promise<void> {
  return invokeIpc<void>("accept_review_hunk", {
    hunkId,
    humanVerified,
    nowMs: Date.now(),
  });
}

export function rejectReviewHunk(hunkId: string): Promise<void> {
  return invokeIpc<void>("reject_review_hunk", {
    hunkId,
    nowMs: Date.now(),
  });
}

export function listLintIssues(chapterId: string): Promise<LintIssueRecord[]> {
  return invokeIpc<LintIssueRecord[]>("list_lint_issues", { chapterId });
}

export function suppressLintIssue(
  issueId: string,
  reason = "作者已核对并忽略"
): Promise<void> {
  const nowMs = Date.now();
  return invokeIpc<void>("suppress_lint_issue", {
    issueId,
    reason,
    hlcTs: makeHlcTs(nowMs),
    nowMs,
  });
}

export function getUsageSummary(
  projectId: string,
  days = 30
): Promise<UsageSummary> {
  return invokeIpc<UsageSummary>("get_usage_summary", {
    projectId,
    days,
  });
}

// =============================================================================
// Phase 4 / v2.2: Research Vault (18 IPC Wrappers)
// =============================================================================

export interface ListResearchNotesParams {
  projectId?: string | null;
  includeGlobal?: boolean;
  scopeFilter?: ResearchScope | null;
  category?: string | null;
  tag?: string | null;
  credibility?: ResearchCredibility | null;
  starredOnly?: boolean;
  limit?: number;
}

export async function listResearchNotes(
  params: ListResearchNotesParams = {}
): Promise<ResearchNoteRecord[]> {
  const includeGlobal =
    params.includeGlobal !== undefined
      ? params.includeGlobal
      : params.scopeFilter === "BOOK"
        ? false
        : true;
  const rows = await invokeIpc<ResearchNoteRecord[]>("list_research_notes", {
    projectId: params.projectId ?? null,
    includeGlobal,
    category: params.category ?? null,
    tag: params.tag ?? null,
    limit: params.limit ?? 200,
  });
  return rows.filter((n) => {
    if (params.scopeFilter === "GLOBAL" && n.scope !== "GLOBAL") return false;
    if (params.scopeFilter === "BOOK" && n.scope !== "BOOK") return false;
    if (params.credibility && n.credibility !== params.credibility) return false;
    if (params.starredOnly && !n.is_starred) return false;
    return true;
  });
}

export function getResearchNote(
  noteId: string
): Promise<ResearchNoteRecord | null> {
  return invokeIpc<ResearchNoteRecord | null>("get_research_note", { noteId });
}

export function upsertResearchNote(
  input: UpsertResearchNoteInput
): Promise<ResearchNoteRecord> {
  return invokeIpc<ResearchNoteRecord>("upsert_research_note", {
    input: {
      id: input.id ?? null,
      project_id: input.scope === "GLOBAL" ? null : (input.project_id ?? null),
      scope: input.scope,
      title: input.title,
      category: input.category ?? "OTHER",
      tags_json: input.tags_json ?? "[]",
      summary: input.summary ?? "",
      key_points_json: input.key_points_json ?? "[]",
      excerpts_json: input.excerpts_json ?? "[]",
      body_md: input.body_md ?? "",
      source_kind: input.source_kind ?? "MANUAL",
      source_url:
        input.source_kind === "AI_DRAFT" ? null : (input.source_url ?? null),
      source_title: input.source_title ?? null,
      credibility: input.credibility ?? "NOTE",
      fetched_at: input.fetched_at ?? null,
      is_starred: Boolean(input.is_starred),
    },
    nowMs: Date.now(),
  });
}

export function softDeleteResearchNote(noteId: string): Promise<void> {
  return invokeIpc<void>("soft_delete_research_note", {
    noteId,
    nowMs: Date.now(),
  });
}

export function restoreResearchNote(
  noteId: string
): Promise<ResearchNoteRecord> {
  return invokeIpc<ResearchNoteRecord>("restore_research_note", {
    noteId,
    nowMs: Date.now(),
  });
}

export function hardDeleteResearchNote(noteId: string): Promise<void> {
  return invokeIpc<void>("hard_delete_research_note", { noteId });
}

export function listTrashedResearchNotes(
  projectId?: string | null
): Promise<ResearchNoteRecord[]> {
  return invokeIpc<ResearchNoteRecord[]>("list_trashed_research_notes", {
    projectId: projectId ?? null,
  });
}

export function searchResearchNotes(
  projectId: string | null | undefined,
  query: string,
  category?: string | null,
  limit = 30
): Promise<ResearchSearchHit[]> {
  return invokeIpc<ResearchSearchHit[]>("search_research_notes", {
    projectId: projectId ?? null,
    query,
    category: category ?? null,
    limit,
  });
}

export interface LinkResearchNoteParams {
  noteId: string;
  projectId: string;
  targetKind: ResearchLinkTargetKind;
  targetId: string;
  isPinned?: boolean;
  note?: string;
}

export function linkResearchNote(
  params: LinkResearchNoteParams
): Promise<ResearchLinkRecord> {
  return invokeIpc<ResearchLinkRecord>("link_research_note", {
    input: {
      note_id: params.noteId,
      project_id: params.projectId,
      target_kind: params.targetKind,
      target_id: params.targetId,
      is_pinned: Boolean(params.isPinned),
      note: params.note ?? "",
    },
    nowMs: Date.now(),
  });
}

export function unlinkResearchNote(
  noteId: string,
  targetKind: ResearchLinkTargetKind,
  targetId: string
): Promise<void> {
  return invokeIpc<void>("unlink_research_note", {
    noteId,
    targetKind,
    targetId,
  });
}

export function listLinksForNote(
  noteId: string
): Promise<ResearchLinkRecord[]> {
  return invokeIpc<ResearchLinkRecord[]>("list_links_for_note", { noteId });
}

export async function listNotesForTarget(
  projectId: string,
  targetKind: ResearchLinkTargetKind,
  targetId: string
): Promise<ResearchNoteRecord[]> {
  const rows = await invokeIpc<LinkedResearchNoteRecord[]>(
    "list_notes_for_target",
    {
      projectId,
      targetKind,
      targetId,
    }
  );
  return rows.map((r) => r.note);
}

export async function listPinnedResearchForBeat(
  projectId: string,
  chapterId: string | null,
  beatId: string
): Promise<ResearchNoteRecord[]> {
  const rows = await invokeIpc<LinkedResearchNoteRecord[]>(
    "list_pinned_research_for_beat",
    {
      projectId,
      chapterId: chapterId ?? "",
      beatId,
    }
  );
  return rows.map((r) => r.note);
}

export function promoteResearchToEntity(
  noteId: string,
  projectId: string,
  entityType = "OTHER"
): Promise<EntityRecord> {
  return invokeIpc<EntityRecord>("promote_research_to_entity", {
    noteId,
    projectId,
    entityType,
    nowMs: Date.now(),
  });
}

export function fetchWebpageExtract(url: string): Promise<WebExtractResult> {
  return invokeIpc<WebExtractResult>("fetch_webpage_extract", { url });
}

export function searchPublicReference(
  query: string,
  lang = "zh"
): Promise<PublicRefHit[]> {
  return invokeIpc<PublicRefHit[]>("search_public_reference", {
    query,
    lang,
  });
}

export interface OrganizeResearchParams {
  cfg?: ModelEndpointConfig;
  slotId?: string;
  mode: Exclude<ResearchSourceKind, "MANUAL">;
  rawText: string;
  sourceUrl?: string | null;
  sourceTitle?: string | null;
  hintTopic?: string | null;
}

export function organizeResearchWithAi(
  params: OrganizeResearchParams
): Promise<OrganizedResearchDraft> {
  return invokeIpc<OrganizedResearchDraft>("organize_research_with_ai", {
    cfg: params.cfg ?? null,
    slotId: params.slotId ?? "default",
    input: {
      mode: params.mode,
      raw_text: params.rawText,
      source_url: params.mode === "AI_DRAFT" ? null : (params.sourceUrl ?? null),
      source_title: params.sourceTitle ?? null,
      hint_topic: params.hintTopic ?? null,
    },
  });
}

export function cancelResearchTask(): Promise<boolean> {
  return invokeIpc<boolean>("cancel_research_task", {});
}

