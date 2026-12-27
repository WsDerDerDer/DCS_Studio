export type AiQuickAction = "polish" | "expand" | "condense" | "rewrite_tone";

export const AI_QUICK_ACTION_LABELS: Record<AiQuickAction, string> = {
  polish: "润色",
  expand: "扩写",
  condense: "精简",
  rewrite_tone: "换语气",
};

import type {
  PolishDriftKind,
  PolishDriftViolation,
  StreamBatch,
} from "../../services/ipc/types";

export type { PolishDriftKind, PolishDriftViolation, StreamBatch };

export interface SelectionPosition {
  top: number;
  left: number;
}

export interface SelectionBubbleProps {
  visible: boolean;
  position: SelectionPosition;
  selectedText: string;
  onAction: (action: AiQuickAction, selectedText: string) => void;
  onCheckConsistency: (selectedText: string) => void;
  onDismiss: () => void;
}

export interface InlineStreamDiffCardProps {
  open: boolean;
  /** 触发的快捷动作（若由快捷键直接唤起可为空） */
  initialAction?: AiQuickAction | null;
  /** 原文片段（选区润色/改写时传入；光标续写时为空字符串） */
  originalText: string;
  /** 上下文透明摘要项，例如 ["当前场景大纲", "近期剧情", "相关设定"] */
  contextSummaryItems?: string[];
  /** 当前生成状态 */
  status: "idle" | "streaming" | "review" | "error";
  /** 流式累计或完成后的候选正文 */
  generatedText: string;
  /** 错误提示（人话文案） */
  errorMessage?: string | null;
  /** 事实/设定变更护栏警告列表（来自后端 check_post_polish_guard） */
  guardViolations?: PolishDriftViolation[];
  /** 可选的单条温和护栏摘要提示 */
  guardWarning?: string | null;
  /** 触发开始生成（自定义指令或快捷动作） */
  onGenerate: (instruction: string, action: AiQuickAction | null) => void;
  /** 立即中止流式生成（Esc 或按钮触发） */
  onStop: () => void;
  /** 强制写回前快照回调（必须先创建修改前快照再返回） */
  onBeforeApplySnapshot: (originalText: string) => Promise<void>;
  /** 快照完成后真正写入正文 */
  onApply: (newText: string, humanVerified: boolean) => Promise<void> | void;
  /** 放弃并关闭卡片 */
  onDiscard: () => void;
}
