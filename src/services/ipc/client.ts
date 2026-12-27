import { invoke } from "@tauri-apps/api/core";
import { invokeMock } from "./mockBackend";

/**
 * Detects whether the app is running inside the Tauri v2 desktop runtime.
 */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Invokes a Tauri command safely.
 * - In Tauri desktop runtime: NEVER swallows errors silently; propagates failures loudly.
 * - In browser preview mode: routes to clean in-memory local fallback with zero fake alerts.
 */
export async function invokeIpc<T>(
  command: string,
  args?: Record<string, unknown>
): Promise<T> {
  if (isTauriRuntime()) {
    return invoke<T>(command, args);
  }
  return invokeMock<T>(command, args ?? {});
}
