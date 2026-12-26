import type { DownloadEvent, Update } from "@tauri-apps/plugin-updater";

export type UpdaterPhase =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "up-to-date"
  | "unconfigured"
  | "error";

export interface UpdaterState {
  phase: UpdaterPhase;
  currentVersion: string | null;
  availableVersion: string | null;
  releaseDate: string | null;
  releaseNotes: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  progressPercent: number;
  message: string;
}

export const INITIAL_UPDATER_STATE: UpdaterState = {
  phase: "idle",
  currentVersion: null,
  availableVersion: null,
  releaseDate: null,
  releaseNotes: null,
  downloadedBytes: 0,
  totalBytes: null,
  progressPercent: 0,
  message: "尚未检查更新",
};

export interface CheckUpdateResult {
  state: UpdaterState;
  updateHandle: Update | null;
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function isUpdaterConfigPlaceholderError(errMsg: string): boolean {
  const lower = errMsg.toLowerCase();
  return (
    lower.includes("owner/repo") ||
    lower.includes("replace_with_tauri_signer_public_key") ||
    lower.includes("pubkey") ||
    lower.includes("public key") ||
    lower.includes("minisign") ||
    lower.includes("404") ||
    lower.includes("not found") ||
    lower.includes("could not fetch a valid release json") ||
    lower.includes("valid release json") ||
    lower.includes("latest.json")
  );
}

export function computeDownloadProgress(
  downloadedBytes: number,
  totalBytes: number | null
): number {
  if (
    totalBytes === null ||
    !Number.isFinite(totalBytes) ||
    totalBytes <= 0 ||
    !Number.isFinite(downloadedBytes) ||
    downloadedBytes <= 0
  ) {
    return 0;
  }
  const pct = (downloadedBytes / totalBytes) * 100;
  return Math.min(100, Math.max(0, Math.round(pct)));
}

export function formatBytesToMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.00";
  return (bytes / (1024 * 1024)).toFixed(2);
}

export async function checkForAppUpdate(options?: {
  silent?: boolean;
}): Promise<CheckUpdateResult> {
  if (!isTauriRuntime()) {
    return {
      state: {
        ...INITIAL_UPDATER_STATE,
        phase: "unconfigured",
        message: "仅桌面端支持软件内自动更新",
      },
      updateHandle: null,
    };
  }

  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();

    if (!update) {
      return {
        state: {
          ...INITIAL_UPDATER_STATE,
          phase: "up-to-date",
          message: "当前已是最新版本",
        },
        updateHandle: null,
      };
    }

    return {
      state: {
        phase: "available",
        currentVersion: update.currentVersion,
        availableVersion: update.version,
        releaseDate: update.date ?? null,
        releaseNotes: update.body ?? null,
        downloadedBytes: 0,
        totalBytes: null,
        progressPercent: 0,
        message: `发现新版本 v${update.version}`,
      },
      updateHandle: update,
    };
  } catch (err) {
    const rawMsg = formatErrorMessage(err);
    if (isUpdaterConfigPlaceholderError(rawMsg)) {
      return {
        state: {
          ...INITIAL_UPDATER_STATE,
          phase: "unconfigured",
          message:
            "自动更新尚未完成发布配置：请先在 tauri.conf.json 中替换 OWNER/REPO 与 REPLACE_WITH_TAURI_SIGNER_PUBLIC_KEY 公钥，并发布包含 latest.json 的 GitHub Release。",
        },
        updateHandle: null,
      };
    }

    return {
      state: {
        ...INITIAL_UPDATER_STATE,
        phase: "error",
        message: options?.silent
          ? `静默检查更新失败：${rawMsg}`
          : `检查更新失败：${rawMsg}`,
      },
      updateHandle: null,
    };
  }
}

export async function downloadAndInstallAppUpdate(
  updateHandle: Update,
  onProgress: (patch: Partial<UpdaterState>) => void
): Promise<UpdaterState> {
  let downloadedBytes = 0;
  let totalBytes: number | null = null;

  onProgress({
    phase: "downloading",
    downloadedBytes: 0,
    totalBytes: null,
    progressPercent: 0,
    message: "正在准备下载更新包…",
  });

  await updateHandle.downloadAndInstall((event: DownloadEvent) => {
    switch (event.event) {
      case "Started": {
        totalBytes =
          typeof event.data.contentLength === "number" &&
          event.data.contentLength > 0
            ? event.data.contentLength
            : null;
        downloadedBytes = 0;
        onProgress({
          phase: "downloading",
          downloadedBytes: 0,
          totalBytes,
          progressPercent: 0,
          message: totalBytes
            ? `开始下载更新（共 ${formatBytesToMb(totalBytes)} MB）…`
            : "开始下载更新…",
        });
        break;
      }
      case "Progress": {
        downloadedBytes += event.data.chunkLength;
        const progressPercent = computeDownloadProgress(
          downloadedBytes,
          totalBytes
        );
        onProgress({
          phase: "downloading",
          downloadedBytes,
          totalBytes,
          progressPercent,
          message: totalBytes
            ? `正在下载更新：${progressPercent}%（${formatBytesToMb(downloadedBytes)} / ${formatBytesToMb(totalBytes)} MB）`
            : `正在下载更新：已下载 ${formatBytesToMb(downloadedBytes)} MB…`,
        });
        break;
      }
      case "Finished": {
        onProgress({
          phase: "downloading",
          downloadedBytes,
          totalBytes,
          progressPercent: 100,
          message: "下载完成，正在安装更新…",
        });
        break;
      }
    }
  });

  return {
    phase: "ready",
    currentVersion: updateHandle.currentVersion,
    availableVersion: updateHandle.version,
    releaseDate: updateHandle.date ?? null,
    releaseNotes: updateHandle.body ?? null,
    downloadedBytes,
    totalBytes,
    progressPercent: 100,
    message: "更新已下载并安装完成，重启应用后生效。",
  };
}

export async function relaunchAfterUpdate(): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error("仅桌面端支持重启应用");
  }
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}
