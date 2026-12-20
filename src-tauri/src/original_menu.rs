//! 在 WebView2 的图片菜单上追加一项，保留复制、另存为等默认操作。
use std::{cell::RefCell, rc::Rc};

use tauri::{Emitter, Manager};
use webview2_com::{
    ContextMenuRequestedEventHandler, CustomItemSelectedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND, ICoreWebView2_11, ICoreWebView2Environment9,
    },
    take_pwstr,
};
use windows_core::{Interface, PWSTR, Result, w};

pub fn install(app: &tauri::App) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let handle = app.handle().clone();
    let result = window.with_webview(move |view| {
        if let Err(err) = register(view, handle) {
            crate::logging::write("WARN", "viewer", &format!("原图菜单不可用：{err}"));
        }
    });
    if let Err(err) = result {
        crate::logging::write("WARN", "viewer", &err.to_string());
    }
}

fn register(view: tauri::webview::PlatformWebview, app: tauri::AppHandle) -> Result<()> {
    // SAFETY: 注册和两个回调都在 WebView2 UI 线程执行，COM 持有事件处理器。
    unsafe {
        let webview: ICoreWebView2_11 = view.controller().CoreWebView2()?.cast()?;
        let env: ICoreWebView2Environment9 = view.environment().cast()?;
        // WebView2 限制自定义菜单项数量，整个窗口复用同一个实例。
        let item = env.CreateContextMenuItem(
            w!("查看原图"),
            None,
            COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND,
        )?;
        let target = Rc::new(RefCell::new(None::<String>));
        let selected = target.clone();
        let handler = CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
            if let Some(key) = selected.take() {
                let _ = app.emit_to("main", "viewer-original", key);
            }
            Ok(())
        }));
        item.add_CustomItemSelected(&handler, &mut 0)?;
        let menu = ContextMenuRequestedEventHandler::create(Box::new(move |_, args| {
            target.take();
            let Some(args) = args else { return Ok(()) };
            let image = args.ContextMenuTarget()?;
            let mut has_source = Default::default();
            image.HasSourceUri(&mut has_source)?;
            if !has_source.as_bool() {
                return Ok(());
            }
            let mut uri = PWSTR::null();
            image.SourceUri(&mut uri)?;
            let uri = take_pwstr(uri);
            if let Some((_, key)) = uri.split_once("#pixowo-original-") {
                args.MenuItems()?.InsertValueAtIndex(0, &item)?;
                target.replace(Some(key.to_owned()));
            }
            Ok(())
        }));
        webview.add_ContextMenuRequested(&menu, &mut 0)?;
    }
    Ok(())
}
