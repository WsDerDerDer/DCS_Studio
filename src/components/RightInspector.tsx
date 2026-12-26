import {
  computeAcceptAllEligibility,
  type FrictionMode,
  type ReviewHunk,
} from "../store/frictionStore";
import type {
  CommitEventItem,
  LintIssue,
  RightTab,
} from "../store/workspaceStore";

export interface RightInspectorProps {
  activeTab: RightTab;
  onTabChange: (tab: RightTab) => void;
  mode: FrictionMode;
  hunks: ReviewHunk[];
  lastToast: string | null;
  onClearToast: () => void;
  onAcceptAllHunks: () => void;
  onAcceptSingleHunk: (hunkId: string, humanVerified: boolean) => void;
  onRejectHunk: (hunkId: string) => void;

  // Streaming via Tauri Channel (50ms batched)
  streamBufferText: string;
  isStreaming: boolean;
  onTriggerStreamWrite: () => void;

  // Commit staging
  commitEvents: CommitEventItem[];
  onToggleCommitEventSelected: (id: string) => void;
  onUpdateCommitEventValue: (id: string, newValue: string) => void;
  onCommitSelectedEvents: () => void;
  onSimulateUndoInvalidate: () => void;
  dailyBatchQueueCount: number;
  onRunDailyBatchSettlement: () => void;

  // Lint
  lintIssues: LintIssue[];
  truncatedPendingCount: number;
  onSuppressLintIssue: (id: string) => void;
  onRestoreLintIssue: (id: string) => void;
  onManualContinueCascade: () => void;
}

export function RightInspector({
  activeTab,
  onTabChange,
  mode,
  hunks,
  lastToast,
  onClearToast,
  onAcceptAllHunks,
  onAcceptSingleHunk,
  onRejectHunk,
  streamBufferText,
  isStreaming,
  onTriggerStreamWrite,
  commitEvents,
  onToggleCommitEventSelected,
  onUpdateCommitEventValue,
  onCommitSelectedEvents,
  onSimulateUndoInvalidate,
  dailyBatchQueueCount,
  onRunDailyBatchSettlement,
  lintIssues,
  truncatedPendingCount,
  onSuppressLintIssue,
  onRestoreLintIssue,
  onManualContinueCascade,
}: RightInspectorProps) {
  const eligibility = computeAcceptAllEligibility(mode, hunks);
  const stagedHunkCount = hunks.filter((h) => h.hunk_status === "STAGED").length;
  const activeLintCount = lintIssues.filter((l) => !l.suppressed).length;
  const stagingCommitCount = commitEvents.filter(
    (e) => e.status === "PROPOSED" || e.status === "STAGING"
  ).length;

  // Group commit events by entity_name
  const commitByEntity = commitEvents.reduce<Record<string, CommitEventItem[]>>(
    (acc, ev) => {
      if (!acc[ev.entity_name]) acc[ev.entity_name] = [];
      acc[ev.entity_name].push(ev);
      return acc;
    },
    {}
  );

  return (
    <aside
      style={{
        width: 332,
        borderLeft: "1px solid #262a33",
        background: "#13161c",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        flexShrink: 0,
      }}
    >
      {/* Strictly 3 Fixed Tabs */}
      <div
        style={{
          display: "flex",
          borderBottom: "1px solid #262a33",
          fontSize: 11,
        }}
      >
        {(
          [
            { id: "commit", label: `Commit（${stagingCommitCount}）` },
            { id: "lint", label: `Lint（${activeLintCount}）` },
            { id: "shadow", label: `Shadow Buffer（${stagedHunkCount}）` },
          ] as Array<{ id: RightTab; label: string }>
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              style={{
                flex: 1,
                padding: "8px 2px",
                border: "none",
                borderBottom: active ? "2px solid #60a5fa" : "2px solid transparent",
                background: active ? "#1a1f29" : "transparent",
                color: active ? "#f3f4f6" : "#9ca3af",
                cursor: "pointer",
                fontWeight: active ? 600 : 400,
                whiteSpace: "nowrap",
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Scrollable Tab Body */}
      <div
        style={{
          flex: 1,
          padding: 10,
          overflowY: "auto",
          fontSize: 12,
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        {lastToast && (
          <div
            onClick={onClearToast}
            style={{
              padding: "6px 8px",
              borderRadius: 4,
              background: "#3b1d1d",
              border: "1px solid #7f1d1d",
              color: "#fecaca",
              cursor: "pointer",
              fontSize: 11,
            }}
          >
            {lastToast}
          </div>
        )}

        {/* TAB 1: COMMIT */}
        {activeTab === "commit" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                onClick={onCommitSelectedEvents}
                style={{
                  flex: 1,
                  padding: "6px 8px",
                  borderRadius: 4,
                  border: "none",
                  background: "#1d4ed8",
                  color: "#fff",
                  cursor: "pointer",
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                提交勾选变更
              </button>
              <button
                type="button"
                onClick={onSimulateUndoInvalidate}
                title="模拟正文按 Cmd/Ctrl+Z 撤销采纳，关联同 tx_id 的未提交状态置灰"
                style={{
                  padding: "6px 8px",
                  borderRadius: 4,
                  border: "1px solid #475569",
                  background: "#1e293b",
                  color: "#cbd5e1",
                  cursor: "pointer",
                  fontSize: 11,
                }}
              >
                模拟 Undo 失效
              </button>
            </div>

            {Object.entries(commitByEntity).map(([entityName, items]) => (
              <div
                key={entityName}
                style={{
                  padding: 8,
                  borderRadius: 6,
                  border: "1px solid #262a33",
                  background: "#181c24",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ fontWeight: 600, color: "#e5e7eb", fontSize: 12 }}>
                  {entityName}
                </div>
                {items.map((ev) => {
                  const isInvalidated = ev.status === "INVALIDATED_BY_UNDO";
                  const isCommitted = ev.status === "COMMITTED";
                  const isNonFact = ev.modality !== "FACT";
                  return (
                    <div
                      key={ev.id}
                      style={{
                        padding: 6,
                        borderRadius: 4,
                        border: isNonFact
                          ? "1px solid #a16207"
                          : "1px solid #2c3340",
                        background: isInvalidated ? "#14161b" : "#11141a",
                        opacity: isInvalidated ? 0.45 : 1,
                        fontSize: 11,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                        }}
                      >
                        <label
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 5,
                            cursor:
                              isInvalidated || isCommitted
                                ? "not-allowed"
                                : "pointer",
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={ev.selected}
                            disabled={isInvalidated || isCommitted}
                            onChange={() => onToggleCommitEventSelected(ev.id)}
                          />
                          <span style={{ fontWeight: 600 }}>{ev.field}</span>
                        </label>
                        <span
                          style={{
                            padding: "1px 5px",
                            borderRadius: 3,
                            fontSize: 10,
                            background: isNonFact ? "#422006" : "#064e3b",
                            color: isNonFact ? "#fde047" : "#a7f3d0",
                          }}
                        >
                          {ev.modality}
                        </span>
                      </div>

                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 4,
                          marginTop: 4,
                        }}
                      >
                        <span style={{ color: "#94a3b8" }}>{ev.old_value} →</span>
                        <input
                          type="text"
                          value={ev.new_value}
                          disabled={isInvalidated || isCommitted}
                          onChange={(e) =>
                            onUpdateCommitEventValue(ev.id, e.target.value)
                          }
                          style={{
                            flex: 1,
                            background: "#0f1115",
                            color: "#e2e8f0",
                            border: "1px solid #334155",
                            borderRadius: 3,
                            padding: "2px 5px",
                            fontSize: 11,
                          }}
                        />
                      </div>

                      <div
                        style={{
                          marginTop: 3,
                          fontSize: 10,
                          color: isInvalidated ? "#f87171" : "#64748b",
                        }}
                      >
                        {isInvalidated
                          ? `INVALIDATED_BY_UNDO（tx: ${ev.tx_id}）`
                          : `${ev.status} · tx: ${ev.tx_id}`}
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}

        {/* TAB 2: LINT */}
        {activeTab === "lint" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {(["ERROR", "WARN", "INFO"] as const).map((severity) => {
              const group = lintIssues.filter((l) => l.severity === severity);
              if (group.length === 0) return null;
              const badgeColor =
                severity === "ERROR"
                  ? "#f87171"
                  : severity === "WARN"
                    ? "#fbbf24"
                    : "#60a5fa";
              return (
                <div key={severity} style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, color: badgeColor }}>
                    {severity}（{group.filter((g) => !g.suppressed).length}）
                  </div>
                  {group.map((issue) => (
                    <div
                      key={issue.id}
                      style={{
                        padding: 8,
                        borderRadius: 6,
                        border: "1px solid #262a33",
                        background: "#181c24",
                        opacity: issue.suppressed ? 0.45 : 1,
                        fontSize: 11,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <span style={{ color: "#e5e7eb", fontWeight: 600 }}>
                          {issue.code}
                        </span>
                        <span style={{ color: "#64748b", fontSize: 10 }}>
                          {issue.layer}
                        </span>
                      </div>
                      <div style={{ color: "#cbd5e1", marginTop: 3 }}>
                        {issue.message}
                      </div>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          marginTop: 4,
                          fontSize: 10,
                          color: "#94a3b8",
                        }}
                      >
                        <span>左：{issue.evidence_left}</span>
                        <span>右：{issue.evidence_right}</span>
                      </div>
                      <div style={{ marginTop: 5 }}>
                        <button
                          type="button"
                          onClick={() =>
                            issue.suppressed
                              ? onRestoreLintIssue(issue.id)
                              : onSuppressLintIssue(issue.id)
                          }
                          style={{
                            padding: "2px 7px",
                            borderRadius: 4,
                            border: "1px solid #334155",
                            background: "#1f2937",
                            color: "#cbd5e1",
                            cursor: "pointer",
                            fontSize: 10,
                          }}
                        >
                          {issue.suppressed ? "恢复提示" : "Suppress（忽略）"}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        )}

        {/* TAB 3: SHADOW BUFFER */}
        {activeTab === "shadow" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <button
              type="button"
              disabled={isStreaming}
              onClick={onTriggerStreamWrite}
              style={{
                padding: "6px 10px",
                borderRadius: 4,
                border: "1px solid #3b82f6",
                background: isStreaming ? "#1e293b" : "#1e3a5f",
                color: "#dbeafe",
                cursor: isStreaming ? "wait" : "pointer",
                fontSize: 11,
                fontWeight: 600,
              }}
            >
              {isStreaming ? "流式施工中（50ms 批刷）…" : "发起纯正文流式施工（Channel）"}
            </button>

            {streamBufferText && (
              <div
                style={{
                  padding: 8,
                  borderRadius: 6,
                  border: "1px solid #1e40af",
                  background: "#0f172a",
                  color: "#e2e8f0",
                  fontSize: 12,
                  lineHeight: 1.65,
                  whiteSpace: "pre-wrap",
                }}
              >
                {streamBufferText}
              </div>
            )}

            <button
              type="button"
              disabled={!eligibility.allowed}
              onClick={onAcceptAllHunks}
              style={{
                padding: "6px 10px",
                borderRadius: 4,
                border: "none",
                background: eligibility.allowed ? "#15803d" : "#374151",
                color: eligibility.allowed ? "#ffffff" : "#9ca3af",
                cursor: eligibility.allowed ? "pointer" : "not-allowed",
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              {eligibility.reason === "FACT_DRIFT_BLOCKED"
                ? "⛔ 已禁用一键接受（存在 FACT_DRIFT_BLOCKED）"
                : eligibility.reason === "STRICT_MODE_REQUIRES_PER_HUNK"
                  ? "Strict 模式需逐 Hunk 审阅"
                  : "全部接受（Cmd/Ctrl+Enter）"}
            </button>

            {hunks.map((h) => {
              const isBlocked = h.guard_flags.includes("FACT_DRIFT_BLOCKED");
              return (
                <div
                  key={h.id}
                  style={{
                    padding: 8,
                    borderRadius: 6,
                    border: isBlocked
                      ? "1px solid #dc2626"
                      : "1px solid #2c3340",
                    background: "#181c24",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: 4,
                      fontSize: 11,
                    }}
                  >
                    <span style={{ color: isBlocked ? "#f87171" : "#94a3b8" }}>
                      {isBlocked
                        ? `⚠ 保真阻断：${h.drift_reason ?? "FACT_DRIFT_BLOCKED"}`
                        : "润色建议"}
                    </span>
                    <span style={{ color: "#64748b" }}>{h.hunk_status}</span>
                  </div>
                  <div style={{ color: "#fca5a5", textDecoration: "line-through" }}>
                    {h.old_text}
                  </div>
                  <div style={{ color: "#86efac", marginTop: 2 }}>{h.new_text}</div>
                  {h.hunk_status === "STAGED" && (
                    <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                      <button
                        type="button"
                        onClick={() => onAcceptSingleHunk(h.id, isBlocked)}
                        style={{
                          flex: 1,
                          padding: "4px 6px",
                          borderRadius: 4,
                          border: "none",
                          background: isBlocked ? "#b91c1c" : "#1d4ed8",
                          color: "#fff",
                          fontSize: 11,
                          cursor: "pointer",
                        }}
                      >
                        {isBlocked ? "我已核实，人工放行" : "接受"}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRejectHunk(h.id)}
                        style={{
                          padding: "4px 8px",
                          borderRadius: 4,
                          border: "1px solid #475569",
                          background: "#1e293b",
                          color: "#cbd5e1",
                          fontSize: 11,
                          cursor: "pointer",
                        }}
                      >
                        拒绝
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Persistent Footer: TRUNCATED_PENDING Banner (Lint) + Flow Mode Daily Settlement Button */}
      {activeTab === "lint" && truncatedPendingCount > 0 && (
        <div
          style={{
            padding: "8px 10px",
            borderTop: "1px solid #1e3a8a",
            background: "#172554",
            color: "#bfdbfe",
            fontSize: 11,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <span>
            TRUNCATED_PENDING：尚有 {truncatedPendingCount} 个下游 Beat 待手动续算
          </span>
          <button
            type="button"
            onClick={onManualContinueCascade}
            style={{
              padding: "3px 7px",
              borderRadius: 4,
              border: "1px solid #60a5fa",
              background: "#1d4ed8",
              color: "#fff",
              cursor: "pointer",
              fontSize: 10,
              whiteSpace: "nowrap",
            }}
          >
            续算
          </button>
        </div>
      )}

      {mode === "Flow" && activeTab === "commit" && (
        <div
          style={{
            padding: "8px 10px",
            borderTop: "1px solid #262a33",
            background: "#161b24",
          }}
        >
          <button
            type="button"
            onClick={onRunDailyBatchSettlement}
            style={{
              width: "100%",
              padding: "7px 10px",
              borderRadius: 4,
              border: "1px solid #10b981",
              background: "#065f46",
              color: "#d1fae5",
              cursor: "pointer",
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            今日收工一键补账（队列 {dailyBatchQueueCount}）
          </button>
        </div>
      )}
    </aside>
  );
}
