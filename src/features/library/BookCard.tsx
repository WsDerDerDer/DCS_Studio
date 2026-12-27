import { useState } from "react";
import type { CoverTone, ProjectRecord } from "../../services/ipc/types";

const COVER_STYLES: Record<
  CoverTone,
  { bg: string; fg: string; border: string; rule: string }
> = {
  paper: {
    bg: "#F8F4EC",
    fg: "#2C261C",
    border: "rgba(44,38,28,0.14)",
    rule: "rgba(44,38,28,0.28)",
  },
  chalk: {
    bg: "#FFFFFF",
    fg: "#1D1D1F",
    border: "rgba(0,0,0,0.12)",
    rule: "rgba(0,0,0,0.22)",
  },
  stone: {
    bg: "#EAEAEF",
    fg: "#1D1D1F",
    border: "rgba(0,0,0,0.12)",
    rule: "rgba(0,0,0,0.25)",
  },
  ink: {
    bg: "#18181B",
    fg: "#F5F5F7",
    border: "rgba(255,255,255,0.12)",
    rule: "rgba(255,255,255,0.35)",
  },
};

const STATUS_LABEL: Record<ProjectRecord["status"], string> = {
  ongoing: "连载中",
  completed: "已完结",
  archived: "已归档",
};

function formatWordCount(words: number): string {
  if (words >= 10_000) {
    return `${(words / 10_000).toFixed(1)}万字`;
  }
  return `${words.toLocaleString()} 字`;
}

function formatRelativeTime(ts: number): string {
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return "刚刚更新";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  const d = new Date(ts);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

export interface BookCardProps {
  project: ProjectRecord;
  isTrash?: boolean;
  onOpen: (projectId: string) => void;
  onEdit: (project: ProjectRecord) => void;
  onToggleArchive: (project: ProjectRecord) => void;
  onSoftDelete: (project: ProjectRecord) => void;
  onRestore: (project: ProjectRecord) => void;
}

export function BookCard({
  project,
  isTrash = false,
  onOpen,
  onEdit,
  onToggleArchive,
  onSoftDelete,
  onRestore,
}: BookCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const tone = COVER_STYLES[project.cover_tone] ?? COVER_STYLES.paper;
  const progress = Math.min(
    100,
    Math.round(
      (project.word_count /
        Math.max(1, project.chapter_count * project.target_chapter_words)) *
        100
    )
  );

  return (
    <div
      className="dcs-book-card"
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuOpen(true);
      }}
      onMouseLeave={() => setMenuOpen(false)}
    >
      <button
        type="button"
        className="dcs-book-card__cover"
        onClick={() => {
          if (!isTrash) onOpen(project.id);
        }}
        style={{
          border: `1px solid ${tone.border}`,
          background: tone.bg,
          color: tone.fg,
          cursor: isTrash ? "default" : "pointer",
          opacity: isTrash ? 0.65 : 1,
        }}
      >
        <div>
          <div
            style={{
              fontFamily: "var(--font-editor-serif)",
              fontSize: 20,
              fontWeight: 600,
              lineHeight: 1.3,
              letterSpacing: "0.02em",
            }}
          >
            {project.title}
          </div>
          <div
            style={{
              width: 28,
              height: 1,
              background: tone.rule,
              marginTop: 12,
            }}
          />
        </div>
        <div
          style={{
            fontSize: 11.5,
            opacity: 0.72,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <span>{project.genre || "长篇小说"}</span>
          <span>{STATUS_LABEL[project.status]}</span>
        </div>
      </button>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginTop: 10,
          gap: 6,
        }}
      >
        <div
          style={{
            fontSize: 13.5,
            fontWeight: 600,
            color: "var(--text-primary)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {project.title}
        </div>
        <button
          type="button"
          aria-label="更多操作"
          onClick={(e) => {
            e.stopPropagation();
            setMenuOpen((v) => !v);
          }}
          style={{
            border: "none",
            background: "transparent",
            color: "var(--text-tertiary)",
            padding: "2px 6px",
            borderRadius: 5,
            fontSize: 14,
            lineHeight: 1,
          }}
        >
          ···
        </button>
      </div>

      <div
        style={{
          fontSize: 11.5,
          color: "var(--text-tertiary)",
          marginTop: 3,
          display: "flex",
          justifyContent: "space-between",
        }}
      >
        <span>
          {formatWordCount(project.word_count)} · {project.chapter_count} 章
        </span>
        <span>{formatRelativeTime(project.updated_at)}</span>
      </div>

      <div className="dcs-progress" style={{ marginTop: 9 }}>
        <div
          className="dcs-progress__fill"
          style={{ width: `${progress}%` }}
        />
      </div>

      {menuOpen ? (
        <div
          style={{
            position: "absolute",
            right: 12,
            bottom: 42,
            zIndex: 400,
            width: 148,
            padding: 5,
            borderRadius: 10,
            background: "var(--bg-card)",
            border: "1px solid var(--border-default)",
            boxShadow: "var(--shadow-popover)",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          {isTrash ? (
            <button
              type="button"
              className="dcs-btn dcs-btn--ghost dcs-btn--sm"
              style={{ justifyContent: "flex-start" }}
              onClick={() => {
                setMenuOpen(false);
                onRestore(project);
              }}
            >
              恢复作品
            </button>
          ) : (
            <>
              <button
                type="button"
                className="dcs-btn dcs-btn--ghost dcs-btn--sm"
                style={{ justifyContent: "flex-start" }}
                onClick={() => {
                  setMenuOpen(false);
                  onOpen(project.id);
                }}
              >
                打开写作
              </button>
              <button
                type="button"
                className="dcs-btn dcs-btn--ghost dcs-btn--sm"
                style={{ justifyContent: "flex-start" }}
                onClick={() => {
                  setMenuOpen(false);
                  onEdit(project);
                }}
              >
                编辑信息
              </button>
              <button
                type="button"
                className="dcs-btn dcs-btn--ghost dcs-btn--sm"
                style={{ justifyContent: "flex-start" }}
                onClick={() => {
                  setMenuOpen(false);
                  onToggleArchive(project);
                }}
              >
                {project.status === "archived" ? "取消归档" : "归档"}
              </button>
              <div
                style={{
                  height: 1,
                  background: "var(--border-subtle)",
                  margin: "3px 6px",
                }}
              />
              <button
                type="button"
                className="dcs-btn dcs-btn--ghost dcs-btn--sm"
                style={{
                  justifyContent: "flex-start",
                  color: "var(--semantic-red)",
                }}
                onClick={() => {
                  setMenuOpen(false);
                  onSoftDelete(project);
                }}
              >
                移入回收站
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
