import { Button } from "../../design-system/components";
import { usePlatform } from "../../design-system/hooks/usePlatform";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import { AiModelsTab } from "./AiModelsTab";
import { AppearanceTab } from "./AppearanceTab";
import { DataTrashTab } from "./DataTrashTab";
import { UpdatesTab } from "./UpdatesTab";
import { WritingHabitsTab } from "./WritingHabitsTab";

export type SettingsTabId =
  | "appearance"
  | "models"
  | "habits"
  | "trash"
  | "updates";

const TABS: { id: SettingsTabId; label: string }[] = [
  { id: "appearance", label: "外观与排版" },
  { id: "models", label: "AI 模型与密钥" },
  { id: "habits", label: "写作与 AI 习惯" },
  { id: "trash", label: "数据与回收站" },
  { id: "updates", label: "软件更新" },
];

export interface SettingsPageProps {
  activeTab: SettingsTabId;
  onSelectTab: (tab: SettingsTabId) => void;
  onBack: () => void;
}

export function SettingsPage({
  activeTab,
  onSelectTab,
  onBack,
}: SettingsPageProps) {
  const { isMac, isWindows } = usePlatform();
  const hasAvailableUpdate = useWorkspaceStore((s) => s.hasAvailableUpdate);
  const currentTitle = TABS.find((t) => t.id === activeTab)?.label ?? "设置";

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", height: "100%" }}>
      <header
        data-tauri-drag-region
        className={`dcs-topbar ${isMac ? "dcs-topbar--mac" : ""} ${isWindows ? "dcs-topbar--win" : ""}`}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Button variant="ghost" size="sm" onClick={onBack}>
            ‹ 返回
          </Button>
          <span style={{ fontSize: 13.5, fontWeight: 600 }}>设置</span>
          <span style={{ color: "var(--text-tertiary)" }}>·</span>
          <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>
            {currentTitle}
          </span>
        </div>
        <div />
      </header>

      <div style={{ flex: 1, display: "flex", minHeight: 0, overflow: "hidden" }}>
        <aside
          style={{
            width: 220,
            flexShrink: 0,
            background: "var(--bg-sidebar)",
            backdropFilter: "var(--glass-blur)",
            borderRight: "1px solid var(--border-subtle)",
            padding: "14px 10px",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          {TABS.map((tab) => {
            const active = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                style={{
                  border: "none",
                  borderRadius: 7,
                  padding: "8px 10px",
                  textAlign: "left",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  background: active ? "var(--bg-active)" : "transparent",
                  color: active ? "var(--text-primary)" : "var(--text-secondary)",
                  fontWeight: active ? 600 : 400,
                  fontSize: 12.5,
                }}
              >
                <span>{tab.label}</span>
                {tab.id === "updates" && hasAvailableUpdate ? (
                  <span className="dcs-dot dcs-dot--red" />
                ) : null}
              </button>
            );
          })}
        </aside>

        <main style={{ flex: 1, overflowY: "auto", padding: "28px 36px" }}>
          <div style={{ maxWidth: 680, margin: "0 auto" }}>
            {activeTab === "appearance" ? <AppearanceTab /> : null}
            {activeTab === "models" ? <AiModelsTab /> : null}
            {activeTab === "habits" ? <WritingHabitsTab /> : null}
            {activeTab === "trash" ? <DataTrashTab /> : null}
            {activeTab === "updates" ? <UpdatesTab /> : null}
          </div>
        </main>
      </div>
    </div>
  );
}
