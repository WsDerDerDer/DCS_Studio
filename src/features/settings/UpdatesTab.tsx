import { useEffect, useRef, useState } from "react";
import type { Update } from "@tauri-apps/plugin-updater";
import { Button, InsetGroupCard, InsetRow } from "../../design-system/components";
import { useToastStore } from "../../stores/useToastStore";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import {
  INITIAL_UPDATER_STATE,
  checkForAppUpdate,
  downloadAndInstallAppUpdate,
  relaunchAfterUpdate,
  type UpdaterState,
} from "../../utils/updater";

const DEFAULT_APP_VERSION = "0.1.0";

export function UpdatesTab() {
  const pushToast = useToastStore((s) => s.pushToast);
  const saveStatus = useWorkspaceStore((s) => s.saveStatus);
  const setHasAvailableUpdate = useWorkspaceStore((s) => s.setHasAvailableUpdate);
  const [appVersion, setAppVersion] = useState(DEFAULT_APP_VERSION);
  const [updater, setUpdater] = useState<UpdaterState>(INITIAL_UPDATER_STATE);
  const updateHandleRef = useRef<Update | null>(null);

  useEffect(() => {
    let active = true;
    void import("@tauri-apps/api/app")
      .then((m) => m.getVersion())
      .then((ver) => {
        if (active && typeof ver === "string" && ver.trim()) {
          setAppVersion(ver.trim());
        }
      })
      .catch(() => {
        // Non-Tauri browser preview or unavailable runtime: keep DEFAULT_APP_VERSION.
      });
    return () => {
      active = false;
    };
  }, []);

  const handleCheck = async () => {
    setUpdater((prev) => ({
      ...prev,
      phase: "checking",
      message: "正在检查更新…",
    }));
    const res = await checkForAppUpdate();
    updateHandleRef.current = res.updateHandle;
    setUpdater(res.state);
    setHasAvailableUpdate(res.state.phase === "available");
  };

  const handleDownloadAndInstall = async () => {
    const handle = updateHandleRef.current;
    if (!handle) return;
    if (saveStatus === "saving") {
      pushToast("当前仍有内容正在保存，请稍候再安装更新");
      return;
    }
    try {
      const done = await downloadAndInstallAppUpdate(handle, (patch) => {
        setUpdater((prev) => ({ ...prev, ...patch }));
      });
      setUpdater(done);
    } catch (err) {
      setUpdater((prev) => ({
        ...prev,
        phase: "error",
        message: `更新失败：${err instanceof Error ? err.message : String(err)}`,
      }));
    }
  };

  const handleRelaunch = async () => {
    if (saveStatus === "saving") {
      pushToast("正在保存最新文稿，保存完成后即可重启");
      return;
    }
    try {
      await relaunchAfterUpdate();
    } catch (err) {
      pushToast(`无法自动重启：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div>
      <InsetGroupCard title="版本与更新">
        <InsetRow
          label={`DCS Studio v${appVersion}`}
          description={updater.message}
        >
          {updater.phase === "available" ? (
            <Button
              size="sm"
              variant="primary"
              onClick={() => void handleDownloadAndInstall()}
            >
              下载并安装 v{updater.availableVersion}
            </Button>
          ) : updater.phase === "ready" ? (
            <Button
              size="sm"
              variant="primary"
              onClick={() => void handleRelaunch()}
            >
              立即重启生效
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              disabled={
                updater.phase === "checking" || updater.phase === "downloading"
              }
              onClick={() => void handleCheck()}
            >
              {updater.phase === "checking" ? "检查中…" : "检查更新"}
            </Button>
          )}
        </InsetRow>

        {updater.phase === "downloading" ? (
          <div style={{ padding: "0 16px 14px" }}>
            <div className="dcs-progress">
              <div
                className="dcs-progress__fill"
                style={{ width: `${updater.progressPercent}%` }}
              />
            </div>
          </div>
        ) : null}

        {updater.releaseNotes ? (
          <div
            style={{
              padding: "12px 16px",
              borderTop: "1px solid var(--border-subtle)",
              fontSize: 12.5,
              lineHeight: 1.65,
              color: "var(--text-secondary)",
              whiteSpace: "pre-wrap",
            }}
          >
            {updater.releaseNotes}
          </div>
        ) : null}
      </InsetGroupCard>

      <InsetGroupCard title="防丢稿护栏">
        <InsetRow
          label="重启前自动检查保存状态"
          description="若当前仍有正在保存的草稿，将阻止立即重启以保护文稿安全"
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
            <span>已启用</span>
          </span>
        </InsetRow>
      </InsetGroupCard>
    </div>
  );
}
