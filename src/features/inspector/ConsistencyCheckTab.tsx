import { useState } from "react";
import { Button } from "../../design-system/components";
import {
  getDetectorLabel,
  getSeverityMeta,
  getSeverityRank,
  type LintIssueRecord,
} from "./types";

export interface ConsistencyCheckTabProps {
  /** Consistency issues returned by `list_lint_issues(chapter_id)`. */
  issues: readonly LintIssueRecord[];
  /** Loading state while fetching chapter consistency checks. */
  isLoading?: boolean;
  /** Optional map of scene ID -> display title for friendlier location labels. */
  sceneTitleById?: Readonly<Record<string, string>>;
  /** Called when user clicks "定位到场景". */
  onJumpToBeat?: (beatId: string) => void;
  /** Called when user clicks "忽略此提醒". */
  onSuppressIssue?: (issueId: string) => void | Promise<void>;
}

export function ConsistencyCheckTab({
  issues,
  isLoading = false,
  sceneTitleById,
  onJumpToBeat,
  onSuppressIssue,
}: ConsistencyCheckTabProps) {
  const [busyIssueId, setBusyIssueId] = useState<string | null>(null);

  const openIssues = issues
    .filter((issue) => issue.status === "OPEN")
    .slice()
    .sort((a, b) => {
      const rankDiff = getSeverityRank(a.severity) - getSeverityRank(b.severity);
      if (rankDiff !== 0) return rankDiff;
      return b.created_at - a.created_at;
    });

  const handleSuppress = async (issueId: string) => {
    setBusyIssueId(issueId);
    try {
      await onSuppressIssue?.(issueId);
    } finally {
      setBusyIssueId(null);
    }
  };

  if (isLoading) {
    return (
      <div className="dcs-inspector__body">
        <div className="dcs-inspector__loading">正在检查当前章节连贯性…</div>
      </div>
    );
  }

  if (openIssues.length === 0) {
    return (
      <div className="dcs-inspector__body">
        <div className="dcs-inspector__empty" role="status">
          <div className="dcs-inspector__empty-icon">
            <CheckCircleIcon />
          </div>
          <div className="dcs-inspector__empty-title">
            当前章节连贯性良好，未发现设定冲突
          </div>
          <div className="dcs-inspector__empty-desc">
            写作过程中会在后台轻声核查人物、时间线与伏笔线索。
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="dcs-inspector__body">
      <section className="dcs-inspector__section" aria-label="连贯性提醒列表">
        <div className="dcs-inspector__section-head">
          <span className="dcs-inspector__section-title">待处理提醒</span>
          <span className="dcs-inspector__section-count">
            {openIssues.length} 项
          </span>
        </div>

        <div className="dcs-inspector__issue-list">
          {openIssues.map((issue) => {
            const meta = getSeverityMeta(issue.severity);
            const targetBeatId = issue.beat_id ?? issue.evidence_beat_id;
            const sceneTitle =
              targetBeatId && sceneTitleById
                ? sceneTitleById[targetBeatId]
                : undefined;
            const isBusy = busyIssueId === issue.id;

            return (
              <article key={issue.id} className="dcs-inspector__card">
                <div className="dcs-inspector__issue-meta">
                  <span className="dcs-inspector__issue-badge">
                    <span className={`dcs-dot ${meta.dotClass}`} />
                    <span>{meta.label}</span>
                  </span>
                  <span className="dcs-inspector__issue-source">
                    {getDetectorLabel(issue.detector_kind)}
                  </span>
                </div>

                <div className="dcs-inspector__issue-msg">{issue.message}</div>

                {sceneTitle && (
                  <div className="dcs-inspector__issue-loc">
                    位置：{sceneTitle}
                  </div>
                )}

                <div className="dcs-inspector__card-actions">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => void handleSuppress(issue.id)}
                  >
                    忽略此提醒
                  </Button>
                  {targetBeatId && (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => onJumpToBeat?.(targetBeatId)}
                    >
                      定位到场景
                    </Button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function CheckCircleIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6" />
      <path d="M5.5 8.15L7.25 9.9L10.6 6.3" />
    </svg>
  );
}
