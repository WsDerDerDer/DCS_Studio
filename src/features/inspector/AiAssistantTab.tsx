import { useState, type KeyboardEvent } from "react";
import { Button } from "../../design-system/components";
import {
  formatEstimatedCost,
  formatEstimatedOutputChars,
  formatGuardNotice,
  requiresHumanVerification,
  type AiQuickCommand,
  type InspectorContextSummary,
  type ReviewHunkRecord,
  type UsageSummary,
} from "./types";

export interface AiAssistantTabProps {
  /** Whether an AI model is configured; when false, shows pure local writing mode. */
  aiConfigured?: boolean;
  /** Whether a streaming generation is currently running. */
  isStreaming?: boolean;
  /** Context summary shown in the collapsible transparency bar. */
  contextSummary?: InspectorContextSummary;
  /** Pending review suggestions from `list_review_hunks`. */
  reviewHunks: readonly ReviewHunkRecord[];
  /** Loading state for review suggestions. */
  isLoadingHunks?: boolean;
  /** Usage metrics from `get_usage_summary` (null/undefined if unavailable). */
  usageSummary?: UsageSummary | null;
  /** Fired when user clicks a quick command or submits custom instructions. */
  onRunQuickCommand?: (command: AiQuickCommand) => void;
  onSubmitInstruction?: (instruction: string) => void;
  onStopStreaming?: () => void;
  /** Fired when user clicks "采纳". Calls Rust `accept_review_hunk`. */
  onAcceptHunk?: (hunkId: string, humanVerified: boolean) => void | Promise<void>;
  /** Fired when user clicks "忽略". Calls Rust `reject_review_hunk`. */
  onRejectHunk?: (hunkId: string) => void | Promise<void>;
}

const DEFAULT_CONTEXT_ITEMS = [
  "当前场景大纲",
  "已固定设定",
  "近期剧情",
] as const;

const QUICK_COMMANDS: ReadonlyArray<{
  id: AiQuickCommand;
  label: string;
  hint: string;
}> = [
  { id: "continue", label: "续写当前场景", hint: "顺接下文" },
  { id: "polish", label: "润色当前场景", hint: "保留事实" },
  { id: "condense", label: "精简冗余描写", hint: "收紧节奏" },
];

export function AiAssistantTab({
  aiConfigured = false,
  isStreaming = false,
  contextSummary,
  reviewHunks,
  isLoadingHunks = false,
  usageSummary = null,
  onRunQuickCommand,
  onSubmitInstruction,
  onStopStreaming,
  onAcceptHunk,
  onRejectHunk,
}: AiAssistantTabProps) {
  const [instruction, setInstruction] = useState("");
  const [contextExpanded, setContextExpanded] = useState(false);
  const [verifiedIds, setVerifiedIds] = useState<Record<string, boolean>>({});
  const [busyHunkId, setBusyHunkId] = useState<string | null>(null);

  const pendingHunks = reviewHunks.filter(
    (h) => h.deleted_at === null && h.hunk_status === "STAGED"
  );

  const contextItems =
    contextSummary?.items && contextSummary.items.length > 0
      ? contextSummary.items
      : DEFAULT_CONTEXT_ITEMS;

  const handleSubmit = () => {
    const trimmed = instruction.trim();
    if (!trimmed || isStreaming) return;
    onSubmitInstruction?.(trimmed);
    setInstruction("");
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleToggleVerify = (hunkId: string, checked: boolean) => {
    setVerifiedIds((prev) => ({ ...prev, [hunkId]: checked }));
  };

  const handleAccept = async (hunk: ReviewHunkRecord) => {
    const needsVerify = requiresHumanVerification(hunk.guard_flags);
    const verified = needsVerify ? Boolean(verifiedIds[hunk.id]) : true;
    if (needsVerify && !verified) return;
    setBusyHunkId(hunk.id);
    try {
      await onAcceptHunk?.(hunk.id, verified);
    } finally {
      setBusyHunkId(null);
    }
  };

  const handleReject = async (hunkId: string) => {
    setBusyHunkId(hunkId);
    try {
      await onRejectHunk?.(hunkId);
    } finally {
      setBusyHunkId(null);
    }
  };

  const activeUsage =
    aiConfigured && usageSummary !== null && usageSummary.total_calls > 0
      ? usageSummary
      : null;

  return (
    <>
      <div className="dcs-inspector__body">
        {/* 1. Quick Creation Commands */}
        <section className="dcs-inspector__section" aria-label="快捷创作指令">
          <div className="dcs-inspector__section-head">
            <span className="dcs-inspector__section-title">快捷指令</span>
          </div>
          <div className="dcs-inspector__quick-list">
            {QUICK_COMMANDS.map((cmd) => (
              <button
                key={cmd.id}
                type="button"
                className="dcs-inspector__quick-btn"
                disabled={isStreaming}
                onClick={() => onRunQuickCommand?.(cmd.id)}
              >
                <span className="dcs-inspector__quick-btn-left">
                  <SparkIcon />
                  <span>{cmd.label}</span>
                </span>
                <span className="dcs-inspector__quick-btn-hint">{cmd.hint}</span>
              </button>
            ))}
          </div>

          <div className="dcs-inspector__prompt-box">
            <textarea
              className="dcs-inspector__textarea"
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="输入创作需求，例如：让对话更克制，突出人物试探…"
              disabled={isStreaming}
              aria-label="自定义创作需求"
            />
            <div className="dcs-inspector__prompt-footer">
              <span className="dcs-inspector__prompt-tip">
                {isStreaming ? "正在生成内容…" : "写回前将自动保存备份"}
              </span>
              {isStreaming ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onStopStreaming?.()}
                >
                  停止生成
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!instruction.trim()}
                  onClick={handleSubmit}
                >
                  发送
                </Button>
              )}
            </div>
          </div>
        </section>

        {/* 2. Context Transparency Summary */}
        <section className="dcs-inspector__section" aria-label="参考范围">
          <div className="dcs-inspector__context">
            <button
              type="button"
              className="dcs-inspector__context-toggle"
              aria-expanded={contextExpanded}
              onClick={() => setContextExpanded((prev) => !prev)}
            >
              <span className="dcs-inspector__context-label">
                <span>参考范围：{contextItems.join(" · ")}</span>
              </span>
              <ChevronIcon expanded={contextExpanded} />
            </button>
            {contextExpanded && (
              <div className="dcs-inspector__context-detail">
                <div>
                  {contextSummary?.detail ??
                    "助手仅参考以下本地资料，不会擅自改写未选中的章节正文。"}
                </div>
                <div className="dcs-inspector__context-chips">
                  {contextItems.map((item) => (
                    <span key={item} className="dcs-inspector__chip">
                      {item}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* 3. Pending Review Suggestions */}
        <section className="dcs-inspector__section" aria-label="待审阅修改建议">
          <div className="dcs-inspector__section-head">
            <span className="dcs-inspector__section-title">待审阅修改建议</span>
            {pendingHunks.length > 0 && (
              <span className="dcs-inspector__section-count">
                {pendingHunks.length} 项
              </span>
            )}
          </div>

          {isLoadingHunks ? (
            <div className="dcs-inspector__loading">正在读取待审阅建议…</div>
          ) : pendingHunks.length === 0 ? (
            <div className="dcs-inspector__empty-compact">
              暂无待审阅的修改建议
            </div>
          ) : (
            <div className="dcs-inspector__hunk-list">
              {pendingHunks.map((hunk) => {
                const needsVerify = requiresHumanVerification(hunk.guard_flags);
                const guardText = needsVerify
                  ? formatGuardNotice(hunk.guard_flags)
                  : "";
                const isChecked = Boolean(verifiedIds[hunk.id]);
                const isBusy = busyHunkId === hunk.id;

                return (
                  <article
                    key={hunk.id}
                    className={`dcs-inspector__card ${
                      needsVerify ? "dcs-inspector__card--amber" : ""
                    }`}
                  >
                    <div className="dcs-inspector__diff">
                      {hunk.prefix_ctx && (
                        <div className="dcs-inspector__diff-ctx">
                          …{hunk.prefix_ctx}
                        </div>
                      )}
                      {hunk.old_text && (
                        <div className="dcs-inspector__diff-del">
                          {hunk.old_text}
                        </div>
                      )}
                      {hunk.new_text && (
                        <div className="dcs-inspector__diff-add">
                          {hunk.new_text}
                        </div>
                      )}
                      {hunk.suffix_ctx && (
                        <div className="dcs-inspector__diff-ctx">
                          {hunk.suffix_ctx}…
                        </div>
                      )}
                    </div>

                    {needsVerify && (
                      <div className="dcs-inspector__guard" role="alert">
                        <div className="dcs-inspector__guard-head">
                          <span className="dcs-dot dcs-dot--amber" />
                          <span>{guardText}</span>
                        </div>
                        <label className="dcs-inspector__guard-check">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={isBusy}
                            onChange={(e) =>
                              handleToggleVerify(hunk.id, e.target.checked)
                            }
                          />
                          <span>我已核对事实变更</span>
                        </label>
                      </div>
                    )}

                    <div className="dcs-inspector__card-actions">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleReject(hunk.id)}
                      >
                        忽略
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={isBusy || (needsVerify && !isChecked)}
                        onClick={() => void handleAccept(hunk)}
                      >
                        采纳
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* 4. Soft Bottom Usage Card */}
      <footer className="dcs-inspector__usage" aria-label="创作模式与用量">
        {!activeUsage ? (
          <div className="dcs-inspector__usage-local">
            <span className="dcs-dot dcs-dot--muted" />
            <span>当前为纯净本地写作模式</span>
          </div>
        ) : (
          <>
            <div className="dcs-inspector__usage-row">
              <span className="dcs-inspector__usage-label">
                近 {activeUsage.days || 30} 天调用次数
              </span>
              <span className="dcs-inspector__usage-value">
                {activeUsage.total_calls.toLocaleString("zh-CN")} 次
              </span>
            </div>
            <div className="dcs-inspector__usage-row">
              <span className="dcs-inspector__usage-label">预估费用</span>
              <span className="dcs-inspector__usage-value">
                {formatEstimatedCost(activeUsage.total_cost_usd)}
              </span>
            </div>
            <div className="dcs-inspector__usage-sub">
              累计生成约{" "}
              {formatEstimatedOutputChars(activeUsage.total_output_tokens)} 字
            </div>
          </>
        )}
      </footer>
    </>
  );
}

function SparkIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 1.75L9.55 6.45L14.25 8L9.55 9.55L8 14.25L6.45 9.55L1.75 8L6.45 6.45L8 1.75Z" />
    </svg>
  );
}

function ChevronIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{
        transform: expanded ? "rotate(180deg)" : "rotate(0deg)",
        transition: "transform 150ms ease",
        flexShrink: 0,
      }}
    >
      <path d="M4 6L8 10L12 6" />
    </svg>
  );
}
