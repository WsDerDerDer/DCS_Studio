import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "../../design-system/components";
import { usePlatform } from "../../design-system/hooks/usePlatform";
import type {
  ResearchCategory,
  ResearchCredibility,
  ResearchExcerpt,
  ResearchNoteRecord,
  ResearchScope,
} from "../../services/ipc/types";
import {
  listResearchNotes,
  promoteResearchToEntity,
  restoreResearchNote,
  searchResearchNotes,
  softDeleteResearchNote,
  upsertResearchNote,
} from "../../services/ipc/workspace";
import { useToastStore } from "../../stores/useToastStore";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import { AiResearchModal } from "./AiResearchModal";
import "./vault.css";

const CATEGORY_ITEMS: { value: "ALL" | ResearchCategory; label: string }[] = [
  { value: "ALL", label: "全部分类" },
  { value: "HISTORY", label: "历史制度" },
  { value: "SCIENCE", label: "科学技术" },
  { value: "MEDICINE", label: "医学常识" },
  { value: "MILITARY", label: "军事器物" },
  { value: "GEOGRAPHY", label: "地理风貌" },
  { value: "CULTURE", label: "文化民俗" },
  { value: "LAW", label: "律法行业" },
  { value: "SLANG", label: "行话黑话" },
  { value: "OTHER", label: "其他" },
];

const CATEGORY_LABEL_MAP: Record<string, string> = Object.fromEntries(
  CATEGORY_ITEMS.filter((c) => c.value !== "ALL").map((c) => [c.value, c.label])
);

function parseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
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
      .map((x) => ({ quote: x.quote, note: typeof x.note === "string" ? x.note : "" }));
  } catch {
    return [];
  }
}

function getSourceMeta(note: ResearchNoteRecord): {
  dotClass: string;
  label: string;
} {
  if (note.source_kind === "AI_DRAFT" || note.credibility === "AI_DRAFT") {
    return { dotClass: "dcs-vault__dot--amber", label: "AI 草稿 · 建议核实" };
  }
  if (note.source_kind === "WEB_FETCH") {
    return { dotClass: "dcs-vault__dot--green", label: "网页来源" };
  }
  if (note.source_kind === "PASTED") {
    return { dotClass: "dcs-vault__dot--muted", label: "粘贴素材" };
  }
  return { dotClass: "dcs-vault__dot--muted", label: "手写笔记" };
}

export interface VaultPageProps {
  /** When provided, renders in-book mode (/books/:bookId/vault). Otherwise global (/vault). */
  bookId?: string | null;
  onBackToLibrary?: () => void;
}

export function VaultPage({ bookId = null, onBackToLibrary }: VaultPageProps) {
  const { isMac, isWindows } = usePlatform();
  const pushToast = useToastStore((s) => s.pushToast);
  const focusedVaultNoteId = useWorkspaceStore((s) => s.focusedVaultNoteId);
  const setFocusedVaultNoteId = useWorkspaceStore((s) => s.setFocusedVaultNoteId);

  const isGlobalMode = !bookId;

  const [notes, setNotes] = useState<ResearchNoteRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [scopeFilter, setScopeFilter] = useState<"ALL" | ResearchScope>(
    isGlobalMode ? "GLOBAL" : "ALL"
  );
  const [categoryFilter, setCategoryFilter] = useState<"ALL" | ResearchCategory>("ALL");
  const [credFilter, setCredFilter] = useState<"ALL" | ResearchCredibility>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [aiModalOpen, setAiModalOpen] = useState(false);

  // Editable draft of the selected note
  const [editTitle, setEditTitle] = useState("");
  const [editCategory, setEditCategory] = useState<string>("OTHER");
  const [editScope, setEditScope] = useState<ResearchScope>("GLOBAL");
  const [editCredibility, setEditCredibility] = useState<ResearchCredibility>("NOTE");
  const [editTagsText, setEditTagsText] = useState("");
  const [editSummary, setEditSummary] = useState("");
  const [editKeyPoints, setEditKeyPoints] = useState<string[]>([]);
  const [editExcerpts, setEditExcerpts] = useState<ResearchExcerpt[]>([]);
  const [editSourceUrl, setEditSourceUrl] = useState("");
  const [editBodyMd, setEditBodyMd] = useState("");
  const [saving, setSaving] = useState(false);
  const [promoting, setPromoting] = useState(false);

  const selectedNote = useMemo(
    () => notes.find((n) => n.id === selectedId) ?? null,
    [notes, selectedId]
  );

  const hydrateEditor = useCallback((note: ResearchNoteRecord | null) => {
    if (!note) return;
    setEditTitle(note.title);
    setEditCategory(note.category || "OTHER");
    setEditScope(note.scope);
    setEditCredibility(note.credibility);
    setEditTagsText(parseStringArray(note.tags_json).join("、"));
    setEditSummary(note.summary);
    setEditKeyPoints(parseStringArray(note.key_points_json));
    setEditExcerpts(parseExcerpts(note.excerpts_json));
    setEditSourceUrl(note.source_url ?? "");
    setEditBodyMd(note.body_md);
  }, []);

  const loadNotes = useCallback(
    async (queryText: string) => {
      try {
        const trimmed = queryText.trim();
        let rows: ResearchNoteRecord[];
        if (trimmed) {
          const hits = await searchResearchNotes(
            bookId,
            trimmed,
            categoryFilter === "ALL" ? null : categoryFilter,
            100
          );
          rows = hits.map((h) => h.note);
        } else {
          rows = await listResearchNotes({
            projectId: bookId,
            scopeFilter: isGlobalMode
              ? "GLOBAL"
              : scopeFilter === "ALL"
                ? null
                : scopeFilter,
            category: categoryFilter === "ALL" ? null : categoryFilter,
            credibility: credFilter === "ALL" ? null : credFilter,
          });
        }
        // Apply client-side scope & credibility filters on search hits as well
        const filtered = rows.filter((n) => {
          if (isGlobalMode && n.scope !== "GLOBAL") return false;
          if (!isGlobalMode && scopeFilter !== "ALL" && n.scope !== scopeFilter) {
            return false;
          }
          if (credFilter !== "ALL" && n.credibility !== credFilter) return false;
          return true;
        });
        setNotes(filtered);

        if (focusedVaultNoteId && filtered.some((n) => n.id === focusedVaultNoteId)) {
          setSelectedId(focusedVaultNoteId);
          setFocusedVaultNoteId(null);
        } else {
          setSelectedId((prev) =>
            prev && filtered.some((n) => n.id === prev)
              ? prev
              : (filtered[0]?.id ?? null)
          );
        }
      } catch (err) {
        pushToast(
          `加载资料库失败：${err instanceof Error ? err.message : String(err)}`,
          { tone: "error" }
        );
      } finally {
        setLoading(false);
      }
    },
    [
      bookId,
      isGlobalMode,
      scopeFilter,
      categoryFilter,
      credFilter,
      focusedVaultNoteId,
      setFocusedVaultNoteId,
      pushToast,
    ]
  );

  // 200ms debounced search & filter reload
  useEffect(() => {
    const timer = setTimeout(() => {
      void loadNotes(searchQuery);
    }, searchQuery.trim() ? 200 : 0);
    return () => clearTimeout(timer);
  }, [searchQuery, loadNotes]);

  useEffect(() => {
    if (selectedNote) {
      hydrateEditor(selectedNote);
    }
  }, [selectedNote, hydrateEditor]);

  const handleCreateBlank = async () => {
    try {
      const targetScope: ResearchScope = isGlobalMode
        ? "GLOBAL"
        : scopeFilter === "GLOBAL"
          ? "GLOBAL"
          : "BOOK";
      const created = await upsertResearchNote({
        scope: targetScope,
        project_id: targetScope === "GLOBAL" ? null : bookId,
        title: "新资料卡片",
        category: categoryFilter === "ALL" ? "OTHER" : categoryFilter,
        source_kind: "MANUAL",
        credibility: "NOTE",
      });
      await loadNotes(searchQuery);
      setSelectedId(created.id);
      pushToast("已新建资料卡片");
    } catch (err) {
      pushToast(
        `新建资料失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    }
  };

  const handleSaveCurrent = async () => {
    if (!selectedNote || saving) return;
    setSaving(true);
    try {
      const tags = editTagsText
        .split(/[、,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const effectiveScope: ResearchScope = isGlobalMode ? "GLOBAL" : editScope;
      const updated = await upsertResearchNote({
        id: selectedNote.id,
        scope: effectiveScope,
        project_id: effectiveScope === "GLOBAL" ? null : bookId,
        title: editTitle.trim() || "未命名资料",
        category: editCategory,
        tags_json: JSON.stringify(tags),
        summary: editSummary.trim(),
        key_points_json: JSON.stringify(
          editKeyPoints.map((p) => p.trim()).filter(Boolean)
        ),
        excerpts_json: JSON.stringify(
          editExcerpts.filter((ex) => ex.quote.trim().length > 0)
        ),
        body_md: editBodyMd,
        source_kind: selectedNote.source_kind,
        source_url:
          selectedNote.source_kind === "AI_DRAFT"
            ? null
            : (editSourceUrl.trim() || null),
        source_title: selectedNote.source_title,
        credibility: editCredibility,
        fetched_at: selectedNote.fetched_at,
        is_starred: selectedNote.is_starred,
      });
      setNotes((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
      pushToast("已保存资料修改");
    } catch (err) {
      pushToast(
        `保存失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSoftDelete = async (note: ResearchNoteRecord) => {
    try {
      await softDeleteResearchNote(note.id);
      await loadNotes(searchQuery);
      pushToast(`已将「${note.title}」移入回收站`, {
        actionLabel: "撤销",
        onAction: () => {
          void restoreResearchNote(note.id)
            .then(() => loadNotes(searchQuery))
            .catch(() => {});
        },
      });
    } catch (err) {
      pushToast(
        `移入回收站失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    }
  };

  const handlePromoteToEntity = async () => {
    if (!selectedNote || !bookId || promoting) return;
    setPromoting(true);
    try {
      const entity = await promoteResearchToEntity(selectedNote.id, bookId, "OTHER");
      pushToast(`已将「${entity.name}」转为本书设定`);
    } catch (err) {
      pushToast(
        `转为设定失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    } finally {
      setPromoting(false);
    }
  };

  return (
    <div className="dcs-vault">
      {isGlobalMode ? (
        <header
          data-tauri-drag-region
          className={`dcs-topbar ${isMac ? "dcs-topbar--mac" : ""} ${isWindows ? "dcs-topbar--win" : ""}`}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {onBackToLibrary ? (
              <Button variant="ghost" size="sm" onClick={onBackToLibrary}>
                ‹ 书库
              </Button>
            ) : null}
            <span style={{ color: "var(--text-tertiary)" }}>|</span>
            <span style={{ fontSize: 13.5, fontWeight: 600 }}>通用资料库</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Button variant="secondary" size="sm" onClick={() => setAiModalOpen(true)}>
              AI 协助查资料
            </Button>
            <Button variant="primary" size="sm" onClick={() => void handleCreateBlank()}>
              + 新建资料
            </Button>
          </div>
        </header>
      ) : null}

      <div className="dcs-vault__body">
        {/* Left column: Scope & Categories */}
        <aside className="dcs-vault__nav">
          {!isGlobalMode ? (
            <div className="dcs-vault__nav-group">
              <div className="dcs-vault__nav-label">范围</div>
              {(
                [
                  { value: "ALL", label: "全部（本书 + 通用）" },
                  { value: "BOOK", label: "仅本书" },
                  { value: "GLOBAL", label: "仅通用" },
                ] as const
              ).map((item) => (
                <button
                  key={item.value}
                  type="button"
                  className={`dcs-vault__nav-btn ${scopeFilter === item.value ? "is-active" : ""}`}
                  onClick={() => setScopeFilter(item.value)}
                >
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="dcs-vault__nav-group">
            <div className="dcs-vault__nav-label">分类</div>
            {CATEGORY_ITEMS.map((item) => (
              <button
                key={item.value}
                type="button"
                className={`dcs-vault__nav-btn ${categoryFilter === item.value ? "is-active" : ""}`}
                onClick={() => setCategoryFilter(item.value)}
              >
                <span>{item.label}</span>
              </button>
            ))}
          </div>

          <div className="dcs-vault__nav-group">
            <div className="dcs-vault__nav-label">来源可信度</div>
            {(
              [
                { value: "ALL", label: "全部来源" },
                { value: "VERIFIED", label: "已核实来源" },
                { value: "UNVERIFIED", label: "待核实来源" },
                { value: "NOTE", label: "个人笔记" },
                { value: "AI_DRAFT", label: "AI 草稿（待核实）" },
              ] as const
            ).map((item) => (
              <button
                key={item.value}
                type="button"
                className={`dcs-vault__nav-btn ${credFilter === item.value ? "is-active" : ""}`}
                onClick={() => setCredFilter(item.value)}
              >
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </aside>

        {/* Middle column: Instant Search + Cards */}
        <section className="dcs-vault__list-pane">
          <div className="dcs-vault__search-bar">
            <input
              className="dcs-input"
              placeholder="搜索标题、要点、标签或正文…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {!isGlobalMode ? (
              <div className="dcs-vault__search-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setAiModalOpen(true)}
                >
                  AI 查资料
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleCreateBlank()}
                >
                  + 新建
                </Button>
              </div>
            ) : null}
          </div>

          <div className="dcs-vault__cards">
            {loading ? (
              <div className="dcs-vault__empty">正在加载资料…</div>
            ) : notes.length === 0 ? (
              <div className="dcs-vault__empty">
                <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                  暂无匹配的参考资料
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setAiModalOpen(true)}
                  >
                    AI 协助查资料
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void handleCreateBlank()}
                  >
                    手动新建
                  </Button>
                </div>
              </div>
            ) : (
              notes.map((note) => {
                const selected = note.id === selectedId;
                const meta = getSourceMeta(note);
                const tags = parseStringArray(note.tags_json);
                return (
                  <button
                    key={note.id}
                    type="button"
                    className={`dcs-vault__card ${selected ? "is-selected" : ""}`}
                    onClick={() => setSelectedId(note.id)}
                  >
                    <div className="dcs-vault__card-top">
                      <span className="dcs-vault__card-title">{note.title}</span>
                      <span style={{ fontSize: 11, color: "var(--text-tertiary)", flexShrink: 0 }}>
                        {note.scope === "GLOBAL" ? "通用" : "本书"}
                      </span>
                    </div>

                    <div className="dcs-vault__source-badge">
                      <span className={`dcs-vault__dot ${meta.dotClass}`} />
                      <span>{meta.label}</span>
                      <span style={{ color: "var(--text-tertiary)" }}>·</span>
                      <span style={{ color: "var(--text-tertiary)" }}>
                        {CATEGORY_LABEL_MAP[note.category] ?? "其他"}
                      </span>
                    </div>

                    {note.summary ? (
                      <div className="dcs-vault__card-summary">{note.summary}</div>
                    ) : null}

                    {tags.length > 0 ? (
                      <div className="dcs-vault__card-meta">
                        {tags.slice(0, 4).map((tag) => (
                          <span key={tag} className="dcs-vault__tag">
                            {tag}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Right column: Detail & Editor */}
        <main className="dcs-vault__detail">
          {!selectedNote ? (
            <div className="dcs-vault__empty">
              <div style={{ fontSize: 13.5, color: "var(--text-secondary)" }}>
                在左侧选择一条资料查看或编辑
              </div>
            </div>
          ) : (
            <div className="dcs-vault__detail-inner">
              <div className="dcs-vault__detail-head">
                <div className="dcs-vault__source-badge">
                  <span className={`dcs-vault__dot ${getSourceMeta(selectedNote).dotClass}`} />
                  <span>{getSourceMeta(selectedNote).label}</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {bookId ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={promoting}
                      onClick={() => void handlePromoteToEntity()}
                    >
                      转为本书设定
                    </Button>
                  ) : null}
                  <Button
                    variant="primary"
                    size="sm"
                    loading={saving}
                    onClick={() => void handleSaveCurrent()}
                  >
                    保存
                  </Button>
                </div>
              </div>

              {selectedNote.source_kind === "AI_DRAFT" ? (
                <div className="dcs-vault__draft-banner">
                  <span className="dcs-vault__dot dcs-vault__dot--amber" />
                  <span>此卡为 AI 整理草稿，建议核实事实细节后再用于正文创作。</span>
                </div>
              ) : null}

              <input
                className="dcs-vault__title-input"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                placeholder="资料标题"
              />

              <div className="dcs-vault__row">
                <div className="dcs-vault__field">
                  <label className="dcs-vault__field-label">分类</label>
                  <select
                    className="dcs-select"
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value)}
                  >
                    {CATEGORY_ITEMS.filter((c) => c.value !== "ALL").map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                {!isGlobalMode ? (
                  <div className="dcs-vault__field">
                    <label className="dcs-vault__field-label">作用域</label>
                    <select
                      className="dcs-select"
                      value={editScope}
                      onChange={(e) => setEditScope(e.target.value as ResearchScope)}
                    >
                      <option value="BOOK">仅本书</option>
                      <option value="GLOBAL">全书库通用</option>
                    </select>
                  </div>
                ) : null}

                <div className="dcs-vault__field">
                  <label className="dcs-vault__field-label">可信状态</label>
                  <select
                    className="dcs-select"
                    value={editCredibility}
                    onChange={(e) =>
                      setEditCredibility(e.target.value as ResearchCredibility)
                    }
                  >
                    <option value="VERIFIED">已核实来源</option>
                    <option value="UNVERIFIED">待核实来源</option>
                    <option value="NOTE">个人笔记</option>
                    <option value="AI_DRAFT">AI 草稿（待核实）</option>
                  </select>
                </div>
              </div>

              <div className="dcs-vault__field">
                <label className="dcs-vault__field-label">标签（用空格或逗号分隔）</label>
                <input
                  className="dcs-input"
                  value={editTagsText}
                  onChange={(e) => setEditTagsText(e.target.value)}
                  placeholder="例如：明代 刑狱制度 官制"
                />
              </div>

              <div className="dcs-vault__field">
                <label className="dcs-vault__field-label">核心摘要</label>
                <textarea
                  className="dcs-vault__textarea"
                  rows={3}
                  value={editSummary}
                  onChange={(e) => setEditSummary(e.target.value)}
                  placeholder="一句话概括这条资料最有用的信息…"
                />
              </div>

              <div className="dcs-vault__field">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <label className="dcs-vault__field-label">核心要点</label>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setEditKeyPoints((prev) => [...prev, ""])}
                  >
                    + 添加要点
                  </Button>
                </div>
                <div className="dcs-vault__list-box">
                  {editKeyPoints.length === 0 ? (
                    <span style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
                      暂无要点
                    </span>
                  ) : (
                    editKeyPoints.map((pt, idx) => (
                      <div key={idx} className="dcs-vault__point-row">
                        <input
                          className="dcs-input"
                          value={pt}
                          onChange={(e) =>
                            setEditKeyPoints((prev) =>
                              prev.map((p, i) => (i === idx ? e.target.value : p))
                            )
                          }
                          placeholder={`要点 ${idx + 1}`}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setEditKeyPoints((prev) => prev.filter((_, i) => i !== idx))
                          }
                        >
                          移除
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="dcs-vault__field">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <label className="dcs-vault__field-label">关键摘录</label>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setEditExcerpts((prev) => [...prev, { quote: "", note: "" }])
                    }
                  >
                    + 添加摘录
                  </Button>
                </div>
                <div className="dcs-vault__list-box">
                  {editExcerpts.length === 0 ? (
                    <span style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
                      暂无摘录
                    </span>
                  ) : (
                    editExcerpts.map((ex, idx) => (
                      <div key={idx} className="dcs-vault__excerpt-card">
                        <textarea
                          className="dcs-vault__textarea"
                          rows={2}
                          value={ex.quote}
                          onChange={(e) =>
                            setEditExcerpts((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, quote: e.target.value } : item
                              )
                            )
                          }
                          placeholder="原文摘录…"
                        />
                        <div className="dcs-vault__point-row">
                          <input
                            className="dcs-input"
                            value={ex.note}
                            onChange={(e) =>
                              setEditExcerpts((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, note: e.target.value } : item
                                )
                              )
                            }
                            placeholder="备注：可用在哪些情节…"
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              setEditExcerpts((prev) => prev.filter((_, i) => i !== idx))
                            }
                          >
                            移除
                          </Button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {selectedNote.source_kind !== "AI_DRAFT" ? (
                <div className="dcs-vault__field">
                  <label className="dcs-vault__field-label">来源链接</label>
                  <input
                    className="dcs-input"
                    value={editSourceUrl}
                    onChange={(e) => setEditSourceUrl(e.target.value)}
                    placeholder="https://..."
                  />
                </div>
              ) : null}

              <div className="dcs-vault__field">
                <label className="dcs-vault__field-label">正文笔记</label>
                <textarea
                  className="dcs-vault__textarea"
                  rows={10}
                  value={editBodyMd}
                  onChange={(e) => setEditBodyMd(e.target.value)}
                  placeholder="记录完整背景、术语、感官细节或参考资料…"
                />
              </div>

              <div className="dcs-vault__footer-actions">
                <Button
                  variant="ghost"
                  size="sm"
                  className="dcs-vault__danger-btn"
                  onClick={() => void handleSoftDelete(selectedNote)}
                >
                  移入回收站
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  loading={saving}
                  onClick={() => void handleSaveCurrent()}
                >
                  保存修改
                </Button>
              </div>
            </div>
          )}
        </main>
      </div>

      <AiResearchModal
        open={aiModalOpen}
        defaultScope={isGlobalMode ? "GLOBAL" : "BOOK"}
        projectId={bookId}
        onClose={() => setAiModalOpen(false)}
        onSaved={(saved) => {
          void loadNotes(searchQuery).then(() => {
            setSelectedId(saved.id);
          });
        }}
      />
    </div>
  );
}
