import { useState } from "react";
import { SegmentedControl, type SegmentedOption } from "../../design-system/components";
import { usePlatform } from "../../design-system/hooks/usePlatform";
import { AiAssistantTab } from "./AiAssistantTab";
import { ConsistencyCheckTab } from "./ConsistencyCheckTab";
import type {
  AiQuickCommand,
  InspectorContextSummary,
  InspectorTab,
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
  /** Controlled active tab; if omitted, managed internally. */
  activeTab?: InspectorTab;
  /** Called when the user switches between AI 助手 and 连贯性检查. */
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
}: RightInspectorDrawerProps) {
  const [internalTab, setInternalTab] = useState<InspectorTab>("ai");
  const { format } = usePlatform();

  const currentTab = controlledTab ?? internalTab;
  const shortcutLabel = format({ mod: true, key: "\\" });

  const openIssueCount = lintIssues.filter((i) => i.status === "OPEN").length;
  const pendingHunkCount = reviewHunks.filter(
    (h) => h.deleted_at === null && h.hunk_status === "STAGED"
  ).length;

  const tabOptions: SegmentedOption<InspectorTab>[] = [
    {
      value: "ai",
      label: pendingHunkCount > 0 ? `AI 助手 (${pendingHunkCount})` : "AI 助手",
    },
    {
      value: "consistency",
      label:
        openIssueCount > 0 ? `连贯性检查 (${openIssueCount})` : "连贯性检查",
    },
  ];

  const handleTabChange = (next: InspectorTab) => {
    if (controlledTab === undefined) {
      setInternalTab(next);
    }
    onTabChange?.(next);
  };

  return (
    <aside
      className={`dcs-inspector ${open ? "" : "is-closed"}`}
      aria-label="右侧协创与连贯性抽屉"
      aria-hidden={!open}
    >
      <div className="dcs-inspector__inner">
        <header className="dcs-inspector__header">
          <div className="dcs-inspector__title-group">
            <span className="dcs-inspector__title">
              {currentTab === "ai" ? "AI 助手" : "连贯性检查"}
            </span>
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
          <SegmentedControl
            options={tabOptions}
            value={currentTab}
            onChange={handleTabChange}
            ariaLabel="右侧面板切换"
          />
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
        ) : (
          <ConsistencyCheckTab
            issues={lintIssues}
            isLoading={isLoadingIssues}
            sceneTitleById={sceneTitleById}
            onJumpToBeat={onJumpToBeat}
            onSuppressIssue={onSuppressIssue}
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
