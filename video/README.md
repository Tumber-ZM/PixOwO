# PixOwO 介绍视频

成片：`PixOwO-intro.mp4`（1920×1080，30 fps，67.5 秒，H.264 + AAC）。

| 文件 | 作用 |
| --- | --- |
| `intro.html` | 合成页。所有画面都是时间 `t` 的纯函数，改文案、改节奏都在这里 |
| `render.mjs` | 渲染器：无头 Edge 逐帧截图，再交给 ffmpeg 编码 |
| `make-music.py` | 配乐：纯 numpy 合成，96 BPM，一小节 2.5 秒，切点都在小节线上 |
| `build.ps1` | 一键重建：配乐 → 渲染 → 合成 |

## 重新生成

需要 Node 22+、Microsoft Edge（或 Chrome）、ffmpeg、Python 3 + numpy。

```powershell
powershell video/build.ps1            # 全流程（Windows PowerShell 5.1 或 PowerShell 7 都可以）
powershell video/build.ps1 -Jobs 6    # 6 个浏览器并行渲染，4 核以上约 3–4 分钟
```

分步执行：

```powershell
python video/make-music.py video/out/music.wav   # 配乐
node video/render.mjs --jobs 6                   # 画面 → video/out/video.mp4（无声）
node video/render.mjs --stills 5,18.6,52         # 只导出这几个时间点的静帧
node video/render.mjs --sheet --step 2.5         # 导出全片缩略图联系表
node video/render.mjs --preview                  # 浏览器里实时预览（空格暂停，←/→ 跳 1 秒）
```

`--stills`、`--sheet`、`--preview` 的输出都在 `video/out/`，这个目录是中间产物，可以随时删除。

## 分镜

| 时间 | 小节 | 内容 |
| --- | --- | --- |
| 0–7.5 s | 1–3 | 钩子：存下的图，画师删稿后信息没了 |
| 7.5–12.5 s | 4–5 | 标志与一句话定位 |
| 12.5–22.5 s | 6–9 | 在线浏览：分区、作品信息、下载到本地库 |
| 22.5–30 s | 10–12 | 下载即留档：图片和作品信息一起入库 |
| 30–40 s | 13–16 | 本地资料库：搜索、网格与瀑布流、作者与标签 |
| 40–45 s | 17–18 | 作品查看器：标题、作者、标签、尺寸、发布日期、Pixiv ID |
| 45–55 s | 19–22 | 收藏订阅、同步元数据、安全模式、内容筛选 |
| 55–60 s | 23–24 | 备份与迁移 |
| 60–67.5 s | 25–27 | 结尾：项目地址与版本 |

## 素材来源

- 界面截图直接使用 `docs/screenshots/` 里的五张图（都是安全模式下的模糊状态），没有重新运行应用截图。
- 标志使用 `src-tauri/icons/PixOwO.svg`，内嵌在 `intro.html` 里。
- 字体使用项目自带的 Inter（`src/assets/fonts/`）和系统里的 Noto Sans SC。
- 配乐和音效全部由 `make-music.py` 合成，没有使用外部音频素材。
