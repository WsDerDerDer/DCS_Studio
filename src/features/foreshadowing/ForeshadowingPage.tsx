import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Modal, SegmentedControl } from "../../design-system/components";
import type { ChapterRecord } from "../../services/ipc/types";
import { listChapters } from "../../services/ipc/workspace";
import { useToastStore } from "../../stores/useToastStore";
import {
  deleteForeshadowing,
  FORESHADOWING_FILTER_OPTIONS,
  FORESHADOWING_QUICK_STATUSES,
  getStatusLabel,
  listForeshadowings,
  normalizeFilterBucket,
  upsertForeshadowing,
  type ForeshadowingFilterTab,
  type ForeshadowingRecord,
} from "./foreshadowingIpc";
import "./foreshadowing.css";

export interface ForeshadowingPageProps {
  bookId: string;
  onOpenInWrite: (chapterId: string, beatId?: string) => void;
}

interface DrawerDraft {
  id: string | null;
  title: string;
  description: string;
  plantedChapterId: string;
  targetChapterId: string;
  resolvedChapterId: string;
  status: "OPEN" | "RESOLVED" | "ABANDONED";
  priority: number;
}

function SearchIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3 3" />
    </svg>
  );
}

function getDotClass(status: string): string {
  const bucket = normalizeFilterBucket(status);
  if (bucket === "RESOLVED") return "dcs-dot dcs-dot--green";
  if (bucket === "ABANDONED") return "dcs-dot dcs-dot--muted";
  return "dcs-dot dcs-dot--amber";
}

function recordToDrawerDraft(record: ForeshadowingRecord): DrawerDraft {
  return {
    id: record.id,
    title: record.title,
    description: record.description,
    plantedChapterId: record.planted_chapter_id ?? "",
    targetChapterId: record.target_chapter_id ?? "",
    resolvedChapterId: record.resolved_chapter_id ?? "",
    status: normalizeFilterBucket(record.status),
    priority: record.priority,
  };
}

export function ForeshadowingPage({
  bookId,
  onOpenInWrite,
}: ForeshadowingPageProps) {
  const pushToast = useToastStore((s) => s.pushToast);

  const [items, setItems] = useState<ForeshadowingRecord[]>([]);
  const [chapters, setChapters] = useState<ChapterRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [filterTab, setFilterTab] = useState<ForeshadowingFilterTab>("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  const [drawerDraft, setDrawerDraft] = useState<DrawerDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [titleError, setTitleError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<ForeshadowingRecord | null>(
    null
  );
  const [deleting, setDeleting] = useState(false);

  const chapterMap = useMemo(() => {
    const map = new Map<string, ChapterRecord>();
    for (const ch of chapters) {
      map.set(ch.id, ch);
    }
    return map;
  }, [chapters]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [fsRows, chRows] = await Promise.all([
        listForeshadowings(bookId),
        listChapters(bookId, false),
      ]);
      setItems(fsRows);
      setChapters(chRows);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "加载伏笔列表失败");
    } finally {
      setLoading(false);
    }
  }, [bookId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Summary metrics
  const stats = useMemo(() => {
    let openCount = 0;
    let resolvedCount = 0;
    let abandonedCount = 0;
    for (const item of items) {
      const bucket = normalizeFilterBucket(item.status);
      if (bucket === "RESOLVED") resolvedCount += 1;
      else if (bucket === "ABANDONED") abandonedCount += 1;
      else openCount += 1;
    }
    const activeTotal = openCount + resolvedCount;
    const resolutionRate =
      activeTotal > 0 ? Math.round((resolvedCount / activeTotal) * 100) : 0;
    return { openCount, resolvedCount, abandonedCount, resolutionRate };
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (filterTab !== "ALL") {
        if (normalizeFilterBucket(item.status) !== filterTab) return false;
      }
      if (!q) return true;
      if (item.title.toLowerCase().includes(q)) return true;
      if (item.description.toLowerCase().includes(q)) return true;
      const plantedTitle = item.planted_chapter_id
        ? chapterMap.get(item.planted_chapter_id)?.title ?? ""
        : "";
      const targetTitle = item.target_chapter_id
        ? chapterMap.get(item.target_chapter_id)?.title ?? ""
        : "";
      const resolvedTitle = item.resolved_chapter_id
        ? chapterMap.get(item.resolved_chapter_id)?.title ?? ""
        : "";
      return (
        plantedTitle.toLowerCase().includes(q) ||
        targetTitle.toLowerCase().includes(q) ||
        resolvedTitle.toLowerCase().includes(q)
      );
    });
  }, [items, filterTab, searchQuery, chapterMap]);

  const handleOpenCreate = () => {
    setTitleError(null);
    setDrawerDraft({
      id: null,
      title: "",
      description: "",
      plantedChapterId: chapters[0]?.id ?? "",
      targetChapterId: "",
      resolvedChapterId: "",
      status: "OPEN",
      priority: 2,
    });
  };

  const handleQuickStatus = async (
    record: ForeshadowingRecord,
    nextStatus: "OPEN" | "RESOLVED" | "ABANDONED"
  ) => {
    if (normalizeFilterBucket(record.status) === nextStatus) return;
    try {
      const updated = await upsertForeshadowing({
        id: record.id,
        project_id: bookId,
        title: record.title,
        description: record.description,
        planted_chapter_id: record.planted_chapter_id,
        planted_beat_id: record.planted_beat_id,
        target_chapter_id: record.target_chapter_id,
        resolved_chapter_id:
          nextStatus === "RESOLVED"
            ? record.resolved_chapter_id ?? record.target_chapter_id
            : record.resolved_chapter_id,
        resolved_beat_id: record.resolved_beat_id,
        entity_ids_json: record.entity_ids_json,
        status: nextStatus,
        suppress_reason: record.suppress_reason,
        priority: record.priority,
      });
      setItems((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
      pushToast(`已将「${updated.title}」标记为${getStatusLabel(nextStatus)}`);
    } catch (err) {
      pushToast(
        `更新状态失败：${err instanceof Error ? err.message : "请稍后重试"}`
      );
    }
  };

  const handleSaveDrawer = async () => {
    if (!drawerDraft) return;
    const title = drawerDraft.title.trim();
    if (!title) {
      setTitleError("请填写伏笔标题");
      return;
    }
    setTitleError(null);
    setSaving(true);
    try {
      const existing = drawerDraft.id
        ? items.find((i) => i.id === drawerDraft.id)
        : undefined;
      const saved = await upsertForeshadowing({
        id: drawerDraft.id,
        project_id: bookId,
        title,
        description: drawerDraft.description.trim(),
        planted_chapter_id: drawerDraft.plantedChapterId || null,
        planted_beat_id: existing?.planted_beat_id ?? null,
        target_chapter_id: drawerDraft.targetChapterId || null,
        resolved_chapter_id:
          drawerDraft.resolvedChapterId ||
          (drawerDraft.status === "RESOLVED"
            ? drawerDraft.targetChapterId || null
            : null),
        resolved_beat_id: existing?.resolved_beat_id ?? null,
        entity_ids_json: existing?.entity_ids_json ?? "[]",
        status: drawerDraft.status,
        suppress_reason: existing?.suppress_reason ?? null,
        priority: drawerDraft.priority,
      });
      setItems((prev) => {
        const exists = prev.some((i) => i.id === saved.id);
        return exists
          ? prev.map((i) => (i.id === saved.id ? saved : i))
          : [saved, ...prev];
      });
      setDrawerDraft(null);
      pushToast(drawerDraft.id ? `已更新「${saved.title}」` : `已新建「${saved.title}」`);
    } catch (err) {
      pushToast(
        `保存失败：${err instanceof Error ? err.message : "请稍后重试"}`
      );
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteForeshadowing(deleteTarget.id);
      setItems((prev) => prev.filter((item) => item.id !== deleteTarget.id));
      if (drawerDraft?.id === deleteTarget.id) {
        setDrawerDraft(null);
      }
      pushToast(`已删除「${deleteTarget.title}」`);
      setDeleteTarget(null);
    } catch (err) {
      pushToast(
        `删除失败：${err instanceof Error ? err.message : "请稍后重试"}`
      );
    } finally {
      setDeleting(false);
    }
  };

  const activeDeleteRecord =
    drawerDraft?.id ? items.find((i) => i.id === drawerDraft.id) ?? null : null;

  return (
    <div className="dcs-fs">
      {/* Top Toolbar */}
      <header className="dcs-fs__header">
        <div className="dcs-fs__header-left">
          <SegmentedControl<ForeshadowingFilterTab>
            ariaLabel="伏笔状态筛选"
            value={filterTab}
            onChange={setFilterTab}
            options={FORESHADOWING_FILTER_OPTIONS}
          />
        </div>

        <div className="dcs-fs__header-right">
          <div className="dcs-fs__search-wrap">
            <SearchIcon className="dcs-fs__search-icon" />
            <input
              type="text"
              className="dcs-fs__search-input"
              placeholder="搜索伏笔或章节…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery ? (
              <button
                type="button"
                className="dcs-fs__search-clear"
                aria-label="清空搜索"
                onClick={() => setSearchQuery("")}
              >
                ×
              </button>
            ) : null}
          </div>

          <Button variant="primary" onClick={handleOpenCreate}>
            + 新建伏笔
          </Button>
        </div>
      </header>

      {/* Main Content */}
      <main className="dcs-fs__body">
        <div className="dcs-fs__inner">
          {/* Summary Stats */}
          <section className="dcs-fs__stats" aria-label="伏笔统计摘要">
            <div className="dcs-fs__stat-card">
              <span className="dcs-fs__stat-label">
                <span className="dcs-dot dcs-dot--amber" />
                待回收
              </span>
              <span className="dcs-fs__stat-value">{stats.openCount}</span>
              <span className="dcs-fs__stat-sub">需要继续推进的线索</span>
            </div>

            <div className="dcs-fs__stat-card">
              <span className="dcs-fs__stat-label">
                <span className="dcs-dot dcs-dot--green" />
                已回收
              </span>
              <span className="dcs-fs__stat-value">{stats.resolvedCount}</span>
              <span className="dcs-fs__stat-sub">
                {stats.abandonedCount > 0
                  ? `另有 ${stats.abandonedCount} 条已放弃`
                  : "已在正文中呼应收束"}
              </span>
            </div>

            <div className="dcs-fs__stat-card">
              <span className="dcs-fs__stat-label">回收率</span>
              <span className="dcs-fs__stat-value">{stats.resolutionRate}%</span>
              <span className="dcs-fs__stat-sub">
                按待回收与已回收合计计算
              </span>
            </div>
          </section>

          {loadError ? (
            <div className="dcs-fs__error-banner">{loadError}</div>
          ) : loading ? (
            <div className="dcs-fs__empty">正在加载伏笔与时间线…</div>
          ) : filteredItems.length === 0 ? (
            <div className="dcs-fs__empty">
              {searchQuery
                ? "没有找到匹配的伏笔记录"
                : filterTab === "ALL"
                  ? "还没有记录任何伏笔。点击右上角「+ 新建伏笔」开始追踪线索。"
                  : `当前筛选「${FORESHADOWING_FILTER_OPTIONS.find((o) => o.value === filterTab)?.label ?? ""}」下暂无记录`}
            </div>
          ) : (
            <section className="dcs-fs__list" aria-label="伏笔列表">
              {filteredItems.map((item) => {
                const bucket = normalizeFilterBucket(item.status);
                const plantedChapter = item.planted_chapter_id
                  ? chapterMap.get(item.planted_chapter_id)
                  : undefined;
                const destinationChapterId =
                  bucket === "RESOLVED"
                    ? item.resolved_chapter_id ?? item.target_chapter_id
                    : item.target_chapter_id ?? item.resolved_chapter_id;
                const destinationChapter = destinationChapterId
                  ? chapterMap.get(destinationChapterId)
                  : undefined;
                const isSelected = drawerDraft?.id === item.id;

                return (
                  <article
                    key={item.id}
                    className={`dcs-fs__card ${isSelected ? "is-selected" : ""}`}
                  >
                    <div className="dcs-fs__rail">
                      <span className={getDotClass(item.status)} />
                    </div>

                    <div
                      className="dcs-fs__content"
                      role="button"
                      tabIndex={0}
                      onClick={() => setDrawerDraft(recordToDrawerDraft(item))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setDrawerDraft(recordToDrawerDraft(item));
                        }
                      }}
                    >
                      <div className="dcs-fs__title-row">
                        <span className="dcs-fs__title">{item.title}</span>
                        {item.priority === 1 ? (
                          <span className="dcs-fs__priority">核心线索</span>
                        ) : null}
                      </div>

                      {item.description ? (
                        <p className="dcs-fs__desc">{item.description}</p>
                      ) : (
                        <p
                          className="dcs-fs__desc"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          暂无详细说明，点击可补充。
                        </p>
                      )}

                      <div className="dcs-fs__links">
                        {plantedChapter ? (
                          <button
                            type="button"
                            className="dcs-fs__chapter-chip"
                            title="跳转至埋设章节写作"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenInWrite(
                                plantedChapter.id,
                                item.planted_beat_id ?? undefined
                              );
                            }}
                          >
                            埋设：{plantedChapter.title}
                          </button>
                        ) : (
                          <span className="dcs-fs__chapter-chip dcs-fs__chapter-chip--muted">
                            未指定埋设章
                          </span>
                        )}

                        <span className="dcs-fs__arrow" aria-hidden="true">
                          →
                        </span>

                        {destinationChapter ? (
                          <button
                            type="button"
                            className="dcs-fs__chapter-chip"
                            title="跳转至目标/回收章节写作"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenInWrite(
                                destinationChapter.id,
                                item.resolved_beat_id ?? undefined
                              );
                            }}
                          >
                            {bucket === "RESOLVED" ? "回收：" : "目标："}
                            {destinationChapter.title}
                          </button>
                        ) : (
                          <span className="dcs-fs__chapter-chip dcs-fs__chapter-chip--muted">
                            待定回收章
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="dcs-fs__actions">
                      <div
                        className="dcs-fs__status-group"
                        role="group"
                        aria-label="快捷切换状态"
                      >
                        {FORESHADOWING_QUICK_STATUSES.map((st) => {
                          const active = bucket === st.value;
                          return (
                            <button
                              key={st.value}
                              type="button"
                              className={`dcs-fs__status-pill ${active ? "is-active" : ""}`}
                              onClick={() =>
                                void handleQuickStatus(item, st.value)
                              }
                            >
                              {st.label}
                            </button>
                          );
                        })}
                      </div>

                      <div style={{ display: "flex", gap: 4 }}>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setDrawerDraft(recordToDrawerDraft(item))
                          }
                        >
                          编辑
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          style={{ color: "var(--semantic-red)" }}
                          onClick={() => setDeleteTarget(item)}
                        >
                          删除
                        </Button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </section>
          )}
        </div>
      </main>

      {/* Edit / Create Drawer */}
      {drawerDraft ? (
        <div
          className="dcs-fs__drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) {
              setDrawerDraft(null);
            }
          }}
        >
          <aside
            className="dcs-fs__drawer"
            role="dialog"
            aria-modal="true"
            aria-label={drawerDraft.id ? "编辑伏笔" : "新建伏笔"}
          >
            <div className="dcs-fs__drawer-header">
              <h2 className="dcs-fs__drawer-title">
                {drawerDraft.id ? "编辑伏笔详情" : "新建伏笔"}
              </h2>
              <Button
                variant="ghost"
                iconOnly
                aria-label="关闭编辑面板"
                disabled={saving}
                onClick={() => setDrawerDraft(null)}
              >
                ✕
              </Button>
            </div>

            <div className="dcs-fs__drawer-body">
              <div className="dcs-fs__field">
                <label className="dcs-fs__label" htmlFor="fs-title">
                  伏笔标题
                </label>
                <input
                  id="fs-title"
                  type="text"
                  className="dcs-fs__input"
                  style={
                    titleError
                      ? {
                          borderColor: "var(--semantic-red-border)",
                          boxShadow: "0 0 0 2px var(--semantic-red-soft)",
                        }
                      : undefined
                  }
                  placeholder="例如：玉简背面的暗纹"
                  aria-invalid={Boolean(titleError)}
                  value={drawerDraft.title}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (titleError && value.trim()) setTitleError(null);
                    setDrawerDraft((prev) =>
                      prev ? { ...prev, title: value } : prev
                    );
                  }}
                />
                {titleError ? (
                  <div
                    style={{
                      marginTop: 5,
                      fontSize: 12,
                      color: "var(--semantic-red)",
                    }}
                  >
                    {titleError}
                  </div>
                ) : null}
              </div>

              <div className="dcs-fs__field">
                <label className="dcs-fs__label" htmlFor="fs-status">
                  当前状态
                </label>
                <select
                  id="fs-status"
                  className="dcs-fs__select"
                  value={drawerDraft.status}
                  onChange={(e) =>
                    setDrawerDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            status: e.target.value as
                              | "OPEN"
                              | "RESOLVED"
                              | "ABANDONED",
                          }
                        : prev
                    )
                  }
                >
                  {FORESHADOWING_QUICK_STATUSES.map((st) => (
                    <option key={st.value} value={st.value}>
                      {st.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="dcs-fs__field">
                <label className="dcs-fs__label" htmlFor="fs-planted">
                  埋设章节
                </label>
                <select
                  id="fs-planted"
                  className="dcs-fs__select"
                  value={drawerDraft.plantedChapterId}
                  onChange={(e) =>
                    setDrawerDraft((prev) =>
                      prev
                        ? { ...prev, plantedChapterId: e.target.value }
                        : prev
                    )
                  }
                >
                  <option value="">暂不指定</option>
                  {chapters.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="dcs-fs__field">
                <label className="dcs-fs__label" htmlFor="fs-target">
                  目标回收章节
                </label>
                <select
                  id="fs-target"
                  className="dcs-fs__select"
                  value={drawerDraft.targetChapterId}
                  onChange={(e) =>
                    setDrawerDraft((prev) =>
                      prev
                        ? { ...prev, targetChapterId: e.target.value }
                        : prev
                    )
                  }
                >
                  <option value="">暂不指定</option>
                  {chapters.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="dcs-fs__field">
                <label className="dcs-fs__label" htmlFor="fs-priority">
                  重要程度
                </label>
                <select
                  id="fs-priority"
                  className="dcs-fs__select"
                  value={drawerDraft.priority}
                  onChange={(e) =>
                    setDrawerDraft((prev) =>
                      prev
                        ? { ...prev, priority: Number(e.target.value) }
                        : prev
                    )
                  }
                >
                  <option value={1}>核心主线线索</option>
                  <option value={2}>重要支线线索</option>
                  <option value={3}>普通细节伏笔</option>
                </select>
              </div>

              <div className="dcs-fs__field">
                <label className="dcs-fs__label" htmlFor="fs-desc">
                  详细说明
                </label>
                <textarea
                  id="fs-desc"
                  className="dcs-fs__textarea"
                  placeholder="记录埋设意图、关键细节及预计如何回收…"
                  value={drawerDraft.description}
                  onChange={(e) =>
                    setDrawerDraft((prev) =>
                      prev ? { ...prev, description: e.target.value } : prev
                    )
                  }
                />
              </div>
            </div>

            <div className="dcs-fs__drawer-footer">
              <div>
                {activeDeleteRecord ? (
                  <Button
                    variant="danger"
                    disabled={saving}
                    onClick={() => setDeleteTarget(activeDeleteRecord)}
                  >
                    删除
                  </Button>
                ) : null}
              </div>

              <div style={{ display: "flex", gap: 8 }}>
                <Button
                  variant="secondary"
                  disabled={saving}
                  onClick={() => setDrawerDraft(null)}
                >
                  取消
                </Button>
                <Button
                  variant="primary"
                  disabled={saving}
                  onClick={() => void handleSaveDrawer()}
                >
                  {saving ? "保存中…" : "保存"}
                </Button>
              </div>
            </div>
          </aside>
        </div>
      ) : null}

      {/* Delete Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        title="确认删除伏笔"
        maxWidth={400}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        footer={
          <>
            <Button
              variant="secondary"
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? "删除中…" : "确认删除"}
            </Button>
          </>
        }
      >
        <p style={{ margin: 0, color: "var(--text-secondary)", lineHeight: 1.6 }}>
          确定要删除伏笔「{deleteTarget?.title}」吗？删除后将不再出现在伏笔列表中。
        </p>
      </Modal>
    </div>
  );
}
