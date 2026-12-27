/**
 * DCS Studio Sprint 1 (v1.0-alpha) — Frontend Unit Verification Suite
 * Run: `node tests/frontend_unit.mjs`
 *
 * Covers:
 * 1. Canonicalization (\u200B / \uFEFF strip, NFC, CRLF/CR -> LF, trim line-end spaces/tabs)
 *    aligned 100% with `crates/novel-core/src/canonical.rs`.
 * 2. Unicode Code Point [start_cp, end_cp) <-> UTF-16 code unit bidirectional mapping
 *    (Emoji 🔥 + CJK Ext-B 𠀀 surrogate pairs; returns null if split inside surrogate pair).
 * 3. `pendingCommandQueue` IME hard-lock + rAF + 40ms settle + secondary hash check
 *    (mismatch safely discarded and callback marks hunk as STALE).
 * 4. Beat boundary guardrail (blocks implicit Backspace/Delete/Ctrl+A merges; allows
 *    explicit splitBeat/mergeBeat), per-beat_id History buckets, and >15,000 char
 *    non-blocking soft split advisory (virtualUnmount === false).
 * 5. `frictionStore` 3-tier mode rules + `FACT_DRIFT_BLOCKED` hard lock blocking
 *    one-click Accept All (`Cmd/Ctrl+Enter`) even in `Flow` mode.
 */

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";

// --- 1. Canonicalization & Unicode mapping (mirrors src/editor/imeQueue.ts) ---
function canonicalize(input) {
  const cleaned = input.replace(/[\u200B\uFEFF]/g, "");
  const nfc = cleaned.normalize("NFC");
  const lf = nfc.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return lf
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n");
}

async function sha256Hex(canonicalText) {
  const data = new TextEncoder().encode(canonicalText);
  const digest = await webcrypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function cpToUtf16Unit(s, targetCp) {
  if (!Number.isInteger(targetCp) || targetCp < 0) return null;
  let utf16Units = 0;
  let cpIdx = 0;
  while (utf16Units < s.length) {
    if (cpIdx === targetCp) return utf16Units;
    const codePoint = s.codePointAt(utf16Units);
    utf16Units += codePoint > 0xffff ? 2 : 1;
    cpIdx += 1;
  }
  return cpIdx === targetCp ? utf16Units : null;
}

function utf16UnitToCp(s, targetUtf16) {
  if (!Number.isInteger(targetUtf16) || targetUtf16 < 0) return null;
  let utf16Units = 0;
  let cpIdx = 0;
  while (utf16Units < s.length) {
    if (utf16Units === targetUtf16) return cpIdx;
    if (utf16Units > targetUtf16) return null;
    const codePoint = s.codePointAt(utf16Units);
    utf16Units += codePoint > 0xffff ? 2 : 1;
    cpIdx += 1;
  }
  return utf16Units === targetUtf16 ? cpIdx : null;
}

function cpRangeToUtf16Range(s, startCp, endCp) {
  if (startCp > endCp || startCp < 0) return null;
  const start = cpToUtf16Unit(s, startCp);
  const end = cpToUtf16Unit(s, endCp);
  if (start === null || end === null) return null;
  return [start, end];
}

function utf16RangeToCpRange(s, startUtf16, endUtf16) {
  if (startUtf16 > endUtf16 || startUtf16 < 0) return null;
  const start = utf16UnitToCp(s, startUtf16);
  const end = utf16UnitToCp(s, endUtf16);
  if (start === null || end === null) return null;
  return [start, end];
}

// --- 2. pendingCommandQueue (mirrors src/editor/imeQueue.ts) ---
class ImeCommandQueue {
  constructor(options) {
    this.isComposingState = false;
    this.queue = [];
    this.rafId = null;
    this.timerId = null;
    this.getCurrentHash = options.getCurrentHash;
    this.isViewComposing = options.isViewComposing ?? (() => false);
    this.onExecute = options.onExecute;
    this.onStale = options.onStale;
    this.settleDelayMs = options.settleDelayMs ?? 40;
    this.scheduleRaf = options.scheduleRaf ?? ((cb) => setTimeout(cb, 0));
    this.cancelRaf = options.cancelRaf ?? ((id) => clearTimeout(id));
    this.scheduleTimeout = options.scheduleTimeout ?? ((cb, ms) => setTimeout(cb, ms));
    this.cancelTimeout = options.cancelTimeout ?? ((id) => clearTimeout(id));
  }
  get isComposing() {
    return this.isComposingState || this.isViewComposing();
  }
  onCompositionStart() {
    this.isComposingState = true;
    this.cancelPendingDrain();
  }
  onCompositionEnd() {
    this.isComposingState = false;
    this.scheduleDrain();
  }
  enqueue(cmd) {
    if (this.isComposing || this.queue.length > 0 || this.rafId !== null || this.timerId !== null) {
      this.queue.push(cmd);
      if (!this.isComposing) this.scheduleDrain();
      return true;
    }
    const actualHash = this.getCurrentHash(cmd.beat_id);
    if (actualHash !== cmd.expected_content_hash) {
      this.onStale(cmd.beat_id, cmd, actualHash);
      return false;
    }
    this.onExecute(cmd);
    return false;
  }
  drain() {
    let executed = 0;
    let stale = 0;
    if (this.isComposing) return { executed, stale };
    while (this.queue.length > 0) {
      if (this.isComposing) break;
      const cmd = this.queue.shift();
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
  scheduleDrain() {
    this.cancelPendingDrain();
    if (this.queue.length === 0) return;
    this.rafId = this.scheduleRaf(() => {
      this.rafId = null;
      if (this.isComposing) return;
      this.timerId = this.scheduleTimeout(() => {
        this.timerId = null;
        this.drain();
      }, this.settleDelayMs);
    });
  }
  cancelPendingDrain() {
    if (this.rafId !== null) {
      this.cancelRaf(this.rafId);
      this.rafId = null;
    }
    if (this.timerId !== null) {
      this.cancelTimeout(this.timerId);
      this.timerId = null;
    }
  }
}

// --- 3. Beat guardrail & History (mirrors src/editor/beatSchema.ts) ---
function validateBeatBoundaryGuardrail(prevBeatIds, nextBeatIds, isExplicitCommand) {
  if (isExplicitCommand) return { allowed: true };
  if (prevBeatIds.length !== nextBeatIds.length) {
    return {
      allowed: false,
      reason: "BLOCKED_IMPLICIT_BEAT_BOUNDARY_CHANGE: use explicit splitBeat/mergeBeat",
    };
  }
  for (let i = 0; i < prevBeatIds.length; i++) {
    if (prevBeatIds[i] !== nextBeatIds[i]) {
      return { allowed: false, reason: `BLOCKED_BEAT_ID_MUTATION at index ${i}` };
    }
  }
  return { allowed: true };
}

function getSoftSplitAdvisory(totalChars) {
  const threshold = 15_000;
  return {
    shouldShow: totalChars > threshold,
    virtualUnmount: false,
  };
}

class BeatHistoryManager {
  constructor() {
    this.undoStacks = new Map();
    this.redoStacks = new Map();
  }
  push(beatId, entry) {
    const stack = this.undoStacks.get(beatId) ?? [];
    stack.push(entry);
    this.undoStacks.set(beatId, stack);
    this.redoStacks.set(beatId, []);
  }
  undo(beatId, current) {
    const stack = this.undoStacks.get(beatId);
    if (!stack || stack.length === 0) return null;
    const prev = stack.pop();
    const redo = this.redoStacks.get(beatId) ?? [];
    redo.push(current);
    this.redoStacks.set(beatId, redo);
    return prev;
  }
}

// --- 4. FrictionStore eligibility (mirrors src/store/frictionStore.ts) ---
const ALLOW_ACCEPT_ALL = { Flow: true, Balanced: true, Strict: false };

function computeAcceptAllEligibility(mode, hunks) {
  const staged = hunks.filter((h) => h.hunk_status === "STAGED");
  const blocked = staged.filter((h) => h.guard_flags.includes("FACT_DRIFT_BLOCKED"));
  if (blocked.length > 0) {
    return { allowed: false, blockedCount: blocked.length, reason: "FACT_DRIFT_BLOCKED" };
  }
  if (staged.length === 0) {
    return { allowed: false, blockedCount: 0, reason: "NO_STAGED_HUNKS" };
  }
  if (!ALLOW_ACCEPT_ALL[mode]) {
    return { allowed: false, blockedCount: 0, reason: "STRICT_MODE_REQUIRES_PER_HUNK" };
  }
  return { allowed: true, blockedCount: 0 };
}

// =========================================================================
// Run assertions
// =========================================================================
let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS [${passed}] ${name}`);
}

await test("canonicalize strips \\u200B/\\uFEFF, applies NFC, normalizes LF, trims trailing spaces", async () => {
  const raw = "\uFEFF林渊拔出\u200B玄铁剑   \r\n剑气如虹\t\r";
  const canon = canonicalize(raw);
  assert.equal(canon, "林渊拔出玄铁剑\n剑气如虹\n");
  const hash = await sha256Hex(canon);
  assert.equal(hash.length, 64);

  // NFD combining acute accent normalizes to NFC é
  assert.equal(canonicalize("e\u0301"), "é");
});

await test("Unicode code point <-> UTF-16 mapping handles Emoji 🔥 and CJK Ext-B 𠀀 surrogate pairs", async () => {
  const s = "剑🔥𠀀气";
  assert.equal(cpToUtf16Unit(s, 0), 0);
  assert.equal(cpToUtf16Unit(s, 1), 1);
  assert.equal(cpToUtf16Unit(s, 2), 3); // after 🔥 (2 UTF-16 units)
  assert.equal(cpToUtf16Unit(s, 3), 5); // after 𠀀 (2 UTF-16 units)
  assert.equal(cpToUtf16Unit(s, 4), 6); // end

  assert.equal(utf16UnitToCp(s, 3), 2);
  assert.equal(utf16UnitToCp(s, 2), null); // inside 🔥 surrogate pair
  assert.equal(utf16UnitToCp(s, 4), null); // inside 𠀀 surrogate pair

  const [u0, u1] = cpRangeToUtf16Range(s, 1, 3);
  assert.equal(s.slice(u0, u1), "🔥𠀀");
  assert.deepEqual(utf16RangeToCpRange(s, 1, 5), [1, 3]);
  assert.equal(utf16RangeToCpRange(s, 2, 5), null);
});

await test("pendingCommandQueue queues during IME, waits rAF+40ms, discards mismatched hash as STALE", async () => {
  const hashes = new Map([
    ["beat-1", "hash_v1"],
    ["beat-2", "hash_ok"],
  ]);
  const executed = [];
  const staleMarked = [];
  let rafCallback = null;
  let timerCallback = null;
  let recordedDelay = null;

  const q = new ImeCommandQueue({
    getCurrentHash: (id) => hashes.get(id),
    settleDelayMs: 40,
    onExecute: (cmd) => executed.push(cmd),
    onStale: (beatId) => staleMarked.push(beatId),
    scheduleRaf: (cb) => {
      rafCallback = cb;
      return 1;
    },
    cancelRaf: () => {
      rafCallback = null;
    },
    scheduleTimeout: (cb, ms) => {
      timerCallback = cb;
      recordedDelay = ms;
      return 2;
    },
    cancelTimeout: () => {
      timerCallback = null;
    },
  });

  q.onCompositionStart();
  assert.equal(q.enqueue({ beat_id: "beat-1", expected_content_hash: "hash_v1", created_at: 1, payload: "AI_PATCH_1" }), true);
  assert.equal(q.enqueue({ beat_id: "beat-2", expected_content_hash: "hash_ok", created_at: 2, payload: "AI_PATCH_2" }), true);
  assert.equal(executed.length, 0);
  assert.equal(staleMarked.length, 0);

  // User finishes IME input and beat-1's content hash mutated during typing!
  hashes.set("beat-1", "hash_v2_after_ime");
  q.onCompositionEnd();
  assert.ok(rafCallback, "rAF drain should be scheduled");
  rafCallback();
  assert.equal(recordedDelay, 40, "debounce delay should be 40ms after rAF");
  assert.ok(timerCallback, "40ms timer should be scheduled after rAF");
  timerCallback();

  assert.deepEqual(staleMarked, ["beat-1"]);
  assert.equal(executed.length, 1);
  assert.equal(executed[0].beat_id, "beat-2");
});

await test("beat boundary guardrail, per-beat history bucket, and >15,000 char soft split banner", async () => {
  assert.equal(
    validateBeatBoundaryGuardrail(["b1", "b2"], ["b1"], false).allowed,
    false
  );
  assert.equal(
    validateBeatBoundaryGuardrail(["b1", "b2"], ["b1"], true).allowed,
    true
  );
  assert.equal(
    validateBeatBoundaryGuardrail(["b1", "b2"], ["b1", "b3"], false).allowed,
    false
  );

  const hist = new BeatHistoryManager();
  hist.push("b1", { content: "A1", contentHash: "h1", timestamp: 1 });
  hist.push("b5", { content: "B1", contentHash: "h2", timestamp: 2 });
  const undoneB5 = hist.undo("b5", { content: "B2", contentHash: "h3", timestamp: 3 });
  assert.equal(undoneB5.content, "B1");
  assert.equal(hist.undo("b1", { content: "A2", contentHash: "h4", timestamp: 4 }).content, "A1");

  assert.equal(getSoftSplitAdvisory(15_000).shouldShow, false);
  const adv = getSoftSplitAdvisory(15_001);
  assert.equal(adv.shouldShow, true);
  assert.equal(adv.virtualUnmount, false);
});

await test("FACT_DRIFT_BLOCKED globally blocks Accept All even in Flow mode", async () => {
  const hunks = [
    { id: "h1", beat_id: "b1", guard_flags: ["FACT_DRIFT_BLOCKED"], hunk_status: "STAGED" },
    { id: "h2", beat_id: "b1", guard_flags: [], hunk_status: "STAGED" },
  ];

  // Even in Flow mode, FACT_DRIFT_BLOCKED MUST block Accept All
  const flowBlocked = computeAcceptAllEligibility("Flow", hunks);
  assert.equal(flowBlocked.allowed, false);
  assert.equal(flowBlocked.reason, "FACT_DRIFT_BLOCKED");
  assert.equal(flowBlocked.blockedCount, 1);

  assert.equal(computeAcceptAllEligibility("Balanced", hunks).allowed, false);
  assert.equal(computeAcceptAllEligibility("Strict", hunks).allowed, false);

  // Once the blocked hunk is individually accepted/rejected by human, Flow & Balanced unlock
  const clearedHunks = [
    { ...hunks[0], hunk_status: "ACCEPTED" },
    hunks[1],
  ];
  assert.equal(computeAcceptAllEligibility("Flow", clearedHunks).allowed, true);
  assert.equal(computeAcceptAllEligibility("Balanced", clearedHunks).allowed, true);
  // Strict still requires per-hunk review
  assert.equal(computeAcceptAllEligibility("Strict", clearedHunks).allowed, false);
});

// --- 5. WorkspaceStore helpers (mirrors src/store/workspaceStore.ts) ---
function resolveAutoContinuityMode(prevBeat, currBeat) {
  if (!prevBeat) {
    return { mode: currBeat.continuity_mode, autoSwitched: false, reason: null };
  }
  const prevPov = prevBeat.pov.trim();
  const currPov = currBeat.pov.trim();
  if (prevPov && currPov && prevPov !== currPov) {
    return { mode: "POV_SWITCH", autoSwitched: true, reason: "POV_CHANGED" };
  }
  const prevLoc = prevBeat.location.trim();
  const currLoc = currBeat.location.trim();
  if (prevLoc && currLoc && prevLoc !== currLoc) {
    return { mode: "HARD_CUT", autoSwitched: true, reason: "LOCATION_CHANGED" };
  }
  return { mode: currBeat.continuity_mode, autoSwitched: false, reason: null };
}

function partitionPreviewEntities(entities, beat, permanentIgnoredAliases, maxAutoCandidates = 8) {
  const requiredSet = new Set(beat.requiredEntityIds);
  const ignoredOnceSet = new Set(beat.ignoredOnceEntityIds);
  const permanentSet = new Set(
    permanentIgnoredAliases.map((a) => a.trim().toLowerCase()).filter(Boolean)
  );
  const haystack = `${beat.title}\n${beat.content}`.toLowerCase();

  const requiredEntities = [];
  const autoMatches = [];

  for (const entity of entities) {
    if (requiredSet.has(entity.id) || entity.is_pinned) {
      requiredEntities.push(entity);
      continue;
    }
    if (ignoredOnceSet.has(entity.id)) {
      continue;
    }
    const entityNameLower = entity.name.toLowerCase();
    const isNamePermanentlyIgnored = permanentSet.has(entityNameLower);
    const matchesName = !isNamePermanentlyIgnored && haystack.includes(entityNameLower);
    const matchesAlias = entity.aliases.some((a) => {
      if (a.match_mode === "DISABLED") return false;
      const aliasLower = a.alias.trim().toLowerCase();
      if (!aliasLower || permanentSet.has(aliasLower)) return false;
      return haystack.includes(aliasLower);
    });
    if (matchesName || matchesAlias) {
      autoMatches.push(entity);
    }
  }

  return {
    requiredEntities,
    autoCandidateEntities: autoMatches.slice(0, maxAutoCandidates),
    totalAutoMatches: autoMatches.length,
    overflowCount: Math.max(0, autoMatches.length - maxAutoCandidates),
  };
}

function invalidateCommitEventsByUndo(events, beatId, txId) {
  let invalidatedCount = 0;
  const nextEvents = events.map((ev) => {
    if (
      ev.beat_id === beatId &&
      ev.tx_id === txId &&
      (ev.status === "PROPOSED" || ev.status === "STAGING")
    ) {
      invalidatedCount += 1;
      return { ...ev, status: "INVALIDATED_BY_UNDO", selected: false };
    }
    return ev;
  });
  return { nextEvents, invalidatedCount };
}

function getChapterBubbleBadge(summary) {
  if (summary.conflict_copy_count > 0) {
    return { priority: "CONFLICT_COPY", label: `冲突副本 ${summary.conflict_copy_count}` };
  }
  if (summary.blocked_by_pin_count > 0) {
    return { priority: "BLOCKED_BY_PIN", label: `Pin阻断 ${summary.blocked_by_pin_count}` };
  }
  if (summary.truncated_pending_count > 0) {
    return { priority: "TRUNCATED_PENDING", label: `待续算 ${summary.truncated_pending_count}` };
  }
  if (summary.dirty_beat_count > 0) {
    return { priority: "DIRTY", label: `脏标 ${summary.dirty_beat_count}` };
  }
  return { priority: "NONE", label: null };
}

await test("resolveAutoContinuityMode auto-selects HARD_CUT on location change and POV_SWITCH on POV change", async () => {
  const prev = { location: "剑冢石窟", pov: "林渊" };

  // Location changed -> HARD_CUT
  const locRes = resolveAutoContinuityMode(prev, {
    location: "剑冢祭坛",
    pov: "林渊",
    continuity_mode: "CONTINUE_SCENE",
  });
  assert.equal(locRes.mode, "HARD_CUT");
  assert.equal(locRes.autoSwitched, true);
  assert.equal(locRes.reason, "LOCATION_CHANGED");

  // POV changed (even if location also changed) -> POV_SWITCH takes precedence
  const povRes = resolveAutoContinuityMode(prev, {
    location: "剑冢祭坛",
    pov: "楚长老",
    continuity_mode: "CONTINUE_SCENE",
  });
  assert.equal(povRes.mode, "POV_SWITCH");
  assert.equal(povRes.autoSwitched, true);
  assert.equal(povRes.reason, "POV_CHANGED");

  // Neither changed -> keep existing continuity_mode
  const sameRes = resolveAutoContinuityMode(prev, {
    location: "剑冢石窟",
    pov: "林渊",
    continuity_mode: "SOFT_TIME_SKIP",
  });
  assert.equal(sameRes.mode, "SOFT_TIME_SKIP");
  assert.equal(sameRes.autoSwitched, false);
  assert.equal(sameRes.reason, null);
});

await test("entity preview bar splits required vs Top-8 auto candidates and honors ignoreOnce/ignorePermanently", async () => {
  const entities = [
    { id: "e-pin", name: "林渊", is_pinned: true, aliases: [] },
    { id: "e-req", name: "玄铁剑", is_pinned: false, aliases: [] },
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `e-auto-${i + 1}`,
      name: `候选${i + 1}`,
      is_pinned: false,
      aliases: i === 0 ? [{ alias: "别称甲", match_mode: "EXACT_ONLY" }] : [],
    })),
  ];

  const beat = {
    title: "测试分镜",
    content: entities.map((e) => e.name).join(" "),
    requiredEntityIds: ["e-req"],
    ignoredOnceEntityIds: ["e-auto-2"],
  };

  // Permanent ignore removes 候选3; ignoreOnce removes 候选2 -> 8 remaining from 10 auto matches
  const res = partitionPreviewEntities(entities, beat, ["候选3"], 8);
  assert.deepEqual(
    res.requiredEntities.map((e) => e.id),
    ["e-pin", "e-req"]
  );
  assert.equal(res.totalAutoMatches, 8);
  assert.equal(res.autoCandidateEntities.length, 8);
  assert.equal(res.overflowCount, 0);
  assert.ok(!res.autoCandidateEntities.some((e) => e.id === "e-auto-2"));
  assert.ok(!res.autoCandidateEntities.some((e) => e.name === "候选3"));

  // With no ignores, Top-8 cap truncates 10 matches to 8 with overflowCount = 2
  const fullRes = partitionPreviewEntities(
    entities,
    { ...beat, ignoredOnceEntityIds: [] },
    [],
    8
  );
  assert.equal(fullRes.totalAutoMatches, 10);
  assert.equal(fullRes.autoCandidateEntities.length, 8);
  assert.equal(fullRes.overflowCount, 2);
});

await test("Commit staging invalidates linked uncommitted PROPOSED/STAGING events on Undo", async () => {
  const events = [
    { id: "c1", beat_id: "b2", tx_id: "tx-002", status: "STAGING", selected: true },
    { id: "c2", beat_id: "b2", tx_id: "tx-002", status: "PROPOSED", selected: true },
    { id: "c3", beat_id: "b2", tx_id: "tx-001", status: "COMMITTED", selected: false },
    { id: "c4", beat_id: "b2", tx_id: "tx-099", status: "STAGING", selected: true },
  ];

  const { nextEvents, invalidatedCount } = invalidateCommitEventsByUndo(events, "b2", "tx-002");
  assert.equal(invalidatedCount, 2);
  assert.equal(nextEvents.find((e) => e.id === "c1").status, "INVALIDATED_BY_UNDO");
  assert.equal(nextEvents.find((e) => e.id === "c1").selected, false);
  assert.equal(nextEvents.find((e) => e.id === "c2").status, "INVALIDATED_BY_UNDO");
  assert.equal(nextEvents.find((e) => e.id === "c2").selected, false);
  // Already COMMITTED or different tx_id stay untouched
  assert.equal(nextEvents.find((e) => e.id === "c3").status, "COMMITTED");
  assert.equal(nextEvents.find((e) => e.id === "c4").status, "STAGING");
});

await test("TRUNCATED_PENDING sidebar prompt count and BLOCKED_BY_PIN bubble priority", async () => {
  // CONFLICT_COPY > BLOCKED_BY_PIN > TRUNCATED_PENDING > DIRTY > NONE
  assert.equal(
    getChapterBubbleBadge({
      conflict_copy_count: 1,
      blocked_by_pin_count: 2,
      truncated_pending_count: 3,
      dirty_beat_count: 4,
    }).priority,
    "CONFLICT_COPY"
  );
  assert.equal(
    getChapterBubbleBadge({
      conflict_copy_count: 0,
      blocked_by_pin_count: 2,
      truncated_pending_count: 3,
      dirty_beat_count: 4,
    }).priority,
    "BLOCKED_BY_PIN"
  );
  const trunc = getChapterBubbleBadge({
    conflict_copy_count: 0,
    blocked_by_pin_count: 0,
    truncated_pending_count: 5,
    dirty_beat_count: 4,
  });
  assert.equal(trunc.priority, "TRUNCATED_PENDING");
  assert.equal(trunc.label, "待续算 5");
  assert.equal(
    getChapterBubbleBadge({
      conflict_copy_count: 0,
      blocked_by_pin_count: 0,
      truncated_pending_count: 0,
      dirty_beat_count: 1,
    }).priority,
    "DIRTY"
  );
  assert.equal(
    getChapterBubbleBadge({
      conflict_copy_count: 0,
      blocked_by_pin_count: 0,
      truncated_pending_count: 0,
      dirty_beat_count: 0,
    }).priority,
    "NONE"
  );
});

function extractBeatTextsFromDoc(doc) {
  const result = {};
  doc.forEach((node) => {
    if (node.type.name !== "beat") return;
    const rawId = node.attrs?.beat_id;
    const beatId = typeof rawId === "string" ? rawId.trim() : String(rawId ?? "").trim();
    if (!beatId) return;
    if (typeof node.textBetween === "function" && node.content) {
      result[beatId] = node.textBetween(0, node.content.size, "\n");
    } else {
      result[beatId] = node.textContent ?? "";
    }
  });
  return result;
}

await test("extractBeatTextsFromDoc isolates per-beat text when 2 beats coexist (prevents full-chapter overwrite)", async () => {
  const beat1Text = "林渊自寒石上睁眼，玄铁剑在侧。";
  const beat2Text = "剑冢祭坛深处忽起低鸣，\n似有旧主残魂回应。";
  const mockDoc = {
    nodes: [
      {
        type: { name: "beat" },
        attrs: { beat_id: "beat-0001" },
        textContent: beat1Text,
        content: { size: beat1Text.length },
        textBetween: () => beat1Text,
      },
      {
        type: { name: "beat" },
        attrs: { beat_id: "beat-0002" },
        textContent: "剑冢祭坛深处忽起低鸣，似有旧主残魂回应。",
        content: { size: beat2Text.length },
        textBetween: () => beat2Text,
      },
    ],
    forEach(cb) {
      for (const n of this.nodes) cb(n);
    },
  };

  const extracted = extractBeatTextsFromDoc(mockDoc);
  assert.deepEqual(Object.keys(extracted), ["beat-0001", "beat-0002"]);
  assert.equal(extracted["beat-0001"], beat1Text);
  assert.equal(extracted["beat-0002"], beat2Text);
  // Ensure neither beat contains the other beat's text (no full-chapter collapse)
  assert.ok(!extracted["beat-0001"].includes("剑冢祭坛"));
  assert.ok(!extracted["beat-0002"].includes("林渊自寒石上睁眼"));
});

// --- 6. Updater helpers (mirrors src/utils/updater.ts) ---
function isUpdaterConfigPlaceholderError(errMsg) {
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

function computeDownloadProgress(downloadedBytes, totalBytes) {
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

await test("updater helpers: computeDownloadProgress boundaries & isUpdaterConfigPlaceholderError detection", async () => {
  // computeDownloadProgress boundary cases
  assert.equal(computeDownloadProgress(0, 1000), 0);
  assert.equal(computeDownloadProgress(-50, 1000), 0);
  assert.equal(computeDownloadProgress(500, null), 0);
  assert.equal(computeDownloadProgress(500, 0), 0);
  assert.equal(computeDownloadProgress(500, -100), 0);
  assert.equal(computeDownloadProgress(500, 1000), 50);
  assert.equal(computeDownloadProgress(1200, 1000), 100); // clamp >100%
  assert.equal(computeDownloadProgress(Number.NaN, 1000), 0);
  assert.equal(computeDownloadProgress(100, Number.POSITIVE_INFINITY), 0);

  // isUpdaterConfigPlaceholderError detection
  assert.equal(
    isUpdaterConfigPlaceholderError("https://github.com/OWNER/REPO/releases/latest/download/latest.json"),
    true
  );
  assert.equal(
    isUpdaterConfigPlaceholderError("invalid key: REPLACE_WITH_TAURI_SIGNER_PUBLIC_KEY"),
    true
  );
  assert.equal(
    isUpdaterConfigPlaceholderError("failed to decode pubkey: invalid base64"),
    true
  );
  assert.equal(
    isUpdaterConfigPlaceholderError("Could not fetch a valid release JSON from the remote (404 Not Found)"),
    true
  );
  assert.equal(
    isUpdaterConfigPlaceholderError("network timeout connecting to update server"),
    false
  );
});

// =========================================================================
// Phase 1 Greenfield Verification Gates
// =========================================================================
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __testDir = path.dirname(fileURLToPath(import.meta.url));

function walkFiles(dir, extFilter) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, extFilter));
    } else if (extFilter.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

function formatShortcutMirror(spec, mac) {
  const keyLabel = spec.key.length === 1 ? spec.key.toUpperCase() : spec.key;
  if (mac) {
    const parts = [];
    if (spec.shift) parts.push("⇧");
    if (spec.alt) parts.push("⌥");
    if (spec.mod) parts.push("⌘");
    parts.push(keyLabel);
    return parts.join("");
  }
  const parts = [];
  if (spec.mod) parts.push("Ctrl");
  if (spec.alt) parts.push("Alt");
  if (spec.shift) parts.push("Shift");
  parts.push(keyLabel);
  return parts.join("+");
}

await test("Phase 1: cross-platform shortcut formatting never leaks ⌘ on Windows/Linux", async () => {
  assert.equal(formatShortcutMirror({ mod: true, key: "k" }, true), "⌘K");
  assert.equal(formatShortcutMirror({ mod: true, shift: true, key: "a" }, true), "⇧⌘A");
  assert.equal(formatShortcutMirror({ mod: true, key: "k" }, false), "Ctrl+K");
  assert.equal(formatShortcutMirror({ mod: true, alt: true, shift: true, key: "a" }, false), "Ctrl+Alt+Shift+A");
  assert.equal(formatShortcutMirror({ mod: true, key: "," }, false).includes("⌘"), false);
  assert.equal(formatShortcutMirror({ mod: true, key: "." }, false).includes("⌘"), false);
});

await test("Phase 1: zero developer jargon redlines in user-facing TSX files", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const tsxFiles = walkFiles(srcRoot, [".tsx"]);
  assert.ok(tsxFiles.length >= 10, `Expected modular TSX files, found ${tsxFiles.length}`);

  const banned = [
    /\bShadow Buffer\b/,
    /\bMANUAL_EDITED\b/,
    /\bFACT_DRIFT_BLOCKED\b/,
    /\bCONTINUE_SCENE\b/,
    /\bHARD_CUT\b/,
    /0% Cache/,
    /v_chapter_status_summary/,
    /\bSTAGING\b/,
    /\bCOMMITTED\b/,
    /提交正文\s*\(L2\)/,
    />[^<]*\bL2\b[^<]*</,
    />[^<]*\bLint\b[^<]*</,
    />[^<]*\bCommit\b[^<]*</,
    />[^<]*\bChannel\b[^<]*</,
  ];

  const violations = [];
  for (const file of tsxFiles) {
    const content = fs.readFileSync(file, "utf8");
    for (const pattern of banned) {
      if (pattern.test(content)) {
        violations.push(`${path.relative(srcRoot, file)} matched ${pattern}`);
      }
    }
  }
  assert.deepEqual(violations, [], `Found forbidden jargon:\n${violations.join("\n")}`);
});

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
}

await test("Phase 1: monochrome CSS tokens contain zero electric-blue buttons & TSX has no dangerouslySetInnerHTML", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const cssFiles = walkFiles(path.join(srcRoot, "design-system"), [".css"]);
  assert.ok(cssFiles.length >= 3, "Expected tokens.css, typography.css, base.css");
  for (const file of cssFiles) {
    const css = fs.readFileSync(file, "utf8").toLowerCase();
    assert.equal(css.includes("#007aff"), false, `${file} must not use #007AFF`);
    assert.equal(css.includes("#2563eb"), false, `${file} must not use #2563EB`);
    assert.equal(css.includes("#3b82f6"), false, `${file} must not use #3B82F6`);
  }

  const allTsFiles = walkFiles(srcRoot, [".ts", ".tsx"]);
  for (const file of allTsFiles) {
    const content = fs.readFileSync(file, "utf8");
    const codeOnly = stripComments(content);
    assert.equal(
      codeOnly.includes("dangerouslySetInnerHTML"),
      false,
      `${file} must not use dangerouslySetInnerHTML`
    );
    assert.equal(
      /localStorage\.setItem\([^)]*api[_-]?key/i.test(codeOnly),
      false,
      `${file} must not persist API keys in localStorage`
    );
  }
});

await test("Phase 2: Phase2PlaceholderPage is deleted and zero stale references remain", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const placeholderPath = path.join(srcRoot, "app", "Phase2PlaceholderPage.tsx");
  assert.equal(fs.existsSync(placeholderPath), false, "Phase2PlaceholderPage.tsx must be deleted");

  const allFiles = walkFiles(srcRoot, [".ts", ".tsx", ".css"]);
  for (const file of allFiles) {
    const content = fs.readFileSync(file, "utf8");
    assert.equal(
      content.includes("Phase2PlaceholderPage"),
      false,
      `${path.relative(srcRoot, file)} must not reference Phase2PlaceholderPage`
    );
  }
});

await test("Phase 2: outline/bible/foreshadowing/export enforce monochrome CSS, zero JSX in .ts, and zero jargon", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const dirs = ["outline", "bible", "foreshadowing", "export"].map((d) =>
    path.join(srcRoot, "features", d)
  );
  for (const dir of dirs) {
    assert.equal(fs.existsSync(dir), true, `Missing Phase 2 feature dir: ${dir}`);
    const cssFiles = walkFiles(dir, [".css"]);
    for (const file of cssFiles) {
      const css = fs.readFileSync(file, "utf8").toLowerCase();
      assert.equal(css.includes("#007aff"), false, `${file} must not use #007AFF`);
      assert.equal(css.includes("#2563eb"), false, `${file} must not use #2563EB`);
      assert.equal(css.includes("#3b82f6"), false, `${file} must not use #3B82F6`);
    }
    const tsOnlyFiles = walkFiles(dir, [".ts"]);
    for (const file of tsOnlyFiles) {
      const code = stripComments(fs.readFileSync(file, "utf8"));
      assert.equal(
        /<[A-Za-z][A-Za-z0-9]*[\s/>]/.test(code) && /return\s*\(\s*</.test(code),
        false,
        `${path.relative(srcRoot, file)} (.ts) must not contain JSX`
      );
    }
  }
});

await test("Phase 2: outline/sortKey.ts fractionalKeyBetween produces strictly monotonic base-36 keys", async () => {
  const sortKeyPath = path.resolve(__testDir, "..", "src/features/outline/sortKey.ts");
  const raw = fs.readFileSync(sortKeyPath, "utf8");
  const js = raw
    .replace(/:\s*string(\s*\|\s*undefined|\s*\|\s*null)?/g, "")
    .replace(/:\s*number/g, "")
    .replace(/!(?=[.,;\[\)\]\s}])/g, "")
    .replace(/export\s+function\s+/g, "function ");
  const fn = new Function(`${js}\nreturn fractionalKeyBetween;`)();

  const k0 = fn(null, null);
  const k1 = fn(k0, null);
  const k2 = fn(k1, null);
  assert.ok(k0 < k1 && k1 < k2, `Expected append keys monotonic: ${k0}, ${k1}, ${k2}`);

  const pre = fn(null, k0);
  assert.ok(pre < k0, `Expected prepend key < first: ${pre} vs ${k0}`);

  const mid1 = fn(k0, k1);
  assert.ok(k0 < mid1 && mid1 < k1, `Expected ${k0} < ${mid1} < ${k1}`);

  const mid2 = fn(k0, mid1);
  assert.ok(k0 < mid2 && mid2 < mid1, `Expected ${k0} < ${mid2} < ${mid1}`);
});

await test("Phase 2: export/exportFormatter.ts formats TXT/Markdown and safely escapes HTML", async () => {
  const fmtPath = path.resolve(__testDir, "..", "src/features/export/exportFormatter.ts");
  const raw = fs.readFileSync(fmtPath, "utf8");
  const js = raw
    .replace(/export\s+type\s+[^;]+;/g, "")
    .replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\}/g, "")
    .replace(/export\s+function\s+/g, "function ")
    .replace(/:\s*ExportChapterPayload\[\]/g, "")
    .replace(/:\s*ExportFormatOptions/g, "")
    .replace(/:\s*ChapterHeadingStyle/g, "")
    .replace(/:\s*string\s*\|\s*null/g, "")
    .replace(/:\s*string\[\]/g, "")
    .replace(/:\s*(string|number|boolean)/g, "");
  const mod = new Function(
    `${js}\nreturn { buildExportText, buildPrintableHtml, sanitizeFilename };`
  )();

  const chapters = [
    {
      id: "c1",
      volumeName: "第一卷",
      title: "初雪 <script>alert(1)</script>",
      scenes: ["第一段 & 第二句 \"引号\" '单引号'", "第二个场景"],
    },
  ];
  const baseOpts = {
    bookTitle: "测试作品 <tag>",
    bookSummary: "简介 & 说明",
    includeTitlePage: true,
    chapterHeadingStyle: "numbered",
    indentParagraphs: true,
    sceneBreakStyle: "stars",
  };

  const md = mod.buildExportText(chapters, { ...baseOpts, format: "md" });
  assert.ok(md.includes("# 测试作品 <tag>"));
  assert.ok(md.includes("## 第 1 章  初雪 <script>alert(1)</script>"));
  assert.ok(md.includes("　　第一段 & 第二句"));
  assert.ok(md.includes("***"));

  const txt = mod.buildExportText(chapters, { ...baseOpts, format: "txt" });
  assert.ok(!txt.startsWith("# "));
  assert.ok(txt.includes("第 1 章  初雪"));

  const html = mod.buildPrintableHtml(chapters, { ...baseOpts, format: "html" });
  assert.equal(html.includes("<script>"), false, "HTML export must escape <script>");
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("&amp;"));
  assert.ok(html.includes("&quot;引号&quot;"));
  assert.ok(html.includes("&#39;单引号&#39;"));
  assert.equal(mod.sanitizeFilename('a/b:c*d?"e"'), "a_b_c_d_e_");
});

await test("Phase 3: ai-assistant/textDiff.ts accurately diffs CJK/English text and computes stats", async () => {
  const diffPath = path.resolve(__testDir, "..", "src/features/ai-assistant/textDiff.ts");
  const raw = fs.readFileSync(diffPath, "utf8");
  const js = raw
    .replace(/export\s+type\s+[^;]+;/g, "")
    .replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\}/g, "")
    .replace(/export\s+function\s+/g, "function ")
    .replace(/:\s*DiffSegment\[\]/g, "")
    .replace(/:\s*DiffStats/g, "")
    .replace(/:\s*DiffOpKind/g, "")
    .replace(/:\s*string\[\]/g, "")
    .replace(/:\s*(string|number|boolean|number\[\]\[\])/g, "");
  const mod = new Function(
    `${js}\nreturn { computeTextDiff, computeDiffStats };`
  )();

  const orig = "林渊握紧玄铁剑，say hello。";
  const next = "林渊按住玄铁剑，say world。";
  const segs = mod.computeTextDiff(orig, next);
  const reconstructedOld = segs
    .filter((s) => s.kind !== "insert")
    .map((s) => s.text)
    .join("");
  const reconstructedNew = segs
    .filter((s) => s.kind !== "delete")
    .map((s) => s.text)
    .join("");
  assert.equal(reconstructedOld, orig);
  assert.equal(reconstructedNew, next);

  const stats = mod.computeDiffStats(segs);
  assert.ok(stats.addedChars > 0, "Expected addedChars > 0");
  assert.ok(stats.removedChars > 0, "Expected removedChars > 0");
  assert.ok(stats.unchangedChars > 0, "Expected unchangedChars > 0");
});

await test("Phase 3: inspector/types.ts enforces FACT_DRIFT_BLOCKED human verification and severity rank", async () => {
  const inspPath = path.resolve(__testDir, "..", "src/features/inspector/types.ts");
  const raw = fs.readFileSync(inspPath, "utf8");
  assert.equal(
    raw.includes("export interface ReviewHunkRecord"),
    false,
    "inspector/types.ts must re-export ReviewHunkRecord from services/ipc/types.ts"
  );
  assert.equal(
    raw.includes("export interface LintIssueRecord"),
    false,
    "inspector/types.ts must re-export LintIssueRecord from services/ipc/types.ts"
  );

  // Extract pure helper functions via lightweight JS transform
  const helperSlice = raw.slice(raw.indexOf("export function parseGuardFlags"));
  const js = helperSlice
    .replace(/export\s+function\s+/g, "function ")
    .replace(/:\s*\{[\s\S]*?\}\s*\{/g, " {")
    .replace(/:\s*string\[\]/g, "")
    .replace(/:\s*(string|number|boolean)/g, "")
    .replace(/:\s*unknown/g, "")
    .replace(/\(item\):\s*item is string\s*=>/g, "(item) =>");
  const mod = new Function(
    `${js}\nreturn { parseGuardFlags, requiresHumanVerification, getSeverityRank, formatGuardNotice };`
  )();

  assert.equal(mod.requiresHumanVerification('["FACT_DRIFT_BLOCKED"]'), true);
  assert.equal(mod.requiresHumanVerification("[]"), false);
  assert.ok(mod.formatGuardNotice('["FACT_DRIFT_BLOCKED"]').includes("核对"));
  assert.ok(mod.getSeverityRank("ERROR") < mod.getSeverityRank("WARN"));
  assert.ok(mod.getSeverityRank("WARN") < mod.getSeverityRank("INFO"));
});

await test("Phase 3: ai-assistant/revisions/inspector enforce monochrome CSS, zero JSX in .ts, and zero jargon", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const dirs = ["ai-assistant", "revisions", "inspector"].map((d) =>
    path.join(srcRoot, "features", d)
  );
  for (const dir of dirs) {
    assert.equal(fs.existsSync(dir), true, `Missing Phase 3 feature dir: ${dir}`);
    const cssFiles = walkFiles(dir, [".css"]);
    for (const file of cssFiles) {
      const css = fs.readFileSync(file, "utf8").toLowerCase();
      assert.equal(css.includes("#007aff"), false, `${file} must not use #007AFF`);
      assert.equal(css.includes("#2563eb"), false, `${file} must not use #2563EB`);
      assert.equal(css.includes("#3b82f6"), false, `${file} must not use #3B82F6`);
    }
    const tsOnlyFiles = walkFiles(dir, [".ts"]);
    for (const file of tsOnlyFiles) {
      const code = stripComments(fs.readFileSync(file, "utf8"));
      assert.equal(
        /<[A-Za-z][A-Za-z0-9]*[\s/>]/.test(code) && /return\s*\(\s*</.test(code),
        false,
        `${path.relative(srcRoot, file)} (.ts) must not contain JSX`
      );
    }
  }
});

// =========================================================================
// Wave 2 Production Regression Gates
// =========================================================================
await test("Wave 2: WritePage uses 'default' slot in single mode and allows keyless Ollama/loopback", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const writePage = fs.readFileSync(
    path.join(srcRoot, "features/workspace/WritePage.tsx"),
    "utf8"
  );
  assert.ok(
    writePage.includes('writerSlotId: slotMode === "single" ? "default" : "writing"'),
    "single slotMode must use 'default' writerSlotId"
  );
  assert.ok(
    writePage.includes('utilitySlotId: slotMode === "single" ? "default" : "utility"'),
    "single slotMode must use 'default' utilitySlotId"
  );
  assert.ok(
    writePage.includes('presetId === "ollama"') &&
      writePage.includes("http://localhost") &&
      writePage.includes("http://127.0.0.1") &&
      writePage.includes("http://[::1]"),
    "isKeylessLocal must detect Ollama and loopback endpoints"
  );
  assert.ok(
    writePage.includes("recordDailyWordDelta"),
    "WritePage must call recordDailyWordDelta when words change"
  );
  assert.ok(
    writePage.includes("onRetrySave"),
    "WritePage must wire onRetrySave to StatusBar"
  );
});

await test("Wave 2: useSilentAutosave deletes pending entry only after commitBeatContent succeeds", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const hookSrc = fs.readFileSync(
    path.join(srcRoot, "features/editor/useSilentAutosave.ts"),
    "utf8"
  );
  const commitIdx = hookSrc.indexOf("await commitBeatContent(");
  const deleteIdx = hookSrc.indexOf("pendingRef.current.delete(");
  assert.ok(commitIdx > 0 && deleteIdx > 0, "Expected commitBeatContent and pendingRef.delete");
  assert.ok(
    deleteIdx > commitIdx,
    "pendingRef.current.delete must execute AFTER await commitBeatContent succeeds"
  );
  assert.ok(
    hookSrc.includes("pendingFlushAgainRef"),
    "useSilentAutosave must loop concurrent flush requests via pendingFlushAgainRef"
  );
  assert.ok(
    hookSrc.includes("beforeunload"),
    "useSilentAutosave must flush pending edits on beforeunload"
  );
  assert.ok(
    hookSrc.includes("retryFlush"),
    "useSilentAutosave must export retryFlush"
  );
});

await test("Wave 2: AppShell mounts ErrorBoundary and ToastStack pause/resume handlers", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const shell = fs.readFileSync(path.join(srcRoot, "app/AppShell.tsx"), "utf8");
  assert.ok(shell.includes("<ErrorBoundary>"), "AppShell must wrap root in <ErrorBoundary>");
  assert.ok(shell.includes("onPause={pauseToast}"), "ToastStack must wire onPause");
  assert.ok(shell.includes("onResume={resumeToast}"), "ToastStack must wire onResume");

  const palette = fs.readFileSync(
    path.join(srcRoot, "app/CommandPalette.tsx"),
    "utf8"
  );
  assert.ok(
    palette.includes("catch (err)") && palette.includes('tone: "error"'),
    "CommandPalette must catch load errors and show an error toast"
  );
});

await test("Wave 2: saveTextFile, listAllProjectBeats, and cancelActiveStream are wired end-to-end", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const ws = fs.readFileSync(
    path.join(srcRoot, "services/ipc/workspace.ts"),
    "utf8"
  );
  assert.ok(ws.includes("export async function listAllProjectBeats("));
  assert.ok(ws.includes("export function cancelActiveStream("));
  assert.ok(ws.includes("export function saveTextFile("));
  assert.ok(
    ws.includes("cancelActiveStream().catch(() => {})"),
    "runBeatWriterStream must call cancelActiveStream on abort"
  );

  const mock = fs.readFileSync(
    path.join(srcRoot, "services/ipc/mockBackend.ts"),
    "utf8"
  );
  assert.ok(mock.includes('case "list_all_project_beats"'));
  assert.ok(mock.includes('case "cancel_active_stream"'));
  assert.ok(mock.includes('case "save_text_file"'));

  const outline = fs.readFileSync(
    path.join(srcRoot, "features/outline/OutlinePage.tsx"),
    "utf8"
  );
  assert.ok(outline.includes("listAllProjectBeats(bookId)"));

  const exp = fs.readFileSync(
    path.join(srcRoot, "features/export/ExportPage.tsx"),
    "utf8"
  );
  assert.ok(exp.includes("listAllProjectBeats(bookId)"));
  assert.ok(exp.includes("saveTextFile("));
  assert.ok(exp.includes("30_000"));
  assert.ok(exp.includes("10_000"), "Blob revokeObjectURL should be delayed 10s");
});

await test("Wave 2: ImportBookWizard supports GBK & prologue preservation; updater.ts has zero raw jargon", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const importerPath = path.join(srcRoot, "features/library/ImportBookWizard.tsx");
  const importer = fs.readFileSync(importerPath, "utf8");
  assert.ok(
    importer.toLowerCase().includes("gbk"),
    "ImportBookWizard must handle GBK decoding"
  );
  assert.ok(
    importer.includes("序章") || importer.includes("楔子") || importer.toLowerCase().includes("prologue"),
    "ImportBookWizard must preserve prologue/preface content"
  );

  const updater = fs.readFileSync(path.join(srcRoot, "utils/updater.ts"), "utf8");
  const chineseQuoted = updater.match(/"[^"]*[\u4e00-\u9fa5][^"]*"/g) ?? [];
  for (const s of chineseQuoted) {
    assert.equal(
      /minisign|latest\.json|pubkey|endpoint/i.test(s),
      false,
      `updater.ts user-facing message must not expose dev jargon: ${s}`
    );
  }
});

await test("v2.2 Vault: 18 research IPCs aligned 1:1 in workspace.ts & mockBackend.ts and BeatAssemblyInput includes research_context_text", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const ws = fs.readFileSync(path.join(srcRoot, "services/ipc/workspace.ts"), "utf8");
  const mock = fs.readFileSync(path.join(srcRoot, "services/ipc/mockBackend.ts"), "utf8");
  const types = fs.readFileSync(path.join(srcRoot, "services/ipc/types.ts"), "utf8");

  const vaultIpcs = [
    "list_research_notes",
    "get_research_note",
    "upsert_research_note",
    "soft_delete_research_note",
    "restore_research_note",
    "hard_delete_research_note",
    "list_trashed_research_notes",
    "search_research_notes",
    "link_research_note",
    "unlink_research_note",
    "list_links_for_note",
    "list_notes_for_target",
    "list_pinned_research_for_beat",
    "promote_research_to_entity",
    "fetch_webpage_extract",
    "search_public_reference",
    "organize_research_with_ai",
    "cancel_research_task",
  ];
  assert.equal(vaultIpcs.length, 18);

  for (const ipc of vaultIpcs) {
    assert.ok(
      ws.includes(`"${ipc}"`),
      `workspace.ts must wrap IPC command: ${ipc}`
    );
    assert.ok(
      mock.includes(`case "${ipc}"`),
      `mockBackend.ts must handle IPC command: ${ipc}`
    );
  }

  assert.ok(
    /interface BeatAssemblyInput[\s\S]*?research_context_text\?:/.test(types),
    "BeatAssemblyInput must declare optional research_context_text"
  );
});

await test("v2.2 Vault: AppShell, router, and CommandPalette wire /vault, /books/:bookId/vault, and openVaultNoteInInspector", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const shell = fs.readFileSync(path.join(srcRoot, "app/AppShell.tsx"), "utf8");
  const router = fs.readFileSync(path.join(srcRoot, "app/router.tsx"), "utf8");
  const palette = fs.readFileSync(path.join(srcRoot, "app/CommandPalette.tsx"), "utf8");

  assert.ok(router.includes('"/vault"'), "router.tsx must handle /vault");
  assert.ok(
    router.includes("vault|tracking|export"),
    "router.tsx must parse /books/:bookId/vault"
  );
  assert.ok(shell.includes("VaultPage"), "AppShell must import and render VaultPage");
  assert.ok(
    shell.includes('onOpenVault={() => navigate({ name: "vault" })}'),
    "AppShell must wire LibraryPage onOpenVault"
  );
  assert.ok(
    shell.includes('route.name === "vault"'),
    "AppShell must render global VaultPage on route.name === vault"
  );
  assert.ok(
    shell.includes('route.section === "vault"'),
    "AppShell must render book-scoped VaultPage on route.section === vault"
  );
  assert.ok(
    shell.includes("activeSection={route.name === \"book\" ? route.section : undefined}"),
    "AppShell must pass activeSection to CommandPalette"
  );
  assert.ok(
    shell.includes('setInspectorTab("vault")'),
    "AppShell must wire Cmd/Ctrl+Shift+R to open vault inspector tab"
  );
  assert.ok(
    palette.includes("openVaultNoteInInspector"),
    "CommandPalette must call openVaultNoteInInspector when in write context"
  );
});

await test("v2.2 Vault: ProseEditor exposes insertAtCursor and WritePage injects capped research_context_text (<=1000 chars)", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const editor = fs.readFileSync(
    path.join(srcRoot, "features/editor/ProseEditor.tsx"),
    "utf8"
  );
  const writePage = fs.readFileSync(
    path.join(srcRoot, "features/workspace/WritePage.tsx"),
    "utf8"
  );

  assert.ok(
    editor.includes("export interface ProseEditorHandle"),
    "ProseEditor must export ProseEditorHandle"
  );
  assert.ok(
    editor.includes("insertAtCursor(text: string): boolean"),
    "ProseEditor must expose insertAtCursor via useImperativeHandle"
  );
  assert.ok(
    editor.includes("chain().focus().insertContent(text).run()"),
    "insertAtCursor must preserve TipTap undo stack via chain().focus().insertContent(text).run()"
  );

  assert.ok(
    writePage.includes("proseEditorRef"),
    "WritePage must mount proseEditorRef"
  );
  assert.ok(
    writePage.includes("listPinnedResearchForBeat("),
    "WritePage must load pinned research notes for the active beat/chapter"
  );
  assert.ok(
    writePage.includes("research_context_text: buildResearchContextSnippet(pinnedResearchNotes)"),
    "WritePage must inject research_context_text into BeatAssemblyInput"
  );
  assert.ok(
    writePage.includes("MAX_RESEARCH_CARDS = 3") &&
      writePage.includes("MAX_RESEARCH_CARD_CHARS = 350") &&
      writePage.includes("MAX_RESEARCH_TOTAL_CHARS = 1000"),
    "WritePage must enforce 3 cards, 350 chars/card, and 1,000 chars total cap"
  );
  assert.ok(
    writePage.includes("onInsertText=") && writePage.includes("onPinnedVaultChange="),
    "WritePage must wire onInsertText and onPinnedVaultChange to RightInspectorDrawer"
  );
});

await test("v2.2 Vault: ExportPage uses snapshot v2.2 with researchNotes/researchLinks and DataTrashTab restores trashed notes", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const exp = fs.readFileSync(
    path.join(srcRoot, "features/export/ExportPage.tsx"),
    "utf8"
  );
  const trash = fs.readFileSync(
    path.join(srcRoot, "features/settings/DataTrashTab.tsx"),
    "utf8"
  );

  assert.ok(
    exp.includes('"2.2"'),
    "ExportPage snapshot version must be 2.2"
  );
  assert.ok(
    exp.includes("researchNotes") && exp.includes("researchLinks"),
    "ExportPage snapshot must include researchNotes and researchLinks"
  );
  assert.ok(
    trash.includes("listTrashedResearchNotes") &&
      trash.includes("restoreResearchNote"),
    "DataTrashTab must support listing and restoring trashed research notes"
  );
});

await test("v2.2 Vault: vault feature and VaultInspectorTab have zero electric blue and zero user-facing dev jargon", async () => {
  const srcRoot = path.resolve(__testDir, "..", "src");
  const filesToAudit = [
    path.join(srcRoot, "features/vault/VaultPage.tsx"),
    path.join(srcRoot, "features/vault/AiResearchModal.tsx"),
    path.join(srcRoot, "features/vault/vault.css"),
    path.join(srcRoot, "features/inspector/VaultInspectorTab.tsx"),
    path.join(srcRoot, "features/inspector/inspector.css"),
  ];

  const electricBlueRe = /#(007AFF|2563EB|3B82F6)\b/i;
  const jargonRe = /\b(FTS5|Bigram|SSOT|Token)\b/i;

  for (const filePath of filesToAudit) {
    const content = fs.readFileSync(filePath, "utf8");
    assert.equal(
      electricBlueRe.test(content),
      false,
      `${path.basename(filePath)} must not use electric blue hex colors`
    );
    if (!filePath.endsWith(".css")) {
      const chineseQuoted = content.match(/["'`]([^"'`]*[\u4e00-\u9fa5][^"'`]*)["'`]/g) ?? [];
      for (const s of chineseQuoted) {
        assert.equal(
          jargonRe.test(s),
          false,
          `${path.basename(filePath)} user-facing string must not expose dev jargon: ${s}`
        );
      }
    }
  }
});

console.log(`\nALL ${passed} FRONTEND UNIT TESTS PASSED.`);

