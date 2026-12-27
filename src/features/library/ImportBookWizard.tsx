import { useState } from "react";
import { canonicalize } from "../../editor/imeQueue";
import { Button, Modal } from "../../design-system/components";

interface ParsedSection {
  title: string;
  body: string;
}

const CHAPTER_HEADING_REGEX =
  /^\s*(第[0-9零一二三四五六七八九十百千万两]+[章回节卷].*|#{1,3}\s+.+)$/gm;

const HEADING_TRIGGER_PREFIX_RE =
  /^\s*(第[0-9零一二三四五六七八九十百千万两]+[章回节卷]|#{1,3}\s+)/;

type ImportStage = "idle" | "decoding" | "splitting" | "writing";

function splitManuscript(raw: string): ParsedSection[] {
  const normalized = canonicalize(raw);
  if (!normalized.trim()) return [];
  CHAPTER_HEADING_REGEX.lastIndex = 0;
  const matches = Array.from(normalized.matchAll(CHAPTER_HEADING_REGEX));
  if (matches.length === 0) {
    return [{ title: "第 1 章 导入正文", body: normalized.trim() }];
  }

  const sections: ParsedSection[] = [];
  const firstIndex = matches[0]!.index ?? 0;
  if (firstIndex > 0) {
    const leading = normalized.slice(0, firstIndex).trim();
    if (leading) {
      sections.push({
        title: "序章 / 引言",
        body: leading,
      });
    }
  }

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const start = (m.index ?? 0) + m[0].length;
    const end =
      i + 1 < matches.length
        ? matches[i + 1]!.index ?? normalized.length
        : normalized.length;
    sections.push({
      title: m[0].trim().replace(/^#{1,3}\s+/, "").trim(),
      body: normalized.slice(start, end).trim(),
    });
  }
  return sections;
}

function escapeChapterHeading(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return "";
  if (HEADING_TRIGGER_PREFIX_RE.test(trimmed)) {
    const plain = trimmed.replace(/^#{1,3}\s+/, "").trim();
    return `〔${plain}〕`;
  }
  return trimmed;
}

async function decodeTextFile(
  file: File
): Promise<{ text: string; encodingLabel: string }> {
  const buffer = await file.arrayBuffer();
  try {
    const utf8 = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    return { text: utf8, encodingLabel: "已自动识别为 UTF-8 编码" };
  } catch {
    const gbk = new TextDecoder("gb18030").decode(buffer);
    return { text: gbk, encodingLabel: "已自动识别为 GBK 编码" };
  }
}

export interface ImportBookWizardProps {
  open: boolean;
  onClose: () => void;
  onConfirmImport: (payload: {
    title: string;
    genre: string;
    rawText: string;
  }) => Promise<void>;
}

export function ImportBookWizard({
  open,
  onClose,
  onConfirmImport,
}: ImportBookWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [title, setTitle] = useState("");
  const [genre, setGenre] = useState("仙侠");
  const [rawText, setRawText] = useState("");
  const [sections, setSections] = useState<ParsedSection[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [encodingLabel, setEncodingLabel] = useState<string | null>(null);
  const [stage, setStage] = useState<ImportStage>("idle");
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);

  const selectedSection = sections[selectedIdx] ?? null;

  const resetAndClose = () => {
    setStep(1);
    setTitle("");
    setRawText("");
    setSections([]);
    setSelectedIdx(0);
    setEncodingLabel(null);
    setStage("idle");
    setError(null);
    setTitleError(null);
    onClose();
  };

  const loadFile = async (file: File) => {
    setError(null);
    setStage("decoding");
    try {
      const { text, encodingLabel: detected } = await decodeTextFile(file);
      setEncodingLabel(detected);
      setRawText(text);
      const baseName = file.name.replace(/\.(txt|md|markdown)$/i, "").trim();
      if (!title && baseName) {
        setTitle(baseName);
        setTitleError(null);
      }

      setStage("splitting");
      const parsed = splitManuscript(text);
      setSections(parsed);
      setSelectedIdx(0);
      if (parsed.length > 0) {
        setStep(2);
      } else {
        setError("文件内容为空，请选择包含正文的文本文件");
      }
    } catch (err) {
      setError(`读取文件失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setStage("idle");
    }
  };

  const mergeWithPrev = (idx: number) => {
    if (idx <= 0 || idx >= sections.length) return;
    const prev = sections[idx - 1]!;
    const curr = sections[idx]!;
    const safeMergedTitle = escapeChapterHeading(curr.title);
    const next = [...sections];
    next[idx - 1] = {
      title: prev.title,
      body: [prev.body, safeMergedTitle, curr.body].filter(Boolean).join("\n\n"),
    };
    next.splice(idx, 1);
    setSections(next);
    setSelectedIdx(Math.max(0, idx - 1));
  };

  const handlePreviewSplit = () => {
    if (!rawText.trim()) {
      setError("请先选择文本文件或粘贴书稿正文");
      return;
    }
    setError(null);
    setStage("splitting");
    const parsed = splitManuscript(rawText);
    setSections(parsed);
    setSelectedIdx(0);
    setStage("idle");
    if (parsed.length === 0) {
      setError("未检测到有效正文内容，请检查输入");
      return;
    }
    setStep(2);
  };

  const handleConfirm = async () => {
    if (!title.trim()) {
      setTitleError("请填写作品名称");
      return;
    }
    if (sections.length === 0 && !rawText.trim()) {
      setError("没有可导入的章节内容，请返回上一步重新选择文件");
      return;
    }
    setImporting(true);
    setStage("writing");
    setError(null);
    setTitleError(null);
    try {
      // Build full manuscript string only once at confirm time.
      const finalRawText =
        sections.length > 0
          ? sections.map((s) => `${s.title}\n\n${s.body}`).join("\n\n")
          : rawText;
      await onConfirmImport({
        title: title.trim(),
        genre,
        rawText: finalRawText,
      });
      resetAndClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
      setStage("idle");
    }
  };

  const stageLabel =
    stage === "decoding"
      ? "正在读取编码…"
      : stage === "splitting"
        ? "正在智能分章…"
        : stage === "writing"
          ? "正在写入本地书库…"
          : null;

  return (
    <Modal
      open={open}
      title={`导入已有书稿 · 步骤 ${step} / 3`}
      onClose={resetAndClose}
      maxWidth={680}
      footer={
        <>
          <Button variant="ghost" onClick={resetAndClose} disabled={importing}>
            取消
          </Button>
          {step > 1 ? (
            <Button
              variant="secondary"
              disabled={importing}
              onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
            >
              上一步
            </Button>
          ) : null}
          {step === 1 ? (
            <Button variant="primary" onClick={handlePreviewSplit}>
              预览切章
            </Button>
          ) : step === 2 ? (
            <Button
              variant="primary"
              onClick={() => {
                if (sections.length === 0) {
                  setError("请至少保留一个章节后再继续");
                  return;
                }
                setError(null);
                setStep(3);
              }}
            >
              下一步
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={importing}
              onClick={() => void handleConfirm()}
            >
              {importing ? "正在入库…" : "建书并入库"}
            </Button>
          )}
        </>
      }
    >
      {/* Phased progress indicator */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          marginBottom: 14,
          fontSize: 11.5,
          color: "var(--text-tertiary)",
        }}
      >
        <span
          style={{
            color:
              step === 1 || stage === "decoding"
                ? "var(--text-primary)"
                : "var(--text-tertiary)",
            fontWeight: step === 1 || stage === "decoding" ? 600 : 400,
          }}
        >
          1. 读取编码
        </span>
        <span>→</span>
        <span
          style={{
            color:
              step === 2 || stage === "splitting"
                ? "var(--text-primary)"
                : "var(--text-tertiary)",
            fontWeight: step === 2 || stage === "splitting" ? 600 : 400,
          }}
        >
          2. 智能分章
        </span>
        <span>→</span>
        <span
          style={{
            color:
              step === 3 || stage === "writing"
                ? "var(--text-primary)"
                : "var(--text-tertiary)",
            fontWeight: step === 3 || stage === "writing" ? 600 : 400,
          }}
        >
          3. 写入本地书库
        </span>
        {stageLabel ? (
          <span
            style={{
              marginLeft: "auto",
              color: "var(--text-secondary)",
              fontWeight: 500,
            }}
          >
            {stageLabel}
          </span>
        ) : null}
      </div>

      {step === 1 ? (
        <div>
          <label
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const file = e.dataTransfer.files[0];
              if (file) void loadFile(file);
            }}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              padding: "36px 24px",
              border: "1px dashed var(--border-strong)",
              borderRadius: 12,
              background: "var(--bg-canvas-elevated)",
              cursor: "pointer",
              marginBottom: 14,
            }}
          >
            <input
              type="file"
              accept=".txt,.md,.markdown"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void loadFile(file);
              }}
            />
            <div style={{ fontSize: 14, fontWeight: 600 }}>
              拖拽 .txt / .md 文件到此处，或点击选择文件
            </div>
            <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
              支持 UTF-8 与 Windows GBK / GB18030 自动识别，按「第X章/卷/回/节」或「# 标题」切章
            </div>
          </label>

          <div className="dcs-field">
            <label className="dcs-field__label">也可以直接粘贴书稿片段</label>
            <textarea
              className="dcs-textarea"
              style={{ minHeight: 120 }}
              placeholder={"序章\n这里是前导正文…\n\n第1章 初逢\n这里是正文…"}
              value={rawText}
              onChange={(e) => {
                setRawText(e.target.value);
                setEncodingLabel(null);
                if (error) setError(null);
              }}
            />
          </div>
        </div>
      ) : null}

      {step === 2 ? (
        <div>
          {encodingLabel ? (
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                marginBottom: 10,
                padding: "3px 10px",
                borderRadius: "var(--radius-pill)",
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-canvas-elevated)",
                fontSize: 11.5,
                color: "var(--text-secondary)",
              }}
            >
              <span className="dcs-dot dcs-dot--green" />
              <span>{encodingLabel}</span>
            </div>
          ) : null}

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "230px 1fr",
              gap: 14,
              minHeight: 280,
            }}
          >
            <div
              style={{
                border: "1px solid var(--border-subtle)",
                borderRadius: 10,
                overflowY: "auto",
                maxHeight: 320,
                padding: 6,
              }}
            >
              {sections.map((sec, idx) => (
                <div
                  key={`${idx}-${sec.title}`}
                  onClick={() => setSelectedIdx(idx)}
                  style={{
                    padding: "7px 8px",
                    borderRadius: 7,
                    cursor: "pointer",
                    background:
                      idx === selectedIdx ? "var(--bg-active)" : "transparent",
                    fontSize: 12.5,
                    marginBottom: 2,
                  }}
                >
                  <div
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      fontWeight: idx === selectedIdx ? 600 : 400,
                    }}
                  >
                    {sec.title}
                  </div>
                  {idx > 0 && idx === selectedIdx ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        mergeWithPrev(idx);
                      }}
                      style={{
                        marginTop: 4,
                        border: "none",
                        background: "transparent",
                        color: "var(--text-secondary)",
                        fontSize: 11,
                        padding: 0,
                        textDecoration: "underline",
                        cursor: "pointer",
                      }}
                    >
                      合并到上一章
                    </button>
                  ) : null}
                </div>
              ))}
            </div>

            <div
              style={{
                border: "1px solid var(--border-subtle)",
                borderRadius: 10,
                padding: 14,
                background: "var(--bg-canvas)",
                overflowY: "auto",
                maxHeight: 320,
              }}
            >
              {selectedSection ? (
                <>
                  <input
                    className="dcs-input"
                    style={{ fontWeight: 600, marginBottom: 10 }}
                    value={selectedSection.title}
                    onChange={(e) => {
                      const next = [...sections];
                      next[selectedIdx] = {
                        ...selectedSection,
                        title: e.target.value,
                      };
                      setSections(next);
                    }}
                  />
                  <div
                    style={{
                      fontFamily: "var(--font-editor-serif)",
                      fontSize: 14,
                      lineHeight: 1.8,
                      color: "var(--text-secondary)",
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {selectedSection.body.slice(0, 360) || "（本章暂无正文）"}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {step === 3 ? (
        <div>
          <div className="dcs-field">
            <label className="dcs-field__label" htmlFor="import-book-title">
              作品名称 *
            </label>
            <input
              id="import-book-title"
              className={`dcs-input${titleError ? " dcs-input--error" : ""}`}
              value={title}
              placeholder="输入书名"
              aria-invalid={Boolean(titleError)}
              onChange={(e) => {
                setTitle(e.target.value);
                if (titleError) setTitleError(null);
              }}
            />
            {titleError ? (
              <div className="dcs-field__error">{titleError}</div>
            ) : null}
          </div>
          <div className="dcs-field">
            <label className="dcs-field__label">题材</label>
            <select
              className="dcs-select"
              value={genre}
              onChange={(e) => setGenre(e.target.value)}
            >
              {["仙侠", "玄幻", "都市", "悬疑", "科幻", "历史", "言情"].map(
                (g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                )
              )}
            </select>
          </div>
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: "var(--bg-canvas-elevated)",
              border: "1px solid var(--border-subtle)",
              fontSize: 12.5,
              color: "var(--text-secondary)",
            }}
          >
            即将导入 <strong>{sections.length}</strong> 个章节
            {encodingLabel ? `（${encodingLabel}）` : ""}
            ，入库后立即可进入沉浸写作并支持全文检索。
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="dcs-field__error" style={{ marginTop: 10 }}>
          {error}
        </div>
      ) : null}
    </Modal>
  );
}
