import { useEffect } from "react";
import {
  InsetGroupCard,
  InsetRow,
  SegmentedControl,
  Toggle,
} from "../../design-system/components";
import {
  useWorkspaceStore,
  type AiInvolvement,
} from "../../stores/useWorkspaceStore";

const AI_INTERVENTION_KEY = "dcs-ai-intervention";

function isAiInvolvement(value: string | null): value is AiInvolvement {
  return value === "minimal" || value === "balanced" || value === "active";
}

export function WritingHabitsTab() {
  const pasteAutoClean = useWorkspaceStore((s) => s.pasteAutoClean);
  const setPasteAutoClean = useWorkspaceStore((s) => s.setPasteAutoClean);
  const aiInvolvement = useWorkspaceStore((s) => s.aiInvolvement);
  const setAiInvolvement = useWorkspaceStore((s) => s.setAiInvolvement);
  const dailyWordGoal = useWorkspaceStore((s) => s.dailyWordGoal);
  const setDailyWordGoal = useWorkspaceStore((s) => s.setDailyWordGoal);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(AI_INTERVENTION_KEY);
      if (isAiInvolvement(saved) && saved !== aiInvolvement) {
        setAiInvolvement(saved);
      }
    } catch {
      // Ignore storage errors.
    }
    // Sync persisted preference once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleAiInvolvementChange = (level: AiInvolvement) => {
    setAiInvolvement(level);
    try {
      localStorage.setItem(AI_INTERVENTION_KEY, level);
    } catch {
      // Ignore storage errors.
    }
  };

  return (
    <div>
      <InsetGroupCard title="输入与保存">
        <InsetRow
          label="静默自动保存"
          description="停止输入约 0.8 秒自动保护草稿，停顿 3 秒、切章或失焦自动归档保存"
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              color: "var(--text-secondary)",
            }}
          >
            <span className="dcs-dot dcs-dot--green" />
            <span>已开启</span>
          </span>
        </InsetRow>

        <InsetRow
          label="粘贴自动清理"
          description="自动移除零宽字符、异常换行与行尾多余空格，并提示一键还原原文"
        >
          <Toggle
            checked={pasteAutoClean}
            onChange={setPasteAutoClean}
            ariaLabel="粘贴自动清理"
          />
        </InsetRow>
      </InsetGroupCard>

      <InsetGroupCard title="创作目标与偏好">
        <InsetRow
          label="AI 写作介入度"
          description="控制行内续写提示的触发频率（克制：仅手动呼出；均衡：停顿轻提示；积极：主动给出下一句建议）"
        >
          <SegmentedControl<AiInvolvement>
            ariaLabel="AI 写作介入度"
            value={aiInvolvement}
            onChange={handleAiInvolvementChange}
            options={[
              { value: "minimal", label: "克制" },
              { value: "balanced", label: "均衡" },
              { value: "active", label: "积极" },
            ]}
          />
        </InsetRow>

        <InsetRow label="每日目标字数" description="用于底部状态栏与今日进度展示">
          <input
            type="number"
            className="dcs-input"
            min={500}
            step={500}
            style={{ width: 120, textAlign: "right" }}
            value={dailyWordGoal}
            onChange={(e) => setDailyWordGoal(Number(e.target.value) || 4000)}
          />
        </InsetRow>
      </InsetGroupCard>
    </div>
  );
}
