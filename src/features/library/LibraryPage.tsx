import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, SegmentedControl } from "../../design-system/components";
import { usePlatform } from "../../design-system/hooks/usePlatform";
import {
  createProject,
  importLegacyNovel,
  listProjects,
  restoreProject,
  softDeleteProject,
  updateProject,
} from "../../services/ipc/workspace";
import type {
  CreateProjectInput,
  ProjectRecord,
  UpdateProjectInput,
} from "../../services/ipc/types";
import { useToastStore } from "../../stores/useToastStore";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import { BookCard } from "./BookCard";
import { CreateBookModal } from "./CreateBookModal";
import { ImportBookWizard } from "./ImportBookWizard";
import "./library.css";

type LibraryFilter =
  | "all"
  | "recent"
  | "ongoing"
  | "completed"
  | "archived"
  | "trash";

type SortMode = "updated" | "created" | "words" | "title";
type ViewMode = "grid" | "list";

const FILTER_ITEMS: { value: LibraryFilter; label: string }[] = [
  { value: "all", label: "全部作品" },
  { value: "recent", label: "最近编辑" },
  { value: "ongoing", label: "连载中" },
  { value: "completed", label: "已完结" },
  { value: "archived", label: "归档" },
  { value: "trash", label: "回收站" },
];

export interface LibraryPageProps {
  onOpenBook: (bookId: string) => void;
  onOpenSettings: (tab?: string) => void;
  onOpenVault?: () => void;
}

export function LibraryPage({
  onOpenBook,
  onOpenSettings,
  onOpenVault,
}: LibraryPageProps) {
  const { isMac, isWindows, format } = usePlatform();
  const hasAvailableUpdate = useWorkspaceStore((s) => s.hasAvailableUpdate);
  const pushToast = useToastStore((s) => s.pushToast);

  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [search, setSearch] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("updated");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [createOpen, setCreateOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectRecord | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const reload = useCallback(async () => {
    try {
      const list = await listProjects(true);
      setProjects(list);
    } catch (err) {
      pushToast(`加载书库失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const counts = useMemo(() => {
    const active = projects.filter((p) => p.deleted_at === null);
    const weekAgo = Date.now() - 7 * 86_400_000;
    return {
      all: active.filter((p) => p.status !== "archived").length,
      recent: active.filter((p) => p.updated_at >= weekAgo).length,
      ongoing: active.filter((p) => p.status === "ongoing").length,
      completed: active.filter((p) => p.status === "completed").length,
      archived: active.filter((p) => p.status === "archived").length,
      trash: projects.filter((p) => p.deleted_at !== null).length,
    };
  }, [projects]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const weekAgo = Date.now() - 7 * 86_400_000;
    const base = projects.filter((p) => {
      if (filter === "trash") return p.deleted_at !== null;
      if (p.deleted_at !== null) return false;
      if (filter === "all") return p.status !== "archived";
      if (filter === "recent") return p.updated_at >= weekAgo;
      return p.status === filter;
    });
    const searched = q
      ? base.filter(
          (p) =>
            p.title.toLowerCase().includes(q) ||
            p.genre.toLowerCase().includes(q)
        )
      : base;
    return [...searched].sort((a, b) => {
      if (sortMode === "created") return b.created_at - a.created_at;
      if (sortMode === "words") return b.word_count - a.word_count;
      if (sortMode === "title") return a.title.localeCompare(b.title, "zh-CN");
      return b.updated_at - a.updated_at;
    });
  }, [projects, filter, search, sortMode]);

  const handleCreate = async (input: CreateProjectInput) => {
    const created = await createProject(input);
    await reload();
    if (input.init_first_chapter !== false) {
      onOpenBook(created.id);
    } else {
      pushToast(`已创建《${created.title}》`);
    }
  };

  const handleUpdate = async (input: UpdateProjectInput) => {
    await updateProject(input);
    await reload();
    pushToast("已更新书目信息");
  };

  const handleToggleArchive = async (project: ProjectRecord) => {
    const nextStatus = project.status === "archived" ? "ongoing" : "archived";
    await updateProject({ id: project.id, status: nextStatus });
    await reload();
    pushToast(nextStatus === "archived" ? "已归档作品" : "已恢复至连载中");
  };

  const handleSoftDelete = async (project: ProjectRecord) => {
    await softDeleteProject(project.id);
    await reload();
    pushToast(`已将《${project.title}》移入回收站`, {
      actionLabel: "撤销",
      onAction: () => {
        void restoreProject(project.id).then(reload);
      },
    });
  };

  const handleRestore = async (project: ProjectRecord) => {
    await restoreProject(project.id);
    await reload();
    pushToast(`已恢复《${project.title}》`);
  };

  const handleImport = async (payload: {
    title: string;
    genre: string;
    rawText: string;
  }) => {
    const created = await createProject({
      title: payload.title,
      genre: payload.genre,
      init_first_chapter: false,
    });
    const [chCount] = await importLegacyNovel(created.id, payload.rawText);
    await reload();
    pushToast(`已导入《${created.title}》（${chCount} 章）`);
    onOpenBook(created.id);
  };

  const currentTitle =
    FILTER_ITEMS.find((i) => i.value === filter)?.label ?? "全部作品";

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", height: "100%" }}>
      <header
        data-tauri-drag-region
        className={`dcs-topbar ${isMac ? "dcs-topbar--mac" : ""} ${isWindows ? "dcs-topbar--win" : ""}`}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 13.5, fontWeight: 600 }}>书库</span>
          <span style={{ color: "var(--text-tertiary)" }}>·</span>
          <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>
            {currentTitle}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input
            className="dcs-input"
            style={{ width: 190, height: 28, padding: "0 10px", fontSize: 12 }}
            placeholder="搜索作品或题材…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            className="dcs-select"
            style={{ width: 108, height: 28, padding: "0 8px", fontSize: 12 }}
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as SortMode)}
          >
            <option value="updated">最近编辑</option>
            <option value="created">创建时间</option>
            <option value="words">总字数</option>
            <option value="title">书名</option>
          </select>
          <SegmentedControl
            ariaLabel="视图切换"
            value={viewMode}
            onChange={setViewMode}
            options={[
              { value: "grid", label: "网格" },
              { value: "list", label: "列表" },
            ]}
          />
          {onOpenVault ? (
            <Button variant="secondary" size="sm" onClick={onOpenVault}>
              资料库
            </Button>
          ) : null}
        </div>
      </header>

      <div style={{ flex: 1, display: "flex", minHeight: 0, overflow: "hidden" }}>
        <aside
          style={{
            width: "var(--library-sidebar-width)",
            flexShrink: 0,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            padding: "14px 10px",
            background: "var(--bg-sidebar)",
            backdropFilter: "var(--glass-blur)",
            borderRight: "1px solid var(--border-subtle)",
          }}
        >
          <nav style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {FILTER_ITEMS.map((item) => {
              const active = filter === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setFilter(item.value)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    border: "none",
                    borderRadius: 7,
                    padding: "7px 10px",
                    background: active ? "var(--bg-active)" : "transparent",
                    color: active ? "var(--text-primary)" : "var(--text-secondary)",
                    fontWeight: active ? 600 : 400,
                    fontSize: 12.5,
                  }}
                >
                  <span>{item.label}</span>
                  <span style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>
                    {counts[item.value]}
                  </span>
                </button>
              );
            })}
          </nav>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              paddingTop: 12,
              borderTop: "1px solid var(--border-subtle)",
            }}
          >
            <Button
              variant="ghost"
              size="sm"
              style={{ justifyContent: "flex-start" }}
              onClick={() => setImportOpen(true)}
            >
              ⤓ 导入已有书稿
            </Button>
            <Button
              variant="ghost"
              size="sm"
              style={{ justifyContent: "space-between" }}
              onClick={() => onOpenSettings("appearance")}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span>⚙ 设置</span>
                {hasAvailableUpdate ? (
                  <span className="dcs-dot dcs-dot--red" title="发现新版本" />
                ) : null}
              </span>
              <span className="dcs-kbd">{format({ mod: true, key: "," })}</span>
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setEditingProject(null);
                setCreateOpen(true);
              }}
            >
              + 新建作品
            </Button>
          </div>
        </aside>

        <main style={{ flex: 1, overflowY: "auto", padding: "24px 28px" }}>
          {loading ? (
            <div
              aria-label="正在加载书库"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))",
                gap: 18,
              }}
            >
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="dcs-skeleton-card">
                  <div
                    className="dcs-skeleton"
                    style={{ height: 158, borderRadius: 8 }}
                  />
                  <div
                    className="dcs-skeleton"
                    style={{ height: 15, width: "68%" }}
                  />
                  <div
                    className="dcs-skeleton"
                    style={{ height: 12, width: "48%" }}
                  />
                  <div
                    className="dcs-skeleton"
                    style={{ height: 2, width: "100%", borderRadius: 999 }}
                  />
                </div>
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div
              style={{
                height: "100%",
                minHeight: 320,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 14,
                color: "var(--text-tertiary)",
              }}
            >
              <div style={{ fontSize: 14, color: "var(--text-secondary)" }}>
                {filter === "trash"
                  ? "回收站是空的"
                  : "这里还没有作品，开始写下第一个故事吧"}
              </div>
              {filter !== "trash" ? (
                <div style={{ display: "flex", gap: 10 }}>
                  <Button
                    variant="primary"
                    onClick={() => {
                      setEditingProject(null);
                      setCreateOpen(true);
                    }}
                  >
                    + 新建作品
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => setImportOpen(true)}
                  >
                    导入已有书稿
                  </Button>
                </div>
              ) : null}
            </div>
          ) : viewMode === "grid" ? (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))",
                gap: 18,
              }}
            >
              {filtered.map((p) => (
                <BookCard
                  key={p.id}
                  project={p}
                  isTrash={filter === "trash"}
                  onOpen={onOpenBook}
                  onEdit={(proj) => {
                    setEditingProject(proj);
                    setCreateOpen(true);
                  }}
                  onToggleArchive={(proj) => void handleToggleArchive(proj)}
                  onSoftDelete={(proj) => void handleSoftDelete(proj)}
                  onRestore={(proj) => void handleRestore(proj)}
                />
              ))}
            </div>
          ) : (
            <div
              style={{
                border: "1px solid var(--border-subtle)",
                borderRadius: 12,
                overflow: "hidden",
                background: "var(--bg-card)",
              }}
            >
              {filtered.map((p) => (
                <div
                  key={p.id}
                  onClick={() => {
                    if (filter !== "trash") onOpenBook(p.id);
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "12px 16px",
                    borderBottom: "1px solid var(--border-subtle)",
                    cursor: filter === "trash" ? "default" : "pointer",
                    gap: 16,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                      {p.title}
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>
                      {p.genre} · {p.chapter_count} 章 ·{" "}
                      {p.word_count.toLocaleString()} 字
                    </div>
                  </div>
                  <div
                    style={{ display: "flex", gap: 6 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {filter === "trash" ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void handleRestore(p)}
                      >
                        恢复作品
                      </Button>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setEditingProject(p);
                            setCreateOpen(true);
                          }}
                        >
                          编辑
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void handleSoftDelete(p)}
                        >
                          删除
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </main>
      </div>

      <CreateBookModal
        open={createOpen}
        editingProject={editingProject}
        onClose={() => {
          setCreateOpen(false);
          setEditingProject(null);
        }}
        onCreate={handleCreate}
        onUpdate={handleUpdate}
      />

      <ImportBookWizard
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onConfirmImport={handleImport}
      />
    </div>
  );
}
