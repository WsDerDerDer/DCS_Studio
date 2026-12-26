import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { BeatPreviewBar } from "./components/BeatPreviewBar";
import { ColdStartWizard } from "./components/ColdStartWizard";
import { LeftExplorer } from "./components/LeftExplorer";
import { RightInspector } from "./components/RightInspector";
import { TopBar } from "./components/TopBar";
import {
  BeatBoundaryGuardrail,
  BeatDocument,
  BeatHistoryManager,
  BeatNode,
  extractBeatTextsFromDoc,
  getSoftSplitAdvisory,
} from "./editor/beatSchema";
import {
  ImeCommandQueue,
  canonicalize,
  countNovelWords,
  sha256Hex,
} from "./editor/imeQueue";
import {
  FRICTION_MODE_POLICIES,
  useFrictionStore,
  type ReviewHunk,
} from "./store/frictionStore";
import type { Update } from "@tauri-apps/plugin-updater";
import {
  useWorkspaceStore,
  type BeatItem,
  type ChapterSummary,
} from "./store/workspaceStore";
import {
  INITIAL_UPDATER_STATE,
  checkForAppUpdate,
  downloadAndInstallAppUpdate,
  formatBytesToMb,
  relaunchAfterUpdate,
  type UpdaterState,
} from "./utils/updater";

const DEMO_PROJECT_ID = "proj-demo";

type ModelSlotId = "writing_pro" | "logic_fast" | "utility_lite";

interface ModelEndpointConfigPayload {
  protocol: "OPEN_AI_COMPAT" | "ANTHROPIC_MESSAGES" | "GOOGLE_GEMINI";
  base_url: string;
  model_id: string;
  input_usd_per_1m: number;
  output_usd_per_1m: number;
  max_output_tokens: number;
}

interface BeatAssemblyInputPayload {
  style_anchor: string;
  entity_snapshots_text: string;
  continuity_mode: BeatItem["continuity_mode"];
  beat_intent: string;
  next_beat_intent: string | null;
  prev_beat_tail_500: string;
  prev_transition_hook: string | null;
  same_branch_fallback_tail: string | null;
  target_words: number;
}

interface CompiledStateEventPayload {
  id: string;
  project_id: string;
  tx_id: string;
  chapter_id: string;
  beat_id: string;
  event_seq: number;
  idempotency_key: string;
  entity_id: string;
  event_type: string;
  field_path: string;
  op_kind: string;
  modality: string;
  new_value_json: string;
  commit_status: string;
  confidence: number;
  source_kind: string;
  reason: string;
}

const DEFAULT_WRITER_CFG: ModelEndpointConfigPayload = {
  protocol: "OPEN_AI_COMPAT",
  base_url: "https://api.openai.com/v1",
  model_id: "gpt-4o",
  input_usd_per_1m: 2.5,
  output_usd_per_1m: 10.0,
  max_output_tokens: 2500,
};

const DEFAULT_UTILITY_CFG: ModelEndpointConfigPayload = {
  protocol: "OPEN_AI_COMPAT",
  base_url: "https://api.openai.com/v1",
  model_id: "gpt-4o-mini",
  input_usd_per_1m: 0.15,
  output_usd_per_1m: 0.6,
  max_output_tokens: 1024,
};

const API_KEY_SLOTS: Array<{ id: ModelSlotId; label: string }> = [
  { id: "writing_pro", label: "WritingPro（正文/润色）" },
  { id: "logic_fast", label: "LogicFast（提取/审校）" },
  { id: "utility_lite", label: "UtilityLite（检索/摘要）" },
];

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function formatIpcError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function extractBeatTextsFromEditor(editor: {
  state: { doc: Parameters<typeof extractBeatTextsFromDoc>[0] };
}): Record<string, string> {
  return extractBeatTextsFromDoc(editor.state.doc);
}

function buildChapterDocJson(chapterBeats: BeatItem[]) {
  return {
    type: "doc",
    content: chapterBeats.map((b) => ({
      type: "beat",
      attrs: {
        beat_id: b.beat_id,
        title: b.title,
        content_status: b.content_status,
        continuity_mode: b.continuity_mode,
        is_flashback: b.is_flashback,
      },
      content: (b.content ? b.content.split("\n") : [""]).map((line) => ({
        type: "paragraph",
        content: line ? [{ type: "text", text: line }] : [],
      })),
    })),
  };
}

const DEMO_HUNKS: ReviewHunk[] = [
  {
    id: "hunk-001",
    beat_id: "beat-0192b100-0002",
    base_hash: "0".repeat(64),
    start_cp: 0,
    end_cp: 6,
    old_text_hash: "1".repeat(64),
    prefix_ctx: "",
    suffix_ctx: "，剑身微颤。",
    old_text: "三日之内必至",
    new_text: "数日之内必至",
    guard_flags: ["FACT_DRIFT_BLOCKED"],
    hunk_status: "STAGED",
    drift_reason: "数字变更「三日 → 数日」",
  },
  {
    id: "hunk-002",
    beat_id: "beat-0192b100-0002",
    base_hash: "0".repeat(64),
    start_cp: 12,
    end_cp: 16,
    old_text_hash: "2".repeat(64),
    prefix_ctx: "剑身微颤，",
    suffix_ctx: "",
    old_text: "冷风吹过",
    new_text: "寒风掠过石阶",
    guard_flags: [],
    hunk_status: "STAGED",
  },
];

const STREAM_DEMO_CHUNKS = [
  "剑冢祭坛上方，",
  "青灰色的雾霭忽被一线寒芒切开。",
  "林渊指腹按在玄铁剑柄的裂纹处，",
  "胸口旧伤隐隐发烫，",
  "却压不住剑身深处那一缕沉寂百年的低鸣。",
];

export default function App() {
  const [totalChapterChars, setTotalChapterChars] = useState<number>(142);
  const [keyDrawerOpen, setKeyDrawerOpen] = useState<boolean>(false);
  const [keySlotId, setKeySlotId] = useState<ModelSlotId>("writing_pro");
  const [keyInput, setKeyInput] = useState<string>("");
  const [keySlotStatus, setKeySlotStatus] = useState<Record<ModelSlotId, boolean>>({
    writing_pro: false,
    logic_fast: false,
    utility_lite: false,
  });
  const [keyDrawerNotice, setKeyDrawerNotice] = useState<string | null>(null);
  const [updaterState, setUpdaterState] = useState<UpdaterState>(
    INITIAL_UPDATER_STATE
  );
  const [updaterModalOpen, setUpdaterModalOpen] = useState<boolean>(false);
  const [updaterUnsavedDraftWarning, setUpdaterUnsavedDraftWarning] =
    useState<boolean>(false);

  const beatHashesRef = useRef<Map<string, string>>(new Map());
  const lastBeatTextsRef = useRef<Map<string, string>>(new Map());
  const isProgrammaticContentUpdateRef = useRef<boolean>(false);
  const historyRef = useRef(new BeatHistoryManager(100));
  const streamPendingRef = useRef<string>("");
  const streamTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const updateHandleRef = useRef<Update | null>(null);

  // Friction Store
  const mode = useFrictionStore((s) => s.mode);
  const hunks = useFrictionStore((s) => s.hunks);
  const lastToast = useFrictionStore((s) => s.lastToast);
  const setMode = useFrictionStore((s) => s.setMode);
  const setHunks = useFrictionStore((s) => s.setHunks);
  const acceptAllHunks = useFrictionStore((s) => s.acceptAllHunks);
  const acceptSingleHunk = useFrictionStore((s) => s.acceptSingleHunk);
  const rejectHunk = useFrictionStore((s) => s.rejectHunk);
  const markBeatHunksStale = useFrictionStore((s) => s.markBeatHunksStale);
  const clearToast = useFrictionStore((s) => s.clearToast);

  // Workspace Store
  const projectName = useWorkspaceStore((s) => s.projectName);
  const volumes = useWorkspaceStore((s) => s.volumes);
  const chapters = useWorkspaceStore((s) => s.chapters);
  const beats = useWorkspaceStore((s) => s.beats);
  const entities = useWorkspaceStore((s) => s.entities);
  const permanentIgnoredAliases = useWorkspaceStore((s) => s.permanentIgnoredAliases);
  const foreshadowings = useWorkspaceStore((s) => s.foreshadowings);
  const lintIssues = useWorkspaceStore((s) => s.lintIssues);
  const commitEvents = useWorkspaceStore((s) => s.commitEvents);
  const activeChapterId = useWorkspaceStore((s) => s.activeChapterId);
  const activeBeatId = useWorkspaceStore((s) => s.activeBeatId);
  const viewMode = useWorkspaceStore((s) => s.viewMode);
  const leftTab = useWorkspaceStore((s) => s.leftTab);
  const rightTab = useWorkspaceStore((s) => s.rightTab);
  const zenMode = useWorkspaceStore((s) => s.zenMode);
  const ipcStatus = useWorkspaceStore((s) => s.ipcStatus);
  const streamBufferText = useWorkspaceStore((s) => s.streamBufferText);
  const isStreaming = useWorkspaceStore((s) => s.isStreaming);
  const dailyBatchQueueCount = useWorkspaceStore((s) => s.dailyBatchQueueCount);
  const coldStart = useWorkspaceStore((s) => s.coldStart);

  const setActiveChapter = useWorkspaceStore((s) => s.setActiveChapter);
  const setActiveBeat = useWorkspaceStore((s) => s.setActiveBeat);
  const setViewMode = useWorkspaceStore((s) => s.setViewMode);
  const setLeftTab = useWorkspaceStore((s) => s.setLeftTab);
  const setRightTab = useWorkspaceStore((s) => s.setRightTab);
  const toggleZenMode = useWorkspaceStore((s) => s.toggleZenMode);
  const setIpcStatus = useWorkspaceStore((s) => s.setIpcStatus);
  const setChapterSummary = useWorkspaceStore((s) => s.setChapterSummary);
  const updateBeatContent = useWorkspaceStore((s) => s.updateBeatContent);
  const updateBeatLocationOrPov = useWorkspaceStore((s) => s.updateBeatLocationOrPov);
  const toggleHardCut = useWorkspaceStore((s) => s.toggleHardCut);
  const toggleFlashback = useWorkspaceStore((s) => s.toggleFlashback);
  const addBeatAfterSplit = useWorkspaceStore((s) => s.addBeatAfterSplit);
  const toggleRequiredEntity = useWorkspaceStore((s) => s.toggleRequiredEntity);
  const ignoreOnce = useWorkspaceStore((s) => s.ignoreOnce);
  const ignorePermanently = useWorkspaceStore((s) => s.ignorePermanently);
  const updateEntityAliasMode = useWorkspaceStore((s) => s.updateEntityAliasMode);
  const toggleForeshadowResolved = useWorkspaceStore((s) => s.toggleForeshadowResolved);
  const suppressLintIssue = useWorkspaceStore((s) => s.suppressLintIssue);
  const restoreLintIssue = useWorkspaceStore((s) => s.restoreLintIssue);
  const updateCommitEventValue = useWorkspaceStore((s) => s.updateCommitEventValue);
  const toggleCommitEventSelected = useWorkspaceStore((s) => s.toggleCommitEventSelected);
  const commitSelectedEvents = useWorkspaceStore((s) => s.commitSelectedEvents);
  const invalidateByUndo = useWorkspaceStore((s) => s.invalidateByUndo);
  const triggerManualContinueCascade = useWorkspaceStore(
    (s) => s.triggerManualContinueCascade
  );
  const runDailyBatchSettlement = useWorkspaceStore((s) => s.runDailyBatchSettlement);
  const resetStreamBuffer = useWorkspaceStore((s) => s.resetStreamBuffer);
  const appendStreamChunk = useWorkspaceStore((s) => s.appendStreamChunk);
  const setStreaming = useWorkspaceStore((s) => s.setStreaming);

  const openColdStartWizard = useWorkspaceStore((s) => s.openColdStartWizard);
  const closeColdStartWizard = useWorkspaceStore((s) => s.closeColdStartWizard);
  const setColdStartStep = useWorkspaceStore((s) => s.setColdStartStep);
  const setColdStartRawText = useWorkspaceStore((s) => s.setColdStartRawText);
  const executeColdStartStep1 = useWorkspaceStore((s) => s.executeColdStartStep1);
  const toggleColdStartWhitelist = useWorkspaceStore((s) => s.toggleColdStartWhitelist);
  const setColdStartAnchorMode = useWorkspaceStore((s) => s.setColdStartAnchorMode);
  const updateColdStartAnchor = useWorkspaceStore((s) => s.updateColdStartAnchor);
  const completeColdStartWizard = useWorkspaceStore((s) => s.completeColdStartWizard);

  useEffect(() => {
    setHunks(DEMO_HUNKS);
  }, [setHunks]);

  const activeChapter = useMemo(
    () => chapters.find((c) => c.id === activeChapterId) ?? chapters[0],
    [chapters, activeChapterId]
  );

  const chapterBeats = useMemo(
    () => beats.filter((b) => b.chapter_id === activeChapterId),
    [beats, activeChapterId]
  );

  const activeBeat = useMemo(
    () => beats.find((b) => b.beat_id === activeBeatId) ?? chapterBeats[0] ?? null,
    [beats, activeBeatId, chapterBeats]
  );

  const totalConflictCopies = useMemo(
    () => chapters.reduce((acc, c) => acc + c.summary.conflict_copy_count, 0),
    [chapters]
  );

  const totalDirtyBeats = useMemo(
    () => chapters.reduce((acc, c) => acc + c.summary.dirty_beat_count, 0),
    [chapters]
  );

  const splitAdvisory = useMemo(
    () => getSoftSplitAdvisory(totalChapterChars),
    [totalChapterChars]
  );

  const imeQueueRef = useRef<ImeCommandQueue<string> | null>(null);
  if (!imeQueueRef.current) {
    imeQueueRef.current = new ImeCommandQueue<string>({
      getCurrentHash: (beatId) => beatHashesRef.current.get(beatId),
      onExecute: (cmd) => {
        setIpcStatus(`指令已放行：${cmd.beat_id.slice(-4)}`);
      },
      onStale: (beatId) => {
        markBeatHunksStale(beatId);
        setIpcStatus(`旧建议已标 STALE：${beatId.slice(-4)}`);
      },
    });
  }

  const refreshChapterSummary = useCallback(
    async (chapterId: string) => {
      if (!isTauriRuntime()) {
        setIpcStatus("离线预览模式");
        return;
      }
      try {
        const summary = await invoke<ChapterSummary | null>("get_chapter_summary", {
          chapterId,
        });
        if (summary) {
          setChapterSummary(chapterId, summary);
          setIpcStatus("已同步 v_chapter_status_summary");
        }
      } catch (err) {
        setIpcStatus(`同步章节摘要失败：${formatIpcError(err)}`);
      }
    },
    [setChapterSummary, setIpcStatus]
  );

  useEffect(() => {
    void refreshChapterSummary(activeChapterId);
  }, [activeChapterId, refreshChapterSummary]);

  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraftBeatIdsRef = useRef<Set<string>>(new Set());

  const initialChapterDoc = useMemo(
    () => buildChapterDocJson(chapterBeats),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const editor = useEditor({
    extensions: [
      BeatDocument,
      BeatNode,
      BeatBoundaryGuardrail,
      StarterKit.configure({ document: false }),
    ],
    content: initialChapterDoc,
    editorProps: {
      handleDOMEvents: {
        compositionstart: () => {
          imeQueueRef.current?.onCompositionStart();
          return false;
        },
        compositionend: () => {
          imeQueueRef.current?.onCompositionEnd();
          return false;
        },
      },
    },
    onUpdate: ({ editor: ed }) => {
      if (isProgrammaticContentUpdateRef.current) return;

      const beatTexts = extractBeatTextsFromEditor(ed);
      const changedEntries: Array<{ beatId: string; canon: string }> = [];
      let totalWords = 0;

      for (const [beatId, rawText] of Object.entries(beatTexts)) {
        const canon = canonicalize(rawText);
        totalWords += countNovelWords(canon);
        if (lastBeatTextsRef.current.get(beatId) !== canon) {
          lastBeatTextsRef.current.set(beatId, canon);
          updateBeatContent(beatId, canon);
          changedEntries.push({ beatId, canon });
          pendingDraftBeatIdsRef.current.add(beatId);
        }
      }

      setTotalChapterChars(totalWords);
      if (changedEntries.length === 0) return;

      // L1 crash protection: 800ms debounced draft save per changed beat_id via Tauri IPC
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
      draftTimerRef.current = setTimeout(() => {
        const targetBeatIds = Array.from(pendingDraftBeatIdsRef.current);
        pendingDraftBeatIdsRef.current.clear();

        void (async () => {
          for (const beatId of targetBeatIds) {
            const canon = lastBeatTextsRef.current.get(beatId);
            if (canon === undefined) continue;
            const nowMs = Date.now();
            const hash = await sha256Hex(canon);
            const prevHash = beatHashesRef.current.get(beatId) ?? "";
            beatHashesRef.current.set(beatId, hash);
            historyRef.current.push(beatId, {
              content: canon,
              contentHash: hash,
              timestamp: nowMs,
            });
            if (!isTauriRuntime()) {
              setIpcStatus("L1 草稿已暂存（离线预览）");
              continue;
            }
            try {
              await invoke<string>("save_beat_draft", {
                beatId,
                rawContent: canon,
                baseBeatHash: prevHash,
                nowMs,
              });
              setIpcStatus("L1 草稿已保护");
            } catch (err) {
              setIpcStatus(`L1 草稿保存失败（${beatId.slice(-4)}）：${formatIpcError(err)}`);
            }
          }
        })();
      }, 800);
    },
  });

  // [D-P0-05] Refresh TipTap canvas whenever activeChapterId switches (or on mount)
  useEffect(() => {
    if (!editor) return;
    const latestChapterBeats = useWorkspaceStore
      .getState()
      .beats.filter((b) => b.chapter_id === activeChapterId);

    const nextMap = new Map<string, string>();
    let totalWords = 0;
    for (const b of latestChapterBeats) {
      const canon = canonicalize(b.content);
      nextMap.set(b.beat_id, canon);
      totalWords += countNovelWords(canon);
    }
    lastBeatTextsRef.current = nextMap;
    pendingDraftBeatIdsRef.current.clear();
    setTotalChapterChars(totalWords);

    if (latestChapterBeats.length > 0) {
      isProgrammaticContentUpdateRef.current = true;
      try {
        editor.commands.setContent(buildChapterDocJson(latestChapterBeats), false);
      } finally {
        isProgrammaticContentUpdateRef.current = false;
      }
    }
  }, [editor, activeChapterId]);

  // Global keyboard shortcuts:
  // - Cmd/Ctrl+. toggles Zen Mode
  // - Cmd/Ctrl+Enter triggers Accept All (respecting FACT_DRIFT_BLOCKED hard lock & IME composition)
  // - Cmd/Ctrl+Z invalidates linked uncommitted Commit events (`INVALIDATED_BY_UNDO`)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === ".") {
        e.preventDefault();
        toggleZenMode();
        return;
      }
      if (e.key === "Enter") {
        if (e.isComposing || imeQueueRef.current?.isComposing) return;
        e.preventDefault();
        acceptAllHunks();
        return;
      }
      if (e.key.toLowerCase() === "z" && !e.shiftKey) {
        if (activeBeat?.latest_tx_id) {
          invalidateByUndo(activeBeat.beat_id, activeBeat.latest_tx_id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [acceptAllHunks, toggleZenMode, activeBeat, invalidateByUndo]);

  const handleCommitBeat = useCallback(async () => {
    if (!editor) return;
    const beatTexts = extractBeatTextsFromEditor(editor);
    const beatRaw = beatTexts[activeBeatId];
    if (beatRaw === undefined) {
      setIpcStatus(`未在画布中找到当前 Beat（${activeBeatId}），已阻止整章覆写`);
      return;
    }
    const canon = canonicalize(beatRaw);
    const nowMs = Date.now();
    const expectedBaseHash = beatHashesRef.current.get(activeBeatId) ?? null;
    lastBeatTextsRef.current.set(activeBeatId, canon);
    updateBeatContent(activeBeatId, canon);

    if (!isTauriRuntime()) {
      const hash = await sha256Hex(canon);
      beatHashesRef.current.set(activeBeatId, hash);
      setIpcStatus("离线提交（未连接 Tauri）");
      return;
    }
    try {
      const newHash = await invoke<string>("commit_beat_content", {
        beatId: activeBeatId,
        rawContent: canon,
        expectedBaseHash,
        hlcTs: `${nowMs}:0:local`,
        nowMs,
      });
      beatHashesRef.current.set(activeBeatId, newHash);
      setIpcStatus("L2 已提交到 SQLite");
      await refreshChapterSummary(activeChapterId);
    } catch (err) {
      setIpcStatus(`L2 提交失败：${formatIpcError(err)}`);
    }
  }, [editor, activeBeatId, activeChapterId, updateBeatContent, refreshChapterSummary, setIpcStatus]);

  const handleSplitBeat = useCallback(async () => {
    const newId = `beat-${Date.now()}`;
    if (!isTauriRuntime()) {
      editor?.commands.splitBeat(newId, "新场景");
      addBeatAfterSplit(newId, "新场景");
      setIpcStatus("已拆分 Beat（离线预览）");
      return;
    }
    const nowMs = Date.now();
    const currentText = editor
      ? extractBeatTextsFromEditor(editor)[activeBeatId] ?? activeBeat?.content ?? ""
      : activeBeat?.content ?? "";
    const splitCp = Math.max(0, Math.floor(Array.from(currentText).length / 2));
    try {
      await invoke("split_beat", {
        beatId: activeBeatId,
        splitCp,
        hlcTs: `${nowMs}:0:local`,
        nowMs,
      });
      editor?.commands.splitBeat(newId, "新场景");
      addBeatAfterSplit(newId, "新场景");
      setIpcStatus("已拆分 Beat（SQLite 已同步）");
      await refreshChapterSummary(activeChapterId);
    } catch (err) {
      setIpcStatus(`拆分 Beat 失败：${formatIpcError(err)}`);
    }
  }, [editor, activeBeatId, activeBeat, activeChapterId, addBeatAfterSplit, refreshChapterSummary, setIpcStatus]);

  const handleCommitSelectedEvents = useCallback(async () => {
    const selected = commitEvents.filter(
      (ev) => ev.selected && (ev.status === "PROPOSED" || ev.status === "STAGING")
    );
    if (selected.length === 0) {
      commitSelectedEvents();
      return;
    }
    if (!isTauriRuntime()) {
      commitSelectedEvents();
      return;
    }
    const nowMs = Date.now();
    const hlcTs = `${nowMs}:0:local`;
    const grouped = new Map<string, typeof selected>();
    for (const ev of selected) {
      const key = `${ev.beat_id}::${ev.tx_id}`;
      const list = grouped.get(key) ?? [];
      list.push(ev);
      grouped.set(key, list);
    }
    try {
      for (const list of grouped.values()) {
        const first = list[0];
        const compiled: CompiledStateEventPayload[] = list.map((ev, idx) => ({
          id: ev.id,
          project_id: DEMO_PROJECT_ID,
          tx_id: ev.tx_id,
          chapter_id: activeChapterId,
          beat_id: ev.beat_id,
          event_seq: idx + 1,
          idempotency_key: `${ev.tx_id}:${ev.id}:${ev.entity_id}:${ev.field}`,
          entity_id: ev.entity_id,
          event_type: "EXPLICIT_DELTA",
          field_path: ev.field,
          op_kind: "SET",
          modality: ev.modality,
          new_value_json: JSON.stringify(ev.new_value),
          commit_status: ev.status,
          confidence: 1.0,
          source_kind: "HUMAN_CONFIRMED",
          reason: `${ev.old_value} -> ${ev.new_value}`,
        }));
        await invoke<number>("apply_compiled_state_events", {
          beatId: first.beat_id,
          txId: first.tx_id,
          events: compiled,
          hlcTs,
          nowMs,
        });
      }
      commitSelectedEvents();
      await refreshChapterSummary(activeChapterId);
    } catch (err) {
      setIpcStatus(`提交状态变更失败：${formatIpcError(err)}`);
    }
  }, [commitEvents, activeChapterId, commitSelectedEvents, refreshChapterSummary, setIpcStatus]);

  const handleSuppressLintIssue = useCallback(
    async (issueId: string) => {
      if (!isTauriRuntime()) {
        suppressLintIssue(issueId);
        return;
      }
      const nowMs = Date.now();
      try {
        await invoke("suppress_lint_issue", {
          issueId,
          reason: "author_suppressed",
          hlcTs: `${nowMs}:0:local`,
          nowMs,
        });
        suppressLintIssue(issueId);
        setIpcStatus("已 Suppress 该 Lint 提示");
      } catch (err) {
        setIpcStatus(`Suppress 失败：${formatIpcError(err)}`);
      }
    },
    [suppressLintIssue, setIpcStatus]
  );

  const handleManualContinueCascade = useCallback(async () => {
    if (!isTauriRuntime()) {
      triggerManualContinueCascade(activeChapterId);
      return;
    }
    const nowMs = Date.now();
    try {
      await invoke("propagate_dirty_cascade", {
        projectId: DEMO_PROJECT_ID,
        sourceChapterId: activeChapterId,
        sourceBeatId: activeBeatId,
        hlcTs: `${nowMs}:0:local`,
        nowMs,
      });
      triggerManualContinueCascade(activeChapterId);
      await refreshChapterSummary(activeChapterId);
    } catch (err) {
      setIpcStatus(`续算失败：${formatIpcError(err)}`);
    }
  }, [activeChapterId, activeBeatId, triggerManualContinueCascade, refreshChapterSummary, setIpcStatus]);

  const handleExportMarkdown = useCallback(async () => {
    const exportedAtIso8601 = new Date().toISOString();
    if (!isTauriRuntime()) {
      setIpcStatus(`已生成导出预览（离线模式 · ${activeChapter.title}）`);
      return;
    }
    try {
      const md = await invoke<string>("export_chapter_markdown", {
        chapterId: activeChapterId,
        exportedAtIso8601,
      });
      setIpcStatus(`已导出 Markdown（${countNovelWords(md)} 字）`);
    } catch (err) {
      setIpcStatus(`导出 Markdown 失败：${formatIpcError(err)}`);
    }
  }, [activeChapterId, activeChapter.title, setIpcStatus]);

  const refreshKeySlotStatuses = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const [wp, lf, ul] = await Promise.all([
        invoke<boolean>("has_api_key", { slotId: "writing_pro" }),
        invoke<boolean>("has_api_key", { slotId: "logic_fast" }),
        invoke<boolean>("has_api_key", { slotId: "utility_lite" }),
      ]);
      setKeySlotStatus({
        writing_pro: wp,
        logic_fast: lf,
        utility_lite: ul,
      });
    } catch (err) {
      setKeyDrawerNotice(`读取安全仓状态失败：${formatIpcError(err)}`);
    }
  }, []);

  const handleOpenKeyDrawer = useCallback(() => {
    setKeyDrawerNotice(null);
    setKeyDrawerOpen(true);
    void refreshKeySlotStatuses();
  }, [refreshKeySlotStatuses]);

  const handleSaveApiKey = useCallback(async () => {
    const trimmed = keyInput.trim();
    // Immediately clear input from React state; never store API keys in Zustand or localStorage.
    setKeyInput("");
    if (!trimmed) {
      setKeyDrawerNotice("请输入有效的 API Key");
      return;
    }
    if (!isTauriRuntime()) {
      setKeyDrawerNotice("离线预览模式：未连接本机 Tauri 安全仓，Key 未保存");
      return;
    }
    try {
      await invoke("save_api_key", { slotId: keySlotId, apiKey: trimmed });
      const exists = await invoke<boolean>("has_api_key", { slotId: keySlotId });
      setKeySlotStatus((prev) => ({ ...prev, [keySlotId]: exists }));
      setKeyDrawerNotice(`已保存 ${keySlotId} 至本机安全仓（已配置：${exists ? "是" : "否"}）`);
    } catch (err) {
      setKeyDrawerNotice(`保存失败：${formatIpcError(err)}`);
    }
  }, [keyInput, keySlotId]);

  // 50ms batched streaming bridge via Tauri Channel with explicit runtime distinction
  const handleTriggerStreamWrite = useCallback(async () => {
    resetStreamBuffer();
    setStreaming(true);
    setRightTab("shadow");

    if (streamTimerRef.current) clearInterval(streamTimerRef.current);
    streamPendingRef.current = "";
    streamTimerRef.current = setInterval(() => {
      if (streamPendingRef.current.length > 0) {
        appendStreamChunk(streamPendingRef.current);
        streamPendingRef.current = "";
      }
    }, 50);

    try {
      if (!isTauriRuntime()) {
        // Explicit browser-only offline preview fallback: simulate 50ms chunked pure prose stream
        for (const chunk of STREAM_DEMO_CHUNKS) {
          await new Promise((resolve) => setTimeout(resolve, 90));
          streamPendingRef.current += chunk;
        }
        setIpcStatus("流式施工演示完成（离线模式）");
        return;
      }

      const activeIdx = chapterBeats.findIndex((b) => b.beat_id === activeBeatId);
      const prevBeat = activeIdx > 0 ? chapterBeats[activeIdx - 1] : null;
      const nextBeat =
        activeIdx >= 0 && activeIdx < chapterBeats.length - 1
          ? chapterBeats[activeIdx + 1]
          : null;
      const currentBeat = activeBeat ?? chapterBeats[0];

      const input: BeatAssemblyInputPayload = {
        style_anchor: "克制凝练、动作与感官细节优先。",
        entity_snapshots_text: entities
          .map((e) => `${e.name}（${e.kind} · ${e.realm_or_tag}）`)
          .join("\n"),
        continuity_mode: currentBeat?.continuity_mode ?? "CONTINUE_SCENE",
        beat_intent: currentBeat?.intent ?? "",
        next_beat_intent: nextBeat?.intent ?? null,
        prev_beat_tail_500: prevBeat ? prevBeat.content.slice(-500) : "",
        prev_transition_hook: prevBeat ? prevBeat.title : null,
        same_branch_fallback_tail: null,
        target_words: 800,
      };

      const onChunk = new Channel<{ seq: number; text: string; is_final: boolean }>();
      onChunk.onmessage = (batch) => {
        if (batch.text) {
          streamPendingRef.current += batch.text;
        }
        if (batch.is_final && streamPendingRef.current.length > 0) {
          appendStreamChunk(streamPendingRef.current);
          streamPendingRef.current = "";
        }
      };

      await invoke("run_beat_writer_with_async_hook", {
        writerCfg: DEFAULT_WRITER_CFG,
        writerSlotId: "writing_pro",
        utilityCfg: DEFAULT_UTILITY_CFG,
        utilitySlotId: "utility_lite",
        input,
        onChunk,
      });
      setIpcStatus("流式施工完成（Tauri Channel）");
    } catch (err) {
      // Desktop runtime error must NEVER be swallowed or disguised as demo success
      setIpcStatus(`流式施工失败：${formatIpcError(err)}`);
    } finally {
      if (streamPendingRef.current.length > 0) {
        appendStreamChunk(streamPendingRef.current);
        streamPendingRef.current = "";
      }
      if (streamTimerRef.current) {
        clearInterval(streamTimerRef.current);
        streamTimerRef.current = null;
      }
      setStreaming(false);
    }
  }, [
    resetStreamBuffer,
    setStreaming,
    setRightTab,
    appendStreamChunk,
    setIpcStatus,
    chapterBeats,
    activeBeatId,
    activeBeat,
    entities,
  ]);

  useEffect(() => {
    return () => {
      if (streamTimerRef.current) clearInterval(streamTimerRef.current);
    };
  }, []);

  const handleColdStartExecuteStep1 = useCallback(async () => {
    if (!isTauriRuntime()) {
      executeColdStartStep1();
      return;
    }
    const nowMs = Date.now();
    try {
      const [count, words] = await invoke<[number, number]>(
        "import_legacy_novel",
        {
          projectId: DEMO_PROJECT_ID,
          rawText: coldStart.rawText,
          hlcTs: `${nowMs}:0:local`,
          nowMs,
        }
      );
      executeColdStartStep1(count, words);
    } catch (err) {
      setIpcStatus(`冷启动导入失败：${formatIpcError(err)}`);
    }
  }, [coldStart.rawText, executeColdStartStep1, setIpcStatus]);

  // Silent desktop startup update check (5s delay so writing is never interrupted)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const timer = setTimeout(() => {
      void (async () => {
        const result = await checkForAppUpdate({ silent: true });
        if (result.state.phase === "available") {
          updateHandleRef.current = result.updateHandle;
          setUpdaterState(result.state);
        }
      })();
    }, 5000);
    return () => clearTimeout(timer);
  }, []);

  const handleCheckForUpdate = useCallback(async () => {
    setUpdaterUnsavedDraftWarning(pendingDraftBeatIdsRef.current.size > 0);
    setUpdaterState((prev) => ({
      ...prev,
      phase: "checking",
      message: "正在检查新版本…",
    }));
    const result = await checkForAppUpdate({ silent: false });
    updateHandleRef.current = result.updateHandle;
    setUpdaterState(result.state);
  }, []);

  const handleOpenUpdater = useCallback(() => {
    setUpdaterUnsavedDraftWarning(pendingDraftBeatIdsRef.current.size > 0);
    setUpdaterModalOpen(true);
    if (
      updaterState.phase !== "downloading" &&
      updaterState.phase !== "ready"
    ) {
      void handleCheckForUpdate();
    }
  }, [handleCheckForUpdate, updaterState.phase]);

  const handleDownloadAndInstallUpdate = useCallback(async () => {
    const hasPendingDraft = pendingDraftBeatIdsRef.current.size > 0;
    setUpdaterUnsavedDraftWarning(hasPendingDraft);
    const handle = updateHandleRef.current;
    if (!handle) {
      setUpdaterState((prev) => ({
        ...prev,
        phase: "error",
        message: "未找到可用的更新句柄，请重新检查更新。",
      }));
      return;
    }

    try {
      const readyState = await downloadAndInstallAppUpdate(handle, (patch) => {
        setUpdaterState((prev) => ({ ...prev, ...patch }));
      });
      setUpdaterState(readyState);
      setIpcStatus(`新版本 v${readyState.availableVersion ?? ""} 已就绪，等待重启`);
    } catch (err) {
      const rawMsg = formatIpcError(err);
      setUpdaterState((prev) => ({
        ...prev,
        phase: "error",
        message: `下载或安装更新失败：${rawMsg}`,
      }));
    }
  }, [setIpcStatus]);

  const handleRelaunchAfterUpdate = useCallback(async () => {
    try {
      await relaunchAfterUpdate();
    } catch (err) {
      setUpdaterState((prev) => ({
        ...prev,
        phase: "error",
        message: `重启应用失败：${formatIpcError(err)}`,
      }));
    }
  }, []);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100vh",
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
        background: "#0f1115",
        color: "#e6e8ee",
      }}
    >
      {/* Top Bar (40px) */}
      <TopBar
        projectName={projectName}
        activeChapterTitle={activeChapter.title}
        mode={mode}
        onModeChange={setMode}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        totalDirtyBeats={totalDirtyBeats}
        totalConflictCopies={totalConflictCopies}
        zenMode={zenMode}
        onToggleZenMode={toggleZenMode}
        onExportMarkdown={() => void handleExportMarkdown()}
        onOpenKeyDrawer={handleOpenKeyDrawer}
        updatePhase={updaterState.phase}
        availableVersion={updaterState.availableVersion}
        onOpenUpdater={handleOpenUpdater}
        ipcStatus={ipcStatus}
      />

      {/* Non-blocking >15,000 char soft chapter split banner */}
      {splitAdvisory.shouldShow && (
        <div
          style={{
            padding: "6px 14px",
            background: "#292524",
            borderBottom: "1px solid #78350f",
            color: "#fde68a",
            fontSize: 12,
          }}
        >
          {splitAdvisory.message}（绝不虚拟卸载 DOM）
        </div>
      )}

      {/* Three-column IDE Body */}
      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        {/* Left Pane: Project Explorer */}
        {!zenMode && (
          <LeftExplorer
            activeTab={leftTab}
            onTabChange={setLeftTab}
            volumes={volumes}
            chapters={chapters}
            activeChapterId={activeChapterId}
            currentChapterNum={activeChapter.chapter_num}
            onSelectChapter={setActiveChapter}
            entities={entities}
            permanentIgnoredAliases={permanentIgnoredAliases}
            onUpdateAliasMode={updateEntityAliasMode}
            foreshadowings={foreshadowings}
            onToggleForeshadowResolved={toggleForeshadowResolved}
            onOpenColdStart={openColdStartWizard}
          />
        )}

        {/* Center Pane: BeatPreviewBar + Beat Stream + Single ProseMirror Canvas */}
        <main
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            minWidth: 0,
            background: "#0f1115",
          }}
        >
          {/* Non-blocking Entity Preview Bar & Hard Cut Toggle */}
          {!zenMode && (
            <BeatPreviewBar
              beat={activeBeat}
              entities={entities}
              permanentIgnoredAliases={permanentIgnoredAliases}
              onToggleHardCut={toggleHardCut}
              onToggleRequiredEntity={toggleRequiredEntity}
              onIgnoreOnce={ignoreOnce}
              onIgnorePermanently={ignorePermanently}
            />
          )}

          {/* Action Sub-bar */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "6px 14px",
              borderBottom: "1px solid #20242c",
              fontSize: 12,
            }}
          >
            <span style={{ color: "#94a3b8" }}>
              当前模式：{FRICTION_MODE_POLICIES[mode].label}
            </span>
            <button
              type="button"
              onClick={() => void handleSplitBeat()}
              style={{
                marginLeft: "auto",
                padding: "3px 8px",
                fontSize: 11,
                borderRadius: 4,
                border: "1px solid #374151",
                background: "#1f2937",
                color: "#e5e7eb",
                cursor: "pointer",
              }}
            >
              拆分 Beat
            </button>
            <button
              type="button"
              onClick={() => void handleCommitBeat()}
              style={{
                padding: "3px 8px",
                fontSize: 11,
                borderRadius: 4,
                border: "1px solid #2563eb",
                background: "#1d4ed8",
                color: "#ffffff",
                cursor: "pointer",
              }}
            >
              提交正文（L2）
            </button>
          </div>

          <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
            {/* Beat Card Stream */}
            {!zenMode && (viewMode === "outline" || viewMode === "split") && (
              <div
                style={{
                  width: viewMode === "outline" ? "100%" : "38%",
                  borderRight: viewMode === "split" ? "1px solid #20242c" : "none",
                  padding: 12,
                  overflowY: "auto",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                {chapterBeats.map((b) => {
                  const selected = b.beat_id === activeBeatId;
                  return (
                    <div
                      key={b.beat_id}
                      onClick={() => setActiveBeat(b.beat_id)}
                      style={{
                        padding: 10,
                        borderRadius: 6,
                        border: selected
                          ? "1px solid #60a5fa"
                          : "1px solid #262a33",
                        background: "#151921",
                        cursor: "pointer",
                        fontSize: 12,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <strong style={{ color: "#f1f5f9" }}>{b.title}</strong>
                        <span
                          style={{
                            fontSize: 10,
                            padding: "1px 6px",
                            borderRadius: 4,
                            border: b.autoSwitched
                              ? "1px dashed #f59e0b"
                              : "1px solid #334155",
                            color: b.autoSwitched ? "#fcd34d" : "#94a3b8",
                          }}
                        >
                          {b.continuity_mode}
                        </span>
                      </div>
                      <div style={{ color: "#94a3b8", fontSize: 11, marginTop: 4 }}>
                        {b.intent}
                      </div>
                      <div
                        style={{
                          display: "flex",
                          gap: 6,
                          marginTop: 6,
                          fontSize: 10,
                          alignItems: "center",
                        }}
                      >
                        <input
                          type="text"
                          value={b.location}
                          placeholder="地点"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            updateBeatLocationOrPov(b.beat_id, {
                              location: e.target.value,
                            })
                          }
                          style={{
                            width: 84,
                            background: "#0f1115",
                            color: "#cbd5e1",
                            border: "1px solid #2e3440",
                            borderRadius: 3,
                            padding: "1px 4px",
                            fontSize: 10,
                          }}
                        />
                        <input
                          type="text"
                          value={b.pov}
                          placeholder="POV"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            updateBeatLocationOrPov(b.beat_id, {
                              pov: e.target.value,
                            })
                          }
                          style={{
                            width: 68,
                            background: "#0f1115",
                            color: "#cbd5e1",
                            border: "1px solid #2e3440",
                            borderRadius: 3,
                            padding: "1px 4px",
                            fontSize: 10,
                          }}
                        />
                        <label
                          onClick={(e) => e.stopPropagation()}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                            color: "#94a3b8",
                            marginLeft: "auto",
                            cursor: "pointer",
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={b.is_flashback}
                            onChange={() => toggleFlashback(b.beat_id)}
                          />
                          回忆
                        </label>
                      </div>
                      <div style={{ color: "#64748b", fontSize: 10, marginTop: 4 }}>
                        {b.content_status} · {b.settlement_status}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Single ProseMirror Chapter Canvas */}
            {(zenMode || viewMode === "split" || viewMode === "prose") && (
              <div
                style={{
                  flex: 1,
                  padding: zenMode ? "32px 24px" : "24px 36px",
                  overflowY: "auto",
                  lineHeight: 1.85,
                  fontSize: 16,
                  display: "flex",
                  justifyContent: zenMode ? "center" : "flex-start",
                }}
              >
                <div
                  style={{
                    width: "100%",
                    maxWidth: zenMode ? 720 : "none",
                  }}
                >
                  <EditorContent editor={editor} />
                </div>
              </div>
            )}
          </div>
        </main>

        {/* Right Pane: Inspector (Commit / Lint / Shadow Buffer) */}
        {!zenMode && (
          <RightInspector
            activeTab={rightTab}
            onTabChange={setRightTab}
            mode={mode}
            hunks={hunks}
            lastToast={lastToast}
            onClearToast={clearToast}
            onAcceptAllHunks={() => acceptAllHunks()}
            onAcceptSingleHunk={(hunkId, humanVerified) =>
              acceptSingleHunk(hunkId, { humanVerified })
            }
            onRejectHunk={rejectHunk}
            streamBufferText={streamBufferText}
            isStreaming={isStreaming}
            onTriggerStreamWrite={() => void handleTriggerStreamWrite()}
            commitEvents={commitEvents}
            onToggleCommitEventSelected={toggleCommitEventSelected}
            onUpdateCommitEventValue={updateCommitEventValue}
            onCommitSelectedEvents={() => void handleCommitSelectedEvents()}
            onSimulateUndoInvalidate={() => {
              if (activeBeat?.latest_tx_id) {
                invalidateByUndo(activeBeat.beat_id, activeBeat.latest_tx_id);
              }
            }}
            dailyBatchQueueCount={dailyBatchQueueCount}
            onRunDailyBatchSettlement={runDailyBatchSettlement}
            lintIssues={lintIssues.filter((l) => l.chapter_id === activeChapterId)}
            truncatedPendingCount={activeChapter.summary.truncated_pending_count}
            onSuppressLintIssue={(id) => void handleSuppressLintIssue(id)}
            onRestoreLintIssue={restoreLintIssue}
            onManualContinueCascade={() => void handleManualContinueCascade()}
          />
        )}
      </div>

      {/* Legacy Longform 3-Step Cold Start Wizard Modal */}
      <ColdStartWizard
        state={coldStart}
        onClose={closeColdStartWizard}
        onStepChange={setColdStartStep}
        onRawTextChange={setColdStartRawText}
        onExecuteStep1={() => void handleColdStartExecuteStep1()}
        onToggleWhitelist={toggleColdStartWhitelist}
        onAnchorModeChange={setColdStartAnchorMode}
        onUpdateAnchor={updateColdStartAnchor}
        onComplete={completeColdStartWizard}
      />

      {/* Lightweight Local Secure Vault API Key Drawer (never persisted in Zustand / localStorage) */}
      {keyDrawerOpen && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.55)",
            display: "flex",
            justifyContent: "flex-end",
            zIndex: 60,
          }}
          onClick={() => {
            setKeyInput("");
            setKeyDrawerOpen(false);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 360,
              maxWidth: "92vw",
              height: "100%",
              background: "#161920",
              borderLeft: "1px solid #334155",
              padding: 18,
              display: "flex",
              flexDirection: "column",
              gap: 12,
              fontSize: 12,
              color: "#e6e8ee",
              boxSizing: "border-box",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>保存 API Key（仅存本机安全仓）</strong>
              <button
                type="button"
                onClick={() => {
                  setKeyInput("");
                  setKeyDrawerOpen(false);
                }}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "#94a3b8",
                  cursor: "pointer",
                  fontSize: 16,
                }}
              >
                ×
              </button>
            </div>

            <div style={{ color: "#94a3b8", lineHeight: 1.5, fontSize: 11 }}>
              明文 Key 提交后会立即从前端内存清空，仅写入 Rust 后端本机安全仓；前端只读取布尔状态（has_api_key），绝不存入 Zustand 或 localStorage。
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {API_KEY_SLOTS.map((slot) => (
                <button
                  key={slot.id}
                  type="button"
                  onClick={() => setKeySlotId(slot.id)}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "8px 10px",
                    borderRadius: 6,
                    border:
                      keySlotId === slot.id ? "1px solid #60a5fa" : "1px solid #262a33",
                    background: keySlotId === slot.id ? "#1e293b" : "#11141a",
                    color: "#e2e8f0",
                    cursor: "pointer",
                    fontSize: 11,
                  }}
                >
                  <span>{slot.label}</span>
                  <span style={{ color: keySlotStatus[slot.id] ? "#34d399" : "#94a3b8" }}>
                    {keySlotStatus[slot.id] ? "已配置" : "未配置"}
                  </span>
                </button>
              ))}
            </div>

            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span style={{ color: "#cbd5e1", fontSize: 11 }}>输入 {keySlotId} 的 API Key</span>
              <input
                type="password"
                autoComplete="off"
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder="sk-..."
                style={{
                  background: "#0f1115",
                  color: "#e2e8f0",
                  border: "1px solid #334155",
                  borderRadius: 5,
                  padding: "7px 9px",
                  fontSize: 12,
                }}
              />
            </label>

            <button
              type="button"
              onClick={() => void handleSaveApiKey()}
              style={{
                padding: "8px 12px",
                borderRadius: 5,
                border: "none",
                background: "#1d4ed8",
                color: "#fff",
                fontWeight: 600,
                cursor: "pointer",
                fontSize: 12,
              }}
            >
              保存 API Key（仅存本机安全仓）
            </button>

            {keyDrawerNotice && (
              <div
                style={{
                  padding: "8px 10px",
                  borderRadius: 5,
                  border: "1px solid #334155",
                  background: "#0f172a",
                  color: "#cbd5e1",
                  fontSize: 11,
                  lineHeight: 1.5,
                }}
              >
                {keyDrawerNotice}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Lightweight In-App Auto-Updater Modal */}
      {updaterModalOpen && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.6)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 70,
          }}
          onClick={() => setUpdaterModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="软件更新"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 460,
              maxWidth: "92vw",
              maxHeight: "86vh",
              overflowY: "auto",
              background: "#161920",
              border: "1px solid #334155",
              borderRadius: 10,
              padding: 20,
              display: "flex",
              flexDirection: "column",
              gap: 12,
              fontSize: 12,
              color: "#e6e8ee",
              boxSizing: "border-box",
              boxShadow: "0 20px 50px rgba(0,0,0,0.5)",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <strong style={{ fontSize: 14, color: "#f8fafc" }}>
                软件更新（In-App Auto-Updater）
              </strong>
              <button
                type="button"
                onClick={() => setUpdaterModalOpen(false)}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "#94a3b8",
                  cursor: "pointer",
                  fontSize: 18,
                  lineHeight: 1,
                }}
              >
                ×
              </button>
            </div>

            <div
              style={{
                padding: "8px 10px",
                borderRadius: 6,
                border:
                  updaterState.phase === "error"
                    ? "1px solid #b91c1c"
                    : updaterState.phase === "unconfigured"
                      ? "1px solid #92400e"
                      : updaterState.phase === "ready" ||
                          updaterState.phase === "up-to-date"
                        ? "1px solid #047857"
                        : "1px solid #334155",
                background:
                  updaterState.phase === "error"
                    ? "#450a0a"
                    : updaterState.phase === "unconfigured"
                      ? "#451a03"
                      : updaterState.phase === "ready" ||
                          updaterState.phase === "up-to-date"
                        ? "#064e3b"
                        : "#0f172a",
                color: "#e2e8f0",
                lineHeight: 1.5,
              }}
            >
              {updaterState.message}
            </div>

            {(updaterState.currentVersion || updaterState.availableVersion) && (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "auto 1fr",
                  gap: "6px 12px",
                  padding: "10px 12px",
                  borderRadius: 6,
                  background: "#0f1115",
                  border: "1px solid #262a33",
                  fontSize: 12,
                }}
              >
                <span style={{ color: "#94a3b8" }}>当前版本</span>
                <span>
                  {updaterState.currentVersion
                    ? `v${updaterState.currentVersion}`
                    : "—"}
                </span>
                <span style={{ color: "#94a3b8" }}>最新版本</span>
                <span style={{ color: "#93c5fd", fontWeight: 600 }}>
                  {updaterState.availableVersion
                    ? `v${updaterState.availableVersion}`
                    : "—"}
                </span>
                {updaterState.releaseDate && (
                  <>
                    <span style={{ color: "#94a3b8" }}>发布日期</span>
                    <span>{updaterState.releaseDate}</span>
                  </>
                )}
              </div>
            )}

            {updaterState.releaseNotes && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ color: "#94a3b8", fontSize: 11 }}>更新说明</span>
                <div
                  style={{
                    maxHeight: 160,
                    overflowY: "auto",
                    padding: "10px 12px",
                    borderRadius: 6,
                    background: "#0f1115",
                    border: "1px solid #262a33",
                    color: "#cbd5e1",
                    lineHeight: 1.6,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    fontSize: 12,
                  }}
                >
                  {updaterState.releaseNotes}
                </div>
              </div>
            )}

            {/* Writer Anti-Loss Guardrail */}
            {(updaterUnsavedDraftWarning ||
              pendingDraftBeatIdsRef.current.size > 0) &&
              (updaterState.phase === "available" ||
                updaterState.phase === "ready") && (
                <div
                  style={{
                    padding: "9px 11px",
                    borderRadius: 6,
                    border: "1px solid #d97706",
                    background: "#451a03",
                    color: "#fde68a",
                    fontSize: 11,
                    lineHeight: 1.5,
                  }}
                >
                  检测到未保存草稿，更新安装（尤其 Windows
                  端）会退出应用，请先等待自动保存完成或点击提交
                </div>
              )}

            {/* Download Progress Bar */}
            {updaterState.phase === "downloading" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 11,
                    color: "#cbd5e1",
                  }}
                >
                  <span>下载进度：{updaterState.progressPercent}%</span>
                  <span>
                    {formatBytesToMb(updaterState.downloadedBytes)} MB
                    {updaterState.totalBytes
                      ? ` / ${formatBytesToMb(updaterState.totalBytes)} MB`
                      : ""}
                  </span>
                </div>
                <div
                  style={{
                    width: "100%",
                    height: 8,
                    borderRadius: 999,
                    background: "#0f1115",
                    border: "1px solid #334155",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      width: `${updaterState.progressPercent}%`,
                      height: "100%",
                      background: "#3b82f6",
                      transition: "width 120ms linear",
                    }}
                  />
                </div>
              </div>
            )}

            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: 8,
                marginTop: 4,
              }}
            >
              <button
                type="button"
                onClick={() => setUpdaterModalOpen(false)}
                style={{
                  padding: "6px 12px",
                  borderRadius: 5,
                  border: "1px solid #334155",
                  background: "#1e293b",
                  color: "#cbd5e1",
                  cursor: "pointer",
                  fontSize: 12,
                }}
              >
                稍后提醒
              </button>

              {(updaterState.phase === "idle" ||
                updaterState.phase === "up-to-date" ||
                updaterState.phase === "unconfigured" ||
                updaterState.phase === "error") && (
                <button
                  type="button"
                  onClick={() => void handleCheckForUpdate()}
                  style={{
                    padding: "6px 12px",
                    borderRadius: 5,
                    border: "1px solid #3b82f6",
                    background: "#1d4ed8",
                    color: "#ffffff",
                    fontWeight: 600,
                    cursor: "pointer",
                    fontSize: 12,
                  }}
                >
                  重新检查
                </button>
              )}

              {updaterState.phase === "available" && (
                <button
                  type="button"
                  onClick={() => void handleDownloadAndInstallUpdate()}
                  style={{
                    padding: "6px 12px",
                    borderRadius: 5,
                    border: "none",
                    background: "#2563eb",
                    color: "#ffffff",
                    fontWeight: 600,
                    cursor: "pointer",
                    fontSize: 12,
                  }}
                >
                  立即下载并安装
                </button>
              )}

              {updaterState.phase === "ready" && (
                <button
                  type="button"
                  onClick={() => void handleRelaunchAfterUpdate()}
                  style={{
                    padding: "6px 12px",
                    borderRadius: 5,
                    border: "none",
                    background: "#059669",
                    color: "#ffffff",
                    fontWeight: 600,
                    cursor: "pointer",
                    fontSize: 12,
                  }}
                >
                  安装完成，立即重启
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
