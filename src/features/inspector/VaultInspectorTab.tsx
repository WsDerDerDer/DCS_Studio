import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "../../design-system/components";
import type {
  ResearchExcerpt,
  ResearchNoteRecord,
} from "../../services/ipc/types";
import {
  getResearchNote,
  linkResearchNote,
  listNotesForTarget,
  listResearchNotes,
  searchResearchNotes,
  unlinkResearchNote,
} from "../../services/ipc/workspace";
import { useToastStore } from "../../stores/useToastStore";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import { AiResearchModal } from "../vault/AiResearchModal";
import "./inspector.css";

function parseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  } catch {
    return [];
  }
}

function parseExcerpts(raw: string): ResearchExcerpt[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is ResearchExcerpt => Boolean(x && typeof x.quote === "string"))
      .map((x) => ({
        quote: x.quote,
        note: typeof x.note === "string" ? x.note : "",
      }));
  } catch {
    return [];
  }
}

function getSourceMeta(note: ResearchNoteRecord): {
  dotClass: string;
  label: string;
} {
  if (note.source_kind === "AI_DRAFT" || note.credibility === "AI_DRAFT") {
    return { dotClass: "dcs-inspector__tab-dot--amber", label: "AI 草稿 · 建议核实" };
  }
  if (note.source_kind === "WEB_FETCH") {
    return { dotClass: "dcs-inspector__tab-dot--green", label: "网页来源" };
  }
  return { dotClass: "dcs-inspector__tab-dot--muted", label: "手写笔记" };
}

function buildCopyText(note: ResearchNoteRecord): string {
  const parts: string[] = [note.title];
  if (note.summary.trim()) {
    parts.push(note.summary.trim());
  }
  const points = parseStringArray(note.key_points_json);
  if (points.length > 0) {
    parts.push(points.map((p) => `- ${p}`).join("\n"));
  }
  if (note.source_url) {
    parts.push(`来源：${note.source_url}`);
  }
  return parts.join("\n");
}

function buildInsertText(note: ResearchNoteRecord, excerpt?: string): string {
  if (excerpt && excerpt.trim()) {
    return excerpt.trim();
  }
  const points = parseStringArray(note.key_points_json);
  if (points.length > 0) {
    return points[0]!.trim();
  }
  if (note.summary.trim()) {
    return note.summary.trim();
  }
  return note.title.trim();
}

export interface VaultInspectorTabProps {
  bookId?: string | null;
  activeChapterId?: string | null;
  activeBeatId?: string | null;
  onInsertText?: (text: string) => boolean | void;
  onPinnedVaultChange?: () => void | Promise<void>;
}

export function VaultInspectorTab({
  bookId = null,
  activeChapterId = null,
  activeBeatId = null,
  onInsertText,
  onPinnedVaultChange,
}: VaultInspectorTabProps) {
  const pushToast = useToastStore((s) => s.pushToast);
  const focusedVaultNoteId = useWorkspaceStore((s) => s.focusedVaultNoteId);
  const setFocusedVaultNoteId = useWorkspaceStore((s) => s.setFocusedVaultNoteId);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ResearchNoteRecord[]>([]);
  const [loadingResults, setLoadingResults] = useState(false);

  const [beatPinned, setBeatPinned] = useState<ResearchNoteRecord[]>([]);
  const [chapterPinned, setChapterPinned] = useState<ResearchNoteRecord[]>([]);
  const [loadingPinned, setLoadingPinned] = useState(false);

  const [selectedNote, setSelectedNote] = useState<ResearchNoteRecord | null>(null);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [pinBusyId, setPinBusyId] = useState<string | null>(null);

  const refreshPinned = useCallback(async () => {
    if (!bookId) {
      setBeatPinned([]);
      setChapterPinned([]);
      return;
    }
    setLoadingPinned(true);
    try {
      const [beatNotes, chapterNotes] = await Promise.all([
        activeBeatId
          ? listNotesForTarget(bookId, "BEAT", activeBeatId).catch(() => [])
          : Promise.resolve([]),
        activeChapterId
          ? listNotesForTarget(bookId, "CHAPTER", activeChapterId).catch(() => [])
          : Promise.resolve([]),
      ]);
      setBeatPinned(beatNotes);
      const beatIds = new Set(beatNotes.map((n) => n.id));
      setChapterPinned(chapterNotes.filter((n) => !beatIds.has(n.id)));
    } finally {
      setLoadingPinned(false);
    }
  }, [bookId, activeChapterId, activeBeatId]);

  const refreshResults = useCallback(
    async (rawQuery: string) => {
      setLoadingResults(true);
      try {
        const trimmed = rawQuery.trim();
        if (trimmed) {
          const hits = await searchResearchNotes(bookId, trimmed, null, 20);
          setResults(hits.map((h) => h.note));
        } else {
          const list = await listResearchNotes({
            projectId: bookId,
            limit: 20,
          });
          setResults(list);
        }
      } catch {
        setResults([]);
      } finally {
        setLoadingResults(false);
      }
    },
    [bookId]
  );

  useEffect(() => {
    void refreshPinned();
  }, [refreshPinned]);

  // Debounced search (180ms)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refreshResults(query);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query, refreshResults]);

  // React to focusedVaultNoteId from ⌘K or list selection
  useEffect(() => {
    if (!focusedVaultNoteId) return;
    let cancelled = false;
    void (async () => {
      const inList =
        results.find((n) => n.id === focusedVaultNoteId) ??
        beatPinned.find((n) => n.id === focusedVaultNoteId) ??
        chapterPinned.find((n) => n.id === focusedVaultNoteId);
      if (inList) {
        setSelectedNote(inList);
        return;
      }
      try {
        const fetched = await getResearchNote(focusedVaultNoteId);
        if (!cancelled && fetched) {
          setSelectedNote(fetched);
        }
      } catch {
        // Ignore missing note.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [focusedVaultNoteId, results, beatPinned, chapterPinned]);

  const beatPinnedIds = useMemo(
    () => new Set(beatPinned.map((n) => n.id)),
    [beatPinned]
  );

  const isNotePinnedToBeat = (noteId: string) => beatPinnedIds.has(noteId);

  const handleTogglePin = async (
    note: ResearchNoteRecord,
    targetKind: "BEAT" | "CHAPTER" = "BEAT"
  ) => {
    if (!bookId) {
      pushToast("请先打开一本书后再钉选资料");
      return;
    }
    const targetId = targetKind === "BEAT" ? activeBeatId : activeChapterId;
    if (!targetId) {
      pushToast(targetKind === "BEAT" ? "当前没有选中的场景" : "当前没有选中的章节");
      return;
    }
    setPinBusyId(note.id);
    try {
      const alreadyBeat = targetKind === "BEAT" && beatPinnedIds.has(note.id);
      const alreadyChapter =
        targetKind === "CHAPTER" && chapterPinned.some((n) => n.id === note.id);
      if (alreadyBeat || alreadyChapter) {
        await unlinkResearchNote(note.id, targetKind, targetId);
        pushToast("已取消钉选");
      } else {
        await linkResearchNote({
          noteId: note.id,
          projectId: bookId,
          targetKind,
          targetId,
          isPinned: true,
        });
        pushToast(targetKind === "BEAT" ? "已钉选到本场" : "已钉选到本章");
      }
      await refreshPinned();
      await onPinnedVaultChange?.();
    } catch (err) {
      pushToast(
        `操作失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    } finally {
      setPinBusyId(null);
    }
  };

  const handleInsert = (note: ResearchNoteRecord, customText?: string) => {
    const text = buildInsertText(note, customText);
    if (!text) return;
    if (!onInsertText) {
      pushToast("当前编辑器暂不支持直接插入");
      return;
    }
    const ok = onInsertText(text);
    if (ok === false) {
      pushToast("请先在正文中定位光标后再插入");
      return;
    }
    pushToast("已插入到光标位置（可按撤销键一步撤回）");
  };

  const handleCopy = async (note: ResearchNoteRecord) => {
    const text = buildCopyText(note);
    try {
      await navigator.clipboard.writeText(text);
      pushToast("已复制资料要点");
    } catch {
      pushToast("复制失败，请手动选中复制", { tone: "error" });
    }
  };

  const handleAiSaved = async (note: ResearchNoteRecord) => {
    setAiModalOpen(false);
    await refreshResults(query);
    setSelectedNote(note);
    setFocusedVaultNoteId(note.id);
    if (bookId && activeBeatId) {
      pushToast("已保存新资料", {
        actionLabel: "钉选到本场",
        onAction: () => {
          void handleTogglePin(note, "BEAT");
        },
      });
    } else {
      pushToast("已保存新资料");
    }
  };

  const selectedPoints = selectedNote
    ? parseStringArray(selectedNote.key_points_json)
    : [];
  const selectedExcerpts = selectedNote
    ? parseExcerpts(selectedNote.excerpts_json)
    : [];
  const selectedSource = selectedNote ? getSourceMeta(selectedNote) : null;

  return (
    <div className="dcs-inspector__body">
      {/* Search & quick AI research */}
      <div className="dcs-inspector__vault-search">
        <div className="dcs-inspector__vault-search-row">
          <input
            type="search"
            className="dcs-input dcs-inspector__vault-search-input"
            placeholder="搜资料标题、摘要或标签…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="搜索参考资料"
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setAiModalOpen(true)}
            title="快速查资料并整理为笔记卡片"
          >
            + AI 查资料
          </Button>
        </div>
      </div>

      {/* Pinned for current Beat / Chapter */}
      <section className="dcs-inspector__section">
        <div className="dcs-inspector__section-head">
          <span className="dcs-inspector__section-title">本场 / 本章已钉选</span>
          <span className="dcs-inspector__section-count">
            {beatPinned.length + chapterPinned.length}
          </span>
        </div>

        <div className="dcs-inspector__vault-hint">
          已钉选资料会在 AI 续写时自动作为参考（最多 3 张、≤ 1,000 字）。
        </div>

        {loadingPinned ? (
          <div className="dcs-inspector__loading">正在加载钉选资料…</div>
        ) : beatPinned.length === 0 && chapterPinned.length === 0 ? (
          <div className="dcs-inspector__empty-compact">
            暂无钉选资料。可在下方点击资料卡片钉选到本场。
          </div>
        ) : (
          <div className="dcs-inspector__vault-list">
            {beatPinned.map((note) => (
              <div
                key={`beat_${note.id}`}
                className={`dcs-inspector__vault-item ${
                  selectedNote?.id === note.id ? "is-selected" : ""
                }`}
                onClick={() => {
                  setSelectedNote(note);
                  setFocusedVaultNoteId(note.id);
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedNote(note);
                    setFocusedVaultNoteId(note.id);
                  }
                }}
              >
                <div className="dcs-inspector__vault-item-head">
                  <span className="dcs-inspector__vault-item-title">
                    {note.title}
                  </span>
                  <button
                    type="button"
                    className="dcs-inspector__vault-unpin"
                    disabled={pinBusyId === note.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleTogglePin(note, "BEAT");
                    }}
                    title="取消钉选"
                  >
                    取消
                  </button>
                </div>
                <div className="dcs-inspector__vault-item-meta">
                  <span>本场钉选</span>
                  <span>{getSourceMeta(note).label}</span>
                </div>
              </div>
            ))}

            {chapterPinned.map((note) => (
              <div
                key={`ch_${note.id}`}
                className={`dcs-inspector__vault-item ${
                  selectedNote?.id === note.id ? "is-selected" : ""
                }`}
                onClick={() => {
                  setSelectedNote(note);
                  setFocusedVaultNoteId(note.id);
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedNote(note);
                    setFocusedVaultNoteId(note.id);
                  }
                }}
              >
                <div className="dcs-inspector__vault-item-head">
                  <span className="dcs-inspector__vault-item-title">
                    {note.title}
                  </span>
                  <button
                    type="button"
                    className="dcs-inspector__vault-unpin"
                    disabled={pinBusyId === note.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleTogglePin(note, "CHAPTER");
                    }}
                    title="取消本章钉选"
                  >
                    取消
                  </button>
                </div>
                <div className="dcs-inspector__vault-item-meta">
                  <span>本章钉选</span>
                  <span>{getSourceMeta(note).label}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Focused Detail Quick-Card */}
      {selectedNote && selectedSource ? (
        <section className="dcs-inspector__vault-detail" aria-label="资料速查详情">
          <div className="dcs-inspector__vault-detail-head">
            <div className="dcs-inspector__vault-detail-title">
              {selectedNote.title}
            </div>
            <button
              type="button"
              className="dcs-inspector__vault-unpin"
              onClick={() => {
                setSelectedNote(null);
                setFocusedVaultNoteId(null);
              }}
              title="收起详情"
            >
              收起
            </button>
          </div>

          <div className="dcs-inspector__vault-source">
            <span className={`dcs-inspector__tab-dot ${selectedSource.dotClass}`} />
            <span>{selectedSource.label}</span>
          </div>

          {selectedNote.summary.trim() ? (
            <div className="dcs-inspector__issue-msg">
              {selectedNote.summary}
            </div>
          ) : null}

          {selectedPoints.length > 0 ? (
            <div>
              <div className="dcs-inspector__vault-section-label">核心要点</div>
              <ul className="dcs-inspector__vault-points">
                {selectedPoints.map((pt, idx) => (
                  <li key={`${selectedNote.id}_pt_${idx}`}>{pt}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {selectedExcerpts.length > 0 ? (
            <div>
              <div className="dcs-inspector__vault-section-label">关键摘录</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {selectedExcerpts.map((ex, idx) => (
                  <div
                    key={`${selectedNote.id}_ex_${idx}`}
                    className="dcs-inspector__vault-excerpt"
                  >
                    <div>“{ex.quote}”</div>
                    <button
                      type="button"
                      className="dcs-inspector__vault-excerpt-btn"
                      onClick={() => handleInsert(selectedNote, ex.quote)}
                    >
                      插入此摘录
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {selectedNote.source_url ? (
            <a
              className="dcs-inspector__vault-link"
              href={selectedNote.source_url}
              target="_blank"
              rel="noreferrer"
            >
              {selectedNote.source_title || selectedNote.source_url}
            </a>
          ) : null}

          <div className="dcs-inspector__vault-actions">
            <Button
              variant="primary"
              size="sm"
              onClick={() => handleInsert(selectedNote)}
            >
              插入到光标
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleCopy(selectedNote)}
            >
              复制要点
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={pinBusyId === selectedNote.id || !bookId || !activeBeatId}
              onClick={() => void handleTogglePin(selectedNote, "BEAT")}
            >
              {isNotePinnedToBeat(selectedNote.id) ? "取消钉选" : "钉选到本场"}
            </Button>
          </div>
        </section>
      ) : null}

      {/* Search / Recent Results */}
      <section className="dcs-inspector__section">
        <div className="dcs-inspector__section-head">
          <span className="dcs-inspector__section-title">
            {query.trim() ? "搜索结果" : "最近资料"}
          </span>
          <span className="dcs-inspector__section-count">{results.length}</span>
        </div>

        {loadingResults ? (
          <div className="dcs-inspector__loading">正在检索资料…</div>
        ) : results.length === 0 ? (
          <div className="dcs-inspector__empty-compact">
            {query.trim() ? "未找到匹配的资料卡片" : "资料库为空，点击「+ AI 查资料」新建"}
          </div>
        ) : (
          <div className="dcs-inspector__vault-list">
            {results.map((note) => {
              const source = getSourceMeta(note);
              return (
                <button
                  key={note.id}
                  type="button"
                  className={`dcs-inspector__vault-item ${
                    selectedNote?.id === note.id ? "is-selected" : ""
                  }`}
                  onClick={() => {
                    setSelectedNote(note);
                    setFocusedVaultNoteId(note.id);
                  }}
                >
                  <div className="dcs-inspector__vault-item-head">
                    <span className="dcs-inspector__vault-item-title">
                      {note.title}
                    </span>
                  </div>
                  {note.summary ? (
                    <div className="dcs-inspector__vault-item-summary">
                      {note.summary}
                    </div>
                  ) : null}
                  <div className="dcs-inspector__vault-item-meta">
                    <span className="dcs-inspector__vault-source">
                      <span className={`dcs-inspector__tab-dot ${source.dotClass}`} />
                      <span>{source.label}</span>
                    </span>
                    {isNotePinnedToBeat(note.id) ? <span>已钉选</span> : null}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <AiResearchModal
        open={aiModalOpen}
        defaultScope={bookId ? "BOOK" : "GLOBAL"}
        projectId={bookId}
        onClose={() => setAiModalOpen(false)}
        onSaved={(note) => {
          void handleAiSaved(note);
        }}
      />
    </div>
  );
}
