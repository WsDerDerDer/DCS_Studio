export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  const nav = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const platformStr = nav.userAgentData?.platform ?? navigator.platform ?? "";
  if (/mac|iphone|ipad|ipod/i.test(platformStr)) {
    return true;
  }
  return /mac os x|macintosh/i.test(navigator.userAgent ?? "");
}

export function isWindowsPlatform(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  const nav = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const platformStr = nav.userAgentData?.platform ?? navigator.platform ?? "";
  if (/win/i.test(platformStr)) {
    return true;
  }
  return /windows/i.test(navigator.userAgent ?? "");
}

export type ShortcutKey = {
  mod?: boolean;
  alt?: boolean;
  shift?: boolean;
  key: string;
};

/**
 * Formats a keyboard shortcut natively per OS:
 * - macOS: ⌘K, ⌥J, ⇧⌘A
 * - Windows/Linux: Ctrl+K, Alt+J, Ctrl+Shift+A (never renders ⌘)
 */
export function formatShortcut(
  spec: ShortcutKey,
  macOverride?: boolean
): string {
  const mac = macOverride ?? isMacPlatform();
  const keyLabel = spec.key.length === 1 ? spec.key.toUpperCase() : spec.key;

  if (mac) {
    const parts: string[] = [];
    if (spec.shift) parts.push("⇧");
    if (spec.alt) parts.push("⌥");
    if (spec.mod) parts.push("⌘");
    parts.push(keyLabel);
    return parts.join("");
  }

  const parts: string[] = [];
  if (spec.mod) parts.push("Ctrl");
  if (spec.alt) parts.push("Alt");
  if (spec.shift) parts.push("Shift");
  parts.push(keyLabel);
  return parts.join("+");
}

export function usePlatform() {
  const mac = isMacPlatform();
  const windows = isWindowsPlatform();
  return {
    isMac: mac,
    isWindows: windows,
    format: (spec: ShortcutKey) => formatShortcut(spec, mac),
  };
}
