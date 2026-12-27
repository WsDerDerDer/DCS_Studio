import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Modal,
  SegmentedControl,
} from "../../design-system/components";
import {
  SCENE_CONTINUITY_LABELS,
  type BeatRecord,
  type ChapterRecord,
  type UpdateBeatMetaInput,
} from "../../services/ipc/types";
import {
  createBeat,
  createChapter,
  listAllProjectBeats,
  listBeatsByChapter,
  listChapters,
  listEntities,
  mergeBeat,
  reorderBeat,
  softDeleteBeat,
  splitBeat,
  updateBeatMeta,
} from "../../services/ipc/workspace";
import { useToastStore } from "../../stores/useToastStore";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import { BeatCard, type OutlineEntityOption } from "./BeatCard";
import { BeatEditorDrawer } from "./BeatEditorDrawer";
import { fractionalKeyBetween } from "./sortKey";
import "./outline.css";

export interface OutlinePageProps {
  bookId: string;
  onOpenInWrite?: (chapterId: string, beatId?: string) => void;
}

type OutlineViewMode = "board" | "list";
type OutlineStatusFilter = "all" | "pending" | "written" | "flashback";

interface ConfirmState {
  kind: "merge" | "delete";
  beat: BeatRecord;
  nextBeat?: BeatRecord;
  chapterTitle: string;
}

function countCodePoints(text: string): number {
  return Array.from(text).length;
}

export function OutlinePage({ bookId, onOpenInWrite }: OutlinePageProps) {
  const pushToast = useToastStore((s) => s.pushToast);
  const setActiveChapter = useWorkspaceStore((s) => s.setActiveChapter);
  const setAnchorBeat = useWorkspaceStore((s) => s.setAnchorBeat);

  const [viewMode, setViewMode] = useState<OutlineViewMode>("board");
  const [statusFilter, setStatusFilter] = useState<OutlineStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [chapters, setChapters] = useState<ChapterRecord[]>([]);
  const [beatsByChapter, setBeatsByChapter] = useState<
    Record<string, BeatRecord[]>
  >({});
  const [entities, setEntities] = useState<OutlineEntityOption[]>([]);

  const [collapsedChapters, setCollapsedChapters] = useState<
    Record<string, boolean>
  >({});
  const [editingBeat, setEditingBeat] = useState<BeatRecord | null>(null);
  const [savingBeat, setSavingBeat] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);

  const [newChapterOpen, setNewChapterOpen] = useState(false);
  const [newChapterTitle, setNewChapterTitle] = useState("");
  const [newChapterVolume, setNewChapterVolume] = useState("第一卷");
  const [creatingChapter, setCreatingChapter] = useState(false);

  const entityMap = useMemo(() => {
    const map = new Map<string, OutlineEntityOption>();
    for (const ent of entities) {
      map.set(ent.id, ent);
    }
    return map;
  }, [entities]);

  const loadChapterBeats = useCallback(async (chapterId: string) => {
    const list = await listBeatsByChapter(chapterId);
    setBeatsByChapter((prev) => ({ ...prev, [chapterId]: list }));
    return list;
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const chList = await listChapters(bookId, false);
      setChapters(chList);

      const allBeats = await listAllProjectBeats(bookId);
      const map: Record<string, BeatRecord[]> = {};
      for (const ch of chList) {
        map[ch.id] = [];
      }
      for (const beat of allBeats) {
        if (!map[beat.chapter_id]) {
          map[beat.chapter_id] = [];
        }
        map[beat.chapter_id]!.push(beat);
      }
      setBeatsByChapter(map);

      try {
        const rawEntities = await listEntities(bookId);
        setEntities(
          rawEntities
            .filter((e) => !e.deleted_at)
            .map((e) => ({
              id: e.id,
              entity_type: e.entity_type,
              name: e.name,
            }))
        );
      } catch {
        // Optional enrichment: outline remains usable if entity lookup is unavailable.
        setEntities([]);
      }
    } catch (err) {
      pushToast(`加载大纲失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [bookId, pushToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const volumeGroups = useMemo(() => {
    const groups = new Map<string, ChapterRecord[]>();
    for (const ch of chapters) {
      const vol = ch.volume_name || "第一卷";
      const arr = groups.get(vol);
      if (arr) {
        arr.push(ch);
      } else {
        groups.set(vol, [ch]);
      }
    }
    return Array.from(groups.entries()).map(([volumeName, list]) => ({
      volumeName,
      chapters: list,
      totalWords: list.reduce((sum, ch) => sum + ch.word_count, 0),
    }));
  }, [chapters]);

  const matchesFilter = useCallback(
    (beat: BeatRecord, chapterTitle: string): boolean => {
      if (statusFilter === "pending" && beat.word_count > 0) return false;
      if (statusFilter === "written" && beat.word_count <= 0) return false;
      if (statusFilter === "flashback" && !beat.is_flashback) return false;

      const q = searchQuery.trim().toLowerCase();
      if (!q) return true;
      const povName = beat.pov_entity_id
        ? entityMap.get(beat.pov_entity_id)?.name ?? ""
        : "";
      const locName = beat.location_entity_id
        ? entityMap.get(beat.location_entity_id)?.name ?? ""
        : "";
      const haystack = [
        chapterTitle,
        beat.title,
        beat.intent,
        povName,
        locName,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    },
    [entityMap, searchQuery, statusFilter]
  );

  const handleOpenInWrite = useCallback(
    (chapterId: string, beatId?: string) => {
      setActiveChapter(chapterId);
      setAnchorBeat(beatId ?? null);
      if (onOpenInWrite) {
        onOpenInWrite(chapterId, beatId);
      } else {
        pushToast("已定位到目标场景，请切换至「写作」视图继续创作。");
      }
    },
    [onOpenInWrite, pushToast, setActiveChapter, setAnchorBeat]
  );

  const handleAddChapter = async () => {
    const title = newChapterTitle.trim() || `第 ${chapters.length + 1} 章`;
    const volumeName = newChapterVolume.trim() || "第一卷";
    setCreatingChapter(true);
    try {
      const created = await createChapter({
        project_id: bookId,
        volume_name: volumeName,
        title,
      });
      await loadAll();
      setNewChapterOpen(false);
      setNewChapterTitle("");
      pushToast(`已创建「${created.title}」`);
    } catch (err) {
      pushToast(`新建章节失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCreatingChapter(false);
    }
  };

  const handleQuickFirstChapter = async () => {
    setBusy(true);
    try {
      const created = await createChapter({
        project_id: bookId,
        volume_name: "第一卷",
        title: "第一章",
      });
      await createBeat({
        chapter_id: created.id,
        title: "开篇场景",
        intent: "交代核心人物、当前处境与开场冲突。",
      });
      await loadAll();
      pushToast("已为你创建第一章与首个场景。");
    } catch (err) {
      pushToast(`创建失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAddBeat = async (chapter: ChapterRecord) => {
    setBusy(true);
    try {
      const existing = beatsByChapter[chapter.id] ?? [];
      const created = await createBeat({
        chapter_id: chapter.id,
        title: `场景 ${existing.length + 1}`,
        intent: "",
      });
      await loadChapterBeats(chapter.id);
      setEditingBeat(created);
      pushToast("已新增场景");
    } catch (err) {
      pushToast(`新增场景失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleMoveBeat = async (
    chapterId: string,
    beat: BeatRecord,
    direction: "up" | "down"
  ) => {
    const list = beatsByChapter[chapterId] ?? [];
    const idx = list.findIndex((b) => b.id === beat.id);
    if (idx < 0) return;

    const targetIdx = direction === "up" ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= list.length) return;

    const prevKey =
      direction === "up"
        ? list[targetIdx - 1]?.sort_key ?? null
        : list[targetIdx]?.sort_key ?? null;
    const nextKey =
      direction === "up"
        ? list[targetIdx]?.sort_key ?? null
        : list[targetIdx + 1]?.sort_key ?? null;
    const newSortKey = fractionalKeyBetween(prevKey, nextKey);

    setBusy(true);
    try {
      await reorderBeat(beat.id, null, newSortKey);
      await loadChapterBeats(chapterId);
      pushToast(direction === "up" ? "已上移场景" : "已下移场景");
    } catch (err) {
      pushToast(`调整顺序失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSplitBeat = async (beat: BeatRecord) => {
    const totalCp = countCodePoints(beat.content);
    if (totalCp < 2) {
      pushToast("当前场景正文不足 2 个字，暂时无法拆分。");
      return;
    }
    const splitCp = Math.floor(totalCp / 2);
    setBusy(true);
    try {
      await splitBeat(beat.id, splitCp);
      await loadChapterBeats(beat.chapter_id);
      pushToast("已从正文中点拆分为两个场景");
    } catch (err) {
      pushToast(`拆分场景失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmAction = async () => {
    if (!confirmState) return;
    setBusy(true);
    try {
      if (confirmState.kind === "merge" && confirmState.nextBeat) {
        await mergeBeat(confirmState.beat.id, confirmState.nextBeat.id, "\n");
        await loadChapterBeats(confirmState.beat.chapter_id);
        if (
          editingBeat?.id === confirmState.beat.id ||
          editingBeat?.id === confirmState.nextBeat.id
        ) {
          setEditingBeat(null);
        }
        pushToast("已合并两个相邻场景");
      } else if (confirmState.kind === "delete") {
        await softDeleteBeat(confirmState.beat.id);
        await loadAll();
        if (editingBeat?.id === confirmState.beat.id) {
          setEditingBeat(null);
        }
        pushToast("已删除该场景");
      }
      setConfirmState(null);
    } catch (err) {
      pushToast(
        `${confirmState.kind === "merge" ? "合并" : "删除"}失败：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSaveBeatMeta = async (input: UpdateBeatMetaInput) => {
    setSavingBeat(true);
    try {
      const updated = await updateBeatMeta(input);
      await loadChapterBeats(updated.chapter_id);
      setEditingBeat(updated);
      pushToast("已保存场景大纲");
    } catch (err) {
      pushToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingBeat(false);
    }
  };

  const activeChapterTitleForDrawer = useMemo(() => {
    if (!editingBeat) return "";
    return chapters.find((c) => c.id === editingBeat.chapter_id)?.title ?? "";
  }, [chapters, editingBeat]);

  const totalBeatsCount = useMemo(
    () =>
      Object.values(beatsByChapter).reduce((sum, list) => sum + list.length, 0),
    [beatsByChapter]
  );

  const existingVolumeNames = useMemo(() => {
    const names = Array.from(
      new Set(chapters.map((c) => c.volume_name || "第一卷"))
    );
    return names.length > 0 ? names : ["第一卷"];
  }, [chapters]);

  const toggleCollapse = (chapterId: string) => {
    setCollapsedChapters((prev) => ({
      ...prev,
      [chapterId]: !prev[chapterId],
    }));
  };

  return (
    <div className="dcs-outline">
      <div className="dcs-outline__toolbar">
        <div className="dcs-outline__toolbar-group">
          <SegmentedControl<OutlineViewMode>
            ariaLabel="大纲视图切换"
            value={viewMode}
            onChange={setViewMode}
            options={[
              { value: "board", label: "按卷泳道" },
              { value: "list", label: "按章列表" },
            ]}
          />
          <span style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
            共 {chapters.length} 章 · {totalBeatsCount} 个场景
          </span>
        </div>

        <div className="dcs-outline__toolbar-group">
          <input
            type="search"
            className="dcs-outline__search"
            placeholder="搜索章节、场景、大纲或人物…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="搜索大纲"
          />
          <select
            className="dcs-select dcs-outline__filter-select"
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as OutlineStatusFilter)
            }
            aria-label="筛选场景状态"
          >
            <option value="all">全部场景</option>
            <option value="pending">仅看待写</option>
            <option value="written">仅看已写</option>
            <option value="flashback">仅看回忆</option>
          </select>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setNewChapterVolume(existingVolumeNames[existingVolumeNames.length - 1] ?? "第一卷");
              setNewChapterTitle(`第 ${chapters.length + 1} 章`);
              setNewChapterOpen(true);
            }}
          >
            + 新建章节
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="dcs-outline__empty">
          <div className="dcs-outline__empty-desc">正在加载大纲与场景…</div>
        </div>
      ) : chapters.length === 0 ? (
        <div className="dcs-outline__empty">
          <h2 className="dcs-outline__empty-title">还没有章节大纲</h2>
          <p className="dcs-outline__empty-desc">
            在这里按卷与章节规划每一个场景的起承转合，排好顺序后即可一键进入沉浸写作。
          </p>
          <Button
            variant="primary"
            onClick={handleQuickFirstChapter}
            disabled={busy}
          >
            + 新建第一章
          </Button>
        </div>
      ) : viewMode === "board" ? (
        <div className="dcs-outline__body">
          {volumeGroups.map((group) => (
            <section
              key={group.volumeName}
              className="dcs-outline__volume"
              aria-label={group.volumeName}
            >
              <div className="dcs-outline__volume-header">
                <h2 className="dcs-outline__volume-title">
                  {group.volumeName}
                </h2>
                <span className="dcs-outline__volume-meta">
                  {group.chapters.length} 章 ·{" "}
                  {group.totalWords.toLocaleString()} 字
                </span>
              </div>

              <div className="dcs-outline__lanes">
                {group.chapters.map((chapter) => {
                  const allBeats = beatsByChapter[chapter.id] ?? [];
                  const visibleBeats = allBeats.filter((b) =>
                    matchesFilter(b, chapter.title)
                  );
                  const target = Math.max(1, chapter.target_word_count || 3000);
                  const pct = Math.min(
                    100,
                    Math.round((chapter.word_count / target) * 100)
                  );

                  return (
                    <div key={chapter.id} className="dcs-outline__lane">
                      <div className="dcs-outline__lane-header">
                        <div className="dcs-outline__lane-title">
                          {chapter.title}
                        </div>
                        <div className="dcs-outline__lane-stats">
                          <span>
                            {chapter.word_count.toLocaleString()} /{" "}
                            {target.toLocaleString()} 字
                          </span>
                          <span>{allBeats.length} 场</span>
                        </div>
                        <div className="dcs-progress">
                          <div
                            className="dcs-progress__fill"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>

                      <div className="dcs-outline__lane-list">
                        {visibleBeats.length === 0 ? (
                          <div className="dcs-outline__lane-empty">
                            {allBeats.length === 0
                              ? "本章暂无场景"
                              : "无匹配筛选条件的场景"}
                          </div>
                        ) : (
                          visibleBeats.map((beat) => {
                            const realIndex = allBeats.findIndex(
                              (x) => x.id === beat.id
                            );
                            const nextBeat = allBeats[realIndex + 1];
                            return (
                              <BeatCard
                                key={beat.id}
                                beat={beat}
                                index={realIndex}
                                totalInChapter={allBeats.length}
                                selected={editingBeat?.id === beat.id}
                                povName={
                                  beat.pov_entity_id
                                    ? entityMap.get(beat.pov_entity_id)?.name ??
                                      null
                                    : null
                                }
                                locationName={
                                  beat.location_entity_id
                                    ? entityMap.get(beat.location_entity_id)
                                        ?.name ?? null
                                    : null
                                }
                                busy={busy}
                                onSelect={(b) => setEditingBeat(b)}
                                onMoveUp={(b) =>
                                  void handleMoveBeat(chapter.id, b, "up")
                                }
                                onMoveDown={(b) =>
                                  void handleMoveBeat(chapter.id, b, "down")
                                }
                                onSplit={(b) => void handleSplitBeat(b)}
                                onMergeNext={(b) => {
                                  if (!nextBeat) return;
                                  setConfirmState({
                                    kind: "merge",
                                    beat: b,
                                    nextBeat,
                                    chapterTitle: chapter.title,
                                  });
                                }}
                                onDelete={(b) =>
                                  setConfirmState({
                                    kind: "delete",
                                    beat: b,
                                    chapterTitle: chapter.title,
                                  })
                                }
                                onOpenInWrite={(b) =>
                                  handleOpenInWrite(chapter.id, b.id)
                                }
                              />
                            );
                          })
                        )}
                      </div>

                      <div className="dcs-outline__lane-footer">
                        <Button
                          variant="ghost"
                          size="sm"
                          style={{ width: "100%" }}
                          disabled={busy}
                          onClick={() => void handleAddBeat(chapter)}
                        >
                          + 新增场景
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="dcs-outline__body">
          <div className="dcs-outline__list">
            {chapters.map((chapter) => {
              const allBeats = beatsByChapter[chapter.id] ?? [];
              const visibleBeats = allBeats.filter((b) =>
                matchesFilter(b, chapter.title)
              );
              const isOpen = !collapsedChapters[chapter.id];
              const target = Math.max(1, chapter.target_word_count || 3000);
              const pct = Math.min(
                100,
                Math.round((chapter.word_count / target) * 100)
              );

              return (
                <section key={chapter.id} className="dcs-outline__accordion">
                  <button
                    type="button"
                    className="dcs-outline__accordion-header"
                    onClick={() => toggleCollapse(chapter.id)}
                  >
                    <div className="dcs-outline__accordion-left">
                      <span
                        className={`dcs-outline__chevron ${isOpen ? "is-open" : ""}`}
                      >
                        ▸
                      </span>
                      <span className="dcs-outline__accordion-title">
                        {chapter.title}
                      </span>
                      <span className="dcs-outline__accordion-vol">
                        {chapter.volume_name || "第一卷"}
                      </span>
                    </div>
                    <div className="dcs-outline__accordion-right">
                      <span className="dcs-outline__accordion-vol">
                        {allBeats.length} 场 ·{" "}
                        {chapter.word_count.toLocaleString()} /{" "}
                        {target.toLocaleString()} 字
                      </span>
                      <div className="dcs-outline__accordion-progress">
                        <div className="dcs-progress">
                          <div
                            className="dcs-progress__fill"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  </button>

                  {isOpen ? (
                    <div className="dcs-outline__accordion-body">
                      {visibleBeats.length === 0 ? (
                        <div className="dcs-outline__lane-empty">
                          {allBeats.length === 0
                            ? "本章暂无场景"
                            : "无匹配筛选条件的场景"}
                        </div>
                      ) : (
                        visibleBeats.map((beat) => {
                          const realIndex = allBeats.findIndex(
                            (x) => x.id === beat.id
                          );
                          const nextBeat = allBeats[realIndex + 1];
                          const povName = beat.pov_entity_id
                            ? entityMap.get(beat.pov_entity_id)?.name ?? null
                            : null;
                          const locName = beat.location_entity_id
                            ? entityMap.get(beat.location_entity_id)?.name ??
                              null
                            : null;

                          return (
                            <div
                              key={beat.id}
                              className={`dcs-outline__list-row ${editingBeat?.id === beat.id ? "is-selected" : ""}`}
                              role="button"
                              tabIndex={0}
                              onClick={() => setEditingBeat(beat)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  setEditingBeat(beat);
                                }
                              }}
                            >
                              <span className="dcs-beat-card__index">
                                #{realIndex + 1}
                              </span>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  minWidth: 0,
                                }}
                              >
                                <span className="dcs-beat-card__title">
                                  {beat.title || "未命名场景"}
                                </span>
                                {beat.is_flashback ? (
                                  <span
                                    className="dcs-dot dcs-dot--amber"
                                    title="回忆 / 倒叙"
                                  />
                                ) : null}
                              </div>
                              <div className="dcs-outline__list-intent">
                                {beat.intent.trim() || "点击补充大纲要点…"}
                              </div>
                              <div className="dcs-outline__list-meta">
                                <span className="dcs-beat-pill">
                                  {SCENE_CONTINUITY_LABELS[beat.continuity_mode]}
                                </span>
                                {povName ? (
                                  <span className="dcs-beat-pill">
                                    {povName}
                                  </span>
                                ) : null}
                                {locName ? (
                                  <span className="dcs-beat-pill">
                                    {locName}
                                  </span>
                                ) : null}
                                <span className="dcs-beat-card__words">
                                  {beat.word_count > 0
                                    ? `${beat.word_count.toLocaleString()} 字`
                                    : "待写"}
                                </span>
                              </div>
                              <div
                                className="dcs-beat-card__actions"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  className="dcs-beat-card__icon-btn"
                                  title="上移"
                                  disabled={busy || realIndex === 0}
                                  onClick={() =>
                                    void handleMoveBeat(chapter.id, beat, "up")
                                  }
                                >
                                  ↑
                                </button>
                                <button
                                  type="button"
                                  className="dcs-beat-card__icon-btn"
                                  title="下移"
                                  disabled={
                                    busy || realIndex >= allBeats.length - 1
                                  }
                                  onClick={() =>
                                    void handleMoveBeat(
                                      chapter.id,
                                      beat,
                                      "down"
                                    )
                                  }
                                >
                                  ↓
                                </button>
                                <button
                                  type="button"
                                  className="dcs-beat-card__icon-btn"
                                  title="拆分场景"
                                  disabled={busy}
                                  onClick={() => void handleSplitBeat(beat)}
                                >
                                  拆
                                </button>
                                <button
                                  type="button"
                                  className="dcs-beat-card__icon-btn"
                                  title="与下一场景合并"
                                  disabled={
                                    busy || realIndex >= allBeats.length - 1
                                  }
                                  onClick={() => {
                                    if (!nextBeat) return;
                                    setConfirmState({
                                      kind: "merge",
                                      beat,
                                      nextBeat,
                                      chapterTitle: chapter.title,
                                    });
                                  }}
                                >
                                  并
                                </button>
                                <button
                                  type="button"
                                  className="dcs-beat-card__icon-btn dcs-beat-card__icon-btn--danger"
                                  title="删除场景"
                                  disabled={busy}
                                  onClick={() =>
                                    setConfirmState({
                                      kind: "delete",
                                      beat,
                                      chapterTitle: chapter.title,
                                    })
                                  }
                                >
                                  删
                                </button>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() =>
                                    handleOpenInWrite(chapter.id, beat.id)
                                  }
                                >
                                  写作 ›
                                </Button>
                              </div>
                            </div>
                          );
                        })
                      )}
                      <div>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => void handleAddBeat(chapter)}
                        >
                          + 在本章新增场景
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </section>
              );
            })}
          </div>
        </div>
      )}

      <BeatEditorDrawer
        beat={editingBeat}
        chapterTitle={activeChapterTitleForDrawer}
        entities={entities}
        saving={savingBeat}
        onClose={() => setEditingBeat(null)}
        onSave={handleSaveBeatMeta}
        onOpenInWrite={(b) => handleOpenInWrite(b.chapter_id, b.id)}
      />

      <Modal
        open={newChapterOpen}
        title="新建章节"
        onClose={() => setNewChapterOpen(false)}
        maxWidth={420}
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => setNewChapterOpen(false)}
              disabled={creatingChapter}
            >
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() => void handleAddChapter()}
              disabled={creatingChapter}
            >
              {creatingChapter ? "创建中…" : "创建章节"}
            </Button>
          </>
        }
      >
        <div className="dcs-field">
          <label className="dcs-field__label" htmlFor="outline-new-ch-vol">
            所属卷名
          </label>
          <input
            id="outline-new-ch-vol"
            className="dcs-input"
            list="outline-volume-options"
            value={newChapterVolume}
            onChange={(e) => setNewChapterVolume(e.target.value)}
            placeholder="例如：第一卷"
          />
          <datalist id="outline-volume-options">
            {existingVolumeNames.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>
        <div className="dcs-field" style={{ marginBottom: 0 }}>
          <label className="dcs-field__label" htmlFor="outline-new-ch-title">
            章节标题
          </label>
          <input
            id="outline-new-ch-title"
            className="dcs-input"
            value={newChapterTitle}
            onChange={(e) => setNewChapterTitle(e.target.value)}
            placeholder="例如：第四章 风雪归途"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleAddChapter();
              }
            }}
          />
        </div>
      </Modal>

      <Modal
        open={Boolean(confirmState)}
        title={confirmState?.kind === "merge" ? "合并相邻场景" : "删除场景"}
        onClose={() => setConfirmState(null)}
        maxWidth={420}
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => setConfirmState(null)}
              disabled={busy}
            >
              取消
            </Button>
            <Button
              variant={confirmState?.kind === "delete" ? "danger" : "primary"}
              onClick={() => void handleConfirmAction()}
              disabled={busy}
            >
              {busy
                ? "处理中…"
                : confirmState?.kind === "merge"
                  ? "确认合并"
                  : "确认删除"}
            </Button>
          </>
        }
      >
        {confirmState?.kind === "merge" ? (
          <p style={{ margin: 0, lineHeight: 1.65, color: "var(--text-secondary)" }}>
            将「<strong>{confirmState.beat.title || "未命名场景"}</strong>」与「
            <strong>{confirmState.nextBeat?.title || "下一场景"}</strong>
            」合并为一个场景？正文内容会按顺序衔接保留。
          </p>
        ) : confirmState?.kind === "delete" ? (
          <p style={{ margin: 0, lineHeight: 1.65, color: "var(--text-secondary)" }}>
            确定要从「{confirmState.chapterTitle}」中移除场景「
            <strong>{confirmState.beat.title || "未命名场景"}</strong>」吗？
          </p>
        ) : null}
      </Modal>
    </div>
  );
}
