import { useEffect, useMemo, useState } from "react";
import { usePlatform } from "../design-system/hooks/usePlatform";
import { useTheme } from "../design-system/hooks/useTheme";
import {
  listChapters,
  listProjects,
  searchBeatsFts,
  searchResearchNotes,
} from "../services/ipc/workspace";
import type {
  ChapterRecord,
  FtsSearchHit,
  ProjectRecord,
  ResearchSearchHit,
} from "../services/ipc/types";
import { useToastStore } from "../stores/useToastStore";
import { useWorkspaceStore } from "../stores/useWorkspaceStore";
import type { AppRoute } from "./router";

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  sublabel?: string;
  shortcut?: string;
  onSelect: () => void;
}

export function CommandPalette({
  open,
  activeBookId,
  activeSection,
  onClose,
  onNavigate,
}: {
  open: boolean;
  activeBookId: string | null;
  activeSection?: string;
  onClose: () => void;
  onNavigate: (route: AppRoute) => void;
}) {
  const { format } = usePlatform();
  const { theme, setTheme } = useTheme();
  const pushToast = useToastStore((s) => s.pushToast);
  const toggleZenMode = useWorkspaceStore((s) => s.toggleZenMode);
  const setActiveChapter = useWorkspaceStore((s) => s.setActiveChapter);
  const setAnchorBeat = useWorkspaceStore((s) => s.setAnchorBeat);
  const openVaultNoteInInspector = useWorkspaceStore(
    (s) => s.openVaultNoteInInspector
  );
  const setFocusedVaultNoteId = useWorkspaceStore(
    (s) => s.setFocusedVaultNoteId
  );

  const [query, setQuery] = useState("");
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [activeChapters, setActiveChapters] = useState<ChapterRecord[]>([]);
  const [chapterIndex, setChapterIndex] = useState<Map<string, ChapterRecord>>(
    new Map()
  );
  const [hits, setHits] = useState<FtsSearchHit[]>([]);
  const [researchHits, setResearchHits] = useState<ResearchSearchHit[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIndex(0);
    let cancelled = false;
    void (async () => {
      try {
        const projs = await listProjects(false);
        if (cancelled) return;
        setProjects(projs);
        const map = new Map<string, ChapterRecord>();
        let currentBookChapters: ChapterRecord[] = [];
        for (const p of projs) {
          const chs = await listChapters(p.id);
          if (cancelled) return;
          for (const ch of chs) {
            map.set(ch.id, ch);
          }
          if (activeBookId && p.id === activeBookId) {
            currentBookChapters = chs;
          }
        }
        setChapterIndex(map);
        setActiveChapters(currentBookChapters);
      } catch (err) {
        if (!cancelled) {
          pushToast(
            `加载命令面板数据失败：${err instanceof Error ? err.message : String(err)}`,
            { tone: "error" }
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, activeBookId, pushToast]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setHits([]);
      setResearchHits([]);
      return;
    }
    const timer = setTimeout(() => {
      void searchBeatsFts(activeBookId ?? "", trimmed, 8)
        .then(setHits)
        .catch(() => setHits([]));
      void searchResearchNotes(activeBookId, trimmed, null, 6)
        .then(setResearchHits)
        .catch(() => setResearchHits([]));
    }, 120);
    return () => clearTimeout(timer);
  }, [open, query, activeBookId]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteItem[] = [];

    for (const hit of hits) {
      const ch = chapterIndex.get(hit.chapter_id);
      const targetBookId = ch?.project_id ?? activeBookId;
      const proj = targetBookId
        ? projects.find((p) => p.id === targetBookId)
        : undefined;
      list.push({
        id: `hit_${hit.beat_id}`,
        group: "正文命中",
        label: ch ? ch.title : "命中章节",
        sublabel: proj
          ? `${proj.title} · ${ch?.volume_name ?? ""}`
          : ch?.volume_name ?? "",
        onSelect: () => {
          if (targetBookId) {
            setActiveChapter(hit.chapter_id);
            setAnchorBeat(hit.beat_id);
            onNavigate({ name: "book", bookId: targetBookId, section: "write" });
          }
          onClose();
        },
      });
    }

    const isWriteContext =
      Boolean(activeBookId) &&
      (activeSection === "write" ||
        (typeof window !== "undefined" &&
          window.location.pathname.endsWith("/write")));

    for (const rh of researchHits) {
      const note = rh.note;
      const scopeLabel = note.scope === "GLOBAL" ? "通用" : "本书";
      const sourceLabel =
        note.source_kind === "AI_DRAFT"
          ? "AI 草稿 · 建议核实"
          : note.source_kind === "WEB_FETCH"
            ? "网页来源"
            : "手写笔记";
      list.push({
        id: `rn_${note.id}`,
        group: "参考资料",
        label: note.title,
        sublabel: `${scopeLabel} · ${sourceLabel}${note.summary ? ` · ${note.summary.slice(0, 36)}` : ""}`,
        onSelect: () => {
          if (isWriteContext) {
            openVaultNoteInInspector(note.id);
          } else {
            setFocusedVaultNoteId(note.id);
            if (activeBookId) {
              onNavigate({
                name: "book",
                bookId: activeBookId,
                section: "vault",
              });
            } else {
              onNavigate({ name: "vault" });
            }
          }
          onClose();
        },
      });
    }

    for (const p of projects) {
      if (
        q &&
        !p.title.toLowerCase().includes(q) &&
        !p.genre.toLowerCase().includes(q)
      ) {
        continue;
      }
      list.push({
        id: `proj_${p.id}`,
        group: "作品",
        label: p.title,
        sublabel: `${p.genre} · ${p.chapter_count} 章`,
        onSelect: () => {
          onNavigate({ name: "book", bookId: p.id, section: "write" });
          onClose();
        },
      });
    }

    for (const c of activeChapters) {
      if (q && !c.title.toLowerCase().includes(q)) continue;
      list.push({
        id: `ch_${c.id}`,
        group: "当前作品章节",
        label: c.title,
        sublabel: c.volume_name,
        onSelect: () => {
          setActiveChapter(c.id);
          if (activeBookId) {
            onNavigate({ name: "book", bookId: activeBookId, section: "write" });
          }
          onClose();
        },
      });
    }

    const actions: PaletteItem[] = [
      {
        id: "cmd_vault",
        group: "快捷操作",
        label: "打开资料库",
        onSelect: () => {
          if (activeBookId) {
            onNavigate({ name: "book", bookId: activeBookId, section: "vault" });
          } else {
            onNavigate({ name: "vault" });
          }
          onClose();
        },
      },
      {
        id: "cmd_library",
        group: "快捷操作",
        label: "回到书库中心",
        onSelect: () => {
          onNavigate({ name: "library" });
          onClose();
        },
      },
      {
        id: "cmd_settings",
        group: "快捷操作",
        label: "打开设置中心",
        shortcut: format({ mod: true, key: "," }),
        onSelect: () => {
          onNavigate({ name: "settings", tab: "appearance" });
          onClose();
        },
      },
      {
        id: "cmd_zen",
        group: "快捷操作",
        label: "切换专注模式",
        shortcut: format({ mod: true, key: "." }),
        onSelect: () => {
          toggleZenMode();
          onClose();
        },
      },
      {
        id: "cmd_theme",
        group: "快捷操作",
        label: theme === "dark" ? "切换为浅色纸白" : "切换为深色墨黑",
        onSelect: () => {
          setTheme(theme === "dark" ? "light" : "dark");
          onClose();
        },
      },
    ];

    for (const act of actions) {
      if (!q || act.label.toLowerCase().includes(q)) {
        list.push(act);
      }
    }

    return list;
  }, [
    query,
    hits,
    researchHits,
    chapterIndex,
    projects,
    activeChapters,
    activeBookId,
    activeSection,
    theme,
    format,
    setTheme,
    toggleZenMode,
    setActiveChapter,
    setAnchorBeat,
    openVaultNoteInInspector,
    setFocusedVaultNoteId,
    onNavigate,
    onClose,
  ]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((i) => Math.min(items.length - 1, i + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter" && items[selectedIndex]) {
        e.preventDefault();
        items[selectedIndex]!.onSelect();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, items, selectedIndex, onClose]);

  if (!open) return null;

  return (
    <div
      className="dcs-modal-backdrop"
      style={{ alignItems: "flex-start", paddingTop: "12vh" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="dcs-modal" style={{ maxWidth: 560 }}>
        <div
          style={{
            padding: "12px 16px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            gap: 10,
          }}
        >
          <input
            autoFocus
            className="dcs-input"
            style={{
              background: "transparent",
              border: "none",
              boxShadow: "none",
              padding: "4px 0",
              fontSize: 14.5,
            }}
            placeholder="搜索正文、作品、章节或输入命令…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
          />
          <span className="dcs-kbd">Esc</span>
        </div>

        <div style={{ maxHeight: 360, overflowY: "auto", padding: 6 }}>
          {items.length === 0 ? (
            <div
              style={{
                padding: "24px 12px",
                textAlign: "center",
                fontSize: 12.5,
                color: "var(--text-tertiary)",
              }}
            >
              没有找到匹配结果
            </div>
          ) : (
            items.map((item, idx) => {
              const selected = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={item.onSelect}
                  style={{
                    width: "100%",
                    border: "none",
                    borderRadius: 8,
                    padding: "9px 12px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    textAlign: "left",
                    background: selected ? "var(--bg-active)" : "transparent",
                    color: "var(--text-primary)",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 500 }}>
                      {item.label}
                    </div>
                    {item.sublabel ? (
                      <div
                        style={{
                          fontSize: 11.5,
                          color: "var(--text-tertiary)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {item.sublabel}
                      </div>
                    ) : null}
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      flexShrink: 0,
                    }}
                  >
                    <span style={{ fontSize: 11, color: "var(--text-tertiary)" }}>
                      {item.group}
                    </span>
                    {item.shortcut ? (
                      <span className="dcs-kbd">{item.shortcut}</span>
                    ) : null}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
