import { useEffect, useState } from "react";
import {
  Button,
  InsetGroupCard,
  InsetRow,
  SegmentedControl,
} from "../../design-system/components";
import type {
  ProbeResult,
  ProviderProtocolFamily,
} from "../../services/ipc/types";
import {
  deleteApiKey,
  hasApiKey,
  runCapabilityProbe,
  saveApiKey,
} from "../../services/ipc/workspace";
import { useToastStore } from "../../stores/useToastStore";

const ENDPOINT_CONFIG_KEY = "dcs-ai-endpoint-config";

interface ProviderPreset {
  id: string;
  label: string;
  protocol: ProviderProtocolFamily;
  baseUrl: string;
  modelId: string;
  keyless?: boolean;
}

const PRESETS: ProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    protocol: "OPEN_AI_COMPAT",
    baseUrl: "https://api.deepseek.com",
    modelId: "deepseek-chat",
  },
  {
    id: "openai",
    label: "OpenAI",
    protocol: "OPEN_AI_COMPAT",
    baseUrl: "https://api.openai.com/v1",
    modelId: "gpt-4.1",
  },
  {
    id: "claude",
    label: "Claude",
    protocol: "ANTHROPIC_MESSAGES",
    baseUrl: "https://api.anthropic.com",
    modelId: "claude-sonnet-4-5",
  },
  {
    id: "gemini",
    label: "Gemini",
    protocol: "GOOGLE_GEMINI",
    baseUrl: "https://generativelanguage.googleapis.com",
    modelId: "gemini-2.5-pro",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    protocol: "OPEN_AI_COMPAT",
    baseUrl: "https://openrouter.ai/api/v1",
    modelId: "anthropic/claude-sonnet-4.5",
  },
  {
    id: "ollama",
    label: "本地 Ollama",
    protocol: "OPEN_AI_COMPAT",
    baseUrl: "http://localhost:11434/v1",
    modelId: "qwen2.5:14b",
    keyless: true,
  },
];

const SLOTS = [
  { id: "writing", label: "写作模型" },
  { id: "logic", label: "校对模型" },
  { id: "utility", label: "检索模型" },
] as const;

interface SavedEndpointConfig {
  presetId: string;
  baseUrl: string;
  modelId: string;
  slotMode: "single" | "triple";
}

function loadSavedConfig(): SavedEndpointConfig {
  const fallback: SavedEndpointConfig = {
    presetId: PRESETS[0]!.id,
    baseUrl: PRESETS[0]!.baseUrl,
    modelId: PRESETS[0]!.modelId,
    slotMode: "single",
  };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(ENDPOINT_CONFIG_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<SavedEndpointConfig>;
    return {
      presetId:
        typeof parsed.presetId === "string" &&
        PRESETS.some((p) => p.id === parsed.presetId)
          ? parsed.presetId
          : fallback.presetId,
      baseUrl:
        typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()
          ? parsed.baseUrl
          : fallback.baseUrl,
      modelId:
        typeof parsed.modelId === "string" && parsed.modelId.trim()
          ? parsed.modelId
          : fallback.modelId,
      slotMode: parsed.slotMode === "triple" ? "triple" : "single",
    };
  } catch {
    return fallback;
  }
}

export function AiModelsTab() {
  const pushToast = useToastStore((s) => s.pushToast);
  const initial = loadSavedConfig();
  const [slotMode, setSlotMode] = useState<"single" | "triple">(initial.slotMode);
  const [presetId, setPresetId] = useState(initial.presetId);
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [modelId, setModelId] = useState(initial.modelId);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [configuredMap, setConfiguredMap] = useState<Record<string, boolean>>({});
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);
  const [probeDurationMs, setProbeDurationMs] = useState<number | null>(null);
  const [baseUrlError, setBaseUrlError] = useState<string | null>(null);
  const [modelIdError, setModelIdError] = useState<string | null>(null);
  const [apiKeyError, setApiKeyError] = useState<string | null>(null);

  const preset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[0]!;
  const activeSlot = slotMode === "single" ? "default" : "writing";

  // Persist non-sensitive endpoint configuration only (NEVER API keys).
  useEffect(() => {
    try {
      const cfg: SavedEndpointConfig = { presetId, baseUrl, modelId, slotMode };
      localStorage.setItem(ENDPOINT_CONFIG_KEY, JSON.stringify(cfg));
    } catch {
      // Ignore storage errors.
    }
  }, [presetId, baseUrl, modelId, slotMode]);

  const refreshKeyFlags = async () => {
    const ids = ["default", "writing", "logic", "utility"];
    const next: Record<string, boolean> = {};
    for (const id of ids) {
      try {
        next[id] = await hasApiKey(id);
      } catch {
        next[id] = false;
      }
    }
    setConfiguredMap(next);
  };

  useEffect(() => {
    void refreshKeyFlags();
  }, []);

  const validateEndpointFields = (): boolean => {
    const trimmedUrl = baseUrl.trim();
    const trimmedModel = modelId.trim();
    let ok = true;
    if (!trimmedUrl || !/^https?:\/\//i.test(trimmedUrl)) {
      setBaseUrlError("接口地址须以 http:// 或 https:// 开头");
      ok = false;
    } else {
      setBaseUrlError(null);
    }
    if (!trimmedModel) {
      setModelIdError("请填写模型名称");
      ok = false;
    } else {
      setModelIdError(null);
    }
    return ok;
  };

  const applyPreset = (next: ProviderPreset) => {
    setPresetId(next.id);
    setBaseUrl(next.baseUrl);
    setModelId(next.modelId);
    setBaseUrlError(null);
    setModelIdError(null);
    setApiKeyError(null);
    setProbeResult(null);
    setProbeDurationMs(null);
  };

  const handleSaveKey = async (slotId: string) => {
    const trimmed = apiKeyDraft.trim();
    if (!trimmed) {
      setApiKeyError("请先在输入框粘贴 API Key，再点击保存");
      return;
    }
    setApiKeyError(null);
    try {
      await saveApiKey(slotId, trimmed);
      setApiKeyDraft("");
      await refreshKeyFlags();
      pushToast("密钥已存入系统安全仓");
    } catch (err) {
      pushToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleDeleteKey = async (slotId: string) => {
    try {
      await deleteApiKey(slotId);
      await refreshKeyFlags();
      pushToast("已清除安全仓中的密钥");
    } catch (err) {
      pushToast(`清除失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleProbe = async () => {
    if (!validateEndpointFields()) return;
    setProbing(true);
    setProbeResult(null);
    setProbeDurationMs(null);
    const startedAt =
      typeof performance !== "undefined" ? performance.now() : Date.now();
    try {
      const res = await runCapabilityProbe(
        {
          protocol: preset.protocol,
          base_url: baseUrl.trim(),
          model_id: modelId.trim(),
          input_usd_per_1m: 0,
          output_usd_per_1m: 0,
          max_output_tokens: 4096,
        },
        activeSlot
      );
      const endedAt =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      setProbeDurationMs(Math.max(1, Math.round(endedAt - startedAt)));
      setProbeResult(res);
    } catch (err) {
      const endedAt =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      setProbeDurationMs(Math.max(1, Math.round(endedAt - startedAt)));
      setProbeResult({
        cache_key: `${baseUrl.trim()}::${modelId.trim()}`,
        supports_json_schema: false,
        evidence_faithful: false,
        modality_accurate: false,
        supports_cache_telemetry: false,
        recommended_slots: [],
        usage: { input_tokens: 0, output_tokens: 0, cached_tokens: null },
        error_detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProbing(false);
    }
  };

  const probeDescription = probeResult
    ? probeResult.error_detail
      ? `检测未通过：${probeResult.error_detail}`
      : `结构化输出：${probeResult.supports_json_schema ? "支持" : "受限"} · 引用忠实度：${probeResult.evidence_faithful ? "通过" : "需留意"} · ${probeDurationMs !== null ? `响应正常 · 耗时 ${probeDurationMs} ms` : "响应正常"}`
    : "发送极小测试请求验证服务可用性与结构化输出能力";

  return (
    <div>
      <InsetGroupCard title="服务商预设">
        <div
          style={{
            padding: 14,
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: 8,
          }}
        >
          {PRESETS.map((p) => (
            <Button
              key={p.id}
              variant={presetId === p.id ? "primary" : "secondary"}
              size="sm"
              onClick={() => applyPreset(p)}
            >
              {p.label}
            </Button>
          ))}
        </div>
      </InsetGroupCard>

      <InsetGroupCard title="模型配置模式">
        <InsetRow
          label="槽位模式"
          description="默认单槽极简即可覆盖全部写作与检查能力"
        >
          <SegmentedControl
            ariaLabel="槽位模式"
            value={slotMode}
            onChange={setSlotMode}
            options={[
              { value: "single", label: "单槽极简" },
              { value: "triple", label: "三槽进阶" },
            ]}
          />
        </InsetRow>
        <InsetRow
          label="接口地址"
          description={baseUrlError ?? "须以 http:// 或 https:// 开头"}
        >
          <input
            className="dcs-input"
            style={{
              width: 260,
              borderColor: baseUrlError ? "var(--semantic-red-border)" : undefined,
            }}
            value={baseUrl}
            aria-invalid={Boolean(baseUrlError)}
            onChange={(e) => {
              setBaseUrl(e.target.value);
              if (baseUrlError) setBaseUrlError(null);
            }}
            onBlur={() => {
              const trimmed = baseUrl.trim();
              if (!trimmed || !/^https?:\/\//i.test(trimmed)) {
                setBaseUrlError("接口地址须以 http:// 或 https:// 开头");
              } else {
                setBaseUrlError(null);
              }
            }}
          />
        </InsetRow>
        <InsetRow
          label="模型名称"
          description={modelIdError ?? "填写服务商提供的完整模型标识"}
        >
          <input
            className="dcs-input"
            style={{
              width: 260,
              borderColor: modelIdError ? "var(--semantic-red-border)" : undefined,
            }}
            value={modelId}
            aria-invalid={Boolean(modelIdError)}
            onChange={(e) => {
              setModelId(e.target.value);
              if (modelIdError) setModelIdError(null);
            }}
            onBlur={() => {
              if (!modelId.trim()) {
                setModelIdError("请填写模型名称");
              } else {
                setModelIdError(null);
              }
            }}
          />
        </InsetRow>
      </InsetGroupCard>

      <InsetGroupCard title="密钥安全仓">
        {preset.keyless ? (
          <InsetRow
            label="本地模型无需密钥"
            description="确保本机 Ollama 服务已启动即可离线调用"
          >
            <span className="dcs-dot dcs-dot--green" />
          </InsetRow>
        ) : slotMode === "single" ? (
          <InsetRow
            label={configuredMap.default ? "已安全保存" : "尚未配置密钥"}
            description={
              apiKeyError ?? "密钥仅保存在系统安全仓中，不会写入本地浏览器存储"
            }
          >
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input
                type="password"
                className="dcs-input"
                style={{
                  width: 190,
                  borderColor: apiKeyError ? "var(--semantic-red-border)" : undefined,
                }}
                placeholder="粘贴 API Key"
                value={apiKeyDraft}
                aria-invalid={Boolean(apiKeyError)}
                onChange={(e) => {
                  setApiKeyDraft(e.target.value);
                  if (apiKeyError) setApiKeyError(null);
                }}
              />
              <Button
                size="sm"
                variant="primary"
                onClick={() => void handleSaveKey("default")}
              >
                保存
              </Button>
              {configuredMap.default ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void handleDeleteKey("default")}
                >
                  清除
                </Button>
              ) : null}
            </div>
          </InsetRow>
        ) : (
          SLOTS.map((slot) => (
            <InsetRow
              key={slot.id}
              label={slot.label}
              description={configuredMap[slot.id] ? "已安全保存" : "未配置"}
            >
              <div style={{ display: "flex", gap: 6 }}>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleSaveKey(slot.id)}
                >
                  写入输入框密钥
                </Button>
                {configuredMap[slot.id] ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void handleDeleteKey(slot.id)}
                  >
                    清除
                  </Button>
                ) : null}
              </div>
            </InsetRow>
          ))
        )}

        {slotMode === "triple" && !preset.keyless ? (
          <InsetRow
            label="录入新密钥"
            description={apiKeyError ?? "先在此输入密钥，再点击上方槽位写入"}
          >
            <input
              type="password"
              className="dcs-input"
              style={{
                width: 240,
                borderColor: apiKeyError ? "var(--semantic-red-border)" : undefined,
              }}
              placeholder="粘贴 API Key"
              value={apiKeyDraft}
              aria-invalid={Boolean(apiKeyError)}
              onChange={(e) => {
                setApiKeyDraft(e.target.value);
                if (apiKeyError) setApiKeyError(null);
              }}
            />
          </InsetRow>
        ) : null}

        <InsetRow label="连接检查" description={probeDescription}>
          <Button
            size="sm"
            variant="secondary"
            disabled={probing}
            onClick={() => void handleProbe()}
          >
            {probing ? "检测中…" : "测试连接与能力"}
          </Button>
        </InsetRow>
      </InsetGroupCard>
    </div>
  );
}
