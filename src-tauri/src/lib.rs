mod commands;
#[cfg(test)]
mod ipc_contract;
mod db;
mod error;
// Library registration, activation and desktop access controls.
#[allow(dead_code)]
mod library;
pub mod logging;
pub mod migration;
mod models;
mod net;
mod platform;
mod preferences;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // WebView2 默认按应用标识共享用户数据目录，同一时间只允许一个实例使用；
    // 旧实例还在跑时，新 exe 会因 0x800700AA（资源在使用中）创建 WebView 失败而闪退。
    // 按数据目录隔离后，debug/release 以及多份拷贝可以各自独立。
    if let Ok(data) = platform::paths::data_dir() {
        let webview = data.join("webview2");
        let _ = std::fs::create_dir_all(&webview);
        // SAFETY: 在 Tauri 启动前调用，此时还没有其他线程读环境变量，不存在并发冲突。
        unsafe {
            std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview);
        }

        // 运行日志：每次启动新建 data/logs/pixowo-*.log，保留最近 20 个。
        // 初始化失败只降级成 stderr，不能拦住启动。
        let _ = logging::init();
    }

    tauri::Builder::default()
        // 单实例必须最先注册：第二次启动时聚焦已有窗口，然后自己退出
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            focus_main(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // 可见性由本程序的启动/关窗逻辑单独控制：窗口状态插件不再恢复它，
        // 否则上次可见的状态会把「启动时最小化到托盘」的隐藏窗口重新显示出来。
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .manage(library::desktop::Desktop::default())
        .register_asynchronous_uri_scheme_protocol("pixmedia", library::desktop::protocol)
        .manage(commands::task::TaskRegistry::default())
        .manage(commands::remote::Remote::default())
        .manage(commands::StartupNotice::default())
        .manage(commands::online::OnlineClient::default())
        .manage(commands::web_login::WebLoginState::default())
        .manage(commands::tray::TrayState::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                commands::tray::on_close_requested(window, api);
            }
        })
        .setup(|app| {
            // 便携数据目录：先把目录铺好，并把旧的 settings.json 复制过来一份，
            // 避免换到 exe 旁以后图片目录/代理/token 全部丢失（库不迁移）。
            let _ = platform::paths::ensure_dirs();
            if let Err(error) = platform::paths::data_dir().and_then(|root|
                library::upgrade::archive_completed(&platform::paths::DevicePaths(root))) {
                logging::write("WARN", "upgrade", &format!("升级记录归档检查失败：{}", error.message));
            }
            if let Err(error) = seed_settings_from_appdata() {
                if let Ok(mut notice) = app.state::<commands::StartupNotice>().0.lock() {
                    *notice = Some(format!("旧设置导入失败，原文件已保留。{}", error.message));
                }
            }

            // Import only this installation's pre-upgrade snapshot, before any bundle restore.
            let prefs = platform::paths::data_dir()
                .and_then(|root| preferences::initialize(&platform::paths::DevicePaths(root)));
            if let Err(error) = prefs {
                if let Ok(mut guard) = app.state::<commands::StartupNotice>().0.lock() {
                    *guard = Some(format!("设备屏蔽规则初始化失败，已暂停图库导入。{}", error.message));
                }
            } else {
                // 老库升级：启动时补跑一次幂等迁移（只建表/补列/丢掉旧索引，
                // 不做全库去重）。修掉旧索引时留个提示，让用户跑一次「校验图片」。
                if let Ok(path) = platform::paths::db_path() {
                    if path.is_file() {
                        if let Ok((_, legacy)) = db::ensure_ready(&path) {
                            if legacy {
                                if let Ok(mut guard) = app.state::<commands::StartupNotice>().0.lock() {
                                    *guard = Some(
                                        "检测到旧版本数据库：已移除「按图片内容去重」的旧索引。\
                                         旧版本曾因此丢掉跨作品共用的图片，建议运行一次「校验图片」补齐。"
                                            .to_string(),
                                    );
                                }
                            }
                        }
                    }
                }
            }

            // 放行图片缓存和用户配置的图片目录。
            allow_image_dir(app.handle());
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let _ = handle.state::<commands::remote::Remote>().start_saved(true).await;
            });

            if let Err(error) = commands::settings::repair_autostart() {
                logging::write("WARN", "autostart", &error.message);
                commands::tray::warn_autostart(app.handle(), &error.message);
            }

            // 先建托盘，再决定是否隐藏主窗口：托盘创建失败必须显示窗口并提示。
            let tray_error = match commands::tray::setup(app.handle()) {
                Ok(()) => None,
                Err(error) => {
                    logging::write("WARN", "tray", &format!("托盘创建失败：{error}"));
                    Some(error)
                }
            };
            commands::tray::startup_window(app.handle(), tray_error.as_deref());
            commands::tray::start_status_loop(app.handle());
            Ok(())
        })
        .invoke_handler(library::desktop::route(tauri::generate_handler![
            library::desktop::library_session,
            commands::remote::library_switch,
            commands::tray::take_tray_notices,
            commands::remote::start_remote,
            commands::remote::remote_options,
            commands::remote::remote_startup,
            commands::remote::remote_status,
            commands::remote::stop_remote,
            commands::artworks::batch_delete_artworks,
            commands::artworks::delete_artwork,
            commands::artworks::get_artwork,
            commands::artworks::get_stats,
            commands::artworks::list_artworks,
            commands::artworks::refresh_artworks,
            commands::artworks::search_artworks,
            commands::browse::add_bookmark_sub,
            commands::browse::diagnose_bookmarks,
            commands::browse::get_author_avatar,
            commands::browse::list_authors,
            commands::browse::list_bookmark_subs,
            commands::browse::list_tags,
            commands::browse::preview_bookmark_sub,
            commands::browse::refresh_author_avatars,
            commands::browse::remove_bookmark_sub,
            commands::browse::toggle_bookmark_sub_auto,
            commands::download::regenerate_thumbnails,
            commands::favorites::add_to_favorite,
            commands::favorites::batch_remove_from_favorite,
            commands::favorites::create_favorite,
            commands::favorites::delete_favorite,
            commands::favorites::list_favorites,
            commands::favorites::remove_from_favorite,
            commands::log::log_directory,
            commands::log::log_frontend,
            library::catalog::library_list,
            library::catalog::library_rename,
            library::catalog::library_detach,
            library::catalog::library_relocate,
            library::catalog::library_create,
            library::catalog::library_add,
            library::wizard::library_upgrade_status,
            library::wizard::library_upgrade_review,
            library::wizard::library_upgrade_apply,
            library::wizard::library_upgrade_rollback,
            library::wizard::library_upgrade_assign,
            commands::migration::import_legacy,
            commands::migration::data_sizes,
            commands::migration::export_data_bundle,
            commands::migration::import_data_bundle,
            commands::migration::relink_images,
            commands::mute::mute_add_tag,
            commands::mute::mute_add_user,
            commands::mute::mute_list,
            commands::mute::mute_remove_tag,
            commands::mute::mute_remove_user,
            commands::online::online_add_comment,
            commands::online::online_api_cache_clear,
            commands::online::online_bookmarks,
            commands::online::online_cache_maintain,
            commands::online::online_cache_clear,
            commands::online::online_cache_stats,
            commands::online::online_delete_comment,
            commands::online::online_discovery,
            commands::online::online_download,
            commands::online::online_control_download,
            commands::online::online_is_downloaded,
            commands::online::online_follow_user,
            commands::online::online_following,
            commands::online::online_following_users,
            commands::online::online_illust_comment_replies,
            commands::online::online_illust_comments,
            commands::online::online_illust_detail,
            commands::online::online_illust_related,
            commands::online::online_image,
            commands::online::online_save_image,
            commands::online::online_ranking,
            commands::online::online_recommended,
            commands::online::online_reset_client,
            commands::online::online_search,
            commands::online::online_search_users,
            commands::online::online_tag_suggestions,
            commands::online::online_self,
            commands::online::online_set_bookmark,
            commands::online::online_ugoira_preview,
            commands::online::online_user_avatar,
            commands::online::online_user_detail,
            commands::online::online_user_illusts,
            commands::scan::default_scan_root,
            commands::scan::open_in_folder,
            commands::scan::pick_directory,
            commands::scan::pick_file,
            commands::scan::scan_directory,
            commands::scan::clean_missing_images,
            commands::sub_downloads::subscription_downloads,
            commands::sub_downloads::retry_subscription_download,
            commands::history::online_history,
            commands::history::change_online_history,
            commands::webm::check_ffmpeg,
            commands::settings::get_settings,
            commands::settings::save_settings,
            commands::settings::list_accounts,
            commands::settings::switch_account,
            commands::settings::remove_account,
            commands::settings::rename_account,
            commands::web_login::web_login_start,
            commands::web_login::refresh_web_session,
            commands::subs::check_all_bookmark_subs,
            commands::subs::check_bookmark_sub,
            commands::sync::sync_artworks,
            commands::sync::sync_metadata,
            commands::task::cancel_task,
            commands::task::task_snapshot,
            commands::update::app_info,
            commands::take_startup_notice,
            commands::subs::repair_incomplete_images,
            commands::update::check_update,
        ]))
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            // 系统注销/关机走 ExitRequested；此后窗口关闭事件不能再被隐藏逻辑拦下。
            if let tauri::RunEvent::ExitRequested { .. } = event {
                commands::tray::mark_exiting();
            }
        });
}

fn focus_main(app: &tauri::AppHandle) {
    commands::tray::show_main(app);
}

/// asset 协议只需要访问图片。即使用户把图片目录选在数据目录上层，也拒绝读取配置。
pub(crate) fn allow_image_dir(app: &tauri::AppHandle) {
    if let Ok(data) = platform::paths::data_dir() {
        let scope = app.asset_protocol_scope();
        let _ = scope.forbid_file(data.join(commands::settings::SETTINGS_FILE_NAME));
        // Only the device-wide online cache uses the permanent asset scope.
        let path=data.join(commands::online::CACHE_DIR_NAME);
        if library::probe::entry(&path).is_ok() {
            let _ = scope.allow_directory(path,true);
        }
    }
    app.state::<library::desktop::Desktop>().refresh();
}

/// 便携版首次导入旧配置时先加密凭据，避免在新目录中留下明文副本。
fn seed_settings_from_appdata() -> error::AppResult<()> {
    let Some(appdata) = std::env::var_os("APPDATA") else {
        return Ok(());
    };
    let source = std::path::PathBuf::from(appdata)
        .join(platform::paths::APP_DIR_NAME)
        .join(commands::settings::SETTINGS_FILE_NAME);
    let target = platform::paths::data_dir()?.join(commands::settings::SETTINGS_FILE_NAME);
    commands::settings::seed_from(&source, &target)
}
