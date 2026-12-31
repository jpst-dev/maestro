mod activity;
mod agent_consult;
mod agent_requests;
mod agent_runner;
mod contained;
mod agent_material;
mod agent_evidence;
mod agent_isolated;
mod automation_pause;
mod automation_policy;
mod automation_store;
mod builds;
mod codex;
mod details;
mod env;
mod files;
mod git;
mod github;
mod gitlab;
mod incoming;
mod issues;
mod log;
mod mcp;
mod mcp_identity;
mod mepro;
mod mepro_budget;
mod mepro_card;
mod mepro_changes;
mod mepro_edit;
mod mepro_kept;
mod mepro_options;
mod mepro_pages;
mod mepro_reports;
mod my_mrs;
mod routine_runner;
mod notify;
mod orca;
mod pdd;
mod permission;
mod prepare;
mod pty;
mod repos;
mod review;
mod review_store;
mod review_discussions;
mod review_investigation;
mod review_scheduler;
mod automation_scheduler;
mod review_runner;
mod review_context;
mod safety;
mod ship;
mod templates;
mod transcript;
mod update;
mod workspace;
mod worktree_close;

fn close_terminals(manager: &impl tauri::Manager<tauri::Wry>, label: &str) {
    worktree_close::release(label, None);
    manager.state::<mcp::McpState>().close_window(label);
    manager.state::<pty::PtyManager>().close_window(label);
}

/// Leaving the app and updating it. The consultations hold their folders until the end of their
/// processes is proven, so they stop before the use of the folders is closed.
pub(crate) fn stop_everything(consultations: &agent_runner::Runner, terminals: &pty::PtyManager) {
    consultations.shutdown();
    terminals.shutdown();
    worktree_close::finish_closing();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                review_investigation::invalidate_page(webview.label());
                close_terminals(webview, webview.label());
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                review_investigation::invalidate_page(window.label());
                close_terminals(window, window.label());
            }
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::Pending::default())
        .manage(pty::PtyManager::default())
        .manage(agent_runner::Runner::default())
        .manage(mcp::McpState::default())
        .manage(files::FileIndex::default())
        .manage(workspace::Recovery::default())
        .setup(|app| {
            use tauri::Manager;
            if let Ok(dir) = app.path().app_log_dir() {
                log::init(&dir);
            }
            // Antes de a tela abrir o store: arquivo ilegível volta da última cópia boa.
            if let Ok(dir) = app.path().app_data_dir() {
                let notes = workspace::prepare_all(&dir);
                for note in &notes {
                    log::info("workspace", note);
                }
                *app.state::<workspace::Recovery>().0.lock().unwrap() = notes;
            }
            let info = app.package_info();
            log::info("app", &format!("{} {} ({}) iniciado", info.name, info.version, app.config().identifier));
            std::thread::spawn(|| pty::cleanup_stale(&std::env::temp_dir()));
            // Only verified copies left after a crash.
            std::thread::spawn(|| agent_material::base().map(|base| agent_material::sweep(&base)));
            agent_consult::start(app.handle(), &app.state::<mcp::McpState>().consultations, &app.state::<agent_runner::Runner>());
            mcp::start(app.handle().clone(), &app.state::<mcp::McpState>());
            notify::setup(app.handle());
            // O título da janela (barra de tarefas, Alt+Tab) segue o nome da
            // edição (productName), sem repetir a lista de janelas em
            // tauri.me.conf.json, que apagaria o ajuste do macOS.
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_title(&app.package_info().name);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            update::update_check,
            update::update_install,
            log::log_write,
            workspace::workspace_recovery,
            workspace::workspace_preserve,
            log::log_path,
            env::env_check,
            env::env_enable_longpaths,
            env::env_open_terminal,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            transcript::chat_commands,
            files::fs_list_dir,
            files::fs_read_file,
            files::fs_mtime,
            files::fs_write_file,
            files::fs_find,
            files::chat_save_image,
            files::shell_output_tail,
            files::fs_copy_into,
            files::git_changes,
            files::git_committed_changes,
            files::git_committed_file,
            files::git_local_stats,
            files::git_summary,
            files::git_overlap,
            files::git_head_file,
            ship::ship_info,
            ship::git_commit_all,
            ship::ship_snapshot,
            ship::git_push,
            ship::change_request_open,
            git::git_branch,
            git::git_branches,
            git::git_clone,
            git::worktree_list,
            git::worktree_create,
            git::worktree_is_dirty,
            worktree_close::worktree_identity,
            worktree_close::worktree_reserve,
            worktree_close::worktree_release,
            worktree_close::worktree_wait,
            worktree_close::worktree_remove,
            git::branch_check,
            git::branch_delete_merged,
            prepare::worktree_prepare,
            prepare::repo_config_read,
            orca::orca_config_read,
            orca::worktree_archive,
            safety::worktree_safety,
            prepare::repo_config_write,
            mcp::mcp_claim,
            mcp::mcp_current,
            mcp::mcp_respond,
            agent_consult::consultation_tabs,
            agent_consult::consultation_view,
            agent_consult::consultation_review,
            agent_consult::consultation_confirm,
            agent_consult::consultation_retry,
            agent_consult::consultation_cancel,
            agent_consult::consultation_call,
            agent_consult::consultation_enter,
            agent_consult::consultation_by_hand,
            agent_consult::consultation_recover,
            permission::permission_respond,
            permission::permission_release,
            notify::notify_session,
            mepro::mepro_connect,
            mepro::mepro_disconnect,
            mepro::mepro_status,
            mepro::mepro_cards,
            mepro::mepro_my_cards,
            mepro::mepro_kept_cards,
            mepro::mepro_changes,
            mepro::mepro_ancestors,
            mepro::mepro_card_news,
            mepro_options::mepro_report_options,
            mepro_reports::read_report_snapshot,
            routine_runner::compose_report,
            automation_scheduler::routine_agenda,
            automation_scheduler::claim_reminder,
            mepro_reports::cancel_report,
            mepro::mepro_transition,
            mepro::mepro_transitions,
            mepro::mepro_return_details,
            mepro::mepro_deployed,
            mepro::mepro_comment,
            mepro::mepro_issue,
            mepro::mepro_children,
            mepro::mepro_tree,
            mepro::mepro_docs,
            mepro::mepro_bug_task,
            pdd::pdd_prepare,
            pdd::pdd_attach,
            templates::templates_read,
            templates::template_edit,
            templates::templates_state,
            templates::template_save,
            templates::template_reset,
            gitlab::gitlab_connect,
            gitlab::gitlab_disconnect,
            gitlab::gitlab_status,
            gitlab::gitlab_reply,
            my_mrs::my_loose_mrs,
            mepro_card::mepro_card_page,
            mepro_card::mepro_card_history,
            mepro_card::mepro_file_url,
            mepro_card::mepro_link,
            mepro_edit::mepro_edit_card,
            mepro_edit::mepro_people,
            mepro_edit::mepro_card_sprints,
            mepro_edit::mepro_attach,
            my_mrs::my_mr_page,
            github::github_connect,
            github::github_disconnect,
            github::github_status,
            github::github_cli_token,
            review::review_status,
            incoming::list_incoming_reviews,
            review_scheduler::reset_review_schedule,
            review_scheduler::poll_review_rules,
            automation_pause::automation_state,
            automation_pause::automation_pause,
            automation_store::automation_rules,
            automation_store::automation_rules_inactive,
            review_runner::read_review_diff,
            review_investigation::prepare_investigation,
            review_investigation::start_investigation,
            review_investigation::read_investigation,
            review_investigation::discard_investigation,
            review_investigation::local_investigations,
            review_investigation::request_cleanup,
            review_investigation::confirm_cleanup,
            review_discussions::prepare_discussions,
            review_discussions::publish_discussions,
            review_discussions::discard_discussions,
            review_runner::analyze_review,
            review_context::clear_review_link,
            review_context::review_requirement,
            review_context::revoke_review_context,
            review_context::clear_review_history,
            review_runner::cancel_review_run,
            review_store::set_review_done,
            details::review_details,
            details::session_note,
            issues::jira_connect,
            issues::jira_disconnect,
            issues::jira_status,
            issues::jira_issue,
            issues::repo_issue,
            repos::repos_scan,
            builds::build_status,
            builds::build_details,
            builds::teamcity_connect,
            builds::teamcity_disconnect,
            builds::teamcity_status,
            builds::jenkins_connect,
            builds::jenkins_disconnect,
            builds::jenkins_status,
        ])
        .build(tauri::generate_context!())
        .expect("erro ao iniciar o Maestro")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                use tauri::Manager;
                app.state::<mcp::McpState>().consultations.close();
                stop_everything(&app.state(), &app.state());
            }
        });
}

/// Processo sem janela de console: no Windows, um app gráfico que roda
/// `git`, `cmd` etc. sem esta flag faz um terminal piscar na tela.
pub(crate) fn hidden_command(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    #[allow(unused_mut)]
    let mut cmd = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}
