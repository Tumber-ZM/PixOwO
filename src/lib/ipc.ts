import { convertFileSrc, invoke } from "@tauri-apps/api/core";

import type { AppError } from "../types/ipc";

/** command 名唯一真源。T08 用 scripts/check-ipc.mjs 与 Rust 侧求差。 */
export const CMD = {
  librarySession: "library_session",
  librarySwitch: "library_switch",
  startRemote: "start_remote",
  remoteOptions: "remote_options",
  remoteStartup: "remote_startup",
  remoteStatus: "remote_status",
  stopRemote: "stop_remote",
  listArtworks: "list_artworks",
  refreshArtworks: "refresh_artworks",
  searchArtworks: "search_artworks",
  getArtwork: "get_artwork",
  getStats: "get_stats",
  deleteArtwork: "delete_artwork",
  batchDeleteArtworks: "batch_delete_artworks",
  listFavorites: "list_favorites",
  createFavorite: "create_favorite",
  deleteFavorite: "delete_favorite",
  addToFavorite: "add_to_favorite",
  removeFromFavorite: "remove_from_favorite",
  batchRemoveFromFavorite: "batch_remove_from_favorite",
  listAuthors: "list_authors",
  listTags: "list_tags",
  getAuthorAvatar: "get_author_avatar",
  refreshAuthorAvatars: "refresh_author_avatars",
  listBookmarkSubs: "list_bookmark_subs",
  addBookmarkSub: "add_bookmark_sub",
  removeBookmarkSub: "remove_bookmark_sub",
  toggleBookmarkSubAuto: "toggle_bookmark_sub_auto",
  previewBookmarkSub: "preview_bookmark_sub",
  diagnoseBookmarks: "diagnose_bookmarks",
  scanDirectory: "scan_directory",
  cleanMissingImages: "clean_missing_images",
  cancelTask: "cancel_task",
  taskSnapshot: "task_snapshot",
  openInFolder: "open_in_folder",
  pickDirectory: "pick_directory",
  defaultScanRoot: "default_scan_root",
  pickFile: "pick_file",
  libraryList: "library_list",
  libraryRename: "library_rename",
  libraryDetach: "library_detach",
  libraryRelocate: "library_relocate",
  libraryCreate: "library_create",
  libraryAdd: "library_add",
  libraryUpgradeStatus: "library_upgrade_status",
  libraryUpgradeReview: "library_upgrade_review",
  libraryUpgradeApply: "library_upgrade_apply",
  libraryUpgradeRollback: "library_upgrade_rollback",
  libraryUpgradeAssign: "library_upgrade_assign",
  dataSizes: "data_sizes",
  exportDataBundle: "export_data_bundle",
  importDataBundle: "import_data_bundle",
  relinkImages: "relink_images",
  subscriptionDownloads: "subscription_downloads",
  retrySubscriptionDownload: "retry_subscription_download",
  onlineHistory: "online_history",
  changeOnlineHistory: "change_online_history",
  checkFfmpeg: "check_ffmpeg",
  getSettings: "get_settings",
  saveSettings: "save_settings",
  // 多账号
  listAccounts: "list_accounts",
  switchAccount: "switch_account",
  removeAccount: "remove_account",
  renameAccount: "rename_account",
  webLoginStart: "web_login_start",
  refreshWebSession: "refresh_web_session",
  syncMetadata: "sync_metadata",
  checkBookmarkSub: "check_bookmark_sub",
  checkAllBookmarkSubs: "check_all_bookmark_subs",
  syncArtworks: "sync_artworks",
  regenerateThumbnails: "regenerate_thumbnails",
  repairIncompleteImages: "repair_incomplete_images",
  takeTrayNotices: "take_tray_notices",
  takeStartupNotice: "take_startup_notice",
  importLegacy: "import_legacy",
  appInfo: "app_info",
  checkUpdate: "check_update",
  // 运行日志
  logFrontend: "log_frontend",
  logDirectory: "log_directory",
  // 在线模式
  onlineRecommended: "online_recommended",
  onlineDiscovery: "online_discovery",
  onlineRanking: "online_ranking",
  onlineSearch: "online_search",
  onlineSearchUsers: "online_search_users",
  onlineTagSuggestions: "online_tag_suggestions",
  onlineFollowing: "online_following",
  onlineBookmarks: "online_bookmarks",
  onlineDownload: "online_download",
  onlineControlDownload: "online_control_download",
  onlineIsDownloaded: "online_is_downloaded",
  onlineSelf: "online_self",
  onlineIllustDetail: "online_illust_detail",
  onlineUserIllusts: "online_user_illusts",
  onlineUserAvatar: "online_user_avatar",
  onlineUserDetail: "online_user_detail",
  onlineFollowUser: "online_follow_user",
  onlineFollowingUsers: "online_following_users",
  onlineSetBookmark: "online_set_bookmark",
  onlineResetClient: "online_reset_client",
  // 手动刷新列表前清掉后端短期 API 缓存（TTL 2–5 分钟），确保真的重取
  onlineApiCacheClear: "online_api_cache_clear",
  onlineImage: "online_image",
  onlineSaveImage: "online_save_image",
  onlineUgoiraPreview: "online_ugoira_preview",
  onlineCacheMaintain: "online_cache_maintain",
  onlineCacheStats: "online_cache_stats",
  onlineCacheClear: "online_cache_clear",
  onlineIllustComments: "online_illust_comments",
  onlineIllustCommentReplies: "online_illust_comment_replies",
  onlineAddComment: "online_add_comment",
  onlineDeleteComment: "online_delete_comment",
  onlineIllustRelated: "online_illust_related",
  // 屏蔽规则
  muteList: "mute_list",
  muteAddTag: "mute_add_tag",
  muteRemoveTag: "mute_remove_tag",
  muteAddUser: "mute_add_user",
  muteRemoveUser: "mute_remove_user",
} as const;

/** 事件名唯一真源；Rust 侧常量见 commands 模块的 `*_EVENT`。 */
export const EVENT = {
  taskProgress: "task-progress",
  webLoginResult: "web-login-result",
  trayNotice: "tray-notice",
} as const;

let token = "";
// Only these short reads may finish during a switch request. Unknown commands,
// writes, dialogs and long-running jobs must still reject it immediately.
const startupReads = new Set<string>([
  CMD.getStats, CMD.libraryList, CMD.listArtworks, CMD.getSettings, CMD.taskSnapshot,
]);
let pending = 0;
let blocking = 0;
let onIdle: (() => void) | undefined;

function waitForStartupReads() {
  return new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      onIdle = undefined;
      resolve();
    };
    const timer = window.setTimeout(finish, 1000);
    onIdle = finish;
  });
}

let switching = false;

export async function initLibrarySession() {
  if (!("__TAURI_INTERNALS__" in window)) return null;
  const info = await invoke<{ token: string; selection: Selection | null }>(CMD.librarySession);
  token = info.token;
  return info.selection;
}

export function localMediaSrc(path: string) {
  return convertFileSrc(path, "pixmedia") + "?session=" + token;
}

export type Selection = { id: string | null; activation: string | null };

// One desktop webview owns all application calls. Stop accepting calls before
// dispatching the switch and keep the old document frozen until it unloads.
export async function switchSession(expected: Selection, target: string, stopSharing: boolean, relocation?: string) {
  if (!token || switching || blocking) throw new Error("图库有操作尚未完成，请稍后重试");
  switching = true;
  try {
    if (pending) await waitForStartupReads();
    if (pending) throw new Error("图库仍在读取中，请稍后重试");
    await invoke<void>(CMD.librarySwitch, { expected, target, token, stopSharing, relocation },
      { headers: { "x-pixowo-session": token } });
  } catch (error) {
    switching = false;
    throw error;
  }
}

/**
 * `invoke` 抛出来的不是 `Error` 实例而是 `{ code, message }` 对象，
 * 这里统一归一，调用方只需要 catch `AppError`。
 */
export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (switching) throw { code: "LIBRARY_BUSY", message: "正在切换图库" } satisfies AppError;
  const blocksSwitch = !startupReads.has(cmd);
  if (blocksSwitch) blocking++;
  pending++;
  try {
    return await invoke<T>(cmd, args, token ? { headers: { "x-pixowo-session": token } } : undefined);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error) {
      throw error as AppError;
    }
    throw { code: "INTERNAL", message: String(error) } satisfies AppError;
  } finally {
    if (blocksSwitch) blocking--;
    pending--;
    if (!pending) onIdle?.();
  }
}

export function isAppError(value: unknown): value is AppError {
  return !!value && typeof value === "object" && "code" in value && "message" in value;
}
