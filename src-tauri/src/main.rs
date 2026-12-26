mod keychain;

use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use keychain::{LocalIsolatedSecretStore, SecretStore};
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
use novel_agent::roles::ModelEndpointConfig;
use novel_core::cold_start::import_legacy_manuscript_stage1;
use novel_core::compiler::{CompiledStateEvent, StateChangePatch};
use novel_core::crud::{MergeBeatResult, SplitBeatResult};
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

pub struct AppState {
    pub db: Mutex<NovelDb>,
    pub orchestrator: Arc<AgentOrchestrator>,
    pub secret_store: Arc<dyn SecretStore>,
}

fn resolve_api_key(store: &Arc<dyn SecretStore>, slot_id: &str) -> Result<String, String> {
    store
        .get_secret(slot_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("missing api key for slot '{slot_id}'"))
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
    let writer_key = resolve_api_key(&state.secret_store, &writer_slot_id)?;
    let utility_key = resolve_api_key(&state.secret_store, &utility_slot_id)?;
    let orchestrator = Arc::clone(&state.orchestrator);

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

    let outcome = orchestrator
        .run_beat_writer_with_async_hook(
            &writer_cfg,
            &writer_key,
            &utility_cfg,
            &utility_key,
            &input,
            chunk_tx,
        )
        .await
        .map_err(|e| e.to_string());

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
    let logic_key = resolve_api_key(&state.secret_store, &logic_slot_id)?;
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
    let api_key = resolve_api_key(&state.secret_store, &slot_id)?;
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
    let logic_key = resolve_api_key(&state.secret_store, &logic_slot_id)?;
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
    let utility_key = resolve_api_key(&state.secret_store, &utility_slot_id)?;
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
            resolve_pin_conflict
        ])
        .run(tauri::generate_context!())
        .expect("error while running DCS Studio");
}
