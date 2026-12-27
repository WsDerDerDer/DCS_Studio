import { useEffect, useMemo, useState } from "react";
import { Button } from "../../design-system/components";
import { usePlatform } from "../../design-system/hooks/usePlatform";
import { computeDiffStats, computeTextDiff } from "./textDiff";
import {
  AI_QUICK_ACTION_LABELS,
  type AiQuickAction,
  type InlineStreamDiffCardProps,
  type PolishDriftViolation,
} from "./types";
import "./aiAssistant.css";

const DEFAULT_CONTEXT_ITEMS = ["当前场景大纲", "近期剧情", "相关设定"];

function formatDriftKind(kind: string): string {
  switch (kind) {
    case "NUMBER_OR_QUANTIFIER_DRIFT":
      return "数字或量词变化";
    case "REALM_RANK_DRIFT":
      return "境界或阶位词汇变化";
    case "ENTITY_NAME_DRIFT":
      return "角色或名称变化";
    default:
      return "关键设定细节变化";
  }
}

function summarizeViolation(v: PolishDriftViolation): string {
  const parts: string[] = [];
  if (v.missing_from_polished.length > 0) {
    parts.push(`移除：${v.missing_from_polished.join("、")}`);
  }
  if (v.added_in_polished.length > 0) {
    parts.push(`新增：${v.added_in_polished.join("、")}`);
  }
  return parts.length > 0
    ? `${formatDriftKind(v.kind)}（${parts.join("；")}）`
    : formatDriftKind(v.kind);
}

const ACTION_PLACEHOLDER: Record<AiQuickAction, string> = {
  polish: "可选补充要求，例如：保持人物口吻冷峻，删去重复形容词",
  expand: "可选补充要求，例如：加强雨夜压迫感与环境声音描写",
  condense: "可选补充要求，例如：保留核心动作与对话，压至原长一半",
  rewrite_tone: "说明目标语气，例如：改为克制留白的古风叙事",
};

export function InlineStreamDiffCard({
  open,
  initialAction = null,
  originalText,
  contextSummaryItems = DEFAULT_CONTEXT_ITEMS,
  status,
  generatedText,
  errorMessage = null,
  guardViolations = [],
  guardWarning = null,
  onGenerate,
  onStop,
  onBeforeApplySnapshot,
  onApply,
  onDiscard,
}: InlineStreamDiffCardProps) {
  const platform = usePlatform();
  const [instruction, setInstruction] = useState("");
  const [activeAction, setActiveAction] = useState<AiQuickAction | null>(
    initialAction
  );
  const [guardAcknowledged, setGuardAcknowledged] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  useEffect(() => {
    setActiveAction(initialAction ?? null);
  }, [initialAction, open]);

  // 每次生成内容或警告变化时重置人工核对勾选，确保新风险必须重新确认
  useEffect(() => {
    setGuardAcknowledged(false);
    setApplyError(null);
  }, [generatedText, status, guardWarning, guardViolations.length]);

  // 监听 Esc：生成中立即中止，空闲/审阅时放弃卡片
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (status === "streaming") {
          onStop();
        } else {
          onDiscard();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, status, onStop, onDiscard]);

  const diffSegments = useMemo(() => {
    if (status !== "review") return [];
    return computeTextDiff(originalText, generatedText);
  }, [status, originalText, generatedText]);

  const diffStats = useMemo(
    () => computeDiffStats(diffSegments),
    [diffSegments]
  );

  const hasGuardAlert =
    Boolean(guardWarning && guardWarning.trim()) ||
    guardViolations.length > 0;

  if (!open) {
    return null;
  }

  const shortcutLabel = platform.format({ mod: true, key: "J" });
  const isStreaming = status === "streaming";
  const isReview = status === "review";
  const canApply =
    isReview &&
    generatedText.trim().length > 0 &&
    (!hasGuardAlert || guardAcknowledged) &&
    !applying;

  const handleSubmitGenerate = () => {
    if (isStreaming) return;
    onGenerate(instruction.trim(), activeAction);
  };

  const handleApply = async () => {
    if (!canApply) return;
    setApplying(true);
    setApplyError(null);
    try {
      // 铁律：采用并写入正文前，强制先完成修改前快照
      await onBeforeApplySnapshot(originalText);
      await onApply(generatedText, !hasGuardAlert || guardAcknowledged);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "写入失败，原文未受影响。";
      setApplyError(msg);
    } finally {
      setApplying(false);
    }
  };

  const headerTitle = activeAction
    ? `行内协作 · ${AI_QUICK_ACTION_LABELS[activeAction]}`
    : `行内写作助手 (${shortcutLabel})`;

  const placeholderText = activeAction
    ? ACTION_PLACEHOLDER[activeAction]
    : "输入创作指令，例如：加强雨夜压迫感，不要剧透幕后黑手";

  return (
    <section
      className={[
        "dcs-inline-ai-card",
        hasGuardAlert && isReview ? "dcs-inline-ai-card--guarded" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label="行内写作协作卡片"
    >
      <div className="dcs-inline-ai-card__header">
        <div className="dcs-inline-ai-card__title-group">
          <span className="dcs-inline-ai-card__title">{headerTitle}</span>
          {isStreaming ? (
            <span className="dcs-inline-ai-card__status">
              <span className="dcs-inline-ai-card__pulse" aria-hidden="true" />
              正在生成…
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="dcs-inline-ai-card__close"
          aria-label="关闭行内写作卡片"
          onClick={isStreaming ? onStop : onDiscard}
        >
          ✕
        </button>
      </div>

      {/* 顶部人话上下文摘要条 */}
      <div className="dcs-inline-ai-context" aria-label="本次参考上下文">
        <span className="dcs-inline-ai-context__label">已参考：</span>
        <span className="dcs-inline-ai-context__items">
          {contextSummaryItems.join(" · ")}
        </span>
      </div>

      {/* 快捷指令输入区 */}
      <div className="dcs-inline-ai-prompt">
        <input
          type="text"
          className="dcs-inline-ai-prompt__input"
          value={instruction}
          disabled={isStreaming || applying}
          placeholder={placeholderText}
          aria-label="自定义创作指令"
          onChange={(event) => setInstruction(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              handleSubmitGenerate();
            }
          }}
        />
        {isStreaming ? (
          <Button variant="secondary" size="sm" onClick={onStop}>
            停止生成 (Esc)
          </Button>
        ) : (
          <Button
            variant="primary"
            size="sm"
            onClick={handleSubmitGenerate}
            disabled={applying}
          >
            {isReview ? "按新指令生成" : "开始生成"}
          </Button>
        )}
      </div>

      {/* 流式输出预览区 */}
      {isStreaming ? (
        <div className="dcs-inline-ai-stream" aria-live="polite">
          {generatedText ? (
            <p className="dcs-inline-ai-stream__text">
              {generatedText}
              <span className="dcs-inline-ai-caret" aria-hidden="true" />
            </p>
          ) : (
            <p className="dcs-inline-ai-stream__placeholder">
              正在构思内容，可随时按 Esc 停止…
            </p>
          )}
        </div>
      ) : null}

      {/* 错误提示 */}
      {status === "error" && errorMessage ? (
        <div className="dcs-inline-ai-error" role="alert">
          <span className="dcs-inline-ai-error__dot" aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      ) : null}

      {/* 柔和黑白 Diff 审阅区（纯 React <span> 渲染，严禁拼接 HTML） */}
      {isReview ? (
        <div className="dcs-inline-ai-diff">
          <div className="dcs-inline-ai-diff__meta">
            <span>修改预览（点击采用前会自动备份原文）</span>
            <span className="dcs-inline-ai-diff__stats">
              <span className="dcs-diff-stat dcs-diff-stat--add">
                +{diffStats.addedChars}
              </span>
              <span className="dcs-diff-stat dcs-diff-stat--del">
                −{diffStats.removedChars}
              </span>
            </span>
          </div>
          <div className="dcs-inline-ai-diff__body">
            {diffSegments.map((seg, index) => {
              if (seg.kind === "delete") {
                return (
                  <span key={`del-${index}`} className="dcs-diff-del">
                    {seg.text}
                  </span>
                );
              }
              if (seg.kind === "insert") {
                return (
                  <span key={`ins-${index}`} className="dcs-diff-ins">
                    {seg.text}
                  </span>
                );
              }
              return (
                <span key={`eq-${index}`} className="dcs-diff-eq">
                  {seg.text}
                </span>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* 事实/人设变更护栏警告 */}
      {isReview && hasGuardAlert ? (
        <div className="dcs-inline-ai-guard" role="alert">
          <div className="dcs-inline-ai-guard__title">
            <span className="dcs-inline-ai-guard__dot" aria-hidden="true" />
            <span>
              {guardWarning?.trim() ||
                "检测到关键数字或设定变化，请人工核对后再采用"}
            </span>
          </div>
          {guardViolations.length > 0 ? (
            <ul className="dcs-inline-ai-guard__list">
              {guardViolations.map((v, idx) => (
                <li key={`${v.kind}-${idx}`}>{summarizeViolation(v)}</li>
              ))}
            </ul>
          ) : null}
          <label className="dcs-inline-ai-guard__confirm">
            <input
              type="checkbox"
              checked={guardAcknowledged}
              onChange={(event) => setGuardAcknowledged(event.target.checked)}
            />
            <span>我已核对上述设定变化，确认采用</span>
          </label>
        </div>
      ) : null}

      {applyError ? (
        <div className="dcs-inline-ai-error" role="alert">
          <span className="dcs-inline-ai-error__dot" aria-hidden="true" />
          <span>{applyError}</span>
        </div>
      ) : null}

      {/* 底部操作栏 */}
      <div className="dcs-inline-ai-card__footer">
        <div className="dcs-inline-ai-card__footer-left">
          <Button
            variant="ghost"
            size="sm"
            onClick={isStreaming ? onStop : onDiscard}
            disabled={applying}
          >
            放弃
          </Button>
          {!isStreaming && (isReview || status === "error") ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={handleSubmitGenerate}
              disabled={applying}
            >
              重新生成
            </Button>
          ) : null}
        </div>
        <div className="dcs-inline-ai-card__footer-right">
          {isReview ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => void handleApply()}
              disabled={!canApply}
            >
              {applying ? "正在备份并写入…" : "采用并写入正文"}
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
