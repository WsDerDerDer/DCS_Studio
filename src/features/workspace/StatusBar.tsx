import { useEffect, useRef, useState } from "react";
import type { SaveIndicatorState } from "../../stores/useWorkspaceStore";

export interface StatusBarProps {
  chapterWords: number;
  targetWords: number;
  todayNetWords: number;
  dailyGoal: number;
  streakDays?: number;
  saveStatus: SaveIndicatorState;
  statusMessage?: string;
  onRetrySave?: () => void;
}

export function StatusBar({
  chapterWords,
  targetWords,
  todayNetWords,
  dailyGoal,
  streakDays = 0,
  saveStatus,
  statusMessage = "",
  onRetrySave,
}: StatusBarProps) {
  const [statsOpen, setStatsOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!statsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setStatsOpen(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        popoverRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return;
      }
      setStatsOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [statsOpen]);

  const pct = Math.min(100, Math.round((chapterWords / Math.max(1, targetWords)) * 100));
  const dailyPct = Math.min(100, Math.round((Math.max(0, todayNetWords) / Math.max(1, dailyGoal)) * 100));

  const saveLabel =
    saveStatus === "dirty"
      ? "未保存"
      : saveStatus === "saving"
        ? "正在保存…"
        : saveStatus === "error"
          ? "保存异常 · 点击重试"
          : "已保存";
  const dotClass =
    saveStatus === "dirty" || saveStatus === "saving"
      ? "dcs-dot dcs-dot--amber"
      : saveStatus === "error"
        ? "dcs-dot dcs-dot--red"
        : "dcs-dot dcs-dot--green";

  return (
    <footer
      style={{
        height: "var(--statusbar-height)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 14px",
        borderTop: "1px solid var(--border-subtle)",
        background: "var(--bg-toolbar)",
        fontSize: 11.5,
        color: "var(--text-tertiary)",
        flexShrink: 0,
        position: "relative",
        userSelect: "none",
      }}
    >
      <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {statusMessage}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setStatsOpen((v) => !v)}
          style={{
            border: "none",
            background: "transparent",
            color: "var(--text-secondary)",
            fontSize: 11.5,
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            padding: "2px 6px",
            borderRadius: 5,
          }}
          title="点击查看今日码字统计"
        >
          <span>
            本章 {chapterWords.toLocaleString()} / {targetWords.toLocaleString()} 字
          </span>
          <span
            className="dcs-progress"
            style={{ width: 64, display: "inline-block" }}
          >
            <span
              className="dcs-progress__fill"
              style={{ width: `${pct}%`, display: "block" }}
            />
          </span>
        </button>

        {saveStatus === "error" ? (
          <button
            type="button"
            onClick={() => onRetrySave?.()}
            style={{
              border: "none",
              background: "transparent",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              color: "var(--semantic-red)",
              fontSize: 11.5,
              padding: "2px 6px",
              borderRadius: 5,
              cursor: "pointer",
            }}
            title="点击立即重试保存"
          >
            <span className={dotClass} />
            <span>{saveLabel}</span>
          </button>
        ) : (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              color: "var(--text-secondary)",
            }}
          >
            <span className={dotClass} />
            <span>{saveLabel}</span>
          </span>
        )}
      </div>

      {statsOpen ? (
        <div
          ref={popoverRef}
          style={{
            position: "absolute",
            right: 14,
            bottom: 32,
            zIndex: 600,
            width: 248,
            padding: 14,
            borderRadius: 12,
            background: "var(--bg-card)",
            border: "1px solid var(--border-default)",
            boxShadow: "var(--shadow-popover)",
            color: "var(--text-primary)",
          }}
        >
          <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>
            今日码字进度
          </div>
          <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 }}>
            今日已写 {Math.max(0, todayNetWords).toLocaleString()} /{" "}
            {dailyGoal.toLocaleString()} 字（{dailyPct}%）
          </div>
          <div className="dcs-progress" style={{ marginBottom: 8 }}>
            <div
              className="dcs-progress__fill"
              style={{ width: `${dailyPct}%` }}
            />
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text-secondary)", marginBottom: 6 }}>
            连续创作天数：{streakDays} 天
          </div>
          <div style={{ fontSize: 11, color: "var(--text-tertiary)" }}>
            本章进度：{pct}% · 可在「设置 → 写作与 AI 习惯」调整日更目标
          </div>
        </div>
      ) : null}
    </footer>
  );
}
