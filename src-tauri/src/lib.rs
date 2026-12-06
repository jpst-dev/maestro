mod activity;
mod git;
mod gitlab;
mod mcp;
mod prepare;
mod pty;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .manage(pty::PtyManager::default())
        .manage(mcp::McpState::new())
        .setup(|app| {
            use tauri::Manager;
            mcp::start(app.handle().clone(), &app.state::<mcp::McpState>());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            git::git_branch,
            git::git_branches,
            git::worktree_list,
            git::worktree_create,
            git::worktree_is_dirty,
            git::worktree_remove,
            prepare::worktree_prepare,
            prepare::repo_config_read,
            prepare::repo_config_write,
            mcp::mcp_respond,
            gitlab::gitlab_connect,
            gitlab::gitlab_disconnect,
            gitlab::gitlab_status,
            gitlab::gitlab_mr,
        ])
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o Claude Workspace");
}
