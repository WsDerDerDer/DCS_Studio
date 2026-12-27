import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePlatform } from "../../design-system/hooks/usePlatform";
import { countNovelWords } from "../../editor/imeQueue";
import { isTauriRuntime } from "../../services/ipc/client";
import {
  acceptReviewHunk,
  checkPostPolishGuard,
  createBeatRevision,
  createChapter,
  getDailyWordStats,
  getUsageSummary,
  hasApiKey,
  listBeatRevisions,
  listBeatsByChapter,
  listChapters,
  listEntities,
  listLintIssues,
  listPinnedResearchForBeat,
  listReviewHunks,
  mergeBeat,
  recordDailyWordDelta,
  rejectReviewHunk,
  reorderChapter,
  restoreBeatRevision,
  restoreChapter,
  runBeatWriterStream,
  softDeleteChapter,
  splitBeat,
  suppressLintIssue,
  updateBeatMeta,
  updateChapter,
} from "../../services/ipc/workspace";
import {
  DEFAULT_SCENE_CONTINUITY,
  type BeatAssemblyInput,
  type BeatRecord,
  type BeatRevisionRecord,
  type ChapterRecord,
  type EntityRecord,
  type LintIssueRecord,
  type ModelEndpointConfig,
  type PolishDriftViolation,
  type ProviderProtocolFamily,
  type ResearchNoteRecord,
  type ReviewHunkRecord,
  type SceneContinuity,
  type UsageSummary,
} from "../../services/ipc/types";
import { useToastStore } from "../../stores/useToastStore";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import {
  InlineStreamDiffCard,
  SelectionBubble,
  type AiQuickAction,
} from "../ai-assistant";
import {
  ProseEditor,
  type EditorSelectionInfo,
  type ProseEditorHandle,
} from "../editor/ProseEditor";
import { useSilentAutosave } from "../editor/useSilentAutosave";
import {
  RightInspectorDrawer,
  type AiQuickCommand,
} from "../inspector";
import { RevisionHistoryModal } from "../revisions";
import { ChapterTreeSidebar } from "./ChapterTreeSidebar";
import { StatusBar } from "./StatusBar";

const ENDPOINT_CONFIG_KEY = "dcs-ai-endpoint-config";

const PRESET_PROTOCOLS: Record<string, ProviderProtocolFamily> = {
  deepseek: "OPEN_AI_COMPAT",
  openai: "OPEN_AI_COMPAT",
  claude: "ANTHROPIC_MESSAGES",
  gemini: "GOOGLE_GEMINI",
  openrouter: "OPEN_AI_COMPAT",
  ollama: "OPEN_AI_COMPAT",
};

interface SavedEndpointConfig {
  presetId: string;
  baseUrl: string;
  modelId: string;
  slotMode: "single" | "triple";
}

function isLoopbackBaseUrl(baseUrl: string): boolean {
  const lower = baseUrl.trim().toLowerCase();
  return (
    lower.startsWith("http://localhost") ||
    lower.startsWith("http://127.0.0.1") ||
    lower.startsWith("http://[::1]")
  );
}

function readSavedEndpointConfig(): {
  cfg: ModelEndpointConfig;
  writerSlotId: string;
  utilitySlotId: string;
  isKeylessLocal: boolean;
} {
  let presetId = "deepseek";
  let baseUrl = "https://api.deepseek.com";
  let modelId = "deepseek-chat";
  let slotMode: "single" | "triple" = "single";

  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(ENDPOINT_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<SavedEndpointConfig>;
        if (typeof parsed.presetId === "string" && parsed.presetId in PRESET_PROTOCOLS) {
          presetId = parsed.presetId;
        }
        if (typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()) {
          baseUrl = parsed.baseUrl.trim();
        }
        if (typeof parsed.modelId === "string" && parsed.modelId.trim()) {
          modelId = parsed.modelId.trim();
        }
        if (parsed.slotMode === "triple") {
          slotMode = "triple";
        }
      }
    } catch {
      // Fall back to default non-sensitive endpoint config.
    }
  }

  const isKeylessLocal = presetId === "ollama" || isLoopbackBaseUrl(baseUrl);

  return {
    cfg: {
      protocol: PRESET_PROTOCOLS[presetId] ?? "OPEN_AI_COMPAT",
      base_url: baseUrl,
      model_id: modelId,
      input_usd_per_1m: 0.27,
      output_usd_per_1m: 1.1,
      max_output_tokens: 2048,
    },
    writerSlotId: slotMode === "single" ? "default" : "writing",
    utilitySlotId: slotMode === "single" ? "default" : "utility",
    isKeylessLocal,
  };
}

const REALM_KEYWORDS = [
  "练气",
  "筑基",
  "金丹",
  "元婴",
  "化神",
  "合体",
  "大乘",
  "渡劫",
];

function todayDateKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function computeStreakDays(stats: readonly { stat_date: string; net_words_delta: number; gross_words_added: number }[]): number {
  const activeDates = new Set(
    stats
      .filter((s) => s.gross_words_added > 0 || s.net_words_delta > 0)
      .map((s) => s.stat_date)
  );
  if (activeDates.size === 0) return 0;
  let streak = 0;
  const cursor = new Date();
  for (let i = 0; i < 365; i += 1) {
    const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}-${String(cursor.getDate()).padStart(2, "0")}`;
    if (activeDates.has(key)) {
      streak += 1;
    } else if (i > 0) {
      break;
    }
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

const MAX_RESEARCH_CARDS = 3;
const MAX_RESEARCH_CARD_CHARS = 350;
const MAX_RESEARCH_TOTAL_CHARS = 1000;

function parseResearchKeyPoints(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is string => typeof item === "string" && item.trim().length > 0
    );
  } catch {
    return [];
  }
}

export function buildResearchContextSnippet(
  notes: readonly ResearchNoteRecord[]
): string | undefined {
  if (!notes || notes.length === 0) return undefined;
  const blocks: string[] = [];
  let totalLen = 0;

  for (const note of notes.slice(0, MAX_RESEARCH_CARDS)) {
    const lines: string[] = [`【${note.title.trim()}】`];
    if (note.summary.trim()) {
      lines.push(note.summary.trim());
    }
    const points = parseResearchKeyPoints(note.key_points_json);
    for (const pt of points.slice(0, 4)) {
      lines.push(`- ${pt.trim()}`);
    }
    let cardText = lines.join("\n").trim();
    if (cardText.length > MAX_RESEARCH_CARD_CHARS) {
      cardText = `${cardText.slice(0, MAX_RESEARCH_CARD_CHARS - 1)}…`;
    }
    const sepLen = blocks.length > 0 ? 2 : 0;
    const remaining = MAX_RESEARCH_TOTAL_CHARS - totalLen - sepLen;
    if (remaining <= 0) break;
    if (cardText.length > remaining) {
      cardText = remaining > 1 ? `${cardText.slice(0, remaining - 1)}…` : "";
    }
    if (!cardText) break;
    blocks.push(cardText);
    totalLen += sepLen + cardText.length;
  }

  return blocks.length > 0 ? blocks.join("\n\n") : undefined;
}

export function WritePage({ bookId }: { bookId: string }) {
  const { format } = usePlatform();
  const sidebarCollapsed = useWorkspaceStore((s) => s.sidebarCollapsed);
  const zenMode = useWorkspaceStore((s) => s.zenMode);
  const inspectorOpen = useWorkspaceStore((s) => s.inspectorOpen);
  const inspectorTab = useWorkspaceStore((s) => s.inspectorTab);
  const setInspectorOpen = useWorkspaceStore((s) => s.setInspectorOpen);
  const setInspectorTab = useWorkspaceStore((s) => s.setInspectorTab);
  const toggleInspector = useWorkspaceStore((s) => s.toggleInspector);
  const saveStatus = useWorkspaceStore((s) => s.saveStatus);
  const dailyWordGoal = useWorkspaceStore((s) => s.dailyWordGoal);
  const activeChapterId = useWorkspaceStore((s) => s.activeChapterId);
  const anchorBeatId = useWorkspaceStore((s) => s.anchorBeatId);
  const setActiveChapter = useWorkspaceStore((s) => s.setActiveChapter);
  const setAnchorBeat = useWorkspaceStore((s) => s.setAnchorBeat);
  const pushToast = useToastStore((s) => s.pushToast);

  const proseEditorRef = useRef<ProseEditorHandle | null>(null);

  const [chapters, setChapters] = useState<ChapterRecord[]>([]);
  const [beats, setBeats] = useState<BeatRecord[]>([]);
  const [todayNetWords, setTodayNetWords] = useState(0);
  const [streakDays, setStreakDays] = useState(0);
  const [loading, setLoading] = useState(true);
  const [chapterBusy, setChapterBusy] = useState(false);
  const [contentRevision, setContentRevision] = useState(0);

  // Selection bubble state
  const [selection, setSelection] = useState<EditorSelectionInfo | null>(null);

  // Inline AI stream card state
  const [aiCardOpen, setAiCardOpen] = useState(false);
  const [aiAction, setAiAction] = useState<AiQuickAction | null>(null);
  const [aiOriginalText, setAiOriginalText] = useState("");
  const [aiTargetBeatId, setAiTargetBeatId] = useState<string | null>(null);
  const [aiSelectionRange, setAiSelectionRange] = useState<{
    start: number;
    end: number;
  } | null>(null);
  const [aiStatus, setAiStatus] = useState<
    "idle" | "streaming" | "review" | "error"
  >("idle");
  const [aiGeneratedText, setAiGeneratedText] = useState("");
  const [aiErrorMessage, setAiErrorMessage] = useState<string | null>(null);
  const [aiGuardViolations, setAiGuardViolations] = useState<
    PolishDriftViolation[]
  >([]);
  const streamAbortRef = useRef<AbortController | null>(null);
  const pendingSnapshotRevIdRef = useRef<string | null>(null);
  const lastSavedWordCountRef = useRef<Map<string, number>>(new Map());

  // Revision history modal state
  const [revModalOpen, setRevModalOpen] = useState(false);
  const [revisions, setRevisions] = useState<BeatRevisionRecord[]>([]);
  const [revLoading, setRevLoading] = useState(false);

  // Right inspector drawer state
  const [reviewHunks, setReviewHunks] = useState<ReviewHunkRecord[]>([]);
  const [hunksLoading, setHunksLoading] = useState(false);
  const [lintIssues, setLintIssues] = useState<LintIssueRecord[]>([]);
  const [issuesLoading, setIssuesLoading] = useState(false);
  const [usageSummary, setUsageSummary] = useState<UsageSummary | null>(null);
  const [pinnedResearchNotes, setPinnedResearchNotes] = useState<
    ResearchNoteRecord[]
  >([]);
  const [entityRecords, setEntityRecords] = useState<EntityRecord[]>([]);
  const [entityNames, setEntityNames] = useState<string[]>([]);
  const [aiConfigured, setAiConfigured] = useState<boolean>(() => !isTauriRuntime());

  const refreshAiConfigured = useCallback(async () => {
    if (!isTauriRuntime()) {
      setAiConfigured(true);
      return;
    }
    try {
      const { writerSlotId, isKeylessLocal } = readSavedEndpointConfig();
      if (isKeylessLocal) {
        setAiConfigured(true);
        return;
      }
      const configured = await hasApiKey(writerSlotId);
      setAiConfigured(configured);
    } catch {
      setAiConfigured(false);
    }
  }, []);

  useEffect(() => {
    void refreshAiConfigured();
    const onFocus = () => {
      void refreshAiConfigured();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshAiConfigured]);

  const activeBeat = useMemo(() => {
    if (anchorBeatId) {
      const found = beats.find((b) => b.id === anchorBeatId);
      if (found) return found;
    }
    return beats[0] ?? null;
  }, [beats, anchorBeatId]);

  const sceneTitleById = useMemo(() => {
    const map: Record<string, string> = {};
    beats.forEach((b, idx) => {
      map[b.id] = b.title || `场景 ${idx + 1}`;
    });
    return map;
  }, [beats]);

  const refreshDaily = useCallback(async () => {
    try {
      const stats = await getDailyWordStats(bookId, 60);
      const key = todayDateKey();
      const today = stats.find((s) => s.stat_date === key);
      setTodayNetWords(today?.net_words_delta ?? 0);
      setStreakDays(computeStreakDays(stats));
    } catch {
      // Non-blocking stat refresh.
    }
  }, [bookId]);

  const refreshInspectorData = useCallback(
    async (chapterId: string | null, beatId: string | null) => {
      try {
        setUsageSummary(await getUsageSummary(bookId, 30));
      } catch (err) {
        pushToast(
          `加载用量统计失败：${err instanceof Error ? err.message : String(err)}`,
          { tone: "error" }
        );
      }
      if (beatId) {
        setHunksLoading(true);
        try {
          setReviewHunks(await listReviewHunks(beatId));
        } catch (err) {
          setReviewHunks([]);
          pushToast(
            `加载修改建议失败：${err instanceof Error ? err.message : String(err)}`,
            { tone: "error" }
          );
        } finally {
          setHunksLoading(false);
        }
      } else {
        setReviewHunks([]);
      }
      if (chapterId) {
        setIssuesLoading(true);
        try {
          setLintIssues(await listLintIssues(chapterId));
        } catch (err) {
          setLintIssues([]);
          pushToast(
            `加载一致性提醒失败：${err instanceof Error ? err.message : String(err)}`,
            { tone: "error" }
          );
        } finally {
          setIssuesLoading(false);
        }
      } else {
        setLintIssues([]);
      }
    },
    [bookId, pushToast]
  );

  const refreshPinnedResearch = useCallback(
    async (chapterId: string | null, beatId: string | null) => {
      if (!bookId || !beatId) {
        setPinnedResearchNotes([]);
        return;
      }
      try {
        const pinned = await listPinnedResearchForBeat(bookId, chapterId, beatId);
        setPinnedResearchNotes(pinned);
      } catch {
        setPinnedResearchNotes([]);
      }
    },
    [bookId]
  );

  useEffect(() => {
    void refreshPinnedResearch(activeChapterId, activeBeat?.id ?? null);
  }, [activeChapterId, activeBeat?.id, refreshPinnedResearch]);

  const { scheduleChange, flushAll, retryFlush } = useSilentAutosave({
    onBeatSaved(beatId, newHash, wordCount) {
      const prevWordCount = lastSavedWordCountRef.current.get(beatId);
      lastSavedWordCountRef.current.set(beatId, wordCount);
      const delta =
        prevWordCount === undefined ? 0 : wordCount - prevWordCount;
      if (delta !== 0) {
        void recordDailyWordDelta(
          bookId,
          todayDateKey(),
          delta,
          Math.max(0, delta),
          0
        )
          .then(() => refreshDaily())
          .catch(() => {});
      }
      setBeats((prev) => {
        const next = prev.map((b) =>
          b.id === beatId
            ? { ...b, content_hash: newHash, word_count: wordCount }
            : b
        );
        const total = next.reduce((sum, b) => sum + b.word_count, 0);
        const chapterId = next[0]?.chapter_id ?? activeChapterId;
        if (chapterId) {
          setChapters((prevCh) =>
            prevCh.map((ch) =>
              ch.id === chapterId ? { ...ch, word_count: total } : ch
            )
          );
        }
        return next;
      });
      void refreshDaily();
    },
    onSaveError(msg) {
      pushToast(`保存失败：${msg}`, { tone: "error" });
    },
  });

  const loadChapters = useCallback(
    async (preferredId?: string | null) => {
      const list = await listChapters(bookId);
      setChapters(list);
      const nextId =
        preferredId && list.some((c) => c.id === preferredId)
          ? preferredId
          : list[0]?.id ?? null;
      setActiveChapter(nextId);
      return nextId;
    },
    [bookId, setActiveChapter]
  );

  const loadBeats = useCallback(async (chapterId: string | null) => {
    if (!chapterId) {
      setBeats([]);
      return [];
    }
    const list = await listBeatsByChapter(chapterId);
    for (const b of list) {
      lastSavedWordCountRef.current.set(b.id, b.word_count);
    }
    setBeats(list);
    return list;
  }, []);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    void (async () => {
      try {
        const nextId = await loadChapters(activeChapterId);
        if (!mounted) return;
        const loadedBeats = await loadBeats(nextId);
        await refreshDaily();
        const entities = await listEntities(bookId).catch(() => []);
        if (!mounted) return;
        setEntityRecords(entities);
        setEntityNames(entities.map((e) => e.name).filter(Boolean));
        await refreshInspectorData(nextId, loadedBeats[0]?.id ?? null);
      } catch (err) {
        if (mounted) {
          pushToast(
            `加载章节失败：${err instanceof Error ? err.message : String(err)}`
          );
        }
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId]);

  useEffect(() => {
    if (inspectorOpen) {
      void refreshInspectorData(activeChapterId, activeBeat?.id ?? null);
    }
  }, [inspectorOpen, activeChapterId, activeBeat?.id, refreshInspectorData]);

  // --- Inline AI Streaming ---
  const stopStreaming = useCallback(() => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setAiStatus((prev) => (prev === "streaming" ? "review" : prev));
  }, []);

  const startAiGeneration = useCallback(
    (
      instruction: string,
      action: AiQuickAction | null,
      overrideOriginal?: string,
      overrideBeatId?: string | null
    ) => {
      streamAbortRef.current?.abort();
      const ctrl = new AbortController();
      streamAbortRef.current = ctrl;

      const orig = overrideOriginal ?? aiOriginalText;
      const targetId = overrideBeatId ?? aiTargetBeatId ?? activeBeat?.id ?? null;
      setAiTargetBeatId(targetId);
      setAiAction(action);
      setAiGeneratedText("");
      setAiErrorMessage(null);
      setAiGuardViolations([]);
      setAiStatus("streaming");

      let streamConfig: {
        writerCfg?: ModelEndpointConfig;
        writerSlotId?: string;
        utilityCfg?: ModelEndpointConfig;
        utilitySlotId?: string;
        input?: BeatAssemblyInput;
      } = {};

      if (isTauriRuntime() && aiConfigured) {
        const { cfg, writerSlotId, utilitySlotId } = readSavedEndpointConfig();
        const targetIdx = beats.findIndex((b) => b.id === targetId);
        const targetBeat = targetIdx >= 0 ? beats[targetIdx] : activeBeat;
        const prevBeat = targetIdx > 0 ? beats[targetIdx - 1] : null;
        const nextBeat =
          targetIdx >= 0 && targetIdx + 1 < beats.length
            ? beats[targetIdx + 1]
            : null;
        const prevTail = (prevBeat?.content ?? "").slice(-500);
        const entitySnapshotsText = entityRecords
          .slice(0, 12)
          .map((e) => `${e.name}：${e.summary}`.trim())
          .join("\n");
        const baseIntent = targetBeat?.intent?.trim() ?? "";
        const combinedIntent = [baseIntent, instruction.trim()]
          .filter(Boolean)
          .join("；");

        streamConfig = {
          writerCfg: cfg,
          writerSlotId,
          utilityCfg: cfg,
          utilitySlotId,
          input: {
            style_anchor: "中文长篇小说，叙事克制自然，保持原有人物口吻与场景节奏。",
            entity_snapshots_text: entitySnapshotsText,
            continuity_mode: targetBeat?.continuity_mode ?? DEFAULT_SCENE_CONTINUITY,
            beat_intent: combinedIntent || (action ? `执行${action}` : "续写当前场景"),
            next_beat_intent: nextBeat?.intent?.trim() || null,
            prev_beat_tail_500: prevTail,
            prev_transition_hook: null,
            same_branch_fallback_tail: null,
            target_words: 600,
            research_context_text: buildResearchContextSnippet(pinnedResearchNotes),
          },
        };
      }

      let accumulated = "";
      void runBeatWriterStream({
        ...streamConfig,
        previewSourceText: orig,
        previewAction: action ?? "continue",
        previewInstruction: instruction,
        signal: ctrl.signal,
        onChunk(batch) {
          if (batch.text) {
            accumulated += batch.text;
            setAiGeneratedText(accumulated);
          }
        },
      })
        .then(async (outcome) => {
          if (ctrl.signal.aborted) return;
          const finalText = outcome.prose || accumulated;
          setAiGeneratedText(finalText);
          if (orig.trim()) {
            try {
              const violations = await checkPostPolishGuard(
                orig,
                finalText,
                entityNames,
                REALM_KEYWORDS
              );
              setAiGuardViolations(violations);
            } catch {
              setAiGuardViolations([]);
            }
          }
          setAiStatus("review");
        })
        .catch((err) => {
          if (err instanceof DOMException && err.name === "AbortError") {
            setAiStatus(accumulated ? "review" : "idle");
            return;
          }
          setAiErrorMessage(
            err instanceof Error ? err.message : "生成过程中出现问题，请稍后重试"
          );
          setAiStatus("error");
        })
        .finally(() => {
          if (streamAbortRef.current === ctrl) {
            streamAbortRef.current = null;
          }
        });
    },
    [
      aiOriginalText,
      aiTargetBeatId,
      aiConfigured,
      activeBeat,
      beats,
      entityRecords,
      entityNames,
      pinnedResearchNotes,
    ]
  );

  const openInlineAiCard = useCallback(
    (
      action: AiQuickAction | null,
      originalText: string,
      beatId: string | null,
      autoStart: boolean,
      instruction = "",
      selectionRange: { start: number; end: number } | null = null
    ) => {
      setSelection(null);
      setAiAction(action);
      setAiOriginalText(originalText);
      setAiSelectionRange(selectionRange);
      setAiTargetBeatId(beatId ?? activeBeat?.id ?? null);
      setAiGeneratedText("");
      setAiErrorMessage(null);
      setAiGuardViolations([]);
      setAiStatus("idle");
      setAiCardOpen(true);
      if (autoStart) {
        startAiGeneration(instruction, action, originalText, beatId);
      }
    },
    [activeBeat?.id, startAiGeneration]
  );

  // Global shortcuts inside WritePage: Ctrl/⌘+J (inline AI), Ctrl/⌘+\ (inspector), Esc (stop stream)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && aiStatus === "streaming") {
        e.preventDefault();
        stopStreaming();
        return;
      }
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === "j") {
        e.preventDefault();
        if (selection?.text) {
          const range =
            selection.localStart !== undefined && selection.localEnd !== undefined
              ? { start: selection.localStart, end: selection.localEnd }
              : null;
          openInlineAiCard(
            "polish",
            selection.text,
            selection.beatId,
            false,
            "",
            range
          );
        } else {
          openInlineAiCard(null, "", activeBeat?.id ?? null, false);
        }
      } else if (e.key === "\\") {
        e.preventDefault();
        toggleInspector();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [aiStatus, stopStreaming, selection, openInlineAiCard, activeBeat?.id, toggleInspector]);

  const handleBeforeApplySnapshot = async (origText: string) => {
    const targetId = aiTargetBeatId ?? activeBeat?.id;
    if (!targetId) return;
    const targetBeat = beats.find((b) => b.id === targetId);
    const snapshotContent = targetBeat?.content ?? origText;
    const rev = await createBeatRevision(
      targetId,
      "BEFORE_AI",
      snapshotContent,
      "AI 写入前自动备份"
    );
    pendingSnapshotRevIdRef.current = rev.id;
  };

  const handleApplyAiText = async (newText: string) => {
    const targetId = aiTargetBeatId ?? activeBeat?.id;
    if (!targetId) {
      setAiCardOpen(false);
      return;
    }
    const targetBeat = beats.find((b) => b.id === targetId);
    if (!targetBeat) {
      setAiCardOpen(false);
      return;
    }
    let nextContent: string;
    if (
      aiSelectionRange &&
      aiSelectionRange.start >= 0 &&
      aiSelectionRange.end >= aiSelectionRange.start &&
      aiSelectionRange.end <= targetBeat.content.length &&
      (!aiOriginalText ||
        targetBeat.content
          .slice(aiSelectionRange.start, aiSelectionRange.end)
          .includes(aiOriginalText))
    ) {
      nextContent =
        targetBeat.content.slice(0, aiSelectionRange.start) +
        newText +
        targetBeat.content.slice(aiSelectionRange.end);
    } else if (aiOriginalText && targetBeat.content.includes(aiOriginalText)) {
      nextContent = targetBeat.content.replace(aiOriginalText, newText);
    } else {
      nextContent = targetBeat.content
        ? `${targetBeat.content}\n\n${newText}`
        : newText;
    }

    const words = countNovelWords(nextContent);
    setBeats((prev) =>
      prev.map((b) =>
        b.id === targetId ? { ...b, content: nextContent, word_count: words } : b
      )
    );
    setContentRevision((r) => r + 1);
    scheduleChange(targetId, nextContent, targetBeat.content_hash);
    await flushAll();
    setAiCardOpen(false);
    setAiSelectionRange(null);
    setAiStatus("idle");

    const savedRevId = pendingSnapshotRevIdRef.current;
    pendingSnapshotRevIdRef.current = null;
    if (savedRevId) {
      pushToast("已写入 AI 修改（已自动备份原文）", {
        actionLabel: "撤销此次修改",
        onAction: () => {
          void restoreBeatRevision(savedRevId).then(async () => {
            await loadBeats(activeChapterId);
            setContentRevision((r) => r + 1);
            pushToast("已恢复 AI 修改前的版本");
          });
        },
      });
    } else {
      pushToast("已写入正文");
    }
  };

  // --- Revision History ---
  const openRevisionHistory = async () => {
    if (!activeBeat) {
      pushToast("请先选择一个场景");
      return;
    }
    setRevModalOpen(true);
    setRevLoading(true);
    try {
      setRevisions(await listBeatRevisions(activeBeat.id, 40));
    } catch (err) {
      setRevisions([]);
      pushToast(
        `加载历史版本失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    } finally {
      setRevLoading(false);
    }
  };

  const handleCreateManualSnapshot = async (note: string) => {
    if (!activeBeat) return;
    await createBeatRevision(
      activeBeat.id,
      "MANUAL",
      activeBeat.content,
      note.trim() || "手动保存快照"
    );
    setRevisions(await listBeatRevisions(activeBeat.id, 40));
    pushToast("已保存当前版本快照");
  };

  const handleRestoreRevision = async (revisionId: string) => {
    await flushAll();
    await restoreBeatRevision(revisionId);
    await loadBeats(activeChapterId);
    setContentRevision((r) => r + 1);
    if (activeBeat) {
      setRevisions(await listBeatRevisions(activeBeat.id, 40));
    }
    pushToast("已恢复至选定版本（已自动备份恢复前内容）");
  };

  // --- Chapter / Beat Actions ---
  const handleSelectChapter = async (chapterId: string) => {
    if (chapterId === activeChapterId || chapterBusy) return;
    setChapterBusy(true);
    try {
      await flushAll();
      setActiveChapter(chapterId);
      setAnchorBeat(null);
      setSelection(null);
      await loadBeats(chapterId);
    } catch (err) {
      pushToast(
        `切换章节失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    } finally {
      setChapterBusy(false);
    }
  };

  const handleCreateChapter = async (volumeName: string) => {
    if (chapterBusy) return;
    setChapterBusy(true);
    try {
      await flushAll();
      const ch = await createChapter({
        project_id: bookId,
        volume_name: volumeName,
        title: `第 ${chapters.length + 1} 章`,
        target_word_count: 3000,
      });
      await loadChapters(ch.id);
      await loadBeats(ch.id);
      pushToast(`已新建「${ch.title}」`);
    } catch (err) {
      pushToast(
        `新建章节失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    } finally {
      setChapterBusy(false);
    }
  };

  const handleRenameChapter = async (chapterId: string, title: string) => {
    try {
      await updateChapter({ id: chapterId, title });
      setChapters((prev) =>
        prev.map((c) => (c.id === chapterId ? { ...c, title } : c))
      );
    } catch (err) {
      pushToast(
        `重命名章节失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    }
  };

  const handleMoveChapter = async (
    chapterId: string,
    direction: "up" | "down"
  ) => {
    if (chapterBusy) return;
    const idx = chapters.findIndex((c) => c.id === chapterId);
    const swapIdx = direction === "up" ? idx - 1 : idx + 1;
    if (idx < 0 || swapIdx < 0 || swapIdx >= chapters.length) return;
    const current = chapters[idx]!;
    const neighbor = chapters[swapIdx]!;
    setChapterBusy(true);
    try {
      await reorderChapter(current.id, neighbor.parent_id, neighbor.sort_key);
      await reorderChapter(neighbor.id, current.parent_id, current.sort_key);
      await loadChapters(activeChapterId);
    } catch (err) {
      pushToast(
        `移动章节失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    } finally {
      setChapterBusy(false);
    }
  };

  const handleDeleteChapter = async (chapterId: string) => {
    if (chapterBusy) return;
    const target = chapters.find((c) => c.id === chapterId);
    setChapterBusy(true);
    try {
      await flushAll();
      await softDeleteChapter(chapterId);
      const nextId = await loadChapters(
        activeChapterId === chapterId ? null : activeChapterId
      );
      await loadBeats(nextId);
      pushToast(`已将「${target?.title ?? "章节"}」移入回收站`, {
        actionLabel: "撤销",
        onAction: () => {
          void restoreChapter(chapterId)
            .then(async () => {
              await loadChapters(chapterId);
              await loadBeats(chapterId);
            })
            .catch((err) => {
              pushToast(
                `撤销删除失败：${err instanceof Error ? err.message : String(err)}`,
                { tone: "error" }
              );
            });
        },
      });
    } catch (err) {
      pushToast(
        `删除章节失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    } finally {
      setChapterBusy(false);
    }
  };

  const handleBeatTextChange = (
    beatId: string,
    content: string,
    baseHash: string
  ) => {
    const words = countNovelWords(content);
    setBeats((prev) =>
      prev.map((b) => (b.id === beatId ? { ...b, content, word_count: words } : b))
    );
    scheduleChange(beatId, content, baseHash);
  };

  const handleUpdateBeatMeta = async (
    beatId: string,
    patch: {
      title?: string;
      intent?: string;
      continuity_mode?: SceneContinuity;
      is_flashback?: boolean;
    }
  ) => {
    try {
      const updated = await updateBeatMeta({ beat_id: beatId, ...patch });
      setBeats((prev) => prev.map((b) => (b.id === beatId ? updated : b)));
    } catch (err) {
      pushToast(
        `更新场景设定失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    }
  };

  const handleSplitBeat = async (beatId: string, splitCp: number) => {
    try {
      await flushAll();
      await splitBeat(beatId, splitCp);
      await loadBeats(activeChapterId);
      pushToast("已拆分场景");
    } catch (err) {
      pushToast(
        `拆分场景失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    }
  };

  const handleMergeBeat = async (leftId: string, rightId: string) => {
    try {
      await flushAll();
      await mergeBeat(leftId, rightId, "\n");
      await loadBeats(activeChapterId);
      pushToast("已合并场景");
    } catch (err) {
      pushToast(
        `合并场景失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    }
  };

  // --- Inspector callbacks ---
  const handleRunQuickCommand = (cmd: AiQuickCommand) => {
    if (cmd === "continue") {
      openInlineAiCard(null, "", activeBeat?.id ?? null, true, "顺着当前情节继续写作");
    } else if (cmd === "polish") {
      openInlineAiCard(
        "polish",
        selection?.text || activeBeat?.content || "",
        selection?.beatId ?? activeBeat?.id ?? null,
        true
      );
    } else {
      openInlineAiCard(
        "condense",
        selection?.text || activeBeat?.content || "",
        selection?.beatId ?? activeBeat?.id ?? null,
        true
      );
    }
  };

  const handleAcceptHunk = async (hunkId: string, humanVerified: boolean) => {
    await acceptReviewHunk(hunkId, humanVerified);
    await refreshInspectorData(activeChapterId, activeBeat?.id ?? null);
    pushToast("已采纳该条修改建议");
  };

  const handleRejectHunk = async (hunkId: string) => {
    await rejectReviewHunk(hunkId);
    await refreshInspectorData(activeChapterId, activeBeat?.id ?? null);
    pushToast("已忽略该条建议");
  };

  const handleSuppressIssue = async (issueId: string) => {
    await suppressLintIssue(issueId, "作者已核对并忽略");
    await refreshInspectorData(activeChapterId, activeBeat?.id ?? null);
    pushToast("已忽略该条提醒");
  };

  const currentChapter = chapters.find((c) => c.id === activeChapterId) ?? null;
  const chapterWords = beats.reduce((sum, b) => sum + b.word_count, 0);
  const aiShortcut = format({ mod: true, key: "J" });
  const inspectorShortcut = format({ mod: true, key: "\\" });

  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        overflow: "hidden",
      }}
    >
      <div style={{ flex: 1, display: "flex", minHeight: 0, overflow: "hidden" }}>
        {!zenMode && !sidebarCollapsed ? (
          <ChapterTreeSidebar
            chapters={chapters}
            activeChapterId={activeChapterId}
            activeChapterBeats={beats}
            busy={chapterBusy}
            onSelectChapter={(id) => void handleSelectChapter(id)}
            onSelectBeatAnchor={(id) => setAnchorBeat(id)}
            onCreateChapter={(vol) => void handleCreateChapter(vol)}
            onRenameChapter={(id, title) => void handleRenameChapter(id, title)}
            onMoveChapter={(id, dir) => void handleMoveChapter(id, dir)}
            onDeleteChapter={(id) => void handleDeleteChapter(id)}
          />
        ) : null}

        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            minWidth: 0,
            minHeight: 0,
            position: "relative",
          }}
        >
          {!zenMode && currentChapter ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "flex-end",
                gap: 6,
                padding: "6px 14px",
                borderBottom: "1px solid var(--border-subtle)",
                background: "var(--bg-canvas)",
                flexShrink: 0,
              }}
            >
              <button
                type="button"
                className="dcs-btn dcs-btn--ghost dcs-btn--sm"
                onClick={() =>
                  openInlineAiCard(null, selection?.text ?? "", selection?.beatId ?? activeBeat?.id ?? null, false)
                }
                title={`唤起行内写作助手 (${aiShortcut})`}
              >
                AI 续写 ({aiShortcut})
              </button>
              <button
                type="button"
                className="dcs-btn dcs-btn--ghost dcs-btn--sm"
                onClick={() => void openRevisionHistory()}
                title="查看并恢复当前场景历史版本"
              >
                历史版本
              </button>
              <button
                type="button"
                className={`dcs-btn dcs-btn--sm ${
                  inspectorOpen ? "dcs-btn--secondary" : "dcs-btn--ghost"
                }`}
                onClick={toggleInspector}
                title={`展开或收起右侧协创面板 (${inspectorShortcut})`}
              >
                AI 协创
              </button>
            </div>
          ) : null}

          {loading ? (
            <div
              style={{
                flex: 1,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "var(--text-tertiary)",
              }}
            >
              正在打开书稿…
            </div>
          ) : currentChapter ? (
            <div
              style={{
                flex: 1,
                display: "flex",
                flexDirection: "column",
                minHeight: 0,
                overflow: "hidden",
              }}
            >
              <ProseEditor
                ref={proseEditorRef}
                chapterId={currentChapter.id}
                chapterTitle={currentChapter.title}
                beats={beats}
                anchorBeatId={anchorBeatId}
                contentRevision={contentRevision}
                onChapterTitleChange={(title) =>
                  void handleRenameChapter(currentChapter.id, title)
                }
                onBeatTextChange={handleBeatTextChange}
                onUpdateBeatMeta={(id, patch) =>
                  void handleUpdateBeatMeta(id, patch)
                }
                onSplitBeat={(id, cp) => void handleSplitBeat(id, cp)}
                onMergeWithNext={(l, r) => void handleMergeBeat(l, r)}
                onSelectionChange={setSelection}
              />

              {aiCardOpen ? (
                <div
                  style={{
                    position: "absolute",
                    left: "50%",
                    bottom: 24,
                    transform: "translateX(-50%)",
                    width: "min(680px, calc(100% - 40px))",
                    zIndex: 40,
                  }}
                >
                  <InlineStreamDiffCard
                    open={aiCardOpen}
                    initialAction={aiAction}
                    originalText={aiOriginalText}
                    contextSummaryItems={["当前场景大纲", "近期剧情", "相关设定"]}
                    status={aiStatus}
                    generatedText={aiGeneratedText}
                    errorMessage={aiErrorMessage}
                    guardViolations={aiGuardViolations}
                    onGenerate={(instruction, action) =>
                      startAiGeneration(instruction, action)
                    }
                    onStop={stopStreaming}
                    onBeforeApplySnapshot={handleBeforeApplySnapshot}
                    onApply={handleApplyAiText}
                    onDiscard={() => {
                      stopStreaming();
                      setAiCardOpen(false);
                      setAiStatus("idle");
                    }}
                  />
                </div>
              ) : null}
            </div>
          ) : (
            <div
              style={{
                flex: 1,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 12,
                color: "var(--text-tertiary)",
              }}
            >
              <div>当前作品还没有章节</div>
              <button
                type="button"
                className="dcs-btn dcs-btn--primary"
                onClick={() => void handleCreateChapter("第一卷")}
              >
                + 新建第一章
              </button>
            </div>
          )}
        </div>

        {!zenMode ? (
          <RightInspectorDrawer
            open={inspectorOpen}
            onClose={() => setInspectorOpen(false)}
            activeTab={inspectorTab}
            onTabChange={setInspectorTab}
            aiConfigured={aiConfigured}
            isStreaming={aiStatus === "streaming"}
            contextSummary={{
              items: ["当前场景大纲", "近期剧情", "相关设定"],
            }}
            reviewHunks={reviewHunks}
            isLoadingHunks={hunksLoading}
            usageSummary={usageSummary}
            onRunQuickCommand={handleRunQuickCommand}
            onSubmitInstruction={(inst) =>
              openInlineAiCard(
                null,
                selection?.text ?? "",
                selection?.beatId ?? activeBeat?.id ?? null,
                true,
                inst
              )
            }
            onStopStreaming={stopStreaming}
            onAcceptHunk={handleAcceptHunk}
            onRejectHunk={handleRejectHunk}
            lintIssues={lintIssues}
            isLoadingIssues={issuesLoading}
            sceneTitleById={sceneTitleById}
            onJumpToBeat={(beatId) => setAnchorBeat(beatId)}
            onSuppressIssue={handleSuppressIssue}
            bookId={bookId}
            activeChapterId={activeChapterId}
            activeBeatId={activeBeat?.id ?? null}
            pinnedVaultCount={pinnedResearchNotes.length}
            onInsertText={(text) =>
              proseEditorRef.current?.insertAtCursor(text) ?? false
            }
            onPinnedVaultChange={() =>
              refreshPinnedResearch(activeChapterId, activeBeat?.id ?? null)
            }
          />
        ) : null}
      </div>

      <StatusBar
        chapterWords={chapterWords}
        targetWords={currentChapter?.target_word_count ?? 3000}
        todayNetWords={todayNetWords}
        dailyGoal={dailyWordGoal}
        streakDays={streakDays}
        saveStatus={saveStatus}
        onRetrySave={() => void retryFlush()}
      />

      <SelectionBubble
        visible={Boolean(selection?.text) && !aiCardOpen}
        position={{
          top: selection?.top ?? 0,
          left: selection?.left ?? 0,
        }}
        selectedText={selection?.text ?? ""}
        onAction={(action, selectedText) => {
          const range =
            selection?.localStart !== undefined &&
            selection?.localEnd !== undefined
              ? { start: selection.localStart, end: selection.localEnd }
              : null;
          openInlineAiCard(
            action,
            selectedText,
            selection?.beatId ?? activeBeat?.id ?? null,
            true,
            "",
            range
          );
        }}
        onCheckConsistency={() => {
          setSelection(null);
          setInspectorTab("consistency");
          setInspectorOpen(true);
        }}
        onDismiss={() => setSelection(null)}
      />

      <RevisionHistoryModal
        open={revModalOpen}
        beatId={activeBeat?.id ?? null}
        beatLabel={activeBeat?.title || "当前场景"}
        currentContent={activeBeat?.content ?? ""}
        revisions={revisions}
        loading={revLoading}
        onClose={() => setRevModalOpen(false)}
        onCreateManualSnapshot={handleCreateManualSnapshot}
        onRestoreRevision={handleRestoreRevision}
      />
    </div>
  );
}
