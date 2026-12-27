import { usePlatform } from "../../design-system/hooks/usePlatform";
import {
  useWorkspaceStore,
  type InspectorTab,
} from "../../stores/useWorkspaceStore";
import { AiAssistantTab } from "./AiAssistantTab";
import { ConsistencyCheckTab } from "./ConsistencyCheckTab";
import { VaultInspectorTab } from "./VaultInspectorTab";
import type {
  AiQuickCommand,
  InspectorContextSummary,
  LintIssueRecord,
  ReviewHunkRecord,
  UsageSummary,
} from "./types";
import "./inspector.css";

export interface RightInspectorDrawerProps {
  /** Drawer open/collapsed state. Defaults to false (collapsed). */
  open: boolean;
  /** Called when the user clicks the close button. */
  onClose: () => void;
  /** Optional controlled active tab; defaults to useWorkspaceStore.inspectorTab. */
  activeTab?: InspectorTab;
  /** Called when the user switches between AI / 核查 / 资料. */
  onTabChange?: (tab: InspectorTab) => void;

  // --- AI 助手 Tab ---
  aiConfigured?: boolean;
  isStreaming?: boolean;
  contextSummary?: InspectorContextSummary;
  reviewHunks?: readonly ReviewHunkRecord[];
  isLoadingHunks?: boolean;
  usageSummary?: UsageSummary | null;
  onRunQuickCommand?: (command: AiQuickCommand) => void;
  onSubmitInstruction?: (instruction: string) => void;
  onStopStreaming?: () => void;
  onAcceptHunk?: (hunkId: string, humanVerified: boolean) => void | Promise<void>;
  onRejectHunk?: (hunkId: string) => void | Promise<void>;

  // --- 连贯性检查 Tab ---
  lintIssues?: readonly LintIssueRecord[];
  isLoadingIssues?: boolean;
  sceneTitleById?: Readonly<Record<string, string>>;
  onJumpToBeat?: (beatId: string) => void;
  onSuppressIssue?: (issueId: string) => void | Promise<void>;

  // --- 资料速查 Tab ---
  bookId?: string | null;
  activeChapterId?: string | null;
  activeBeatId?: string | null;
  pinnedVaultCount?: number;
  onInsertText?: (text: string) => boolean | void;
  onPinnedVaultChange?: () => void | Promise<void>;
}

export function RightInspectorDrawer({
  open,
  onClose,
  activeTab: controlledTab,
  onTabChange,
  aiConfigured = false,
  isStreaming = false,
  contextSummary,
  reviewHunks = [],
  isLoadingHunks = false,
  usageSummary = null,
  onRunQuickCommand,
  onSubmitInstruction,
  onStopStreaming,
  onAcceptHunk,
  onRejectHunk,
  lintIssues = [],
  isLoadingIssues = false,
  sceneTitleById,
  onJumpToBeat,
  onSuppressIssue,
  bookId = null,
  activeChapterId = null,
  activeBeatId = null,
  pinnedVaultCount = 0,
  onInsertText,
  onPinnedVaultChange,
}: RightInspectorDrawerProps) {
  const storeTab = useWorkspaceStore((s) => s.inspectorTab);
  const setStoreTab = useWorkspaceStore((s) => s.setInspectorTab);
  const { format } = usePlatform();

  const currentTab: InspectorTab = controlledTab ?? storeTab;
  const shortcutLabel = format({ mod: true, key: "\\" });

  const openIssueCount = lintIssues.filter((i) => i.status === "OPEN").length;
  const pendingHunkCount = reviewHunks.filter(
    (h) => h.deleted_at === null && h.hunk_status === "STAGED"
  ).length;

  const tabOptions: {
    value: InspectorTab;
    label: string;
    dotClass?: string;
    dotAriaLabel?: string;
  }[] = [
    {
      value: "ai",
      label: "AI",
      dotClass: pendingHunkCount > 0 ? "dcs-inspector__tab-dot" : undefined,
      dotAriaLabel:
        pendingHunkCount > 0 ? `有 ${pendingHunkCount} 条待处理建议` : undefined,
    },
    {
      value: "consistency",
      label: "核查",
      dotClass:
        openIssueCount > 0
          ? "dcs-inspector__tab-dot dcs-inspector__tab-dot--amber"
          : undefined,
      dotAriaLabel:
        openIssueCount > 0 ? `有 ${openIssueCount} 条待核查提醒` : undefined,
    },
    {
      value: "vault",
      label: "资料",
      dotClass:
        pinnedVaultCount > 0
          ? "dcs-inspector__tab-dot dcs-inspector__tab-dot--green"
          : undefined,
      dotAriaLabel:
        pinnedVaultCount > 0 ? `已钉选 ${pinnedVaultCount} 条资料` : undefined,
    },
  ];

  const handleTabChange = (next: InspectorTab) => {
    setStoreTab(next);
    onTabChange?.(next);
  };

  const drawerTitle =
    currentTab === "ai"
      ? "AI 助手"
      : currentTab === "consistency"
        ? "一致性核查"
        : "资料速查";

  return (
    <aside
      className={`dcs-inspector ${open ? "" : "is-closed"}`}
      aria-label="右侧协创与资料速查抽屉"
      aria-hidden={!open}
    >
      <div className="dcs-inspector__inner">
        <header className="dcs-inspector__header">
          <div className="dcs-inspector__title-group">
            <span className="dcs-inspector__title">{drawerTitle}</span>
            <kbd className="dcs-inspector__kbd" title="展开或收起右侧抽屉">
              {shortcutLabel}
            </kbd>
          </div>
          <button
            type="button"
            className="dcs-inspector__close"
            onClick={onClose}
            aria-label={`收起面板 (${shortcutLabel})`}
            title={`收起 (${shortcutLabel})`}
          >
            <CloseIcon />
          </button>
        </header>

        <div className="dcs-inspector__tabs">
          <div className="dcs-segmented" role="tablist" aria-label="右侧面板切换">
            {tabOptions.map((opt) => {
              const active = opt.value === currentTab;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`dcs-segmented__item ${active ? "is-active" : ""}`}
                  onClick={() => handleTabChange(opt.value)}
                >
                  <span className="dcs-inspector__tab-label">
                    <span>{opt.label}</span>
                    {opt.dotClass ? (
                      <span
                        className={opt.dotClass}
                        aria-label={opt.dotAriaLabel}
                      />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {currentTab === "ai" ? (
          <AiAssistantTab
            aiConfigured={aiConfigured}
            isStreaming={isStreaming}
            contextSummary={contextSummary}
            reviewHunks={reviewHunks}
            isLoadingHunks={isLoadingHunks}
            usageSummary={usageSummary}
            onRunQuickCommand={onRunQuickCommand}
            onSubmitInstruction={onSubmitInstruction}
            onStopStreaming={onStopStreaming}
            onAcceptHunk={onAcceptHunk}
            onRejectHunk={onRejectHunk}
          />
        ) : currentTab === "consistency" ? (
          <ConsistencyCheckTab
            issues={lintIssues}
            isLoading={isLoadingIssues}
            sceneTitleById={sceneTitleById}
            onJumpToBeat={onJumpToBeat}
            onSuppressIssue={onSuppressIssue}
          />
        ) : (
          <VaultInspectorTab
            bookId={bookId}
            activeChapterId={activeChapterId}
            activeBeatId={activeBeatId}
            onInsertText={onInsertText}
            onPinnedVaultChange={onPinnedVaultChange}
          />
        )}
      </div>
    </aside>
  );
}

function CloseIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 4L12 12" />
      <path d="M12 4L4 12" />
    </svg>
  );
}
