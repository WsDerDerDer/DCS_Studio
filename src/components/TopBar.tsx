import type { FrictionMode } from "../store/frictionStore";
import type { ViewMode } from "../store/workspaceStore";
import type { UpdaterPhase } from "../utils/updater";

export interface TopBarProps {
  projectName: string;
  activeChapterTitle: string;
  mode: FrictionMode;
  onModeChange: (mode: FrictionMode) => void;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  totalDirtyBeats: number;
  totalConflictCopies: number;
  zenMode: boolean;
  onToggleZenMode: () => void;
  onExportMarkdown: () => void;
  onOpenKeyDrawer: () => void;
  updatePhase: UpdaterPhase;
  availableVersion: string | null;
  onOpenUpdater: () => void;
  ipcStatus: string;
}

const FRICTION_MODES: FrictionMode[] = ["Flow", "Balanced", "Strict"];

const VIEW_MODES: Array<{ id: ViewMode; label: string }> = [
  { id: "outline", label: "编剧板" },
  { id: "split", label: "联动视图" },
  { id: "prose", label: "纯正文" },
];

export function TopBar({
  projectName,
  activeChapterTitle,
  mode,
  onModeChange,
  viewMode,
  onViewModeChange,
  totalDirtyBeats,
  totalConflictCopies,
  zenMode,
  onToggleZenMode,
  onExportMarkdown,
  onOpenKeyDrawer,
  updatePhase,
  availableVersion,
  onOpenUpdater,
  ipcStatus,
}: TopBarProps) {
  const hasUpdate = updatePhase === "available" || updatePhase === "ready";
  return (
    <header
      style={{
        height: 40,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 12px",
        borderBottom: "1px solid #262a33",
        background: "#161920",
        fontSize: 12,
        gap: 10,
        flexShrink: 0,
      }}
    >
      {/* Left: Project / Chapter Breadcrumb + Global Status Capsules */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
        <strong style={{ color: "#f3f4f6", whiteSpace: "nowrap" }}>DCS Studio</strong>
        <span style={{ color: "#64748b" }}>/</span>
        <span
          style={{
            color: "#9ca3af",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {projectName}
        </span>
        <span style={{ color: "#64748b" }}>/</span>
        <span
          style={{
            color: "#e2e8f0",
            fontWeight: 500,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {activeChapterTitle}
        </span>

        {/* Global Dirty Flag Aggregate Capsule */}
        {totalDirtyBeats > 0 && (
          <span
            style={{
              background: "#451a03",
              border: "1px solid #92400e",
              color: "#fcd34d",
              padding: "1px 7px",
              borderRadius: 999,
              fontSize: 11,
              whiteSpace: "nowrap",
            }}
          >
            脏标 {totalDirtyBeats}
          </span>
        )}

        {/* CONFLICT_COPY Persistent Red-Orange Alert Capsule */}
        {totalConflictCopies > 0 && (
          <span
            style={{
              background: "#7c2d12",
              border: "1px solid #ea580c",
              color: "#ffedd5",
              padding: "1px 8px",
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 600,
              whiteSpace: "nowrap",
            }}
          >
            CONFLICT_COPY: {totalConflictCopies}（不计字数/检索）
          </span>
        )}
      </div>

      {/* Center: View Mode Switcher */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          background: "#0f1115",
          border: "1px solid #262a33",
          borderRadius: 5,
          padding: 2,
          gap: 2,
        }}
      >
        {VIEW_MODES.map((v) => {
          const active = viewMode === v.id;
          return (
            <button
              key={v.id}
              type="button"
              onClick={() => onViewModeChange(v.id)}
              style={{
                padding: "2px 8px",
                borderRadius: 4,
                border: "none",
                background: active ? "#273043" : "transparent",
                color: active ? "#e2e8f0" : "#94a3b8",
                cursor: "pointer",
                fontSize: 11,
                whiteSpace: "nowrap",
              }}
            >
              {v.label}
            </button>
          );
        })}
      </div>

      {/* Right: 3-tier Friction Mode Switcher + Zen Mode + Sync Status */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            background: "#0f1115",
            border: "1px solid #262a33",
            borderRadius: 5,
            padding: 2,
            gap: 2,
          }}
        >
          {FRICTION_MODES.map((m) => {
            const active = mode === m;
            return (
              <button
                key={m}
                type="button"
                onClick={() => onModeChange(m)}
                style={{
                  padding: "2px 8px",
                  borderRadius: 4,
                  border: active ? "1px solid #60a5fa" : "1px solid transparent",
                  background: active ? "#1e3a5f" : "transparent",
                  color: active ? "#dbeafe" : "#9ca3af",
                  cursor: "pointer",
                  fontSize: 11,
                }}
              >
                {m}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onExportMarkdown}
          title="导出本章 Markdown（export_chapter_markdown）"
          style={{
            padding: "3px 8px",
            borderRadius: 4,
            border: "1px solid #2e3440",
            background: "#1c2029",
            color: "#cbd5e1",
            cursor: "pointer",
            fontSize: 11,
            whiteSpace: "nowrap",
          }}
        >
          导出本章 Markdown
        </button>

        <button
          type="button"
          onClick={onOpenKeyDrawer}
          title="保存 API Key（仅存本机安全仓）"
          style={{
            padding: "3px 8px",
            borderRadius: 4,
            border: "1px solid #334155",
            background: "#1e293b",
            color: "#cbd5e1",
            cursor: "pointer",
            fontSize: 11,
            whiteSpace: "nowrap",
          }}
        >
          API Key
        </button>

        <button
          type="button"
          onClick={onOpenUpdater}
          title={
            hasUpdate
              ? `发现新版本${availableVersion ? ` v${availableVersion}` : ""}，点击查看详情`
              : "检查软件更新"
          }
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            padding: "3px 8px",
            borderRadius: 4,
            border: hasUpdate ? "1px solid #f87171" : "1px solid #334155",
            background: hasUpdate ? "#450a0a" : "#1e293b",
            color: hasUpdate ? "#fecaca" : "#cbd5e1",
            cursor: "pointer",
            fontSize: 11,
            fontWeight: hasUpdate ? 600 : 400,
            whiteSpace: "nowrap",
          }}
        >
          {hasUpdate && (
            <span
              aria-hidden="true"
              style={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                background: "#ef4444",
                display: "inline-block",
                flexShrink: 0,
              }}
            />
          )}
          {hasUpdate
            ? `有新版本${availableVersion ? ` v${availableVersion}` : ""}`
            : updatePhase === "checking"
              ? "检查中…"
              : "检查更新"}
        </button>

        <button
          type="button"
          onClick={onToggleZenMode}
          title="快捷键 Cmd/Ctrl + ."
          style={{
            padding: "3px 8px",
            borderRadius: 4,
            border: zenMode ? "1px solid #34d399" : "1px solid #2e3440",
            background: zenMode ? "#064e3b" : "#1c2029",
            color: zenMode ? "#a7f3d0" : "#cbd5e1",
            cursor: "pointer",
            fontSize: 11,
            whiteSpace: "nowrap",
          }}
        >
          {zenMode ? "退出 Zen" : "Zen (⌘.)"}
        </button>

        <span
          style={{
            fontSize: 11,
            color: "#94a3b8",
            maxWidth: 160,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
          title={ipcStatus}
        >
          {ipcStatus}
        </span>
      </div>
    </header>
  );
}
