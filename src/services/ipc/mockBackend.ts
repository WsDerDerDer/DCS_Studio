import { canonicalize, countNovelWords, sha256Hex } from "../../editor/imeQueue";
import type {
  BeatDraftRecord,
  BeatRevisionRecord,
  DailyWordStatRecord,
  EntityRecord,
  ForeshadowingRecord,
  FtsSearchHit,
  LintIssueRecord,
  MergeBeatResult,
  ModelEndpointConfig,
  PolishDriftViolation,
  ProbeResult,
  ReviewHunkRecord,
  SplitBeatResult,
  UpsertEntityInput,
  UpsertForeshadowingInput,
  UsageSummary,
  WorkspaceBeatRecord,
  WorkspaceChapterRecord,
  WorkspaceProjectRecord,
} from "./types";

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function makeHlc(nowMs: number): string {
  return `${nowMs.toString(16).padStart(16, "0")}-0000-local`;
}

function todayKey(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

interface MockState {
  projects: WorkspaceProjectRecord[];
  chapters: WorkspaceChapterRecord[];
  beats: WorkspaceBeatRecord[];
  entities: EntityRecord[];
  foreshadowings: ForeshadowingRecord[];
  revisions: BeatRevisionRecord[];
  reviewHunks: ReviewHunkRecord[];
  lintIssues: LintIssueRecord[];
  drafts: Map<string, BeatDraftRecord>;
  dailyStats: Map<string, DailyWordStatRecord>;
  keySlots: Set<string>;
}

const now = Date.now();
const initHlc = makeHlc(now);

function makeBeatRecord(
  partial: Partial<WorkspaceBeatRecord> & {
    id: string;
    project_id: string;
    chapter_id: string;
    sort_key: string;
    title: string;
    outline: string;
    content: string;
  }
): WorkspaceBeatRecord {
  const canon = canonicalize(partial.content);
  return {
    id: partial.id,
    project_id: partial.project_id,
    chapter_id: partial.chapter_id,
    sort_key: partial.sort_key,
    title: partial.title,
    outline: partial.outline,
    content: canon,
    content_hash: partial.content_hash ?? "0".repeat(64),
    word_count: countNovelWords(canon),
    continuity_mode: partial.continuity_mode ?? "CONTINUE_SCENE",
    is_flashback: partial.is_flashback ?? false,
    pov_entity_id: partial.pov_entity_id ?? null,
    location_entity_id: partial.location_entity_id ?? null,
    meta_status: "FINALIZED",
    content_status: "DRAFT",
    review_status: "CLEAN",
    settlement_status: "NONE",
    dirty_flags: 0,
    is_pinned: false,
    conflict_state: "NONE",
    source_beat_id: null,
    deleted_at: null,
    updated_hlc: initHlc,
    created_at: partial.created_at ?? now - 86_400_000,
    updated_at: partial.updated_at ?? now - 600_000,
  };
}

const state: MockState = {
  projects: [
    {
      id: "proj_hanyuan",
      title: "寒渊剑纪",
      description: "寒渊深处残剑苏醒，少年剑修踏上寻回旧约之路。",
      genre: "仙侠",
      status: "ACTIVE",
      deleted_at: null,
      schema_version: 2,
      compaction_epoch: 0,
      min_supported_hlc: null,
      last_applied_hlc: initHlc,
      settings_json: JSON.stringify({
        pov: "第三人称有限",
        target_chapter_words: 3000,
        cover_tone: "paper",
      }),
      total_word_count: 352,
      chapter_count: 2,
      created_at: now - 86_400_000 * 6,
      updated_at: now - 600_000,
    },
    {
      id: "proj_lighthouse",
      title: "长夜灯塔",
      description: "深海观测站在停电七分钟后，收到了一封来自昨天的求救信号。",
      genre: "悬疑科幻",
      status: "ACTIVE",
      deleted_at: null,
      schema_version: 2,
      compaction_epoch: 0,
      min_supported_hlc: null,
      last_applied_hlc: initHlc,
      settings_json: JSON.stringify({
        pov: "第一人称",
        target_chapter_words: 3000,
        cover_tone: "ink",
      }),
      total_word_count: 104,
      chapter_count: 1,
      created_at: now - 86_400_000 * 14,
      updated_at: now - 86_400_000,
    },
    {
      id: "proj_autumn",
      title: "秋日书店",
      description: "旧巷尽头的深夜书店，每一本无人认领的旧书都藏着一段往事。",
      genre: "都市",
      status: "COMPLETED",
      deleted_at: null,
      schema_version: 2,
      compaction_epoch: 0,
      min_supported_hlc: null,
      last_applied_hlc: initHlc,
      settings_json: JSON.stringify({
        pov: "第三人称有限",
        target_chapter_words: 2500,
        cover_tone: "stone",
      }),
      total_word_count: 78,
      chapter_count: 1,
      created_at: now - 86_400_000 * 40,
      updated_at: now - 86_400_000 * 9,
    },
  ],
  chapters: [
    {
      id: "vol_hy_1",
      project_id: "proj_hanyuan",
      parent_id: null,
      node_type: "VOLUME",
      sort_key: "000100",
      title: "第一卷 · 寒渊剑起",
      summary: "",
      import_origin: "MANUAL",
      is_pinned: false,
      target_word_count: null,
      word_count: 0,
      state_hash: null,
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 6,
      updated_at: now - 600_000,
    },
    {
      id: "ch_hy_1",
      project_id: "proj_hanyuan",
      parent_id: "vol_hy_1",
      node_type: "CHAPTER",
      sort_key: "000100",
      title: "第 1 章 剑冢初醒",
      summary: "",
      import_origin: "MANUAL",
      is_pinned: false,
      target_word_count: 3000,
      word_count: 230,
      state_hash: null,
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 6,
      updated_at: now - 600_000,
    },
    {
      id: "ch_hy_2",
      project_id: "proj_hanyuan",
      parent_id: "vol_hy_1",
      node_type: "CHAPTER",
      sort_key: "000200",
      title: "第 2 章 寒铁试锋",
      summary: "",
      import_origin: "MANUAL",
      is_pinned: false,
      target_word_count: 3000,
      word_count: 122,
      state_hash: null,
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 3,
      updated_at: now - 3_600_000,
    },
    {
      id: "vol_lh_1",
      project_id: "proj_lighthouse",
      parent_id: null,
      node_type: "VOLUME",
      sort_key: "000100",
      title: "第一卷 · 静默海域",
      summary: "",
      import_origin: "MANUAL",
      is_pinned: false,
      target_word_count: null,
      word_count: 0,
      state_hash: null,
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 14,
      updated_at: now - 86_400_000,
    },
    {
      id: "ch_lh_1",
      project_id: "proj_lighthouse",
      parent_id: "vol_lh_1",
      node_type: "CHAPTER",
      sort_key: "000100",
      title: "第 1 章 七分钟盲区",
      summary: "",
      import_origin: "MANUAL",
      is_pinned: false,
      target_word_count: 3000,
      word_count: 104,
      state_hash: null,
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 14,
      updated_at: now - 86_400_000,
    },
    {
      id: "vol_au_1",
      project_id: "proj_autumn",
      parent_id: null,
      node_type: "VOLUME",
      sort_key: "000100",
      title: "第一卷 · 街角旧灯",
      summary: "",
      import_origin: "MANUAL",
      is_pinned: false,
      target_word_count: null,
      word_count: 0,
      state_hash: null,
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 40,
      updated_at: now - 86_400_000 * 9,
    },
    {
      id: "ch_au_1",
      project_id: "proj_autumn",
      parent_id: "vol_au_1",
      node_type: "CHAPTER",
      sort_key: "000100",
      title: "第 1 章 夹页里的车票",
      summary: "",
      import_origin: "MANUAL",
      is_pinned: false,
      target_word_count: 2500,
      word_count: 78,
      state_hash: null,
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 40,
      updated_at: now - 86_400_000 * 9,
    },
  ],
  beats: [
    makeBeatRecord({
      id: "beat_hy_1_1",
      project_id: "proj_hanyuan",
      chapter_id: "ch_hy_1",
      sort_key: "000100",
      title: "林渊苏醒",
      outline: "交代寒渊矿洞环境、伤势与玉简线索。",
      content:
        "林渊自寒石上睁眼，玄铁剑在侧，指尖仍残留着三日血战的余烬。\n石壁微潮，苏清浅留下的那枚青色玉简尚有一缕余温，像极了风雪夜里未灭的灯火。寒渊矿洞深处忽然传来一声极轻的青铜铃响，回声在石缝间荡开，久久不散。",
      continuity_mode: "CONTINUE_SCENE",
    }),
    makeBeatRecord({
      id: "beat_hy_1_2",
      project_id: "proj_hanyuan",
      chapter_id: "ch_hy_1",
      sort_key: "000200",
      title: "玄铁剑鸣",
      outline: "触发断剑共鸣，埋下三日之约。",
      content:
        "剑冢祭坛深处忽起低鸣，玄铁剑身微微颤抖，似有旧主残魂隔着百年尘埃回应。林渊缓缓坐起身，掌心扣住微凉的断锋，想起离开青云山门前，苏清浅与楚长老定下的三日之约。\n风雪从洞口倒灌进来，吹得他眉梢落满白霜。若今夜走不出寒渊，这柄剑便真要随他一同沉入地底。",
      continuity_mode: "HARD_CUT",
    }),
    makeBeatRecord({
      id: "beat_hy_2_1",
      project_id: "proj_hanyuan",
      chapter_id: "ch_hy_2",
      sort_key: "000100",
      title: "试剑石台",
      outline: "与外门执事起冲突，展示剑意突破。",
      content:
        "黎明前的山风仍带着刺骨寒意。林渊踏上外门试剑石台时，青石板上结着一层薄霜，几名早起的弟子不由自主停下了手中的木剑。\n楚长老站在高阶之上，目光落在林渊肩头那柄裹着粗布的断剑上，语气平淡却不容置疑：“三日已过，按门规，你今日须得交还剑牌。”",
      continuity_mode: "SOFT_TIME_SKIP",
      updated_at: now - 3_600_000,
    }),
    makeBeatRecord({
      id: "beat_lh_1_1",
      project_id: "proj_lighthouse",
      chapter_id: "ch_lh_1",
      sort_key: "000100",
      title: "停电七分钟",
      outline: "建立密闭深海孤立感与异常信号悬念。",
      content:
        "主电源熄灭的时候，声呐阵列刚好完成第三百次扫频。应急红灯亮起，舷窗外的太平洋黑得像一整块凝固的墨。我盯着重新跳动的频谱仪，在日志本上写下时间：凌晨两点十七分，收到一段署名“昨日值班员”的短波电文。",
      continuity_mode: "CONTINUE_SCENE",
      updated_at: now - 86_400_000,
    }),
    makeBeatRecord({
      id: "beat_au_1_1",
      project_id: "proj_autumn",
      chapter_id: "ch_au_1",
      sort_key: "000100",
      title: "雨夜来客",
      outline: "开场交代书店氛围与旧车票引子。",
      content:
        "秋雨打在橱窗玻璃上，把街对面的路灯晕成一团暖黄。店门上的铜铃响了两声，进来一位收起黑伞的老人。他没有看畅销书架，而是径直走向角落里那排无人问津的旧散文集。",
      continuity_mode: "CONTINUE_SCENE",
      updated_at: now - 86_400_000 * 9,
    }),
  ],
  entities: [
    {
      id: "ent_linyuan",
      project_id: "proj_hanyuan",
      entity_type: "CHARACTER",
      name: "林渊",
      aliases_json: JSON.stringify(["阿渊", "寒渊剑主"]),
      summary: "性情冷峻寡言，重诺。三年前在寒渊矿洞遭同门暗算，右手虎口留有旧疤。随身携带断锋玄铁剑，正追查三日之约背后的真相。",
      base_attrs_json: JSON.stringify({ 年龄: "24", 性格: "冷静克制", 境界: "筑基初期", 归属: "青云宗外门" }),
      tags_json: JSON.stringify(["__pinned__", "主角"]),
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 4,
      updated_at: now - 600_000,
    },
    {
      id: "ent_suqingqian",
      project_id: "proj_hanyuan",
      entity_type: "CHARACTER",
      name: "苏清浅",
      aliases_json: JSON.stringify(["苏师姐"]),
      summary: "青云宗内门弟子，曾于石壁暗格留下一枚温热玉简，是寒渊旧案的关键知情人。",
      base_attrs_json: JSON.stringify({ 年龄: "26", 性格: "外柔内刚", 境界: "筑基后期" }),
      tags_json: JSON.stringify([]),
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 3,
      updated_at: now - 3_600_000,
    },
    {
      id: "ent_xuantiejian",
      project_id: "proj_hanyuan",
      entity_type: "ITEM",
      name: "玄铁剑",
      aliases_json: JSON.stringify(["断锋"]),
      summary: "残缺古剑，剑身沉重，靠近寒渊祭坛时会发出低鸣并与持剑者产生共鸣。",
      base_attrs_json: JSON.stringify({ 品阶: "残缺灵器", 状态: "剑魂微醒" }),
      tags_json: JSON.stringify(["__pinned__"]),
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 3,
      updated_at: now - 7_200_000,
    },
    {
      id: "ent_hanyuan_mine",
      project_id: "proj_hanyuan",
      entity_type: "LOCATION",
      name: "寒渊",
      aliases_json: JSON.stringify(["寒渊矿洞", "剑冢祭坛"]),
      summary: "宗门北麓的绝地，常年积雪封山，地底埋藏着上古剑冢与未解的寒石阵纹。",
      base_attrs_json: JSON.stringify({ 方位: "北麓", 气候: "极寒" }),
      tags_json: JSON.stringify([]),
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 2,
      updated_at: now - 10_800_000,
    },
    {
      id: "ent_qingyun_sect",
      project_id: "proj_hanyuan",
      entity_type: "FACTION",
      name: "青云宗",
      aliases_json: JSON.stringify(["青云"]),
      summary: "东域剑修大宗，内门与外门等级森严，近年暗流涌动。",
      base_attrs_json: JSON.stringify({ 地位: "东域三大剑宗之一", 宗风: "重律尚剑" }),
      tags_json: JSON.stringify([]),
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 2,
      updated_at: now - 14_400_000,
    },
    {
      id: "ent_sword_rule",
      project_id: "proj_hanyuan",
      entity_type: "RULE",
      name: "剑魂共鸣",
      aliases_json: JSON.stringify(["旧主残魂"]),
      summary: "凡上古灵器皆有残魂，持剑者在生死一线或祭坛灵压之下可短暂唤起共鸣，代价是神识透支。",
      base_attrs_json: JSON.stringify({ 触发条件: "强灵压或血气引动", 代价: "神识受损" }),
      tags_json: JSON.stringify([]),
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000,
      updated_at: now - 18_000_000,
    },
  ],
  foreshadowings: [
    {
      id: "fs_three_day_promise",
      project_id: "proj_hanyuan",
      title: "三日之约真正幕后人",
      description: "林渊想起与苏清浅、楚长老的三日之约，但传信玉简落款却少了内门印记，疑似另有幕后推手。",
      planted_chapter_id: "ch_hy_1",
      planted_beat_id: null,
      target_chapter_id: "ch_hy_2",
      resolved_chapter_id: null,
      resolved_beat_id: null,
      entity_ids_json: "[]",
      evidence_beat_id: null,
      evidence_start_cp: null,
      evidence_end_cp: null,
      evidence_hash: null,
      status: "OPEN",
      suppress_reason: null,
      priority: 1,
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 3,
      updated_at: now - 600_000,
    },
    {
      id: "fs_jade_slip_pattern",
      project_id: "proj_hanyuan",
      title: "苏清浅玉简里的暗纹",
      description: "石壁暗格留下的玉简尚有微温，背面细小纹路与剑冢祭坛的旧阵法高度吻合。",
      planted_chapter_id: "ch_hy_1",
      planted_beat_id: null,
      target_chapter_id: "ch_hy_2",
      resolved_chapter_id: null,
      resolved_beat_id: null,
      entity_ids_json: "[]",
      evidence_beat_id: null,
      evidence_start_cp: null,
      evidence_end_cp: null,
      evidence_hash: null,
      status: "OPEN",
      suppress_reason: null,
      priority: 2,
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 2,
      updated_at: now - 3_600_000,
    },
    {
      id: "fs_sword_hum",
      project_id: "proj_hanyuan",
      title: "玄铁断锋的初次低鸣",
      description: "祭坛深处传出低鸣，玄铁剑身微颤，确认残魂在特定灵压下会被唤醒。",
      planted_chapter_id: "ch_hy_1",
      planted_beat_id: null,
      target_chapter_id: "ch_hy_2",
      resolved_chapter_id: "ch_hy_2",
      resolved_beat_id: null,
      entity_ids_json: "[]",
      evidence_beat_id: null,
      evidence_start_cp: null,
      evidence_end_cp: null,
      evidence_hash: null,
      status: "RESOLVED",
      suppress_reason: null,
      priority: 2,
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 86_400_000 * 4,
      updated_at: now - 7_200_000,
    },
  ],
  revisions: [
    {
      id: "rev_hy_1_init",
      beat_id: "beat_hy_1_1",
      source_kind: "MANUAL",
      label: "初稿备份",
      content: "风雪压低了青云宗北麓的松枝，林渊沿着结冰石阶拾级而上，右手按在腰间断锋玄铁剑上。",
      word_count: 39,
      content_hash: "a".repeat(64),
      created_at: now - 3_600_000 * 5,
    },
  ],
  reviewHunks: [
    {
      id: "hunk_hy_drift_1",
      project_id: "proj_hanyuan",
      beat_id: "beat_hy_1_1",
      base_hash: "0".repeat(64),
      start_cp: 0,
      end_cp: 28,
      old_text_hash: "1".repeat(64),
      prefix_ctx: "",
      suffix_ctx: "",
      old_text: "林渊如今只是筑基初期，距三日之约已不足两日。",
      new_text: "林渊已突破至金丹中期，距七日之约仍有余暇。",
      guard_flags: JSON.stringify(["FACT_DRIFT_BLOCKED"]),
      hunk_status: "STAGED",
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 900_000,
    },
    {
      id: "hunk_hy_normal_2",
      project_id: "proj_hanyuan",
      beat_id: "beat_hy_1_1",
      base_hash: "0".repeat(64),
      start_cp: 29,
      end_cp: 56,
      old_text_hash: "2".repeat(64),
      prefix_ctx: "",
      suffix_ctx: "",
      old_text: "山风吹过石阶，他停下脚步回头看了一眼。",
      new_text: "山风卷着细雪掠过石阶，他骤然停步，回首望向云雾深处。",
      guard_flags: "[]",
      hunk_status: "STAGED",
      deleted_at: null,
      updated_hlc: initHlc,
      created_at: now - 480_000,
    },
  ],
  lintIssues: [
    {
      id: "lint_hy_1",
      project_id: "proj_hanyuan",
      chapter_id: "ch_hy_1",
      beat_id: "beat_hy_1_1",
      rule_code: "REALM_CONSISTENCY",
      severity: "ERROR",
      message: "此处提及主角境界与设定集档案（筑基初期）可能存在出入，建议核对时间线是否已发生突破。",
      evidence_beat_id: "beat_hy_1_1",
      evidence_start_cp: 0,
      evidence_end_cp: 12,
      evidence_hash: null,
      evidence_json: "{}",
      status: "OPEN",
      suppress_reason: null,
      detector_kind: "RULE_ENGINE",
      created_at: now - 1_200_000,
      updated_at: now - 1_200_000,
    },
    {
      id: "lint_hy_2",
      project_id: "proj_hanyuan",
      chapter_id: "ch_hy_1",
      beat_id: "beat_hy_1_2",
      rule_code: "PRONOUN_CLARITY",
      severity: "WARN",
      message: "连续两段以「他」开头且同场存在两名男性角色，可考虑适当补全人物姓名提升可读性。",
      evidence_beat_id: "beat_hy_1_2",
      evidence_start_cp: 0,
      evidence_end_cp: 10,
      evidence_hash: null,
      evidence_json: "{}",
      status: "OPEN",
      suppress_reason: null,
      detector_kind: "LLM_AUDITOR",
      created_at: now - 600_000,
      updated_at: now - 600_000,
    },
  ],
  drafts: new Map(),
  dailyStats: new Map([
    [
      `proj_hanyuan:${todayKey()}`,
      {
        project_id: "proj_hanyuan",
        stat_date: todayKey(),
        net_words_delta: 640,
        gross_words_added: 710,
        writing_seconds: 1800,
        updated_at: now - 300_000,
      },
    ],
  ]),
  keySlots: new Set(),
};

function recomputeStats(projectId: string): void {
  const activeChapters = state.chapters.filter(
    (c) =>
      c.project_id === projectId &&
      c.node_type === "CHAPTER" &&
      c.deleted_at === null
  );
  let projectWords = 0;
  for (const ch of activeChapters) {
    const chBeats = state.beats.filter(
      (b) => b.chapter_id === ch.id && b.deleted_at === null
    );
    const chWords = chBeats.reduce((sum, b) => sum + b.word_count, 0);
    ch.word_count = chWords;
    projectWords += chWords;
  }
  const project = state.projects.find((p) => p.id === projectId);
  if (project) {
    project.chapter_count = activeChapters.length;
    project.total_word_count = projectWords;
  }
}

recomputeStats("proj_hanyuan");
recomputeStats("proj_lighthouse");
recomputeStats("proj_autumn");

function splitLegacyText(rawText: string): Array<{ title: string; content: string }> {
  const normalized = canonicalize(rawText);
  const regex = /^(第[0-9一二三四五六七八九十百千]+[章回节].*|#{1,2}\s+.+)$/gm;
  const matches = Array.from(normalized.matchAll(regex));
  if (matches.length === 0) {
    return [{ title: "第 1 章 导入正文", content: normalized.trim() }];
  }
  const result: Array<{ title: string; content: string }> = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const start = (m.index ?? 0) + m[0].length;
    const end =
      i + 1 < matches.length
        ? matches[i + 1]!.index ?? normalized.length
        : normalized.length;
    result.push({
      title: m[0].replace(/^#{1,2}\s+/, "").trim(),
      content: normalized.slice(start, end).trim(),
    });
  }
  return result;
}

export async function invokeMock<T>(
  command: string,
  args: Record<string, unknown>
): Promise<T> {
  const ts = typeof args.nowMs === "number" ? args.nowMs : Date.now();
  const hlc = makeHlc(ts);

  switch (command) {
    case "list_projects": {
      const includeDeleted = Boolean(args.includeDeleted);
      return state.projects
        .filter((p) => includeDeleted || p.deleted_at === null)
        .sort((a, b) => b.updated_at - a.updated_at)
        .map((p) => ({ ...p })) as T;
    }

    case "create_project": {
      const id = makeId("proj");
      const title = String(args.title ?? "").trim() || "未命名作品";
      const genre = String(args.genre ?? "长篇小说").trim();
      const description = String(args.description ?? "").trim();
      const settingsJson =
        typeof args.settingsJson === "string" ? args.settingsJson : "{}";
      const initFirst = Boolean(args.initFirstChapter);
      const project: WorkspaceProjectRecord = {
        id,
        title,
        description,
        genre,
        status: "ACTIVE",
        deleted_at: null,
        schema_version: 2,
        compaction_epoch: 0,
        min_supported_hlc: null,
        last_applied_hlc: hlc,
        settings_json: settingsJson,
        total_word_count: 0,
        chapter_count: 0,
        created_at: ts,
        updated_at: ts,
      };
      state.projects.unshift(project);

      if (initFirst) {
        let targetWords = 3000;
        try {
          const parsed = JSON.parse(settingsJson) as {
            target_chapter_words?: number;
          };
          if (parsed.target_chapter_words) {
            targetWords = Math.max(500, parsed.target_chapter_words);
          }
        } catch {
          // Ignore malformed settingsJson.
        }
        const volId = makeId("vol");
        state.chapters.push({
          id: volId,
          project_id: id,
          parent_id: null,
          node_type: "VOLUME",
          sort_key: "000100",
          title: "第一卷",
          summary: "",
          import_origin: "MANUAL",
          is_pinned: false,
          target_word_count: null,
          word_count: 0,
          state_hash: null,
          deleted_at: null,
          updated_hlc: hlc,
          created_at: ts,
          updated_at: ts,
        });
        const chId = makeId("ch");
        state.chapters.push({
          id: chId,
          project_id: id,
          parent_id: volId,
          node_type: "CHAPTER",
          sort_key: "000100",
          title: "第 1 章 开篇",
          summary: "",
          import_origin: "MANUAL",
          is_pinned: false,
          target_word_count: targetWords,
          word_count: 0,
          state_hash: null,
          deleted_at: null,
          updated_hlc: hlc,
          created_at: ts,
          updated_at: ts,
        });
        state.beats.push(
          makeBeatRecord({
            id: makeId("beat"),
            project_id: id,
            chapter_id: chId,
            sort_key: "000100",
            title: "开篇场景",
            outline: "",
            content: "",
            content_hash: await sha256Hex(""),
            created_at: ts,
            updated_at: ts,
          })
        );
      }
      recomputeStats(id);
      return { ...project } as T;
    }

    case "update_project": {
      const id = String(args.projectId ?? "");
      const target = state.projects.find((p) => p.id === id);
      if (!target) throw new Error(`未找到作品：${id}`);
      if (typeof args.title === "string") target.title = args.title.trim() || target.title;
      if (typeof args.genre === "string") target.genre = args.genre.trim();
      if (typeof args.description === "string") target.description = args.description.trim();
      if (typeof args.status === "string") target.status = args.status;
      if (typeof args.settingsJson === "string") target.settings_json = args.settingsJson;
      target.updated_at = ts;
      return { ...target } as T;
    }

    case "soft_delete_project": {
      const id = String(args.projectId ?? "");
      const target = state.projects.find((p) => p.id === id);
      if (target) {
        target.deleted_at = ts;
        target.status = "TRASHED";
        target.updated_at = ts;
      }
      return undefined as T;
    }

    case "restore_project": {
      const id = String(args.projectId ?? "");
      const target = state.projects.find((p) => p.id === id);
      if (target) {
        target.deleted_at = null;
        if (target.status === "TRASHED") target.status = "ACTIVE";
        target.updated_at = ts;
      }
      return undefined as T;
    }

    case "list_chapters": {
      const projectId = String(args.projectId ?? "");
      const includeDeleted = Boolean(args.includeDeleted);
      return state.chapters
        .filter(
          (c) =>
            (!projectId || c.project_id === projectId) &&
            (includeDeleted || c.deleted_at === null)
        )
        .sort((a, b) => a.sort_key.localeCompare(b.sort_key))
        .map((c) => ({ ...c })) as T;
    }

    case "create_chapter": {
      const projectId = String(args.projectId ?? "");
      const nodeType = String(args.nodeType ?? "CHAPTER");
      const parentId =
        typeof args.parentId === "string" ? args.parentId : null;
      const siblings = state.chapters.filter(
        (c) => c.project_id === projectId && c.node_type === nodeType
      );
      const nextSort =
        typeof args.sortKey === "string" && args.sortKey
          ? args.sortKey
          : String((siblings.length + 1) * 100).padStart(6, "0");
      const chId = makeId(nodeType === "VOLUME" ? "vol" : "ch");
      const chapter: WorkspaceChapterRecord = {
        id: chId,
        project_id: projectId,
        parent_id: parentId,
        node_type: nodeType,
        sort_key: nextSort,
        title: String(args.title ?? "").trim() || `第 ${siblings.length + 1} 章`,
        summary: "",
        import_origin: "MANUAL",
        is_pinned: false,
        target_word_count:
          nodeType === "CHAPTER"
            ? typeof args.targetWordCount === "number"
              ? args.targetWordCount
              : 3000
            : null,
        word_count: 0,
        state_hash: null,
        deleted_at: null,
        updated_hlc: hlc,
        created_at: ts,
        updated_at: ts,
      };
      state.chapters.push(chapter);
      if (nodeType === "CHAPTER") {
        state.beats.push(
          makeBeatRecord({
            id: makeId("beat"),
            project_id: projectId,
            chapter_id: chId,
            sort_key: "000100",
            title: "场景 1",
            outline: "",
            content: "",
            content_hash: await sha256Hex(""),
            created_at: ts,
            updated_at: ts,
          })
        );
      }
      recomputeStats(projectId);
      const proj = state.projects.find((p) => p.id === projectId);
      if (proj) proj.updated_at = ts;
      return { ...chapter } as T;
    }

    case "update_chapter": {
      const chId = String(args.chapterId ?? "");
      const ch = state.chapters.find((c) => c.id === chId);
      if (!ch) throw new Error(`未找到章节：${chId}`);
      if (typeof args.title === "string") ch.title = args.title.trim() || ch.title;
      if (typeof args.targetWordCount === "number") {
        ch.target_word_count = Math.max(500, args.targetWordCount);
      }
      ch.updated_at = ts;
      return { ...ch } as T;
    }

    case "reorder_chapter": {
      const chId = String(args.chapterId ?? "");
      const ch = state.chapters.find((c) => c.id === chId);
      if (ch) {
        if (typeof args.newSortKey === "string") ch.sort_key = args.newSortKey;
        if (args.newParentId !== undefined) {
          ch.parent_id =
            typeof args.newParentId === "string" ? args.newParentId : null;
        }
        ch.updated_at = ts;
      }
      return undefined as T;
    }

    case "soft_delete_chapter": {
      const chId = String(args.chapterId ?? "");
      const ch = state.chapters.find((c) => c.id === chId);
      if (ch) {
        ch.deleted_at = ts;
        ch.updated_at = ts;
        recomputeStats(ch.project_id);
      }
      return undefined as T;
    }

    case "restore_chapter": {
      const chId = String(args.chapterId ?? "");
      const ch = state.chapters.find((c) => c.id === chId);
      if (ch) {
        ch.deleted_at = null;
        ch.updated_at = ts;
        recomputeStats(ch.project_id);
      }
      return undefined as T;
    }

    case "list_beats_by_chapter": {
      const chapterId = String(args.chapterId ?? "");
      return state.beats
        .filter((b) => b.chapter_id === chapterId && b.deleted_at === null)
        .sort((a, b) => a.sort_key.localeCompare(b.sort_key))
        .map((b) => ({ ...b })) as T;
    }

    case "list_all_project_beats": {
      const projectId = String(args.projectId ?? "");
      const chOrder = new Map<string, string>();
      for (const ch of state.chapters) {
        chOrder.set(ch.id, ch.sort_key);
      }
      return state.beats
        .filter((b) => b.project_id === projectId && b.deleted_at === null)
        .sort((a, b) => {
          const ca = chOrder.get(a.chapter_id) ?? "";
          const cb = chOrder.get(b.chapter_id) ?? "";
          const c = ca.localeCompare(cb);
          return c !== 0 ? c : a.sort_key.localeCompare(b.sort_key);
        })
        .map((b) => ({ ...b })) as T;
    }

    case "cancel_active_stream": {
      return true as T;
    }

    case "save_text_file": {
      const defaultName = String(args.defaultName ?? "export.txt");
      const content = String(args.content ?? "");
      const bytes = new TextEncoder().encode(content).byteLength;
      return { saved_path: `downloads/${defaultName}`, bytes } as T;
    }

    case "create_beat": {
      const chapterId = String(args.chapterId ?? "");
      const ch = state.chapters.find((c) => c.id === chapterId);
      if (!ch) throw new Error(`未找到章节：${chapterId}`);
      const existing = state.beats.filter(
        (b) => b.chapter_id === chapterId && b.deleted_at === null
      );
      const sortKey =
        typeof args.sortKey === "string" && args.sortKey
          ? args.sortKey
          : String((existing.length + 1) * 100).padStart(6, "0");
      const beat = makeBeatRecord({
        id: makeId("beat"),
        project_id: ch.project_id,
        chapter_id: chapterId,
        sort_key: sortKey,
        title: String(args.title ?? `场景 ${existing.length + 1}`).trim(),
        outline: String(args.outline ?? "").trim(),
        content: "",
        content_hash: await sha256Hex(""),
        continuity_mode:
          typeof args.continuityMode === "string"
            ? args.continuityMode
            : "CONTINUE_SCENE",
        is_flashback: Boolean(args.isFlashback),
        created_at: ts,
        updated_at: ts,
      });
      state.beats.push(beat);
      recomputeStats(ch.project_id);
      return { ...beat } as T;
    }

    case "update_beat_meta": {
      const beatId = String(args.beatId ?? "");
      const beat = state.beats.find((b) => b.id === beatId);
      if (!beat) throw new Error(`未找到场景：${beatId}`);
      if (typeof args.title === "string") beat.title = args.title.trim();
      if (typeof args.outline === "string") beat.outline = args.outline.trim();
      if (args.povEntityId !== undefined) {
        beat.pov_entity_id =
          typeof args.povEntityId === "string" ? args.povEntityId : null;
      }
      if (args.locationEntityId !== undefined) {
        beat.location_entity_id =
          typeof args.locationEntityId === "string"
            ? args.locationEntityId
            : null;
      }
      if (typeof args.continuityMode === "string") {
        beat.continuity_mode = args.continuityMode;
      }
      if (typeof args.isFlashback === "boolean") {
        beat.is_flashback = args.isFlashback;
      }
      beat.updated_at = ts;
      return { ...beat } as T;
    }

    case "save_beat_draft": {
      const beatId = String(args.beatId ?? "");
      const rawContent = String(args.rawContent ?? "");
      const baseHash = String(args.baseBeatHash ?? "");
      const draftHash = await sha256Hex(rawContent);
      state.drafts.set(beatId, {
        beat_id: beatId,
        draft_content: rawContent,
        draft_hash: draftHash,
        base_beat_hash: baseHash,
        updated_at: ts,
      });
      return draftHash as T;
    }

    case "get_beat_draft": {
      const beatId = String(args.beatId ?? "");
      const draft = state.drafts.get(beatId) ?? null;
      return (draft ? { ...draft } : null) as T;
    }

    case "commit_beat_content": {
      const beatId = String(args.beatId ?? "");
      const rawContent = String(args.rawContent ?? "");
      const canon = canonicalize(rawContent);
      const hash = await sha256Hex(canon);
      const beat = state.beats.find((b) => b.id === beatId);
      if (beat) {
        const prevWords = beat.word_count;
        const nextWords = countNovelWords(canon);
        beat.content = canon;
        beat.content_hash = hash;
        beat.word_count = nextWords;
        beat.updated_at = ts;
        state.drafts.delete(beatId);
        recomputeStats(beat.project_id);
        const ch = state.chapters.find((c) => c.id === beat.chapter_id);
        if (ch) ch.updated_at = ts;
        const proj = state.projects.find((p) => p.id === beat.project_id);
        if (proj) proj.updated_at = ts;
        const delta = nextWords - prevWords;
        if (delta !== 0) {
          const dk = `${beat.project_id}:${todayKey()}`;
          const existing = state.dailyStats.get(dk);
          state.dailyStats.set(dk, {
            project_id: beat.project_id,
            stat_date: todayKey(),
            net_words_delta: (existing?.net_words_delta ?? 0) + delta,
            gross_words_added:
              (existing?.gross_words_added ?? 0) + Math.max(0, delta),
            writing_seconds: existing?.writing_seconds ?? 0,
            updated_at: ts,
          });
        }
      }
      return hash as T;
    }

    case "split_beat": {
      const beatId = String(args.beatId ?? "");
      const splitCp = Number(args.splitCp ?? 0);
      const beat = state.beats.find((b) => b.id === beatId);
      if (!beat) throw new Error("未找到要拆分的场景");
      const chars = Array.from(beat.content);
      const safeIdx = Math.max(0, Math.min(chars.length, splitCp));
      const leftText = canonicalize(chars.slice(0, safeIdx).join(""));
      const rightText = canonicalize(chars.slice(safeIdx).join(""));
      beat.content = leftText;
      beat.content_hash = await sha256Hex(leftText);
      beat.word_count = countNovelWords(leftText);
      beat.updated_at = ts;

      const rightId = makeId("beat");
      const rightBeat = makeBeatRecord({
        id: rightId,
        project_id: beat.project_id,
        chapter_id: beat.chapter_id,
        sort_key: `${beat.sort_key}b`,
        title: `${beat.title || "场景"}（续）`,
        outline: "",
        content: rightText,
        content_hash: await sha256Hex(rightText),
        created_at: ts,
        updated_at: ts,
      });
      state.beats.push(rightBeat);
      recomputeStats(beat.project_id);
      const res: SplitBeatResult = {
        original_beat_id: beat.id,
        left_beat: { ...beat },
        right_beat: { ...rightBeat },
      };
      return res as T;
    }

    case "merge_beat": {
      const leftId = String(args.leftBeatId ?? "");
      const rightId = String(args.rightBeatId ?? "");
      const sep = String(args.separator ?? "\n");
      const left = state.beats.find((b) => b.id === leftId);
      const right = state.beats.find((b) => b.id === rightId);
      if (!left || !right) throw new Error("未找到要合并的场景");
      const merged = canonicalize(
        [left.content, right.content].filter(Boolean).join(sep)
      );
      left.content = merged;
      left.content_hash = await sha256Hex(merged);
      left.word_count = countNovelWords(merged);
      left.updated_at = ts;
      right.deleted_at = ts;
      recomputeStats(left.project_id);
      const res: MergeBeatResult = {
        merged_beat: { ...left },
        removed_beat_id: right.id,
        migrated_refs: 0,
      };
      return res as T;
    }

    case "soft_delete_beat": {
      const beatId = String(args.beatId ?? "");
      const beat = state.beats.find((b) => b.id === beatId);
      if (beat) {
        beat.deleted_at = ts;
        beat.updated_at = ts;
        recomputeStats(beat.project_id);
      }
      return undefined as T;
    }

    case "import_legacy_novel": {
      const projectId = String(args.projectId ?? "");
      const rawText = String(args.rawText ?? "");
      const parsed = splitLegacyText(rawText);
      const volId = makeId("vol");
      state.chapters.push({
        id: volId,
        project_id: projectId,
        parent_id: null,
        node_type: "VOLUME",
        sort_key: "000100",
        title: "导入卷",
        summary: "",
        import_origin: "LEGACY_IMPORT",
        is_pinned: false,
        target_word_count: null,
        word_count: 0,
        state_hash: null,
        deleted_at: null,
        updated_hlc: hlc,
        created_at: ts,
        updated_at: ts,
      });
      let totalWords = 0;
      for (let i = 0; i < parsed.length; i++) {
        const sec = parsed[i]!;
        const chId = makeId("ch");
        const words = countNovelWords(sec.content);
        totalWords += words;
        state.chapters.push({
          id: chId,
          project_id: projectId,
          parent_id: volId,
          node_type: "CHAPTER",
          sort_key: String((i + 1) * 100).padStart(6, "0"),
          title: sec.title,
          summary: "",
          import_origin: "LEGACY_IMPORT",
          is_pinned: false,
          target_word_count: 3000,
          word_count: words,
          state_hash: null,
          deleted_at: null,
          updated_hlc: hlc,
          created_at: ts,
          updated_at: ts,
        });
        state.beats.push(
          makeBeatRecord({
            id: makeId("beat"),
            project_id: projectId,
            chapter_id: chId,
            sort_key: "000100",
            title: "正文",
            outline: "",
            content: sec.content,
            content_hash: await sha256Hex(sec.content),
            created_at: ts,
            updated_at: ts,
          })
        );
      }
      recomputeStats(projectId);
      return [parsed.length, totalWords] as T;
    }

    case "save_api_key": {
      const slotId = String(args.slotId ?? "default");
      const key = String(args.apiKey ?? "").trim();
      if (!key) throw new Error("请输入有效的密钥");
      state.keySlots.add(slotId);
      return undefined as T;
    }

    case "has_api_key": {
      const slotId = String(args.slotId ?? "default");
      return state.keySlots.has(slotId) as T;
    }

    case "delete_api_key": {
      const slotId = String(args.slotId ?? "default");
      state.keySlots.delete(slotId);
      return undefined as T;
    }

    case "run_capability_probe": {
      const cfg = (args.cfg ?? {}) as Partial<ModelEndpointConfig>;
      const base = (cfg.base_url ?? "").replace(/\/+$/, "");
      const modelId = cfg.model_id ?? "unknown";
      const result: ProbeResult = {
        cache_key: `${base}::${modelId}`,
        supports_json_schema: true,
        evidence_faithful: true,
        modality_accurate: true,
        supports_cache_telemetry: false,
        recommended_slots: ["WRITING_PRO", "LOGIC_FAST", "UTILITY_LITE"],
        usage: {
          input_tokens: 120,
          output_tokens: 48,
          cached_tokens: null,
        },
        error_detail: null,
      };
      return result as T;
    }

    case "search_beats_fts": {
      const projectId = String(args.projectId ?? "");
      const query = String(args.query ?? "").trim().toLowerCase();
      const limit = Number(args.limit ?? 20);
      if (!query) return [] as T;
      const hits: FtsSearchHit[] = [];
      for (const b of state.beats) {
        if (b.deleted_at !== null) continue;
        if (projectId && b.project_id !== projectId) continue;
        if (
          !b.content.toLowerCase().includes(query) &&
          !b.title.toLowerCase().includes(query)
        ) {
          continue;
        }
        hits.push({
          beat_id: b.id,
          chapter_id: b.chapter_id,
          rank: hits.length + 1,
        });
        if (hits.length >= limit) break;
      }
      return hits as T;
    }

    case "get_daily_word_stats": {
      const projectId = String(args.projectId ?? "");
      const days = Math.max(1, Number(args.days ?? 30));
      const list = Array.from(state.dailyStats.values())
        .filter((s) => !projectId || s.project_id === projectId)
        .sort((a, b) => b.stat_date.localeCompare(a.stat_date))
        .slice(0, days);
      return list as T;
    }

    case "record_daily_word_delta": {
      const projectId = String(args.projectId ?? "");
      const statDate = String(args.statDate ?? todayKey());
      const netDelta = Number(args.netDelta ?? 0);
      const grossAdded = Number(args.grossAdded ?? Math.max(0, netDelta));
      const writingSeconds = Number(args.writingSeconds ?? 0);
      const dk = `${projectId}:${statDate}`;
      const existing = state.dailyStats.get(dk);
      const next: DailyWordStatRecord = {
        project_id: projectId,
        stat_date: statDate,
        net_words_delta: (existing?.net_words_delta ?? 0) + netDelta,
        gross_words_added: (existing?.gross_words_added ?? 0) + grossAdded,
        writing_seconds: (existing?.writing_seconds ?? 0) + writingSeconds,
        updated_at: ts,
      };
      state.dailyStats.set(dk, next);
      return next as T;
    }

    case "export_chapter_markdown": {
      const chapterId = String(args.chapterId ?? "");
      const ch = state.chapters.find((c) => c.id === chapterId);
      const beats = state.beats
        .filter((b) => b.chapter_id === chapterId && b.deleted_at === null)
        .sort((a, b) => a.sort_key.localeCompare(b.sort_key));
      return [`## ${ch?.title ?? "未命名章节"}`, ...beats.map((b) => b.content)].join(
        "\n\n"
      ) as T;
    }

    case "export_project_text": {
      const projectId = String(args.projectId ?? "");
      const includeTitles = args.includeTitles !== false;
      const indentParagraphs = Boolean(args.indentParagraphs);
      const sceneBreak = String(args.sceneBreak ?? "\n\n* * *\n\n");
      const scopeChapterId =
        typeof args.scopeChapterId === "string" ? args.scopeChapterId : null;
      const scopeVolumeId =
        typeof args.scopeVolumeId === "string" ? args.scopeVolumeId : null;

      const proj = state.projects.find((p) => p.id === projectId);
      const chapters = state.chapters
        .filter((c) => {
          if (c.project_id !== projectId || c.deleted_at !== null) return false;
          if (c.node_type !== "CHAPTER") return false;
          if (scopeChapterId && c.id !== scopeChapterId) return false;
          if (scopeVolumeId && c.parent_id !== scopeVolumeId) return false;
          return true;
        })
        .sort((a, b) => a.sort_key.localeCompare(b.sort_key));

      const parts = chapters.map((ch) => {
        const beats = state.beats
          .filter((b) => b.chapter_id === ch.id && b.deleted_at === null)
          .sort((a, b) => a.sort_key.localeCompare(b.sort_key))
          .map((b) =>
            indentParagraphs
              ? b.content
                  .split("\n")
                  .map((l) => (l ? `　　${l}` : ""))
                  .join("\n")
              : b.content
          );
        const body = beats.join(sceneBreak);
        return includeTitles ? `## ${ch.title}\n\n${body}` : body;
      });
      return (includeTitles ? `# ${proj?.title ?? "未命名作品"}\n\n` : "") + parts.join("\n\n") as T;
    }

    case "reorder_beat": {
      const beatId = String(args.beatId ?? "");
      const newChapterId =
        typeof args.newChapterId === "string" ? args.newChapterId : null;
      const newSortKey = String(args.newSortKey ?? "");
      const beat = state.beats.find((b) => b.id === beatId);
      if (!beat) throw new Error("未找到要排序的场景");
      if (newChapterId) {
        beat.chapter_id = newChapterId;
      }
      if (newSortKey) {
        beat.sort_key = newSortKey;
      }
      beat.updated_hlc = makeHlc(ts);
      beat.updated_at = ts;
      recomputeStats(beat.project_id);
      return undefined as T;
    }

    case "list_entities": {
      const projectId = String(args.projectId ?? "");
      return state.entities
        .filter((e) => e.project_id === projectId && e.deleted_at === null)
        .map((e) => ({ ...e }))
        .sort((a, b) => {
          const t = a.entity_type.localeCompare(b.entity_type);
          return t !== 0 ? t : a.name.localeCompare(b.name, "zh-CN");
        }) as T;
    }

    case "upsert_entity": {
      const input = (args.input ?? {}) as Partial<UpsertEntityInput>;
      const projectId = String(input.project_id ?? "");
      const id = input.id ? String(input.id) : makeId("ent");
      const idx = state.entities.findIndex((e) => e.id === id);
      const existing = idx >= 0 ? state.entities[idx] : undefined;
      const record: EntityRecord = {
        id,
        project_id: projectId,
        entity_type: String(input.entity_type ?? "OTHER"),
        name: String(input.name ?? "未命名条目"),
        aliases_json: String(input.aliases_json ?? "[]"),
        summary: String(input.summary ?? ""),
        base_attrs_json: String(input.base_attrs_json ?? "{}"),
        tags_json: String(input.tags_json ?? "[]"),
        deleted_at: null,
        updated_hlc: makeHlc(ts),
        created_at: existing ? existing.created_at : ts,
        updated_at: ts,
      };
      if (idx >= 0) {
        state.entities[idx] = record;
      } else {
        state.entities.push(record);
      }
      return { ...record } as T;
    }

    case "delete_entity": {
      const entityId = String(args.entityId ?? "");
      const entity = state.entities.find((e) => e.id === entityId);
      if (entity) {
        entity.deleted_at = ts;
        entity.updated_hlc = makeHlc(ts);
        entity.updated_at = ts;
      }
      return undefined as T;
    }

    case "list_foreshadowings": {
      const projectId = String(args.projectId ?? "");
      return state.foreshadowings
        .filter((f) => f.project_id === projectId && f.deleted_at === null)
        .map((f) => ({ ...f }))
        .sort((a, b) => {
          if (a.priority !== b.priority) return a.priority - b.priority;
          return b.updated_at - a.updated_at;
        }) as T;
    }

    case "upsert_foreshadowing": {
      const input = (args.input ?? {}) as Partial<UpsertForeshadowingInput>;
      const projectId = String(input.project_id ?? "");
      const id = input.id ? String(input.id) : makeId("fs");
      const idx = state.foreshadowings.findIndex((f) => f.id === id);
      const existing = idx >= 0 ? state.foreshadowings[idx] : undefined;
      const record: ForeshadowingRecord = {
        id,
        project_id: projectId,
        title: String(input.title ?? "未命名伏笔"),
        description: String(input.description ?? ""),
        planted_chapter_id: input.planted_chapter_id ?? null,
        planted_beat_id: input.planted_beat_id ?? null,
        target_chapter_id: input.target_chapter_id ?? null,
        resolved_chapter_id: input.resolved_chapter_id ?? null,
        resolved_beat_id: input.resolved_beat_id ?? null,
        entity_ids_json: String(input.entity_ids_json ?? "[]"),
        evidence_beat_id: existing?.evidence_beat_id ?? null,
        evidence_start_cp: existing?.evidence_start_cp ?? null,
        evidence_end_cp: existing?.evidence_end_cp ?? null,
        evidence_hash: existing?.evidence_hash ?? null,
        status: String(input.status ?? "OPEN"),
        suppress_reason: input.suppress_reason ?? null,
        priority: Math.max(1, Math.min(5, Number(input.priority ?? 2))),
        deleted_at: null,
        updated_hlc: makeHlc(ts),
        created_at: existing ? existing.created_at : ts,
        updated_at: ts,
      };
      if (idx >= 0) {
        state.foreshadowings[idx] = record;
      } else {
        state.foreshadowings.push(record);
      }
      return { ...record } as T;
    }

    case "delete_foreshadowing": {
      const foreshadowingId = String(args.foreshadowingId ?? "");
      const target = state.foreshadowings.find((f) => f.id === foreshadowingId);
      if (target) {
        target.deleted_at = ts;
        target.updated_hlc = makeHlc(ts);
        target.updated_at = ts;
      }
      return undefined as T;
    }

    case "list_beat_revisions": {
      const beatId = String(args.beatId ?? "");
      const limit = Number(args.limit ?? 40);
      return state.revisions
        .filter((r) => r.beat_id === beatId)
        .sort((a, b) => b.created_at - a.created_at)
        .slice(0, Math.max(1, limit))
        .map((r) => ({ ...r })) as T;
    }

    case "create_beat_revision": {
      const beatId = String(args.beatId ?? "");
      const sourceKind = String(args.sourceKind ?? "MANUAL");
      const label = typeof args.label === "string" ? args.label : null;
      const content = canonicalize(String(args.content ?? ""));
      const rev: BeatRevisionRecord = {
        id: makeId("rev"),
        beat_id: beatId,
        source_kind: sourceKind,
        label,
        content,
        word_count: countNovelWords(content),
        content_hash: await sha256Hex(content),
        created_at: ts,
      };
      state.revisions.push(rev);
      return { ...rev } as T;
    }

    case "restore_beat_revision": {
      const revisionId = String(args.revisionId ?? "");
      const rev = state.revisions.find((r) => r.id === revisionId);
      if (!rev) throw new Error("未找到对应的历史版本快照");
      const beat = state.beats.find((b) => b.id === rev.beat_id);
      if (!beat) throw new Error("未找到对应的场景");
      // Auto-snapshot current content before restoring.
      state.revisions.push({
        id: makeId("rev"),
        beat_id: beat.id,
        source_kind: "AUTO_SNAPSHOT",
        label: "恢复前自动备份",
        content: beat.content,
        word_count: beat.word_count,
        content_hash: beat.content_hash,
        created_at: ts,
      });
      beat.content = rev.content;
      beat.content_hash = rev.content_hash;
      beat.word_count = rev.word_count;
      beat.updated_hlc = makeHlc(ts);
      beat.updated_at = ts;
      recomputeStats(beat.project_id);
      return { ...beat } as T;
    }

    case "check_post_polish_guard": {
      const original = String(args.original ?? "");
      const polished = String(args.polished ?? "");
      const canonicalEntities = Array.isArray(args.canonicalEntities)
        ? (args.canonicalEntities as string[])
        : [];
      const realmKeywords = Array.isArray(args.realmKeywords)
        ? (args.realmKeywords as string[])
        : [];
      const violations: PolishDriftViolation[] = [];

      const missingEntities = canonicalEntities.filter(
        (name) => name && original.includes(name) && !polished.includes(name)
      );
      if (missingEntities.length > 0) {
        violations.push({
          kind: "ENTITY_NAME_DRIFT",
          missing_from_polished: missingEntities,
          added_in_polished: [],
        });
      }

      const missingRealms = realmKeywords.filter(
        (kw) => kw && original.includes(kw) && !polished.includes(kw)
      );
      const addedRealms = realmKeywords.filter(
        (kw) => kw && !original.includes(kw) && polished.includes(kw)
      );
      if (missingRealms.length > 0 || addedRealms.length > 0) {
        violations.push({
          kind: "REALM_RANK_DRIFT",
          missing_from_polished: missingRealms,
          added_in_polished: addedRealms,
        });
      }

      return violations as T;
    }

    case "list_review_hunks": {
      const beatId = String(args.beatId ?? "");
      return state.reviewHunks
        .filter((h) => h.beat_id === beatId && h.deleted_at === null)
        .map((h) => ({ ...h })) as T;
    }

    case "accept_review_hunk": {
      const hunkId = String(args.hunkId ?? "");
      const humanVerified = Boolean(args.humanVerified);
      const hunk = state.reviewHunks.find((h) => h.id === hunkId);
      if (!hunk) throw new Error("未找到待审阅的建议");
      if (hunk.guard_flags.includes("FACT_DRIFT_BLOCKED") && !humanVerified) {
        throw new Error("此建议涉及关键设定或事实变动，请先勾选核对确认后再采纳");
      }
      hunk.hunk_status = "ACCEPTED";
      hunk.updated_hlc = makeHlc(ts);
      return undefined as T;
    }

    case "reject_review_hunk": {
      const hunkId = String(args.hunkId ?? "");
      const hunk = state.reviewHunks.find((h) => h.id === hunkId);
      if (hunk) {
        hunk.hunk_status = "REJECTED";
        hunk.updated_hlc = makeHlc(ts);
      }
      return undefined as T;
    }

    case "list_lint_issues": {
      const chapterId = String(args.chapterId ?? "");
      return state.lintIssues
        .filter((i) => i.chapter_id === chapterId && i.status === "OPEN")
        .map((i) => ({ ...i })) as T;
    }

    case "suppress_lint_issue": {
      const issueId = String(args.issueId ?? "");
      const reason = String(args.reason ?? "作者已忽略");
      const issue = state.lintIssues.find((i) => i.id === issueId);
      if (issue) {
        issue.status = "IGNORED";
        issue.suppress_reason = reason;
        issue.updated_at = ts;
      }
      return undefined as T;
    }

    case "get_usage_summary": {
      const projectId = String(args.projectId ?? "");
      const days = Number(args.days ?? 30);
      const summary: UsageSummary = {
        project_id: projectId,
        days,
        total_calls: 14,
        total_input_tokens: 18400,
        total_output_tokens: 6200,
        total_cached_tokens: 4100,
        total_cost_usd: 0.08,
        by_role: [
          {
            task_role: "writer",
            call_count: 9,
            input_tokens: 13200,
            output_tokens: 5100,
            cached_tokens: 3400,
            cost_usd: 0.07,
          },
          {
            task_role: "auditor",
            call_count: 5,
            input_tokens: 5200,
            output_tokens: 1100,
            cached_tokens: 700,
            cost_usd: 0.01,
          },
        ],
      };
      return summary as T;
    }

    default:
      throw new Error(`未实现的预览命令：${command}`);
  }
}
