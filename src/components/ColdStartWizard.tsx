import type { ColdStartState } from "../store/workspaceStore";

export interface ColdStartWizardProps {
  state: ColdStartState;
  onClose: () => void;
  onStepChange: (step: 1 | 2 | 3) => void;
  onRawTextChange: (text: string) => void;
  onExecuteStep1: () => void;
  onToggleWhitelist: (id: string) => void;
  onAnchorModeChange: (mode: "MANUAL_CARD" | "LAST_3_CHAPTERS") => void;
  onUpdateAnchor: (
    patch: Partial<
      Pick<
        ColdStartState,
        | "anchorProtagonistLocation"
        | "anchorProtagonistRealm"
        | "anchorInjuryLevel"
        | "anchorCoreItems"
      >
    >
  ) => void;
  onComplete: () => void;
}

const INJURY_LEVELS: ColdStartState["anchorInjuryLevel"][] = [
  "NONE",
  "LIGHT",
  "MODERATE",
  "SEVERE",
  "CRITICAL",
  "DEAD",
];

export function ColdStartWizard({
  state,
  onClose,
  onStepChange,
  onRawTextChange,
  onExecuteStep1,
  onToggleWhitelist,
  onAnchorModeChange,
  onUpdateAnchor,
  onComplete,
}: ColdStartWizardProps) {
  if (!state.open) return null;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.68)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 50,
      }}
    >
      <div
        style={{
          width: 580,
          maxWidth: "92vw",
          background: "#161920",
          border: "1px solid #334155",
          borderRadius: 10,
          padding: 18,
          color: "#e6e8ee",
          display: "flex",
          flexDirection: "column",
          gap: 14,
          fontSize: 13,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <strong>存量长篇 3 步冷启动导入向导</strong>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: "transparent",
              border: "none",
              color: "#94a3b8",
              cursor: "pointer",
              fontSize: 16,
            }}
          >
            ×
          </button>
        </div>

        {/* Stepper */}
        <div style={{ display: "flex", gap: 8, fontSize: 11 }}>
          {(
            [
              { step: 1, label: "1. 导入即写（0 Token）" },
              { step: 2, label: "2. 核心实体白名单" },
              { step: 3, label: "3. 基准状态速填 / 近3章提取" },
            ] as const
          ).map((item) => {
            const active = state.step === item.step;
            return (
              <button
                key={item.step}
                type="button"
                onClick={() => onStepChange(item.step)}
                style={{
                  flex: 1,
                  padding: "6px 8px",
                  borderRadius: 5,
                  border: active ? "1px solid #60a5fa" : "1px solid #2e3440",
                  background: active ? "#1e3a5f" : "#1c2029",
                  color: active ? "#dbeafe" : "#94a3b8",
                  cursor: "pointer",
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Step 1 */}
        {state.step === 1 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 12, color: "#94a3b8" }}>
              粘贴或导入存量章节正文。导入后立即标记为{" "}
              <code style={{ color: "#c4b5fd" }}>LEGACY_UNEXTRACTED</code>
              ，零红点、零后台偷跑提取，可立即开写下一章。
            </div>
            <textarea
              value={state.rawText}
              onChange={(e) => onRawTextChange(e.target.value)}
              rows={8}
              style={{
                width: "100%",
                boxSizing: "border-box",
                background: "#0f1115",
                color: "#e2e8f0",
                border: "1px solid #334155",
                borderRadius: 6,
                padding: 10,
                fontSize: 12,
                lineHeight: 1.6,
              }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button
                type="button"
                onClick={onExecuteStep1}
                style={{
                  padding: "6px 14px",
                  borderRadius: 5,
                  border: "none",
                  background: "#1d4ed8",
                  color: "#fff",
                  cursor: "pointer",
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                导入并标记 LEGACY_UNEXTRACTED →
              </button>
            </div>
          </div>
        )}

        {/* Step 2 */}
        {state.step === 2 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontSize: 12, color: "#94a3b8" }}>
              已导入 {state.importedChapters} 章 / {state.importedWords} 字（
              {state.legacyStatus}）。请勾选高频核心实体加入白名单：
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {state.candidateEntities.map((c) => {
                const checked = state.selectedWhitelistIds.includes(c.id);
                return (
                  <label
                    key={c.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "7px 10px",
                      borderRadius: 6,
                      border: "1px solid #262a33",
                      background: "#181c24",
                      cursor: "pointer",
                      fontSize: 12,
                    }}
                  >
                    <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => onToggleWhitelist(c.id)}
                      />
                      <strong>{c.name}</strong>
                      <span style={{ color: "#64748b", fontSize: 11 }}>
                        {c.kind}
                      </span>
                    </span>
                    <span style={{ color: "#94a3b8", fontSize: 11 }}>
                      出现 {c.freq} 次
                    </span>
                  </label>
                );
              })}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <button
                type="button"
                onClick={() => onStepChange(1)}
                style={{
                  padding: "6px 12px",
                  borderRadius: 5,
                  border: "1px solid #334155",
                  background: "#1c2029",
                  color: "#cbd5e1",
                  cursor: "pointer",
                  fontSize: 12,
                }}
              >
                ← 上一步
              </button>
              <button
                type="button"
                onClick={() => onStepChange(3)}
                style={{
                  padding: "6px 14px",
                  borderRadius: 5,
                  border: "none",
                  background: "#1d4ed8",
                  color: "#fff",
                  cursor: "pointer",
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                下一步：设置基准状态 →
              </button>
            </div>
          </div>
        )}

        {/* Step 3 */}
        {state.step === 3 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                onClick={() => onAnchorModeChange("MANUAL_CARD")}
                style={{
                  flex: 1,
                  padding: "6px 10px",
                  borderRadius: 5,
                  border:
                    state.anchorMode === "MANUAL_CARD"
                      ? "1px solid #34d399"
                      : "1px solid #2e3440",
                  background:
                    state.anchorMode === "MANUAL_CARD" ? "#064e3b" : "#1c2029",
                  color:
                    state.anchorMode === "MANUAL_CARD" ? "#a7f3d0" : "#cbd5e1",
                  cursor: "pointer",
                  fontSize: 12,
                }}
              >
                当前基准状态速填卡（推荐）
              </button>
              <button
                type="button"
                onClick={() => onAnchorModeChange("LAST_3_CHAPTERS")}
                style={{
                  flex: 1,
                  padding: "6px 10px",
                  borderRadius: 5,
                  border:
                    state.anchorMode === "LAST_3_CHAPTERS"
                      ? "1px solid #60a5fa"
                      : "1px solid #2e3440",
                  background:
                    state.anchorMode === "LAST_3_CHAPTERS" ? "#1e3a5f" : "#1c2029",
                  color:
                    state.anchorMode === "LAST_3_CHAPTERS" ? "#dbeafe" : "#cbd5e1",
                  cursor: "pointer",
                  fontSize: 12,
                }}
              >
                仅自动提取最近 3 章
              </button>
            </div>

            {state.anchorMode === "MANUAL_CARD" ? (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: 8,
                  fontSize: 12,
                }}
              >
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span style={{ color: "#94a3b8" }}>主角当前位置</span>
                  <input
                    type="text"
                    value={state.anchorProtagonistLocation}
                    onChange={(e) =>
                      onUpdateAnchor({ anchorProtagonistLocation: e.target.value })
                    }
                    style={{
                      background: "#0f1115",
                      color: "#e2e8f0",
                      border: "1px solid #334155",
                      borderRadius: 4,
                      padding: "5px 8px",
                    }}
                  />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span style={{ color: "#94a3b8" }}>主角当前修为</span>
                  <input
                    type="text"
                    value={state.anchorProtagonistRealm}
                    onChange={(e) =>
                      onUpdateAnchor({ anchorProtagonistRealm: e.target.value })
                    }
                    style={{
                      background: "#0f1115",
                      color: "#e2e8f0",
                      border: "1px solid #334155",
                      borderRadius: 4,
                      padding: "5px 8px",
                    }}
                  />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span style={{ color: "#94a3b8" }}>伤势等级（受控枚举）</span>
                  <select
                    value={state.anchorInjuryLevel}
                    onChange={(e) =>
                      onUpdateAnchor({
                        anchorInjuryLevel: e.target
                          .value as ColdStartState["anchorInjuryLevel"],
                      })
                    }
                    style={{
                      background: "#0f1115",
                      color: "#e2e8f0",
                      border: "1px solid #334155",
                      borderRadius: 4,
                      padding: "5px 8px",
                    }}
                  >
                    {INJURY_LEVELS.map((lvl) => (
                      <option key={lvl} value={lvl}>
                        {lvl}
                      </option>
                    ))}
                  </select>
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span style={{ color: "#94a3b8" }}>随身核心物品</span>
                  <input
                    type="text"
                    value={state.anchorCoreItems}
                    onChange={(e) =>
                      onUpdateAnchor({ anchorCoreItems: e.target.value })
                    }
                    style={{
                      background: "#0f1115",
                      color: "#e2e8f0",
                      border: "1px solid #334155",
                      borderRadius: 4,
                      padding: "5px 8px",
                    }}
                  />
                </label>
              </div>
            ) : (
              <div
                style={{
                  padding: 10,
                  borderRadius: 6,
                  border: "1px solid #262a33",
                  background: "#181c24",
                  fontSize: 12,
                  color: "#cbd5e1",
                }}
              >
                将仅对最近 3 章（Ch.N-2 ~ Ch.N）调用 Logic-Fast 生成 Rolling Anchor
                基准快照，绝不在后台偷跑更早章节的历史提取。
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <button
                type="button"
                onClick={() => onStepChange(2)}
                style={{
                  padding: "6px 12px",
                  borderRadius: 5,
                  border: "1px solid #334155",
                  background: "#1c2029",
                  color: "#cbd5e1",
                  cursor: "pointer",
                  fontSize: 12,
                }}
              >
                ← 上一步
              </button>
              <button
                type="button"
                onClick={onComplete}
                style={{
                  padding: "6px 14px",
                  borderRadius: 5,
                  border: "none",
                  background: "#15803d",
                  color: "#fff",
                  cursor: "pointer",
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                完成冷启动并进入创作
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
