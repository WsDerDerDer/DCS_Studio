import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Modal, Toggle } from "../../design-system/components";
import type { BeatRecord, ChapterRecord } from "../../services/ipc/types";
import {
  listBeatsByChapter,
  listChapters,
  searchBeatsFts,
} from "../../services/ipc/workspace";
import { useToastStore } from "../../stores/useToastStore";
import {
  BIBLE_CATEGORY_FILTERS,
  deleteEntity,
  ENTITY_TYPE_OPTIONS,
  getEntityTypeLabel,
  getVisibleTags,
  isEntityPinned,
  listEntities,
  makeAttrPairId,
  matchesCategoryFilter,
  parseBaseAttrs,
  parseStringArray,
  serializeBaseAttrs,
  serializeTagsWithPin,
  upsertEntity,
  type BibleAttrPair,
  type BibleCategoryFilter,
  type EntityRecord,
  type EntityType,
} from "./bibleIpc";
import { buildSnippet, HighlightText } from "./highlightText";
import "./bible.css";

export interface BiblePageProps {
  bookId: string;
  onOpenInWrite: (chapterId: string, beatId?: string) => void;
}

interface EditorDraft {
  id: string;
  name: string;
  entityType: EntityType;
  isPinned: boolean;
  visibleTags: string[];
  aliases: string[];
  attrs: BibleAttrPair[];
  summary: string;
}

interface AppearanceHit {
  beatId: string;
  chapterId: string;
  chapterTitle: string;
  beatTitle: string;
  snippet: string;
}

type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";

function recordToDraft(record: EntityRecord): EditorDraft {
  const validTypes = ENTITY_TYPE_OPTIONS.map((o) => o.value);
  const entityType = validTypes.includes(record.entity_type as EntityType)
    ? (record.entity_type as EntityType)
    : "OTHER";
  return {
    id: record.id,
    name: record.name,
    entityType,
    isPinned: isEntityPinned(record.tags_json),
    visibleTags: getVisibleTags(record.tags_json),
    aliases: parseStringArray(record.aliases_json),
    attrs: parseBaseAttrs(record.base_attrs_json),
    summary: record.summary,
  };
}

function PinIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M9.828 1.172a1.5 1.5 0 0 1 2.122 0l2.878 2.878a1.5 1.5 0 0 1-.162 2.26l-2.34 1.872-.38 2.665a.75.75 0 0 1-1.273.424L8.2 8.8l-4.47 4.47a.75.75 0 1 1-1.06-1.06L7.14 7.74 4.67 5.27a.75.75 0 0 1 .424-1.273l2.665-.38 1.872-2.34a1.5 1.5 0 0 1 .197-.105Z" />
    </svg>
  );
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

export function BiblePage({ bookId, onOpenInWrite }: BiblePageProps) {
  const pushToast = useToastStore((s) => s.pushToast);

  const [entities, setEntities] = useState<EntityRecord[]>([]);
  const [chapters, setChapters] = useState<ChapterRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [category, setCategory] = useState<BibleCategoryFilter>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [draft, setDraft] = useState<EditorDraft | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [nameError, setNameError] = useState<string | null>(null);
  const [aliasInput, setAliasInput] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<EntityRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [appearances, setAppearances] = useState<AppearanceHit[]>([]);
  const [searchingAppearances, setSearchingAppearances] = useState(false);
  const [appearanceError, setAppearanceError] = useState<string | null>(null);
  const [appearanceCapped, setAppearanceCapped] = useState(false);

  const beatsCacheRef = useRef<Map<string, BeatRecord[]>>(new Map());
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftRef = useRef<EditorDraft | null>(null);
  draftRef.current = draft;

  const chapterMap = useMemo(() => {
    const map = new Map<string, ChapterRecord>();
    for (const ch of chapters) {
      map.set(ch.id, ch);
    }
    return map;
  }, [chapters]);

  // Initial load
  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    beatsCacheRef.current.clear();
    try {
      const [entRows, chRows] = await Promise.all([
        listEntities(bookId),
        listChapters(bookId, false),
      ]);
      setEntities(entRows);
      setChapters(chRows);
      setSelectedId((prev) => {
        if (prev && entRows.some((e) => e.id === prev)) return prev;
        return entRows[0]?.id ?? null;
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "加载设定集失败");
    } finally {
      setLoading(false);
    }
  }, [bookId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Clear pending autosave on unmount
  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
      }
    };
  }, []);

  // Category counts
  const categoryCounts = useMemo(() => {
    const counts: Record<BibleCategoryFilter, number> = {
      ALL: entities.length,
      CHARACTER: 0,
      LOCATION: 0,
      FACTION: 0,
      ITEM: 0,
      SYSTEM: 0,
    };
    for (const ent of entities) {
      if (ent.entity_type === "CHARACTER") counts.CHARACTER += 1;
      else if (ent.entity_type === "LOCATION") counts.LOCATION += 1;
      else if (ent.entity_type === "FACTION") counts.FACTION += 1;
      else if (ent.entity_type === "ITEM") counts.ITEM += 1;
      else counts.SYSTEM += 1;
    }
    return counts;
  }, [entities]);

  // Filtered & sorted list (pinned first, then name)
  const filteredEntities = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entities
      .filter((ent) => matchesCategoryFilter(ent.entity_type, category))
      .filter((ent) => {
        if (!q) return true;
        if (ent.name.toLowerCase().includes(q)) return true;
        if (ent.summary.toLowerCase().includes(q)) return true;
        const aliases = parseStringArray(ent.aliases_json);
        return aliases.some((a) => a.toLowerCase().includes(q));
      })
      .sort((a, b) => {
        const pinA = isEntityPinned(a.tags_json) ? 1 : 0;
        const pinB = isEntityPinned(b.tags_json) ? 1 : 0;
        if (pinA !== pinB) return pinB - pinA;
        return a.name.localeCompare(b.name, "zh-CN");
      });
  }, [entities, category, searchQuery]);

  // Sync draft whenever selectedId changes
  useEffect(() => {
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    if (!selectedId) {
      setDraft(null);
      setSaveState("idle");
      return;
    }
    const found = entities.find((e) => e.id === selectedId);
    if (!found) {
      setDraft(null);
      setSaveState("idle");
      return;
    }
    setDraft(recordToDraft(found));
    setAliasInput("");
    setNameError(null);
    setSaveState("saved");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  const persistDraft = useCallback(
    async (target: EditorDraft, silent = true) => {
      if (!target.name.trim()) {
        setNameError("设定名称不能为空，当前修改暂未保存");
        setSaveState("dirty");
        if (!silent) pushToast("请先填写设定名称");
        return;
      }
      setNameError(null);
      setSaveState("saving");
      try {
        const updated = await upsertEntity({
          id: target.id,
          project_id: bookId,
          entity_type: target.entityType,
          name: target.name.trim(),
          aliases_json: JSON.stringify(target.aliases),
          summary: target.summary,
          base_attrs_json: serializeBaseAttrs(target.attrs),
          tags_json: serializeTagsWithPin(target.visibleTags, target.isPinned),
        });
        setEntities((prev) =>
          prev.map((item) => (item.id === updated.id ? updated : item))
        );
        if (draftRef.current?.id === target.id) {
          setSaveState("saved");
        }
        if (!silent) {
          pushToast(`已保存「${updated.name}」`);
        }
      } catch (err) {
        setSaveState("error");
        pushToast(
          `保存失败：${err instanceof Error ? err.message : "请稍后重试"}`
        );
      }
    },
    [bookId, pushToast]
  );

  const scheduleAutosave = useCallback(
    (nextDraft: EditorDraft) => {
      setSaveState("dirty");
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
      }
      autosaveTimerRef.current = setTimeout(() => {
        void persistDraft(nextDraft, true);
      }, 900);
    },
    [persistDraft]
  );

  const updateDraft = useCallback(
    (updater: (prev: EditorDraft) => EditorDraft, immediate = false) => {
      setDraft((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        if (immediate) {
          if (autosaveTimerRef.current) {
            clearTimeout(autosaveTimerRef.current);
            autosaveTimerRef.current = null;
          }
          void persistDraft(next, true);
        } else {
          scheduleAutosave(next);
        }
        return next;
      });
    },
    [persistDraft, scheduleAutosave]
  );

  const handleCreateEntity = async () => {
    const defaultType: EntityType =
      category === "ALL" ? "CHARACTER" : category;
    const defaultName = `新${getEntityTypeLabel(defaultType)}`;
    try {
      const created = await upsertEntity({
        project_id: bookId,
        entity_type: defaultType,
        name: defaultName,
        aliases_json: "[]",
        summary: "",
        base_attrs_json: "{}",
        tags_json: "[]",
      });
      setEntities((prev) => [created, ...prev]);
      setSelectedId(created.id);
      setDraft(recordToDraft(created));
      setSaveState("saved");
      pushToast(`已创建「${created.name}」`);
    } catch (err) {
      pushToast(
        `创建失败：${err instanceof Error ? err.message : "请稍后重试"}`
      );
    }
  };

  const handleAddAlias = () => {
    const value = aliasInput.trim();
    if (!value || !draft) return;
    if (draft.aliases.includes(value)) {
      setAliasInput("");
      return;
    }
    updateDraft((prev) => ({ ...prev, aliases: [...prev.aliases, value] }), true);
    setAliasInput("");
  };

  const handleRemoveAlias = (alias: string) => {
    updateDraft(
      (prev) => ({
        ...prev,
        aliases: prev.aliases.filter((a) => a !== alias),
      }),
      true
    );
  };

  const handleAddAttr = () => {
    updateDraft((prev) => ({
      ...prev,
      attrs: [...prev.attrs, { id: makeAttrPairId(), key: "", value: "" }],
    }));
  };

  const handleChangeAttr = (
    id: string,
    field: "key" | "value",
    nextValue: string
  ) => {
    updateDraft((prev) => ({
      ...prev,
      attrs: prev.attrs.map((row) =>
        row.id === id ? { ...row, [field]: nextValue } : row
      ),
    }));
  };

  const handleRemoveAttr = (id: string) => {
    updateDraft(
      (prev) => ({
        ...prev,
        attrs: prev.attrs.filter((row) => row.id !== id),
      }),
      true
    );
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteEntity(deleteTarget.id);
      const remaining = entities.filter((e) => e.id !== deleteTarget.id);
      setEntities(remaining);
      if (selectedId === deleteTarget.id) {
        setSelectedId(remaining[0]?.id ?? null);
      }
      pushToast(`已删除「${deleteTarget.name}」`);
      setDeleteTarget(null);
    } catch (err) {
      pushToast(
        `删除失败：${err instanceof Error ? err.message : "请稍后重试"}`
      );
    } finally {
      setDeleting(false);
    }
  };

  // Appearance lookup using searchBeatsFts for name + aliases
  const searchTerms = useMemo(() => {
    if (!draft) return [];
    return Array.from(
      new Set([draft.name.trim(), ...draft.aliases.map((a) => a.trim())].filter(Boolean))
    );
  }, [draft]);

  const searchTermsKey = searchTerms.join("\u0000");

  useEffect(() => {
    if (!draft || searchTerms.length === 0) {
      setAppearances([]);
      setAppearanceError(null);
      setAppearanceCapped(false);
      setSearchingAppearances(false);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      setSearchingAppearances(true);
      setAppearanceError(null);
      setAppearanceCapped(false);
      void (async () => {
        try {
          const hitBatches = await Promise.all(
            searchTerms.map((term) => searchBeatsFts(bookId, term, 20))
          );
          if (cancelled) return;

          const capped = hitBatches.some((batch) => batch.length >= 20);
          setAppearanceCapped(capped);

          const uniqueHits = new Map<string, { beatId: string; chapterId: string }>();
          for (const batch of hitBatches) {
            for (const hit of batch) {
              if (!uniqueHits.has(hit.beat_id)) {
                uniqueHits.set(hit.beat_id, {
                  beatId: hit.beat_id,
                  chapterId: hit.chapter_id,
                });
              }
            }
          }

          const neededChapterIds = Array.from(
            new Set(Array.from(uniqueHits.values()).map((h) => h.chapterId))
          ).filter((cid) => !beatsCacheRef.current.has(cid));

          await Promise.all(
            neededChapterIds.map(async (cid) => {
              const beats = await listBeatsByChapter(cid).catch(() => []);
              beatsCacheRef.current.set(cid, beats);
            })
          );
          if (cancelled) return;

          const results: AppearanceHit[] = [];
          for (const hit of uniqueHits.values()) {
            const chapter = chapterMap.get(hit.chapterId);
            const beats = beatsCacheRef.current.get(hit.chapterId) ?? [];
            const beat = beats.find((b) => b.id === hit.beatId);
            results.push({
              beatId: hit.beatId,
              chapterId: hit.chapterId,
              chapterTitle: chapter?.title ?? "未命名章节",
              beatTitle: beat?.title ?? "场景",
              snippet: buildSnippet(beat?.content ?? beat?.intent ?? "", searchTerms),
            });
          }

          results.sort((a, b) => {
            const sortA = chapterMap.get(a.chapterId)?.sort_key ?? "";
            const sortB = chapterMap.get(b.chapterId)?.sort_key ?? "";
            return sortA.localeCompare(sortB);
          });

          setAppearances(results);
        } catch (err) {
          if (!cancelled) {
            setAppearances([]);
            setAppearanceCapped(false);
            setAppearanceError(
              `检索正文出场记录失败：${err instanceof Error ? err.message : "请稍后重试"}`
            );
          }
        } finally {
          if (!cancelled) {
            setSearchingAppearances(false);
          }
        }
      })();
    }, 320);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, draft?.id, searchTermsKey, chapterMap]);

  const activeEntityRecord = useMemo(
    () => entities.find((e) => e.id === selectedId) ?? null,
    [entities, selectedId]
  );

  const saveStatusText =
    saveState === "saving"
      ? "保存中…"
      : saveState === "dirty"
        ? "待保存"
        : saveState === "error"
          ? "保存失败"
          : "已保存";

  const saveDotClass =
    saveState === "saving" || saveState === "dirty"
      ? "dcs-dot dcs-dot--amber"
      : saveState === "error"
        ? "dcs-dot dcs-dot--red"
        : "dcs-dot dcs-dot--green";

  return (
    <div className="dcs-bible">
      {/* Left Column: Categories */}
      <aside className="dcs-bible__nav" aria-label="设定分类">
        <div className="dcs-bible__nav-header">
          <span className="dcs-bible__nav-title">设定集</span>
        </div>

        <nav className="dcs-bible__nav-list">
          {BIBLE_CATEGORY_FILTERS.map((item) => {
            const active = category === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`dcs-bible__nav-item ${active ? "is-active" : ""}`}
                onClick={() => setCategory(item.id)}
              >
                <span>{item.label}</span>
                <span className="dcs-bible__nav-count">
                  {categoryCounts[item.id]}
                </span>
              </button>
            );
          })}
        </nav>

        <div className="dcs-bible__nav-footer">
          <Button
            variant="primary"
            style={{ width: "100%" }}
            onClick={() => void handleCreateEntity()}
          >
            + 新建设定
          </Button>
        </div>
      </aside>

      {/* Middle Column: Search & List */}
      <section className="dcs-bible__list-col" aria-label="设定条目列表">
        <div className="dcs-bible__search-bar">
          <div className="dcs-bible__search-wrap">
            <SearchIcon className="dcs-bible__search-icon" />
            <input
              type="text"
              className="dcs-bible__search-input"
              placeholder="搜索名称、别名或简介…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery ? (
              <button
                type="button"
                className="dcs-bible__search-clear"
                aria-label="清空搜索"
                onClick={() => setSearchQuery("")}
              >
                ×
              </button>
            ) : null}
          </div>
        </div>

        <div className="dcs-bible__list">
          {loading ? (
            <div className="dcs-bible__empty-list">正在加载设定…</div>
          ) : loadError ? (
            <div className="dcs-bible__empty-list">
              <div className="dcs-bible__error-banner">{loadError}</div>
            </div>
          ) : filteredEntities.length === 0 ? (
            <div className="dcs-bible__empty-list">
              {searchQuery
                ? "没有匹配的设定条目"
                : "当前分类下还没有设定"}
              <div style={{ marginTop: 10 }}>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleCreateEntity()}
                >
                  + 新建设定
                </Button>
              </div>
            </div>
          ) : (
            filteredEntities.map((ent) => {
              const selected = ent.id === selectedId;
              const pinned = isEntityPinned(ent.tags_json);
              const aliases = parseStringArray(ent.aliases_json).slice(0, 3);
              return (
                <button
                  key={ent.id}
                  type="button"
                  className={`dcs-bible__card ${selected ? "is-selected" : ""}`}
                  onClick={() => setSelectedId(ent.id)}
                >
                  <div className="dcs-bible__card-top">
                    <div className="dcs-bible__card-name-row">
                      {pinned ? (
                        <PinIcon className="dcs-bible__pin-icon" />
                      ) : null}
                      <span className="dcs-bible__card-name">
                        {ent.name || "未命名设定"}
                      </span>
                    </div>
                    <span className="dcs-bible__type-badge">
                      {getEntityTypeLabel(ent.entity_type)}
                    </span>
                  </div>

                  {ent.summary.trim() ? (
                    <div className="dcs-bible__card-summary">{ent.summary}</div>
                  ) : (
                    <div
                      className="dcs-bible__card-summary"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      暂无简介
                    </div>
                  )}

                  {aliases.length > 0 ? (
                    <div className="dcs-bible__card-aliases">
                      {aliases.map((alias) => (
                        <span key={alias} className="dcs-bible__alias-mini">
                          {alias}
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

      {/* Right Column: Detail Editor */}
      <main className="dcs-bible__editor-col" aria-label="设定详情编辑">
        {!draft ? (
          <div className="dcs-bible__editor-empty">
            <div>选择左侧设定查看或编辑详情</div>
            <Button
              variant="secondary"
              onClick={() => void handleCreateEntity()}
            >
              + 新建设定
            </Button>
          </div>
        ) : (
          <div className="dcs-bible__editor-inner">
            <div className="dcs-bible__toolbar">
              <div className="dcs-bible__toolbar-left">
                <select
                  aria-label="设定分类"
                  className="dcs-bible__select"
                  value={draft.entityType}
                  onChange={(e) =>
                    updateDraft(
                      (prev) => ({
                        ...prev,
                        entityType: e.target.value as EntityType,
                      }),
                      true
                    )
                  }
                >
                  {ENTITY_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>

                <div className="dcs-bible__pin-toggle">
                  <Toggle
                    checked={draft.isPinned}
                    ariaLabel="置顶此设定"
                    onChange={(checked) =>
                      updateDraft(
                        (prev) => ({ ...prev, isPinned: checked }),
                        true
                      )
                    }
                  />
                  <span>置顶</span>
                </div>
              </div>

              <div className="dcs-bible__toolbar-right">
                <span className="dcs-bible__save-status">
                  <span className={saveDotClass} />
                  {saveStatusText}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={saveState === "saving"}
                  onClick={() => void persistDraft(draft, false)}
                >
                  保存
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => {
                    if (activeEntityRecord) setDeleteTarget(activeEntityRecord);
                  }}
                >
                  删除
                </Button>
              </div>
            </div>

            <div>
              <input
                type="text"
                className="dcs-bible__title-input"
                style={
                  nameError
                    ? {
                        borderBottomColor: "var(--semantic-red)",
                        boxShadow: "0 1px 0 0 var(--semantic-red-border)",
                      }
                    : undefined
                }
                aria-invalid={Boolean(nameError)}
                placeholder="输入设定名称…"
                value={draft.name}
                onChange={(e) => {
                  const value = e.target.value;
                  if (nameError && value.trim()) setNameError(null);
                  updateDraft((prev) => ({ ...prev, name: value }));
                }}
              />
              {nameError ? (
                <div
                  style={{
                    marginTop: 6,
                    fontSize: 12,
                    color: "var(--semantic-red)",
                  }}
                >
                  {nameError}
                </div>
              ) : null}
            </div>

            {/* Aliases */}
            <section className="dcs-bible__section">
              <div className="dcs-bible__section-header">
                <span className="dcs-bible__section-label">别名</span>
                <span className="dcs-bible__section-hint">
                  用于正文出场检索与称呼识别
                </span>
              </div>

              <div className="dcs-bible__chips-row">
                {draft.aliases.map((alias) => (
                  <span key={alias} className="dcs-bible__chip">
                    <span>{alias}</span>
                    <button
                      type="button"
                      className="dcs-bible__chip-remove"
                      aria-label={`移除别名 ${alias}`}
                      onClick={() => handleRemoveAlias(alias)}
                    >
                      ×
                    </button>
                  </span>
                ))}

                <div className="dcs-bible__alias-add">
                  <input
                    type="text"
                    className="dcs-bible__inline-input"
                    placeholder="添加别名，回车确认"
                    value={aliasInput}
                    onChange={(e) => setAliasInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddAlias();
                      }
                    }}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!aliasInput.trim()}
                    onClick={handleAddAlias}
                  >
                    添加
                  </Button>
                </div>
              </div>
            </section>

            {/* Structured Attributes */}
            <section className="dcs-bible__section">
              <div className="dcs-bible__section-header">
                <span className="dcs-bible__section-label">基础属性</span>
                <Button variant="ghost" size="sm" onClick={handleAddAttr}>
                  + 添加属性
                </Button>
              </div>

              <div className="dcs-bible__attrs-card">
                {draft.attrs.length === 0 ? (
                  <div className="dcs-bible__attrs-empty">
                    可自由添加键值对属性，如「年龄：24」「性格：冷静」。
                  </div>
                ) : (
                  draft.attrs.map((pair) => (
                    <div key={pair.id} className="dcs-bible__attr-row">
                      <input
                        type="text"
                        className="dcs-bible__attr-input dcs-bible__attr-input--key"
                        placeholder="属性名"
                        value={pair.key}
                        onChange={(e) =>
                          handleChangeAttr(pair.id, "key", e.target.value)
                        }
                      />
                      <input
                        type="text"
                        className="dcs-bible__attr-input"
                        placeholder="属性值"
                        value={pair.value}
                        onChange={(e) =>
                          handleChangeAttr(pair.id, "value", e.target.value)
                        }
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        aria-label="删除属性"
                        onClick={() => handleRemoveAttr(pair.id)}
                      >
                        ×
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </section>

            {/* Detailed Summary */}
            <section className="dcs-bible__section">
              <div className="dcs-bible__section-header">
                <span className="dcs-bible__section-label">详细设定说明</span>
                <span className="dcs-bible__section-hint">
                  停顿片刻自动保存
                </span>
              </div>
              <textarea
                className="dcs-bible__summary-area"
                placeholder="记录外貌、性格、过往经历、能力限制、人际关系或规则细节…"
                value={draft.summary}
                onChange={(e) =>
                  updateDraft((prev) => ({ ...prev, summary: e.target.value }))
                }
              />
            </section>

            {/* Appearance Lookup */}
            <section className="dcs-bible__section">
              <div className="dcs-bible__section-header">
                <span className="dcs-bible__section-label">
                  正文出场检索
                  {!searchingAppearances && appearances.length > 0
                    ? `（${appearances.length} 处）`
                    : ""}
                </span>
                <span className="dcs-bible__section-hint">
                  按名称及别名匹配正文片段
                </span>
              </div>

              {searchingAppearances ? (
                <div className="dcs-bible__appearance-empty">
                  正在检索正文中的出场片段…
                </div>
              ) : appearanceError ? (
                <div
                  className="dcs-bible__error-banner"
                  role="alert"
                  style={{ marginTop: 4 }}
                >
                  {appearanceError}
                </div>
              ) : appearances.length === 0 ? (
                <div className="dcs-bible__appearance-empty">
                  暂未在正文中找到「{draft.name || "当前设定"}」及其别名的出场记录。
                </div>
              ) : (
                <div className="dcs-bible__appearances">
                  {appearanceCapped ? (
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--text-tertiary)",
                        padding: "4px 2px 6px",
                      }}
                    >
                      当前展示前 20 条匹配片段，可输入更具体关键词缩小范围
                    </div>
                  ) : null}
                  {appearances.map((hit) => (
                    <button
                      key={hit.beatId}
                      type="button"
                      className="dcs-bible__appearance-item"
                      onClick={() => onOpenInWrite(hit.chapterId, hit.beatId)}
                    >
                      <div className="dcs-bible__appearance-meta">
                        <span className="dcs-bible__appearance-chapter">
                          {hit.chapterTitle} · {hit.beatTitle}
                        </span>
                        <span className="dcs-bible__appearance-jump">
                          跳转写作 ›
                        </span>
                      </div>
                      <div className="dcs-bible__appearance-snippet">
                        <HighlightText text={hit.snippet} terms={searchTerms} />
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      {/* Delete Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        title="确认删除设定"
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
          确定要删除设定「{deleteTarget?.name}」吗？删除后将不再出现在设定列表中。
        </p>
      </Modal>
    </div>
  );
}
