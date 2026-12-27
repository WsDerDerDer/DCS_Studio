import { useState } from "react";
import { Button, SegmentedControl } from "../../design-system/components";
import { isTauriRuntime } from "../../services/ipc/client";
import type {
  ModelEndpointConfig,
  OrganizedResearchDraft,
  ProviderProtocolFamily,
  PublicRefHit,
  ResearchCategory,
  ResearchNoteRecord,
  ResearchScope,
} from "../../services/ipc/types";
import {
  cancelResearchTask,
  fetchWebpageExtract,
  hasApiKey,
  organizeResearchWithAi,
  searchPublicReference,
  upsertResearchNote,
} from "../../services/ipc/workspace";
import { useToastStore } from "../../stores/useToastStore";
import "./vault.css";

type ResearchModalTab = "topic" | "url" | "paste";

const CATEGORY_OPTIONS: { value: ResearchCategory; label: string }[] = [
  { value: "HISTORY", label: "历史制度" },
  { value: "SCIENCE", label: "科学技术" },
  { value: "MEDICINE", label: "医学常识" },
  { value: "MILITARY", label: "军事器物" },
  { value: "GEOGRAPHY", label: "地理风貌" },
  { value: "CULTURE", label: "文化民俗" },
  { value: "LAW", label: "律法行业" },
  { value: "SLANG", label: "行话黑话" },
  { value: "OTHER", label: "其他" },
];

const ENDPOINT_CONFIG_KEY = "dcs-ai-endpoint-config";
const LEGACY_CONFIG_KEY = "dcs-ai-config";

const PRESET_PROTOCOLS: Record<string, ProviderProtocolFamily> = {
  deepseek: "OPEN_AI_COMPAT",
  openai: "OPEN_AI_COMPAT",
  claude: "ANTHROPIC_MESSAGES",
  gemini: "GOOGLE_GEMINI",
  openrouter: "OPEN_AI_COMPAT",
  ollama: "OPEN_AI_COMPAT",
};

function isLoopbackBaseUrl(baseUrl: string): boolean {
  const lower = baseUrl.trim().toLowerCase();
  return (
    lower.startsWith("http://localhost") ||
    lower.startsWith("http://127.0.0.1") ||
    lower.startsWith("http://[::1]")
  );
}

function readSavedEndpointConfig(): {
  cfg: ModelEndpointConfig;
  slotId: string;
  isKeylessLocal: boolean;
} {
  let presetId = "deepseek";
  let baseUrl = "https://api.deepseek.com";
  let modelId = "deepseek-chat";
  let slotMode: "single" | "triple" = "single";

  if (typeof localStorage !== "undefined") {
    try {
      const raw =
        localStorage.getItem(ENDPOINT_CONFIG_KEY) ??
        localStorage.getItem(LEGACY_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          presetId?: string;
          baseUrl?: string;
          modelId?: string;
          slotMode?: string;
        };
        if (
          typeof parsed.presetId === "string" &&
          parsed.presetId in PRESET_PROTOCOLS
        ) {
          presetId = parsed.presetId;
        }
        if (typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()) {
          baseUrl = parsed.baseUrl.trim();
        }
        if (typeof parsed.modelId === "string" && parsed.modelId.trim()) {
          modelId = parsed.modelId.trim();
        }
        if (parsed.slotMode === "triple") {
          slotMode = "triple";
        }
      }
    } catch {
      // Ignore storage parse error and use defaults.
    }
  }

  const isKeylessLocal = presetId === "ollama" || isLoopbackBaseUrl(baseUrl);

  return {
    cfg: {
      protocol: PRESET_PROTOCOLS[presetId] ?? "OPEN_AI_COMPAT",
      base_url: baseUrl,
      model_id: modelId,
      input_usd_per_1m: 0.27,
      output_usd_per_1m: 1.1,
      max_output_tokens: 2048,
    },
    slotId: slotMode === "triple" ? "utility" : "default",
    isKeylessLocal,
  };
}

async function resolveAiConfigOrWarn(): Promise<{
  cfg: ModelEndpointConfig;
  slotId: string;
} | null> {
  const { cfg, slotId, isKeylessLocal } = readSavedEndpointConfig();
  if (isTauriRuntime() && !isKeylessLocal) {
    try {
      const ok = await hasApiKey(slotId);
      if (!ok) {
        return null;
      }
    } catch {
      return null;
    }
  }
  return { cfg, slotId };
}

export interface AiResearchModalProps {
  open: boolean;
  defaultScope: ResearchScope;
  projectId: string | null;
  onClose: () => void;
  onSaved: (note: ResearchNoteRecord) => void;
}

export function AiResearchModal({
  open,
  defaultScope,
  projectId,
  onClose,
  onSaved,
}: AiResearchModalProps) {
  const pushToast = useToastStore((s) => s.pushToast);

  const [tab, setTab] = useState<ResearchModalTab>("topic");
  const [scope, setScope] = useState<ResearchScope>(
    projectId ? defaultScope : "GLOBAL"
  );

  // Tab 1: Topic search / draft
  const [topicQuery, setTopicQuery] = useState("");
  const [useWiki, setUseWiki] = useState(true);
  const [wikiHits, setWikiHits] = useState<PublicRefHit[]>([]);
  const [selectedHitUrl, setSelectedHitUrl] = useState<string | null>(null);
  const [searchedOnce, setSearchedOnce] = useState(false);

  // Tab 2: URL import
  const [urlInput, setUrlInput] = useState("");

  // Tab 3: Paste raw text
  const [pasteInput, setPasteInput] = useState("");

  // Async progress
  const [loading, setLoading] = useState(false);
  const [stepLabel, setStepLabel] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Editable preview draft before save
  const [draft, setDraft] = useState<OrganizedResearchDraft | null>(null);
  const [draftTagsText, setDraftTagsText] = useState("");
  const [draftPointsText, setDraftPointsText] = useState("");
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const hydrateDraft = (next: OrganizedResearchDraft) => {
    setDraft(next);
    setDraftTagsText(next.tags.join("、"));
    setDraftPointsText(next.key_points.join("\n"));
    setErrorMsg(null);
  };

  const resetAndClose = () => {
    if (loading) {
      void cancelResearchTask().catch(() => {});
    }
    setLoading(false);
    setStepLabel(null);
    setErrorMsg(null);
    setDraft(null);
    onClose();
  };

  const handleCancelTask = async () => {
    try {
      await cancelResearchTask();
    } catch {
      // Ignore cancel errors.
    }
    setLoading(false);
    setStepLabel(null);
    pushToast("已取消当前查资料任务");
  };

  const handleSearchWiki = async () => {
    const q = topicQuery.trim();
    if (!q) {
      setErrorMsg("请先输入想查询的主题或问题");
      return;
    }
    setErrorMsg(null);
    setLoading(true);
    setStepLabel("正在检索中文维基百科词条…");
    setSearchedOnce(true);
    try {
      const hits = await searchPublicReference(q, "zh");
      setWikiHits(hits);
      setSelectedHitUrl(hits[0]?.url ?? null);
      if (hits.length === 0) {
        setErrorMsg("未找到直接匹配的词条，你可以直接生成背景草稿（待核实）");
      }
    } catch (err) {
      setWikiHits([]);
      setSelectedHitUrl(null);
      setErrorMsg(
        `检索未完成：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setLoading(false);
      setStepLabel(null);
    }
  };

  const handleOrganizeFromSelectedWiki = async () => {
    const hit = wikiHits.find((h) => h.url === selectedHitUrl);
    if (!hit) return;
    const aiCfg = await resolveAiConfigOrWarn();
    if (!aiCfg) {
      setErrorMsg("尚未配置 AI 模型密钥，请先前往「设置 → AI 模型」完成配置后再试。");
      return;
    }
    setErrorMsg(null);
    setLoading(true);
    try {
      setStepLabel("1 / 2 正在读取网页正文…");
      const page = await fetchWebpageExtract(hit.url);
      setStepLabel("2 / 2 正在提炼要点与摘录…");
      const organized = await organizeResearchWithAi({
        cfg: aiCfg.cfg,
        slotId: aiCfg.slotId,
        mode: "WEB_FETCH",
        rawText: page.clean_text,
        sourceUrl: page.final_url || hit.url,
        sourceTitle: page.title || hit.title,
        hintTopic: topicQuery.trim() || hit.title,
      });
      hydrateDraft(organized);
    } catch (err) {
      setErrorMsg(
        `读取或整理失败：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setLoading(false);
      setStepLabel(null);
    }
  };

  const handleGenerateBackgroundDraft = async () => {
    const q = topicQuery.trim();
    if (!q) {
      setErrorMsg("请先输入想查询的主题或问题");
      return;
    }
    const aiCfg = await resolveAiConfigOrWarn();
    if (!aiCfg) {
      setErrorMsg("尚未配置 AI 模型密钥，请先前往「设置 → AI 模型」完成配置后再试。");
      return;
    }
    setErrorMsg(null);
    setLoading(true);
    setStepLabel("正在生成背景草稿（待核实）…");
    try {
      const organized = await organizeResearchWithAi({
        cfg: aiCfg.cfg,
        slotId: aiCfg.slotId,
        mode: "AI_DRAFT",
        rawText: q,
        hintTopic: q,
      });
      hydrateDraft({
        ...organized,
        source_kind: "AI_DRAFT",
        source_url: null,
        credibility: "AI_DRAFT",
      });
    } catch (err) {
      setErrorMsg(
        `生成失败：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setLoading(false);
      setStepLabel(null);
    }
  };

  const handleImportUrl = async () => {
    const url = urlInput.trim();
    if (!/^https?:\/\//i.test(url)) {
      setErrorMsg("请输入以 https:// 或 http:// 开头的公开网页链接");
      return;
    }
    const aiCfg = await resolveAiConfigOrWarn();
    if (!aiCfg) {
      setErrorMsg("尚未配置 AI 模型密钥，请先前往「设置 → AI 模型」完成配置后再试。");
      return;
    }
    setErrorMsg(null);
    setLoading(true);
    try {
      setStepLabel("1 / 2 正在读取网页正文…");
      const page = await fetchWebpageExtract(url);
      setStepLabel("2 / 2 正在提炼要点与摘录…");
      const organized = await organizeResearchWithAi({
        cfg: aiCfg.cfg,
        slotId: aiCfg.slotId,
        mode: "WEB_FETCH",
        rawText: page.clean_text,
        sourceUrl: page.final_url || url,
        sourceTitle: page.title,
      });
      hydrateDraft(organized);
    } catch (err) {
      setErrorMsg(
        `网页导入失败：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setLoading(false);
      setStepLabel(null);
    }
  };

  const handleOrganizePaste = async () => {
    const raw = pasteInput.trim();
    if (!raw) {
      setErrorMsg("请先粘贴需要整理的素材文字");
      return;
    }
    const aiCfg = await resolveAiConfigOrWarn();
    if (!aiCfg) {
      setErrorMsg("尚未配置 AI 模型密钥，请先前往「设置 → AI 模型」完成配置后再试。");
      return;
    }
    setErrorMsg(null);
    setLoading(true);
    setStepLabel("正在梳理标题、分类与核心要点…");
    try {
      const organized = await organizeResearchWithAi({
        cfg: aiCfg.cfg,
        slotId: aiCfg.slotId,
        mode: "PASTED",
        rawText: raw,
      });
      hydrateDraft(organized);
    } catch (err) {
      setErrorMsg(
        `文本整理失败：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setLoading(false);
      setStepLabel(null);
    }
  };

  const handleSaveDraft = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const tags = draftTagsText
        .split(/[、,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const keyPoints = draftPointsText
        .split("\n")
        .map((t) => t.trim())
        .filter(Boolean);
      const effectiveScope: ResearchScope = projectId ? scope : "GLOBAL";
      const saved = await upsertResearchNote({
        scope: effectiveScope,
        project_id: effectiveScope === "GLOBAL" ? null : projectId,
        title: draft.title.trim() || "未命名资料",
        category: draft.category || "OTHER",
        tags_json: JSON.stringify(tags),
        summary: draft.summary.trim(),
        key_points_json: JSON.stringify(keyPoints),
        excerpts_json: JSON.stringify(draft.excerpts),
        body_md: [
          draft.summary.trim(),
          keyPoints.length > 0
            ? `\n### 核心要点\n${keyPoints.map((p) => `- ${p}`).join("\n")}`
            : "",
        ]
          .filter(Boolean)
          .join("\n"),
        source_kind: draft.source_kind,
        source_url: draft.source_kind === "AI_DRAFT" ? null : draft.source_url,
        source_title: draft.source_title,
        credibility: draft.credibility,
        fetched_at: draft.source_kind === "WEB_FETCH" ? Date.now() : null,
      });
      pushToast(`已保存资料「${saved.title}」`);
      setDraft(null);
      setTopicQuery("");
      setUrlInput("");
      setPasteInput("");
      setWikiHits([]);
      setSelectedHitUrl(null);
      setSearchedOnce(false);
      onSaved(saved);
      onClose();
    } catch (err) {
      pushToast(
        `保存资料失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: "error" }
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="dcs-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) resetAndClose();
      }}
    >
      <div className="dcs-modal dcs-vault-modal" role="dialog" aria-label="AI 协助查资料">
        <div
          style={{
            padding: "14px 20px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <span style={{ fontSize: 15, fontWeight: 600 }}>AI 协助查资料</span>
          <Button variant="ghost" size="sm" onClick={resetAndClose}>
            关闭
          </Button>
        </div>

        <div className="dcs-vault-modal__body">
          {!draft ? (
            <>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  flexWrap: "wrap",
                }}
              >
                <SegmentedControl<ResearchModalTab>
                  ariaLabel="查资料方式"
                  value={tab}
                  onChange={(next) => {
                    setTab(next);
                    setErrorMsg(null);
                  }}
                  options={[
                    { value: "topic", label: "主题查资料" },
                    { value: "url", label: "从网页链接导入" },
                    { value: "paste", label: "整理粘贴文本" },
                  ]}
                />

                {projectId ? (
                  <select
                    className="dcs-select"
                    style={{ width: 124, height: 28, fontSize: 12 }}
                    value={scope}
                    onChange={(e) => setScope(e.target.value as ResearchScope)}
                    aria-label="保存范围"
                  >
                    <option value="BOOK">仅当前作品</option>
                    <option value="GLOBAL">全书库通用</option>
                  </select>
                ) : null}
              </div>

              {tab === "topic" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div className="dcs-vault__field">
                    <label className="dcs-vault__field-label">
                      想了解什么写作背景或考据主题？
                    </label>
                    <input
                      autoFocus
                      className="dcs-input"
                      placeholder="例如：明代北镇抚司诏狱、古代淬火工艺、航运术语…"
                      value={topicQuery}
                      onChange={(e) => setTopicQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !loading) {
                          if (useWiki) void handleSearchWiki();
                          else void handleGenerateBackgroundDraft();
                        }
                      }}
                    />
                  </div>

                  <label
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 8,
                      fontSize: 12.5,
                      color: "var(--text-secondary)",
                      cursor: "pointer",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={useWiki}
                      onChange={(e) => setUseWiki(e.target.checked)}
                    />
                    <span>联网参考维基百科（优先展示真实词条与出处）</span>
                  </label>

                  {useWiki && wikiHits.length > 0 ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <span className="dcs-vault__field-label">
                        勾选 1 个词条抓取并提炼：
                      </span>
                      {wikiHits.map((hit) => {
                        const selected = selectedHitUrl === hit.url;
                        return (
                          <button
                            key={hit.url}
                            type="button"
                            className={`dcs-vault-modal__hit ${selected ? "is-selected" : ""}`}
                            onClick={() => setSelectedHitUrl(hit.url)}
                          >
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                              }}
                            >
                              <span style={{ fontSize: 13, fontWeight: 600 }}>
                                {hit.title}
                              </span>
                              <span style={{ fontSize: 11, color: "var(--text-tertiary)" }}>
                                {hit.source_domain}
                              </span>
                            </div>
                            <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                              {hit.snippet}
                            </div>
                            <div
                              style={{
                                fontSize: 11,
                                color: "var(--text-tertiary)",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {hit.url}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    {useWiki ? (
                      <>
                        <Button
                          variant="secondary"
                          disabled={loading || !topicQuery.trim()}
                          onClick={() => void handleSearchWiki()}
                        >
                          检索维基百科
                        </Button>
                        {wikiHits.length > 0 && selectedHitUrl ? (
                          <Button
                            variant="primary"
                            disabled={loading}
                            onClick={() => void handleOrganizeFromSelectedWiki()}
                          >
                            抓取所选词条并提炼
                          </Button>
                        ) : null}
                        {searchedOnce && wikiHits.length === 0 ? (
                          <Button
                            variant="primary"
                            disabled={loading || !topicQuery.trim()}
                            onClick={() => void handleGenerateBackgroundDraft()}
                          >
                            生成背景草稿（待核实）
                          </Button>
                        ) : null}
                      </>
                    ) : (
                      <Button
                        variant="primary"
                        disabled={loading || !topicQuery.trim()}
                        onClick={() => void handleGenerateBackgroundDraft()}
                      >
                        生成背景草稿（待核实）
                      </Button>
                    )}
                  </div>
                </div>
              ) : null}

              {tab === "url" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div className="dcs-vault__field">
                    <label className="dcs-vault__field-label">公开网页链接</label>
                    <input
                      autoFocus
                      className="dcs-input"
                      placeholder="https://zh.wikipedia.org/wiki/..."
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                    />
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>
                    仅支持访问公开网页链接。抓取后将自动提炼摘要、核心要点与原文摘录供你确认。
                  </div>
                  <div>
                    <Button
                      variant="primary"
                      disabled={loading || !urlInput.trim()}
                      onClick={() => void handleImportUrl()}
                    >
                      读取并提炼要点
                    </Button>
                  </div>
                </div>
              ) : null}

              {tab === "paste" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div className="dcs-vault__field">
                    <label className="dcs-vault__field-label">
                      粘贴零散笔记、书摘或采访素材
                    </label>
                    <textarea
                      autoFocus
                      className="dcs-vault__textarea"
                      rows={8}
                      placeholder="在这里粘贴任意长短的参考文字，AI 将自动提炼标题、分类、标签与核心要点…"
                      value={pasteInput}
                      onChange={(e) => setPasteInput(e.target.value)}
                    />
                  </div>
                  <div>
                    <Button
                      variant="primary"
                      disabled={loading || !pasteInput.trim()}
                      onClick={() => void handleOrganizePaste()}
                    >
                      AI 自动梳理要点
                    </Button>
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {draft.source_kind === "AI_DRAFT" ? (
                <div className="dcs-vault__draft-banner">
                  <span className="dcs-vault__dot dcs-vault__dot--amber" />
                  <span>AI 整理草稿 · 建议核实关键年代、称谓与事实细节后再写入正文。</span>
                </div>
              ) : (
                <div
                  style={{
                    fontSize: 12,
                    color: "var(--text-secondary)",
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <span
                    className={`dcs-vault__dot ${
                      draft.credibility === "VERIFIED"
                        ? "dcs-vault__dot--green"
                        : "dcs-vault__dot--muted"
                    }`}
                  />
                  <span>
                    {draft.source_kind === "WEB_FETCH"
                      ? `网页来源：${draft.source_title || draft.source_url || ""}`
                      : "粘贴素材整理"}
                  </span>
                </div>
              )}

              <div className="dcs-vault__field">
                <label className="dcs-vault__field-label">标题</label>
                <input
                  className="dcs-input"
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
              </div>

              <div className="dcs-vault__row">
                <div className="dcs-vault__field">
                  <label className="dcs-vault__field-label">分类</label>
                  <select
                    className="dcs-select"
                    value={draft.category}
                    onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                  >
                    {CATEGORY_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="dcs-vault__field" style={{ gridColumn: "span 2" }}>
                  <label className="dcs-vault__field-label">标签（用空格或逗号分隔）</label>
                  <input
                    className="dcs-input"
                    value={draftTagsText}
                    onChange={(e) => setDraftTagsText(e.target.value)}
                  />
                </div>
              </div>

              <div className="dcs-vault__field">
                <label className="dcs-vault__field-label">摘要</label>
                <textarea
                  className="dcs-vault__textarea"
                  rows={3}
                  value={draft.summary}
                  onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
                />
              </div>

              <div className="dcs-vault__field">
                <label className="dcs-vault__field-label">核心要点（每行一条）</label>
                <textarea
                  className="dcs-vault__textarea"
                  rows={4}
                  value={draftPointsText}
                  onChange={(e) => setDraftPointsText(e.target.value)}
                />
              </div>
            </div>
          )}

          {loading && stepLabel ? (
            <div className="dcs-vault-modal__progress">
              <span>{stepLabel}</span>
              <Button variant="ghost" size="sm" onClick={() => void handleCancelTask()}>
                取消
              </Button>
            </div>
          ) : null}

          {errorMsg ? (
            <div
              style={{
                padding: "9px 12px",
                borderRadius: "var(--radius-sm)",
                background: "var(--semantic-red-soft)",
                border: "1px solid var(--semantic-red-border)",
                color: "var(--text-primary)",
                fontSize: 12,
              }}
            >
              {errorMsg}
            </div>
          ) : null}
        </div>

        <div className="dcs-vault-modal__footer">
          {draft ? (
            <>
              <Button variant="ghost" onClick={() => setDraft(null)} disabled={saving}>
                返回重填
              </Button>
              <Button
                variant="primary"
                loading={saving}
                onClick={() => void handleSaveDraft()}
              >
                保存到资料库
              </Button>
            </>
          ) : (
            <Button variant="ghost" onClick={resetAndClose}>
              取消
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
