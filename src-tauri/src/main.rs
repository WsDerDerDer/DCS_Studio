#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod keychain;

use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use keychain::{delete_api_key as exec_delete_api_key, LocalIsolatedSecretStore, SecretStore};
use novel_agent::assembler::BeatAssemblyInput;
use novel_agent::guards::{
    check_post_polish_guard as run_post_polish_guard,
    estimate_worst_case_cost_usd,
    PolishDriftViolation,
};
use novel_agent::linter_b::{
    run_layer_b_linter as exec_layer_b_linter,
    run_readonly_researcher as exec_readonly_researcher,
    ChapterEvidenceInput, ContinuityReport, ResearchAnswer,
};
use novel_agent::orchestrator::{AgentOrchestrator, BeatWriteOutcome};
use novel_agent::probe::{run_capability_probe as exec_capability_probe, ProbeResult};
use novel_agent::providers::UsageTelemetry;
use novel_agent::researcher::{
    fetch_webpage_extract as exec_fetch_webpage_extract,
    organize_research_with_ai as exec_organize_research_with_ai,
    search_public_reference as exec_search_public_reference,
    FetchedWebpage, OrganizeResearchInput, OrganizedResearchDraft, PublicReferenceItem,
};
use novel_agent::roles::ModelEndpointConfig;
use novel_core::cold_start::import_legacy_manuscript_stage1;
use novel_core::compiler::{CompiledStateEvent, StateChangePatch};
use novel_core::crud::{EntityRecord, ForeshadowingRecord, MergeBeatResult, SplitBeatResult};
use novel_core::research_crud::{
    self, LinkResearchNoteInput, LinkedResearchNoteRecord, ResearchLinkDetailRecord,
    ResearchLinkRecord, ResearchNoteRecord, ResearchSearchHit, UpsertResearchNoteInput,
};
use novel_core::workspace_crud::{
    self, BeatDraftRecord, BeatRevisionRecord, DailyWordStatRecord, LintIssueRecord,
    ReviewHunkRecord, UpsertEntityInput, UpsertForeshadowingInput, UsageSummary,
    WorkspaceBeatRecord, WorkspaceChapterRecord, WorkspaceProjectRecord,
};
use novel_core::dag::{
    propagate_dirty_cascade as exec_propagate_dirty_cascade,
    resolve_pin_conflict as exec_resolve_pin_conflict,
    CascadeReport, PinConflictDecision,
};
use novel_core::db::{ChapterSummary, NovelDb};
use novel_core::fts::{
    rebuild_beat_fts as exec_rebuild_beat_fts,
    search_beats_fts as exec_search_beats_fts,
    FtsSearchHit,
};
use novel_core::linter::{
    run_layer_a_lint,
    suppress_lint_issue as exec_suppress_lint_issue,
    LintRunReport,
};
use novel_core::markdown::{
    export_chapter_markdown as exec_export_chapter_markdown,
    plan_chapter_markdown_import as exec_plan_chapter_markdown_import,
    MarkdownImportPlan,
};
use novel_core::scanner::{EntityScanner, ScanResult, ScannerEntityInput};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{Manager, State};
use tokio::sync::mpsc;

/// Default coalescing window (ms) for streaming batches pushed over Tauri Channel.
/// Keeps IPC churn low (40~60ms target window) while maintaining smooth Shadow Buffer rendering.
const STREAM_BATCH_WINDOW_MS: u64 = 50;

#[derive(Debug, Clone, Serialize)]
pub struct StreamBatch {
    pub seq: u64,
    pub text: String,
    pub is_final: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SavedFileResult {
    pub saved_path: String,
    pub bytes: usize,
}

pub struct AppState {
    pub db: Mutex<NovelDb>,
    pub orchestrator: Arc<AgentOrchestrator>,
    pub secret_store: Arc<dyn SecretStore>,
    pub active_stream_cancel: Mutex<Option<tokio::sync::watch::Sender<bool>>>,
    pub research_cancel_flag: Arc<AtomicBool>,
}

fn is_loopback_base_url(base_url: &str) -> bool {
    let trimmed = base_url.trim().to_ascii_lowercase();
    for prefix in ["http://localhost", "http://127.0.0.1", "http://[::1]"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            if rest.is_empty() || rest.starts_with(':') || rest.starts_with('/') {
                return true;
            }
        }
    }
    false
}

fn resolve_api_key_for_endpoint(
    store: &Arc<dyn SecretStore>,
    slot_id: &str,
    base_url: &str,
) -> Result<String, String> {
    if let Some(key) = store.get_secret(slot_id).map_err(|e| e.to_string())? {
        return Ok(key);
    }
    if is_loopback_base_url(base_url) {
        return Ok("ollama".to_string());
    }
    Err(format!("missing api key for slot '{slot_id}'"))
}

fn sanitize_filename(raw: &str) -> String {
    // Strip any directory components to prevent path traversal (`..`, `/`, `\`).
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(raw)
        .replace("..", "_");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "export.txt".to_string()
    } else {
        trimmed.to_string()
    }
}

fn unique_file_path(dir: &std::path::Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let path = std::path::Path::new(filename);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("export");
    let ext = path.extension().and_then(|s| s.to_str());
    for idx in 1..10_000 {
        let next_name = match ext {
            Some(e) if !e.is_empty() => format!("{stem} ({idx}).{e}"),
            _ => format!("{stem} ({idx})"),
        };
        let next_path = dir.join(next_name);
        if !next_path.exists() {
            return next_path;
        }
    }
    dir.join(format!("{stem}-copy.txt"))
}

#[tauri::command]
fn cancel_active_stream(state: State<'_, AppState>) -> Result<bool, String> {
    let mut guard = state.active_stream_cancel.lock().map_err(|e| e.to_string())?;
    if let Some(tx) = guard.take() {
        let _ = tx.send(true);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
fn save_text_file(
    app: tauri::AppHandle,
    default_name: String,
    content: String,
) -> Result<SavedFileResult, String> {
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().document_dir())
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| format!("resolve target directory failed: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("create target directory failed: {e}"))?;
    let safe_name = sanitize_filename(&default_name);
    let target_path = unique_file_path(&dir, &safe_name);
    let bytes = content.len();
    std::fs::write(&target_path, content.as_bytes())
        .map_err(|e| format!("write file failed: {e}"))?;
    Ok(SavedFileResult {
        saved_path: target_path.to_string_lossy().to_string(),
        bytes,
    })
}

#[tauri::command]
fn save_api_key(
    state: State<'_, AppState>,
    slot_id: String,
    api_key: String,
) -> Result<(), String> {
    state
        .secret_store
        .set_secret(&slot_id, &api_key)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn has_api_key(state: State<'_, AppState>, slot_id: String) -> Result<bool, String> {
    // Strictly returns bool only — plaintext API keys never leave Rust.
    state
        .secret_store
        .has_secret(&slot_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_beat_draft(
    state: State<'_, AppState>,
    beat_id: String,
    raw_content: String,
    base_beat_hash: String,
    now_ms: i64,
) -> Result<String, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.save_beat_draft(&beat_id, &raw_content, &base_beat_hash, now_ms)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn commit_beat_content(
    state: State<'_, AppState>,
    beat_id: String,
    raw_content: String,
    expected_base_hash: Option<String>,
    hlc_ts: String,
    now_ms: i64,
) -> Result<String, String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    db.commit_beat_content(
        &beat_id,
        &raw_content,
        expected_base_hash.as_deref(),
        &hlc_ts,
        now_ms,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn soft_delete_beat(
    state: State<'_, AppState>,
    beat_id: String,
    hlc_ts: String,
    now_ms: i64,
) -> Result<(), String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    db.soft_delete_beat(&beat_id, &hlc_ts, now_ms)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn apply_compiled_state_events(
    state: State<'_, AppState>,
    beat_id: String,
    tx_id: String,
    events: Vec<CompiledStateEvent>,
    hlc_ts: String,
    now_ms: i64,
) -> Result<usize, String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    db.apply_compiled_state_events(&beat_id, &tx_id, &events, &hlc_ts, now_ms)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn materialize_chapter_prefix_state(
    state: State<'_, AppState>,
    project_id: String,
    chapter_id: String,
    target_beat_sort_key: String,
    base_state: BTreeMap<String, BTreeMap<String, serde_json::Value>>,
) -> Result<BTreeMap<String, BTreeMap<String, serde_json::Value>>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.materialize_chapter_prefix_state(&project_id, &chapter_id, &target_beat_sort_key, base_state)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn check_post_polish_guard(
    original: String,
    polished: String,
    canonical_entities: Vec<String>,
    realm_keywords: Vec<String>,
) -> Vec<PolishDriftViolation> {
    run_post_polish_guard(&original, &polished, &canonical_entities, &realm_keywords)
}

#[tauri::command]
fn estimate_worst_case_cost(
    cfg: ModelEndpointConfig,
    est_input_tokens: u64,
    include_one_retry: bool,
) -> f64 {
    estimate_worst_case_cost_usd(&cfg, est_input_tokens, include_one_retry)
}

#[tauri::command]
async fn run_beat_writer_with_async_hook(
    state: State<'_, AppState>,
    writer_cfg: ModelEndpointConfig,
    writer_slot_id: String,
    utility_cfg: ModelEndpointConfig,
    utility_slot_id: String,
    input: BeatAssemblyInput,
    on_chunk: Channel<StreamBatch>,
) -> Result<BeatWriteOutcome, String> {
    let writer_key =
        resolve_api_key_for_endpoint(&state.secret_store, &writer_slot_id, &writer_cfg.base_url)?;
    let utility_key =
        resolve_api_key_for_endpoint(&state.secret_store, &utility_slot_id, &utility_cfg.base_url)?;
    let orchestrator = Arc::clone(&state.orchestrator);

    // Register a new cancellation signal, aborting any previous active stream.
    let (cancel_tx, mut cancel_rx) = tokio::sync::watch::channel(false);
    {
        let mut guard = state.active_stream_cancel.lock().map_err(|e| e.to_string())?;
        if let Some(prev_tx) = guard.replace(cancel_tx) {
            let _ = prev_tx.send(true);
        }
    }

    let (chunk_tx, mut chunk_rx) = mpsc::channel::<String>(256);

    // 50ms coalescing forwarder task pushing StreamBatch payloads to frontend Shadow Buffer.
    let forwarder = tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_millis(STREAM_BATCH_WINDOW_MS));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut buf = String::new();
        let mut seq: u64 = 0;

        loop {
            tokio::select! {
                maybe_delta = chunk_rx.recv() => {
                    match maybe_delta {
                        Some(delta) => {
                            buf.push_str(&delta);
                        }
                        None => {
                            let remaining = std::mem::take(&mut buf);
                            let _ = on_chunk.send(StreamBatch {
                                seq,
                                text: remaining,
                                is_final: true,
                            });
                            break;
                        }
                    }
                }
                _ = ticker.tick() => {
                    if !buf.is_empty() {
                        let text = std::mem::take(&mut buf);
                        let _ = on_chunk.send(StreamBatch {
                            seq,
                            text,
                            is_final: false,
                        });
                        seq += 1;
                    }
                }
            }
        }
    });

    let outcome = tokio::select! {
        res = orchestrator.run_beat_writer_with_async_hook(
            &writer_cfg,
            &writer_key,
            &utility_cfg,
            &utility_key,
            &input,
            chunk_tx,
        ) => res.map_err(|e| e.to_string()),
        _ = async {
            while !*cancel_rx.borrow_and_update() {
                if cancel_rx.changed().await.is_err() {
                    break;
                }
            }
        } => Err("stream cancelled by user".to_string()),
    };

    if let Ok(mut guard) = state.active_stream_cancel.lock() {
        *guard = None;
    }

    let _ = forwarder.await;
    outcome
}

#[tauri::command]
async fn extract_state_patch(
    state: State<'_, AppState>,
    logic_cfg: ModelEndpointConfig,
    logic_slot_id: String,
    beat_id: String,
    beat_text: String,
    entity_catalog_json: String,
) -> Result<(StateChangePatch, UsageTelemetry), String> {
    let logic_key =
        resolve_api_key_for_endpoint(&state.secret_store, &logic_slot_id, &logic_cfg.base_url)?;
    let orchestrator = Arc::clone(&state.orchestrator);
    orchestrator
        .extract_state_patch(
            &logic_cfg,
            &logic_key,
            &beat_id,
            &beat_text,
            &entity_catalog_json,
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn run_capability_probe(
    state: State<'_, AppState>,
    cfg: ModelEndpointConfig,
    slot_id: String,
) -> Result<ProbeResult, String> {
    let api_key = resolve_api_key_for_endpoint(&state.secret_store, &slot_id, &cfg.base_url)?;
    let orchestrator = Arc::clone(&state.orchestrator);
    exec_capability_probe(orchestrator.gateway(), &cfg, &api_key)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn run_layer_b_linter(
    state: State<'_, AppState>,
    logic_cfg: ModelEndpointConfig,
    logic_slot_id: String,
    beat_id: String,
    beat_text: String,
    canon_context: String,
) -> Result<(ContinuityReport, UsageTelemetry), String> {
    let logic_key =
        resolve_api_key_for_endpoint(&state.secret_store, &logic_slot_id, &logic_cfg.base_url)?;
    let orchestrator = Arc::clone(&state.orchestrator);
    exec_layer_b_linter(
        orchestrator.gateway(),
        &logic_cfg,
        &logic_key,
        &beat_id,
        &beat_text,
        &canon_context,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn run_readonly_researcher(
    state: State<'_, AppState>,
    utility_cfg: ModelEndpointConfig,
    utility_slot_id: String,
    query: String,
    chapter_evidence_blocks: Vec<ChapterEvidenceInput>,
) -> Result<(ResearchAnswer, UsageTelemetry), String> {
    let utility_key =
        resolve_api_key_for_endpoint(&state.secret_store, &utility_slot_id, &utility_cfg.base_url)?;
    let orchestrator = Arc::clone(&state.orchestrator);
    exec_readonly_researcher(
        orchestrator.gateway(),
        &utility_cfg,
        &utility_key,
        &query,
        &chapter_evidence_blocks,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_chapter_summary(
    state: State<'_, AppState>,
    chapter_id: String,
) -> Result<Option<ChapterSummary>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.get_chapter_summary(&chapter_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn import_legacy_novel(
    state: State<'_, AppState>,
    project_id: String,
    raw_text: String,
    hlc_ts: String,
    now_ms: i64,
) -> Result<(usize, usize), String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    let res = import_legacy_manuscript_stage1(&mut db, &project_id, &raw_text, &hlc_ts, now_ms)
        .map_err(|e| e.to_string())?;
    Ok((res.imported_chapters, res.total_words))
}

#[tauri::command]
fn split_beat(
    state: State<'_, AppState>,
    beat_id: String,
    split_cp: usize,
    hlc_ts: String,
    now_ms: i64,
) -> Result<SplitBeatResult, String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    db.split_beat(&beat_id, split_cp, &hlc_ts, now_ms)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn merge_beat(
    state: State<'_, AppState>,
    left_beat_id: String,
    right_beat_id: String,
    separator: String,
    hlc_ts: String,
    now_ms: i64,
) -> Result<MergeBeatResult, String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    db.merge_beat(&left_beat_id, &right_beat_id, &separator, &hlc_ts, now_ms)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn export_chapter_markdown(
    state: State<'_, AppState>,
    chapter_id: String,
    exported_at_iso8601: String,
) -> Result<String, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    exec_export_chapter_markdown(&db, &chapter_id, &exported_at_iso8601)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn plan_chapter_markdown_import(
    state: State<'_, AppState>,
    chapter_id: String,
    markdown: String,
) -> Result<MarkdownImportPlan, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    exec_plan_chapter_markdown_import(&db, &chapter_id, &markdown)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn rebuild_beat_fts(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<usize, String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    exec_rebuild_beat_fts(&mut db, &project_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn search_beats_fts(
    state: State<'_, AppState>,
    project_id: String,
    query: String,
    limit: usize,
) -> Result<Vec<FtsSearchHit>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    exec_search_beats_fts(&db, &project_id, &query, limit).map_err(|e| e.to_string())
}

#[tauri::command]
fn scan_beat_entities(
    entities: Vec<ScannerEntityInput>,
    project_ignore_terms: Vec<String>,
    text: String,
    anchor_cp: Option<usize>,
) -> ScanResult {
    let ignore_set: HashSet<String> = project_ignore_terms.into_iter().collect();
    let scanner = EntityScanner::build(&entities, &ignore_set);
    scanner.scan(&text, anchor_cp)
}

#[tauri::command]
fn run_layer_a_linter(
    state: State<'_, AppState>,
    project_id: String,
    current_chapter_id: Option<String>,
    hlc_ts: String,
    now_ms: i64,
) -> Result<LintRunReport, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    run_layer_a_lint(
        &db,
        &project_id,
        current_chapter_id.as_deref(),
        &hlc_ts,
        now_ms,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn suppress_lint_issue(
    state: State<'_, AppState>,
    issue_id: String,
    reason: String,
    hlc_ts: String,
    now_ms: i64,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    exec_suppress_lint_issue(&db, &issue_id, &reason, &hlc_ts, now_ms)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn propagate_dirty_cascade(
    state: State<'_, AppState>,
    project_id: String,
    source_chapter_id: String,
    source_beat_id: String,
    hlc_ts: String,
    now_ms: i64,
) -> Result<CascadeReport, String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    exec_propagate_dirty_cascade(
        &mut db,
        &project_id,
        &source_chapter_id,
        &source_beat_id,
        &hlc_ts,
        now_ms,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn resolve_pin_conflict(
    state: State<'_, AppState>,
    beat_id: String,
    decision: PinConflictDecision,
    hlc_ts: String,
    now_ms: i64,
) -> Result<Option<CascadeReport>, String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    exec_resolve_pin_conflict(&mut db, &beat_id, decision, &hlc_ts, now_ms)
        .map_err(|e| e.to_string())
}

// =============================================================================
// DCS v2.0 Keychain & Workspace CRUD Commands (37 new, preserving 27 legacy)
// =============================================================================

#[tauri::command]
fn delete_api_key(state: State<'_, AppState>, slot_id: String) -> Result<(), String> {
    exec_delete_api_key(state.secret_store.as_ref(), &slot_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_projects(
    state: State<'_, AppState>,
    include_deleted: bool,
) -> Result<Vec<WorkspaceProjectRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::list_projects(&db, include_deleted).map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn create_project(
    state: State<'_, AppState>,
    title: String,
    genre: String,
    description: String,
    settings_json: Option<String>,
    init_first_chapter: bool,
    now_ms: i64,
) -> Result<WorkspaceProjectRecord, String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::create_project(
        &mut db,
        &title,
        &genre,
        &description,
        settings_json.as_deref(),
        init_first_chapter,
        now_ms,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn update_project(
    state: State<'_, AppState>,
    project_id: String,
    title: Option<String>,
    genre: Option<String>,
    description: Option<String>,
    status: Option<String>,
    settings_json: Option<String>,
    now_ms: i64,
) -> Result<WorkspaceProjectRecord, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::update_project(
        &db,
        &project_id,
        title.as_deref(),
        genre.as_deref(),
        description.as_deref(),
        status.as_deref(),
        settings_json.as_deref(),
        now_ms,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn soft_delete_project(
    state: State<'_, AppState>,
    project_id: String,
    now_ms: i64,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::soft_delete_project(&db, &project_id, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn restore_project(
    state: State<'_, AppState>,
    project_id: String,
    now_ms: i64,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::restore_project(&db, &project_id, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn hard_delete_project(state: State<'_, AppState>, project_id: String) -> Result<(), String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::hard_delete_project(&mut db, &project_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_chapters(
    state: State<'_, AppState>,
    project_id: String,
    include_deleted: bool,
) -> Result<Vec<WorkspaceChapterRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::list_chapters(&db, &project_id, include_deleted).map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn create_chapter(
    state: State<'_, AppState>,
    project_id: String,
    parent_id: Option<String>,
    node_type: String,
    title: String,
    sort_key: Option<String>,
    target_word_count: Option<i64>,
    now_ms: i64,
) -> Result<WorkspaceChapterRecord, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::create_chapter(
        &db,
        &project_id,
        parent_id.as_deref(),
        &node_type,
        &title,
        sort_key.as_deref(),
        target_word_count,
        now_ms,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn update_chapter(
    state: State<'_, AppState>,
    chapter_id: String,
    title: Option<String>,
    target_word_count: Option<i64>,
    now_ms: i64,
) -> Result<WorkspaceChapterRecord, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::update_chapter(&db, &chapter_id, title.as_deref(), target_word_count, now_ms)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn reorder_chapter(
    state: State<'_, AppState>,
    chapter_id: String,
    new_parent_id: Option<String>,
    new_sort_key: String,
    now_ms: i64,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::reorder_chapter(&db, &chapter_id, new_parent_id.as_deref(), &new_sort_key, now_ms)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn soft_delete_chapter(
    state: State<'_, AppState>,
    chapter_id: String,
    now_ms: i64,
) -> Result<(), String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::soft_delete_chapter(&mut db, &chapter_id, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn restore_chapter(
    state: State<'_, AppState>,
    chapter_id: String,
    now_ms: i64,
) -> Result<(), String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::restore_chapter(&mut db, &chapter_id, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_chapter_pin(
    state: State<'_, AppState>,
    chapter_id: String,
    is_pinned: bool,
    now_ms: i64,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::toggle_chapter_pin(&db, &chapter_id, is_pinned, now_ms)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_beats_by_chapter(
    state: State<'_, AppState>,
    chapter_id: String,
) -> Result<Vec<WorkspaceBeatRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::list_beats_by_chapter(&db, &chapter_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_all_project_beats(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<WorkspaceBeatRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::list_all_project_beats(&db, &project_id).map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn create_beat(
    state: State<'_, AppState>,
    chapter_id: String,
    title: String,
    outline: String,
    sort_key: Option<String>,
    continuity_mode: Option<String>,
    is_flashback: bool,
    now_ms: i64,
) -> Result<WorkspaceBeatRecord, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::create_beat(
        &db,
        &chapter_id,
        &title,
        &outline,
        sort_key.as_deref(),
        continuity_mode.as_deref(),
        is_flashback,
        now_ms,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn update_beat_meta(
    state: State<'_, AppState>,
    beat_id: String,
    title: Option<String>,
    outline: Option<String>,
    pov_entity_id: Option<String>,
    location_entity_id: Option<String>,
    continuity_mode: Option<String>,
    is_flashback: Option<bool>,
    now_ms: i64,
) -> Result<WorkspaceBeatRecord, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::update_beat_meta(
        &db,
        &beat_id,
        title.as_deref(),
        outline.as_deref(),
        pov_entity_id.as_deref(),
        location_entity_id.as_deref(),
        continuity_mode.as_deref(),
        is_flashback,
        now_ms,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn reorder_beat(
    state: State<'_, AppState>,
    beat_id: String,
    new_chapter_id: Option<String>,
    new_sort_key: String,
    now_ms: i64,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::reorder_beat(&db, &beat_id, new_chapter_id.as_deref(), &new_sort_key, now_ms)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_beat_draft(
    state: State<'_, AppState>,
    beat_id: String,
) -> Result<Option<BeatDraftRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::get_beat_draft(&db, &beat_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn discard_beat_draft(state: State<'_, AppState>, beat_id: String) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::discard_beat_draft(&db, &beat_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_entities(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<EntityRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::list_entities(&db, &project_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn upsert_entity(
    state: State<'_, AppState>,
    input: UpsertEntityInput,
    now_ms: i64,
) -> Result<EntityRecord, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::upsert_entity(&db, &input, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_entity(
    state: State<'_, AppState>,
    entity_id: String,
    now_ms: i64,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::delete_entity(&db, &entity_id, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_foreshadowings(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<ForeshadowingRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::list_foreshadowings(&db, &project_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn upsert_foreshadowing(
    state: State<'_, AppState>,
    input: UpsertForeshadowingInput,
    now_ms: i64,
) -> Result<ForeshadowingRecord, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::upsert_foreshadowing(&db, &input, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_foreshadowing(
    state: State<'_, AppState>,
    foreshadowing_id: String,
    now_ms: i64,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::delete_foreshadowing(&db, &foreshadowing_id, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_beat_revisions(
    state: State<'_, AppState>,
    beat_id: String,
    limit: usize,
) -> Result<Vec<BeatRevisionRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::list_beat_revisions(&db, &beat_id, limit).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_beat_revision(
    state: State<'_, AppState>,
    beat_id: String,
    source_kind: String,
    label: Option<String>,
    content: String,
    now_ms: i64,
) -> Result<BeatRevisionRecord, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::create_beat_revision(&db, &beat_id, &source_kind, label.as_deref(), &content, now_ms)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn restore_beat_revision(
    state: State<'_, AppState>,
    revision_id: String,
    now_ms: i64,
) -> Result<WorkspaceBeatRecord, String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::restore_beat_revision(&mut db, &revision_id, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_daily_word_stats(
    state: State<'_, AppState>,
    project_id: String,
    days: usize,
) -> Result<Vec<DailyWordStatRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::get_daily_word_stats(&db, &project_id, days).map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn record_daily_word_delta(
    state: State<'_, AppState>,
    project_id: String,
    stat_date: String,
    net_delta: i64,
    gross_added: i64,
    writing_seconds: i64,
    now_ms: i64,
) -> Result<DailyWordStatRecord, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::record_daily_word_delta(
        &db,
        &project_id,
        &stat_date,
        net_delta,
        gross_added,
        writing_seconds,
        now_ms,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_review_hunks(
    state: State<'_, AppState>,
    beat_id: String,
) -> Result<Vec<ReviewHunkRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::list_review_hunks(&db, &beat_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn accept_review_hunk(
    state: State<'_, AppState>,
    hunk_id: String,
    human_verified: bool,
    now_ms: i64,
) -> Result<(), String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::accept_review_hunk(&mut db, &hunk_id, human_verified, now_ms)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn reject_review_hunk(
    state: State<'_, AppState>,
    hunk_id: String,
    now_ms: i64,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::reject_review_hunk(&db, &hunk_id, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_lint_issues(
    state: State<'_, AppState>,
    chapter_id: String,
) -> Result<Vec<LintIssueRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::list_lint_issues(&db, &chapter_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_usage_summary(
    state: State<'_, AppState>,
    project_id: String,
    days: usize,
) -> Result<UsageSummary, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::get_usage_summary(&db, &project_id, days).map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn export_project_text(
    state: State<'_, AppState>,
    project_id: String,
    scope_chapter_id: Option<String>,
    scope_volume_id: Option<String>,
    format: String,
    include_titles: bool,
    indent_paragraphs: bool,
    scene_break: String,
) -> Result<String, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    workspace_crud::export_project_text(
        &db,
        &project_id,
        scope_chapter_id.as_deref(),
        scope_volume_id.as_deref(),
        &format,
        include_titles,
        indent_paragraphs,
        &scene_break,
    )
    .map_err(|e| e.to_string())
}

// =============================================================================
// DCS v2.2 Research Vault Commands (18 new commands)
// =============================================================================

#[tauri::command]
fn list_research_notes(
    state: State<'_, AppState>,
    project_id: Option<String>,
    include_global: bool,
    category: Option<String>,
    tag: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<ResearchNoteRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::list_research_notes(
        &db,
        project_id.as_deref(),
        include_global,
        category.as_deref(),
        tag.as_deref(),
        limit,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_research_note(
    state: State<'_, AppState>,
    note_id: String,
) -> Result<Option<ResearchNoteRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::get_research_note(&db, &note_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn upsert_research_note(
    state: State<'_, AppState>,
    input: UpsertResearchNoteInput,
    now_ms: i64,
) -> Result<ResearchNoteRecord, String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::upsert_research_note(&mut db, &input, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn soft_delete_research_note(
    state: State<'_, AppState>,
    note_id: String,
    now_ms: i64,
) -> Result<(), String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::soft_delete_research_note(&mut db, &note_id, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn restore_research_note(
    state: State<'_, AppState>,
    note_id: String,
    now_ms: i64,
) -> Result<ResearchNoteRecord, String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::restore_research_note(&mut db, &note_id, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn hard_delete_research_note(state: State<'_, AppState>, note_id: String) -> Result<(), String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::hard_delete_research_note(&mut db, &note_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_trashed_research_notes(
    state: State<'_, AppState>,
    project_id: Option<String>,
) -> Result<Vec<ResearchNoteRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::list_trashed_research_notes(&db, project_id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn search_research_notes(
    state: State<'_, AppState>,
    project_id: Option<String>,
    query: String,
    category: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<ResearchSearchHit>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::search_research_notes(
        &db,
        project_id.as_deref(),
        &query,
        category.as_deref(),
        limit,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn link_research_note(
    state: State<'_, AppState>,
    input: LinkResearchNoteInput,
    now_ms: i64,
) -> Result<ResearchLinkRecord, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::link_research_note(&db, &input, now_ms).map_err(|e| e.to_string())
}

#[tauri::command]
fn unlink_research_note(
    state: State<'_, AppState>,
    note_id: String,
    target_kind: String,
    target_id: String,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::unlink_research_note(&db, &note_id, &target_kind, &target_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_links_for_note(
    state: State<'_, AppState>,
    note_id: String,
) -> Result<Vec<ResearchLinkDetailRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::list_links_for_note(&db, &note_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_notes_for_target(
    state: State<'_, AppState>,
    project_id: String,
    target_kind: String,
    target_id: String,
) -> Result<Vec<LinkedResearchNoteRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::list_notes_for_target(&db, &project_id, &target_kind, &target_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_pinned_research_for_beat(
    state: State<'_, AppState>,
    project_id: String,
    chapter_id: Option<String>,
    beat_id: String,
) -> Result<Vec<LinkedResearchNoteRecord>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::list_pinned_research_for_beat(&db, &project_id, chapter_id.as_deref(), &beat_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn promote_research_to_entity(
    state: State<'_, AppState>,
    note_id: String,
    project_id: String,
    entity_type: String,
    now_ms: i64,
) -> Result<EntityRecord, String> {
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    research_crud::promote_research_to_entity(&mut db, &note_id, &project_id, &entity_type, now_ms)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn fetch_webpage_extract(
    state: State<'_, AppState>,
    url: String,
) -> Result<FetchedWebpage, String> {
    let cancel_flag = Arc::clone(&state.research_cancel_flag);
    cancel_flag.store(false, Ordering::SeqCst);
    exec_fetch_webpage_extract(&url, &cancel_flag)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn search_public_reference(
    state: State<'_, AppState>,
    query: String,
    lang: Option<String>,
) -> Result<Vec<PublicReferenceItem>, String> {
    let cancel_flag = Arc::clone(&state.research_cancel_flag);
    cancel_flag.store(false, Ordering::SeqCst);
    exec_search_public_reference(&query, lang.as_deref(), &cancel_flag)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn organize_research_with_ai(
    state: State<'_, AppState>,
    cfg: ModelEndpointConfig,
    slot_id: String,
    input: OrganizeResearchInput,
) -> Result<OrganizedResearchDraft, String> {
    let api_key = resolve_api_key_for_endpoint(&state.secret_store, &slot_id, &cfg.base_url)?;
    let orchestrator = Arc::clone(&state.orchestrator);
    let cancel_flag = Arc::clone(&state.research_cancel_flag);
    cancel_flag.store(false, Ordering::SeqCst);
    exec_organize_research_with_ai(orchestrator.gateway(), &cfg, &api_key, &input, &cancel_flag)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn cancel_research_task(state: State<'_, AppState>) -> Result<bool, String> {
    state.research_cancel_flag.store(true, Ordering::SeqCst);
    Ok(true)
}

fn main() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());

    builder
        .setup(|app| {
            let db_path = if let Some(override_path) = std::env::var_os("DCS_DB_PATH") {
                PathBuf::from(override_path)
            } else {
                let data_dir = app
                    .path()
                    .app_data_dir()
                    .expect("resolve Tauri app_data_dir");
                data_dir.join("novel.sqlite")
            };
            if let Some(parent) = db_path.parent() {
                if !parent.as_os_str().is_empty() {
                    std::fs::create_dir_all(parent).expect("create novel db directory");
                }
            }
            let db = NovelDb::open(&db_path).expect("init persistent novel db");
            let orchestrator =
                AgentOrchestrator::try_new().expect("init agent orchestrator HTTP client");
            let secret_store: Arc<dyn SecretStore> = Arc::new(LocalIsolatedSecretStore::new());
            app.manage(AppState {
                db: Mutex::new(db),
                orchestrator: Arc::new(orchestrator),
                secret_store,
                active_stream_cancel: Mutex::new(None),
                research_cancel_flag: Arc::new(AtomicBool::new(false)),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            save_api_key,
            has_api_key,
            save_beat_draft,
            commit_beat_content,
            soft_delete_beat,
            apply_compiled_state_events,
            materialize_chapter_prefix_state,
            check_post_polish_guard,
            estimate_worst_case_cost,
            run_beat_writer_with_async_hook,
            cancel_active_stream,
            save_text_file,
            extract_state_patch,
            run_capability_probe,
            run_layer_b_linter,
            run_readonly_researcher,
            get_chapter_summary,
            import_legacy_novel,
            split_beat,
            merge_beat,
            export_chapter_markdown,
            plan_chapter_markdown_import,
            rebuild_beat_fts,
            search_beats_fts,
            scan_beat_entities,
            run_layer_a_linter,
            suppress_lint_issue,
            propagate_dirty_cascade,
            resolve_pin_conflict,
            delete_api_key,
            list_projects,
            create_project,
            update_project,
            soft_delete_project,
            restore_project,
            hard_delete_project,
            list_chapters,
            create_chapter,
            update_chapter,
            reorder_chapter,
            soft_delete_chapter,
            restore_chapter,
            toggle_chapter_pin,
            list_beats_by_chapter,
            list_all_project_beats,
            create_beat,
            update_beat_meta,
            reorder_beat,
            get_beat_draft,
            discard_beat_draft,
            list_entities,
            upsert_entity,
            delete_entity,
            list_foreshadowings,
            upsert_foreshadowing,
            delete_foreshadowing,
            list_beat_revisions,
            create_beat_revision,
            restore_beat_revision,
            get_daily_word_stats,
            record_daily_word_delta,
            list_review_hunks,
            accept_review_hunk,
            reject_review_hunk,
            list_lint_issues,
            get_usage_summary,
            export_project_text,
            list_research_notes,
            get_research_note,
            upsert_research_note,
            soft_delete_research_note,
            restore_research_note,
            hard_delete_research_note,
            list_trashed_research_notes,
            search_research_notes,
            link_research_note,
            unlink_research_note,
            list_links_for_note,
            list_notes_for_target,
            list_pinned_research_for_beat,
            promote_research_to_entity,
            fetch_webpage_extract,
            search_public_reference,
            organize_research_with_ai,
            cancel_research_task
        ])
        .run(tauri::generate_context!())
        .expect("error while running DCS Studio");
}
