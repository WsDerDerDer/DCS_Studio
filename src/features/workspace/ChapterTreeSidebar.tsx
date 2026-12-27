import { useMemo, useState } from "react";
import { Button } from "../../design-system/components";
import type { BeatRecord, ChapterRecord } from "../../services/ipc/types";

export interface ChapterTreeSidebarProps {
  chapters: readonly ChapterRecord[];
  activeChapterId: string | null;
  activeChapterBeats: readonly BeatRecord[];
  onSelectChapter: (chapterId: string) => void;
  onSelectBeatAnchor: (beatId: string) => void;
  onCreateChapter: (volumeName: string) => void;
  onRenameChapter: (chapterId: string, title: string) => void;
  onMoveChapter: (chapterId: string, direction: "up" | "down") => void;
  onDeleteChapter: (chapterId: string) => void;
  busy?: boolean;
}

export function ChapterTreeSidebar({
  chapters,
  activeChapterId,
  activeChapterBeats,
  onSelectChapter,
  onSelectBeatAnchor,
  onCreateChapter,
  onRenameChapter,
  onMoveChapter,
  onDeleteChapter,
  busy = false,
}: ChapterTreeSidebarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [creatingVolume, setCreatingVolume] = useState(false);
  const [newVolumeName, setNewVolumeName] = useState("");

  const grouped = useMemo(() => {
    const map = new Map<string, ChapterRecord[]>();
    for (const ch of chapters) {
      const vol = ch.volume_name || "第一卷";
      const list = map.get(vol) ?? [];
      list.push(ch);
      map.set(vol, list);
    }
    return Array.from(map.entries());
  }, [chapters]);

  const currentVolume =
    chapters.find((c) => c.id === activeChapterId)?.volume_name ??
    grouped[0]?.[0] ??
    "第一卷";

  const commitRename = (chapterId: string, fallback: string) => {
    const trimmed = draftTitle.trim();
    if (trimmed && trimmed !== fallback) {
      onRenameChapter(chapterId, trimmed);
    }
    setEditingId(null);
  };

  return (
    <aside
      style={{
        width: "var(--sidebar-width)",
        flexShrink: 0,
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-sidebar)",
        backdropFilter: "var(--glass-blur)",
        borderRight: "1px solid var(--border-subtle)",
        height: "100%",
        overflow: "hidden",
      }}
    >
      <div style={{ flex: 1, overflowY: "auto", padding: "12px 10px" }}>
        {grouped.map(([volume, items]) => (
          <div key={volume} style={{ marginBottom: 16 }}>
            <div
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: "var(--text-tertiary)",
                padding: "4px 8px 6px",
                letterSpacing: "0.02em",
              }}
            >
              {volume}
            </div>
            {items.map((ch) => {
              const active = ch.id === activeChapterId;
              const pct = Math.min(
                100,
                Math.round((ch.word_count / Math.max(1, ch.target_word_count)) * 100)
              );
              const idx = chapters.findIndex((c) => c.id === ch.id);

              return (
                <div key={ch.id} style={{ marginBottom: 3 }}>
                  <div
                    onClick={() => {
                      if (busy) return;
                      onSelectChapter(ch.id);
                    }}
                    onDoubleClick={() => {
                      if (busy) return;
                      setEditingId(ch.id);
                      setDraftTitle(ch.title);
                    }}
                    style={{
                      padding: "7px 8px",
                      borderRadius: 8,
                      cursor: "pointer",
                      background: active ? "var(--bg-active)" : "transparent",
                      borderLeft: active
                        ? "2px solid var(--text-primary)"
                        : "2px solid transparent",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 4,
                      }}
                    >
                      {editingId === ch.id ? (
                        <input
                          className="dcs-input"
                          autoFocus
                          style={{ padding: "2px 6px", fontSize: 12.5 }}
                          value={draftTitle}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setDraftTitle(e.target.value)}
                          onBlur={() => commitRename(ch.id, ch.title)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              commitRename(ch.id, ch.title);
                            } else if (e.key === "Escape") {
                              setEditingId(null);
                            }
                          }}
                        />
                      ) : (
                        <span
                          style={{
                            fontSize: 12.5,
                            fontWeight: active ? 600 : 500,
                            color: "var(--text-primary)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {ch.title}
                        </span>
                      )}

                      {active && editingId !== ch.id ? (
                        <span
                          style={{ display: "inline-flex", gap: 1, flexShrink: 0 }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            title="上移"
                            disabled={busy || idx <= 0}
                            onClick={() => onMoveChapter(ch.id, "up")}
                            style={{
                              border: "none",
                              background: "transparent",
                              color: "var(--text-tertiary)",
                              fontSize: 10,
                              padding: "1px 3px",
                            }}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            title="下移"
                            disabled={busy || idx >= chapters.length - 1}
                            onClick={() => onMoveChapter(ch.id, "down")}
                            style={{
                              border: "none",
                              background: "transparent",
                              color: "var(--text-tertiary)",
                              fontSize: 10,
                              padding: "1px 3px",
                            }}
                          >
                            ↓
                          </button>
                          <button
                            type="button"
                            title="重命名"
                            disabled={busy}
                            onClick={() => {
                              setEditingId(ch.id);
                              setDraftTitle(ch.title);
                            }}
                            style={{
                              border: "none",
                              background: "transparent",
                              color: "var(--text-tertiary)",
                              fontSize: 10,
                              padding: "1px 3px",
                            }}
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            title="移入回收站"
                            disabled={busy}
                            onClick={() => onDeleteChapter(ch.id)}
                            style={{
                              border: "none",
                              background: "transparent",
                              color: "var(--text-tertiary)",
                              fontSize: 10,
                              padding: "1px 3px",
                            }}
                          >
                            ×
                          </button>
                        </span>
                      ) : null}
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: 11,
                        color: "var(--text-tertiary)",
                        marginTop: 4,
                      }}
                    >
                      <span>
                        {ch.word_count > 0
                          ? `${ch.word_count.toLocaleString()} / ${ch.target_word_count.toLocaleString()} 字`
                          : "未开始"}
                      </span>
                    </div>

                    <div className="dcs-progress" style={{ marginTop: 5 }}>
                      <div
                        className="dcs-progress__fill"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>

                  {active && activeChapterBeats.length > 0 ? (
                    <div style={{ padding: "3px 0 4px 16px" }}>
                      {activeChapterBeats.map((b, bIdx) => (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => onSelectBeatAnchor(b.id)}
                          style={{
                            width: "100%",
                            textAlign: "left",
                            border: "none",
                            background: "transparent",
                            color: "var(--text-tertiary)",
                            fontSize: 11,
                            padding: "3px 6px",
                            borderRadius: 5,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {bIdx + 1}. {b.title || "未命名场景"}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <div
        style={{
          borderTop: "1px solid var(--border-subtle)",
          padding: 10,
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        {creatingVolume ? (
          <div style={{ display: "flex", gap: 6 }}>
            <input
              className="dcs-input"
              autoFocus
              placeholder="卷名，如 第二卷"
              style={{ padding: "4px 8px", fontSize: 12 }}
              value={newVolumeName}
              onChange={(e) => setNewVolumeName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && newVolumeName.trim()) {
                  onCreateChapter(newVolumeName.trim());
                  setNewVolumeName("");
                  setCreatingVolume(false);
                } else if (e.key === "Escape") {
                  setCreatingVolume(false);
                }
              }}
            />
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={() => {
                if (newVolumeName.trim()) {
                  onCreateChapter(newVolumeName.trim());
                  setNewVolumeName("");
                  setCreatingVolume(false);
                }
              }}
            >
              建
            </Button>
          </div>
        ) : (
          <div style={{ display: "flex", gap: 6 }}>
            <Button
              size="sm"
              variant="ghost"
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() => setCreatingVolume(true)}
            >
              + 新建卷
            </Button>
            <Button
              size="sm"
              variant="secondary"
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() => onCreateChapter(currentVolume)}
            >
              + 新建章
            </Button>
          </div>
        )}
      </div>
    </aside>
  );
}
