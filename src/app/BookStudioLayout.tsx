import { useEffect, useState, type ReactNode } from "react";
import { Button, SegmentedControl } from "../design-system/components";
import { usePlatform } from "../design-system/hooks/usePlatform";
import { listProjects } from "../services/ipc/workspace";
import { useWorkspaceStore } from "../stores/useWorkspaceStore";
import type { BookSection } from "./router";
import "../features/vault/vault.css";

export interface BookStudioLayoutProps {
  bookId: string;
  section: BookSection;
  onBackToLibrary: () => void;
  onChangeSection: (section: BookSection) => void;
  onOpenSettings: () => void;
  children: ReactNode;
}

type TopNavTab = "write" | "outline" | "bible" | "vault" | "tracking";

export function BookStudioLayout({
  bookId,
  section,
  onBackToLibrary,
  onChangeSection,
  onOpenSettings,
  children,
}: BookStudioLayoutProps) {
  const { isMac, isWindows, format } = usePlatform();
  const zenMode = useWorkspaceStore((s) => s.zenMode);
  const toggleZenMode = useWorkspaceStore((s) => s.toggleZenMode);
  const inspectorOpen = useWorkspaceStore((s) => s.inspectorOpen);
  const toggleInspector = useWorkspaceStore((s) => s.toggleInspector);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const hasAvailableUpdate = useWorkspaceStore((s) => s.hasAvailableUpdate);
  const [bookTitle, setBookTitle] = useState("作品");

  useEffect(() => {
    let mounted = true;
    void listProjects(true).then((list) => {
      if (!mounted) return;
      const found = list.find((p) => p.id === bookId);
      if (found) setBookTitle(found.title);
    });
    return () => {
      mounted = false;
    };
  }, [bookId]);

  const activeNavTab: TopNavTab =
    section === "export" ? "write" : section;

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", height: "100%" }}>
      {!zenMode ? (
        <header
          data-tauri-drag-region
          className={`dcs-topbar ${isMac ? "dcs-topbar--mac" : ""} ${isWindows ? "dcs-topbar--win" : ""}`}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <Button variant="ghost" size="sm" onClick={onBackToLibrary}>
              ‹ 书库
            </Button>
            <span style={{ color: "var(--text-tertiary)" }}>|</span>
            <span
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: "var(--text-primary)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                maxWidth: 180,
              }}
            >
              {bookTitle}
            </span>
          </div>

          <SegmentedControl<TopNavTab>
            ariaLabel="书内工作区切换"
            value={activeNavTab}
            onChange={onChangeSection}
            options={[
              { value: "write", label: "写作" },
              { value: "outline", label: "大纲板" },
              { value: "bible", label: "设定集" },
              { value: "vault", label: "资料" },
              { value: "tracking", label: "伏笔" },
            ]}
          />

          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <Button
              variant="ghost"
              size="sm"
              title={`全局搜索 (${format({ mod: true, key: "K" })})`}
              onClick={() => setCommandPaletteOpen(true)}
            >
              搜索
            </Button>
            <Button
              variant={inspectorOpen ? "secondary" : "ghost"}
              size="sm"
              onClick={toggleInspector}
            >
              AI 助手
            </Button>
            <Button
              variant={section === "export" ? "secondary" : "ghost"}
              size="sm"
              onClick={() => onChangeSection("export")}
            >
              导出
            </Button>
            <Button
              variant="ghost"
              size="sm"
              title={`设置 (${format({ mod: true, key: "," })})`}
              onClick={onOpenSettings}
              style={{ position: "relative" }}
            >
              设置
              {hasAvailableUpdate ? (
                <span
                  className="dcs-dot dcs-dot--red"
                  style={{ position: "absolute", top: 5, right: 4 }}
                />
              ) : null}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              title={`专注模式 (${format({ mod: true, key: "." })})`}
              onClick={toggleZenMode}
            >
              专注
            </Button>
          </div>
        </header>
      ) : (
        <div
          style={{
            position: "fixed",
            top: 10,
            right: 14,
            zIndex: 650,
          }}
        >
          <Button variant="secondary" size="sm" onClick={toggleZenMode}>
            退出专注（{format({ mod: true, key: "." })}）
          </Button>
        </div>
      )}

      {children}
    </div>
  );
}
