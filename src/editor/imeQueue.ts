/**
 * DCS v1.2 — Canonicalization, Unicode Code Point <-> UTF-16 Mapping,
 * and IME Hard-Lock `pendingCommandQueue`.
 *
 * MUST stay 100% aligned with Rust `crates/novel-core/src/canonical.rs`.
 */

export const DEFAULT_IME_SETTLE_DELAY_MS = 40;

/**
 * Canonicalize novel text per DCS v1.2 contract:
 * 1. Strip zero-width space (\u200B) and BOM (\uFEFF)
 * 2. Normalize to Unicode NFC
 * 3. Normalize CRLF/CR to LF (\n)
 * 4. Trim trailing spaces/tabs per line
 */
export function canonicalize(input: string): string {
  const cleaned = input.replace(/[\u200B\uFEFF]/g, "");
  const nfc = cleaned.normalize("NFC");
  const lf = nfc.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return lf
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n");
}

/**
 * Compute full 64-char lowercase hex SHA-256 over canonical text using Web Crypto.
 * Falls back cleanly only if called in an environment without crypto.subtle.
 */
export async function sha256Hex(canonicalText: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(canonicalText);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * 12-char prefix used strictly for human-readable Markdown export anchors.
 */
export function mdAnchorHash(fullSha256: string): string {
  return fullSha256.slice(0, Math.min(fullSha256.length, 12));
}

/**
 * Count CJK + non-whitespace Unicode scalar word count (matches Rust `count_novel_words`).
 */
export function countNovelWords(canonicalText: string): number {
  let count = 0;
  for (const ch of canonicalText) {
    if (!/\s/u.test(ch)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Map a Unicode Code Point index to a UTF-16 code unit index (JS / ProseMirror interop).
 * Returns `null` if `targetCp` is negative or out of bounds.
 */
export function cpToUtf16Unit(s: string, targetCp: number): number | null {
  if (!Number.isInteger(targetCp) || targetCp < 0) {
    return null;
  }
  let utf16Units = 0;
  let cpIdx = 0;
  while (utf16Units < s.length) {
    if (cpIdx === targetCp) {
      return utf16Units;
    }
    const codePoint = s.codePointAt(utf16Units)!;
    utf16Units += codePoint > 0xffff ? 2 : 1;
    cpIdx += 1;
  }
  return cpIdx === targetCp ? utf16Units : null;
}

/**
 * Map a UTF-16 code unit index to a Unicode Code Point index.
 * Returns `null` if `targetUtf16` splits inside a surrogate pair (e.g. 🔥 or CJK Ext-B 𠀀)
 * or is out of bounds.
 */
export function utf16UnitToCp(s: string, targetUtf16: number): number | null {
  if (!Number.isInteger(targetUtf16) || targetUtf16 < 0) {
    return null;
  }
  let utf16Units = 0;
  let cpIdx = 0;
  while (utf16Units < s.length) {
    if (utf16Units === targetUtf16) {
      return cpIdx;
    }
    if (utf16Units > targetUtf16) {
      // Split inside a surrogate pair
      return null;
    }
    const codePoint = s.codePointAt(utf16Units)!;
    utf16Units += codePoint > 0xffff ? 2 : 1;
    cpIdx += 1;
  }
  return utf16Units === targetUtf16 ? cpIdx : null;
}

/**
 * Map Unicode Code Point half-open interval [startCp, endCp) to UTF-16 code unit interval.
 */
export function cpRangeToUtf16Range(
  s: string,
  startCp: number,
  endCp: number
): [number, number] | null {
  if (startCp > endCp || startCp < 0) {
    return null;
  }
  const start = cpToUtf16Unit(s, startCp);
  const end = cpToUtf16Unit(s, endCp);
  if (start === null || end === null) {
    return null;
  }
  return [start, end];
}

/**
 * Map UTF-16 code unit half-open interval [startUtf16, endUtf16) to Unicode Code Point interval.
 * Returns `null` if either bound lands inside a surrogate pair.
 */
export function utf16RangeToCpRange(
  s: string,
  startUtf16: number,
  endUtf16: number
): [number, number] | null {
  if (startUtf16 > endUtf16 || startUtf16 < 0) {
    return null;
  }
  const start = utf16UnitToCp(s, startUtf16);
  const end = utf16UnitToCp(s, endUtf16);
  if (start === null || end === null) {
    return null;
  }
  return [start, end];
}

/**
 * Extract 16-code-point prefix_ctx and suffix_ctx around [startCp, endCp).
 */
export function extractContext16cp(
  s: string,
  startCp: number,
  endCp: number
): { prefixCtx: string; suffixCtx: string } | null {
  const chars = Array.from(s);
  if (startCp < 0 || startCp > endCp || endCp > chars.length) {
    return null;
  }
  const preStart = Math.max(0, startCp - 16);
  const sufEnd = Math.min(chars.length, endCp + 16);
  return {
    prefixCtx: chars.slice(preStart, startCp).join(""),
    suffixCtx: chars.slice(endCp, sufEnd).join(""),
  };
}

/**
 * External command queued while IME composition is active (or awaiting settle window).
 */
export interface PendingCommand<TPayload = unknown> {
  beat_id: string;
  expected_content_hash: string;
  created_at: number;
  payload: TPayload;
}

export interface ImeCommandQueueOptions<TPayload = unknown> {
  /** Returns current canonical SHA-256 hash for a given beat_id. */
  getCurrentHash: (beatId: string) => string | undefined;
  /** Optional external ProseMirror view.composing check. */
  isViewComposing?: () => boolean;
  /** Invoked when a queued command passes secondary check and can execute safely. */
  onExecute: (cmd: PendingCommand<TPayload>) => void;
  /** Invoked when a queued command fails hash check and is discarded as STALE. */
  onStale: (
    beatId: string,
    cmd: PendingCommand<TPayload>,
    actualHash: string | undefined
  ) => void;
  /** Post-compositionend debounce window in ms (DCS v1.2 recommends 30~50ms, default 40ms). */
  settleDelayMs?: number;
  /** Injectable schedulers for deterministic unit testing in Node. */
  scheduleRaf?: (cb: () => void) => number;
  cancelRaf?: (id: number) => void;
  scheduleTimeout?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancelTimeout?: (id: ReturnType<typeof setTimeout>) => void;
}

/**
 * IME Hard-Lock & `pendingCommandQueue`:
 * - While `isComposing === true`, commands are enqueued without blocking user typing.
 * - On `compositionend`, waits `rAF + settleDelayMs` (default 40ms) before draining.
 * - Immediately before executing each command, performs a secondary check:
 *   `!isComposing && !isViewComposing() && currentHash === expected_content_hash`.
 * - On hash mismatch, discards the command safely and triggers `onStale(beat_id)`.
 */
export class ImeCommandQueue<TPayload = unknown> {
  private isComposingState = false;
  private queue: PendingCommand<TPayload>[] = [];
  private rafId: number | null = null;
  private timerId: ReturnType<typeof setTimeout> | null = null;
  private readonly settleDelayMs: number;
  private readonly getCurrentHash: (beatId: string) => string | undefined;
  private readonly isViewComposing: () => boolean;
  private readonly onExecute: (cmd: PendingCommand<TPayload>) => void;
  private readonly onStale: (
    beatId: string,
    cmd: PendingCommand<TPayload>,
    actualHash: string | undefined
  ) => void;
  private readonly scheduleRaf: (cb: () => void) => number;
  private readonly cancelRaf: (id: number) => void;
  private readonly scheduleTimeout: (
    cb: () => void,
    ms: number
  ) => ReturnType<typeof setTimeout>;
  private readonly cancelTimeout: (id: ReturnType<typeof setTimeout>) => void;

  constructor(options: ImeCommandQueueOptions<TPayload>) {
    this.getCurrentHash = options.getCurrentHash;
    this.isViewComposing = options.isViewComposing ?? (() => false);
    this.onExecute = options.onExecute;
    this.onStale = options.onStale;
    this.settleDelayMs = options.settleDelayMs ?? DEFAULT_IME_SETTLE_DELAY_MS;
    this.scheduleRaf =
      options.scheduleRaf ??
      ((cb) =>
        typeof globalThis.requestAnimationFrame === "function"
          ? globalThis.requestAnimationFrame(cb)
          : (setTimeout(cb, 0) as unknown as number));
    this.cancelRaf =
      options.cancelRaf ??
      ((id) => {
        if (typeof globalThis.cancelAnimationFrame === "function") {
          globalThis.cancelAnimationFrame(id);
        } else {
          clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
        }
      });
    this.scheduleTimeout =
      options.scheduleTimeout ?? ((cb, ms) => setTimeout(cb, ms));
    this.cancelTimeout =
      options.cancelTimeout ?? ((id) => clearTimeout(id));
  }

  get isComposing(): boolean {
    return this.isComposingState || this.isViewComposing();
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  peekAll(): readonly PendingCommand<TPayload>[] {
    return this.queue;
  }

  onCompositionStart(): void {
    this.isComposingState = true;
    this.cancelPendingDrain();
  }

  onCompositionEnd(): void {
    this.isComposingState = false;
    this.scheduleDrain();
  }

  /**
   * Enqueue an external command. Never blocks user input during IME composition.
   * Returns `true` if queued to wait for settle, `false` if executed immediately.
   */
  enqueue(cmd: PendingCommand<TPayload>): boolean {
    if (this.isComposing || this.queue.length > 0 || this.rafId !== null || this.timerId !== null) {
      this.queue.push(cmd);
      if (!this.isComposing) {
        this.scheduleDrain();
      }
      return true;
    }

    // Not composing and no pending backlog: still verify hash before executing.
    const actualHash = this.getCurrentHash(cmd.beat_id);
    if (actualHash !== cmd.expected_content_hash) {
      this.onStale(cmd.beat_id, cmd, actualHash);
      return false;
    }
    this.onExecute(cmd);
    return false;
  }

  /**
   * Drain queued commands if and only if IME is idle.
   * Re-verifies `!isComposing && currentHash === expected_content_hash` per command.
   */
  drain(): { executed: number; stale: number } {
    let executed = 0;
    let stale = 0;
    if (this.isComposing) {
      return { executed, stale };
    }
    while (this.queue.length > 0) {
      if (this.isComposing) {
        // Composition resumed mid-drain: stop and keep remaining commands queued.
        break;
      }
      const cmd = this.queue.shift()!;
      const actualHash = this.getCurrentHash(cmd.beat_id);
      if (actualHash !== cmd.expected_content_hash) {
        this.onStale(cmd.beat_id, cmd, actualHash);
        stale += 1;
      } else {
        this.onExecute(cmd);
        executed += 1;
      }
    }
    return { executed, stale };
  }

  private scheduleDrain(): void {
    this.cancelPendingDrain();
    if (this.queue.length === 0) {
      return;
    }
    // Wait rAF + settleDelayMs (40ms default) to avoid WebKit/Chromium IME race conditions.
    this.rafId = this.scheduleRaf(() => {
      this.rafId = null;
      if (this.isComposing) {
        return;
      }
      this.timerId = this.scheduleTimeout(() => {
        this.timerId = null;
        this.drain();
      }, this.settleDelayMs);
    });
  }

  private cancelPendingDrain(): void {
    if (this.rafId !== null) {
      this.cancelRaf(this.rafId);
      this.rafId = null;
    }
    if (this.timerId !== null) {
      this.cancelTimeout(this.timerId);
      this.timerId = null;
    }
  }

  destroy(): void {
    this.cancelPendingDrain();
    this.queue = [];
  }
}
