use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::error::{AppError, AppResult};
use crate::net::pixiv::UgoiraFrame;

pub(super) fn is_webm(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("webm"))
}

fn tool(name: &str) -> Option<Command> {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let beside_app = std::env::current_exe().ok()?.with_file_name(&file);
    let paths = std::env::var_os("PATH").unwrap_or_default();
    let path = std::iter::once(beside_app)
        .chain(
            std::env::split_paths(&paths)
                .filter(|dir| dir.is_absolute())
                .map(|dir| dir.join(&file)),
        )
        .find(|path| path.is_file())?;
    let mut command = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command.stdin(Stdio::null()).args(["-v", "error"]);
    Some(command)
}

// 排空管道，限制保留的诊断或首帧大小。超时后回收子进程，避免阻塞扫描队列。
fn run(command: &mut Command, timeout_secs: u64) -> std::io::Result<std::process::Output> {
    use std::time::{Duration, Instant};

    fn capture(mut stream: impl Read, limit: u64) -> std::io::Result<Vec<u8>> {
        let mut data = Vec::new();
        stream.by_ref().take(limit).read_to_end(&mut data)?;
        std::io::copy(&mut stream, &mut std::io::sink())?;
        Ok(data)
    }

    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let start = Instant::now();
    std::thread::scope(|scope| {
        let out = scope.spawn(move || capture(stdout, 2 * 1024 * 1024));
        let err = scope.spawn(move || capture(stderr, 4096));
        let status = loop {
            if let Some(status) = child.try_wait()? {
                break status;
            }
            if start.elapsed() >= Duration::from_secs(timeout_secs) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    "WebM 处理超时",
                ));
            }
            std::thread::sleep(Duration::from_millis(25));
        };
        Ok(std::process::Output {
            status,
            stdout: out.join().unwrap()?,
            stderr: err.join().unwrap()?,
        })
    })
}

pub(super) fn dimensions(path: &Path) -> Option<(u32, u32)> {
    let output = run(
        tool("ffprobe")?
            .args([
                "-protocol_whitelist",
                "file",
                "-f",
                "matroska",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height",
                "-of",
                "csv=p=0",
                "-i",
            ])
            .arg(path),
        120,
    )
    .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = std::str::from_utf8(&output.stdout).ok()?;
    let (width, height) = text.trim().split_once(',')?;
    Some((width.parse().ok()?, height.parse().ok()?))
}

fn ffmpeg() -> AppResult<Command> {
    tool("ffmpeg").ok_or_else(|| {
        AppError::invalid(
            "找不到 FFmpeg，请将 ffmpeg.exe 放在 PixOwO 程序旁或加入 PATH，或改用 GIF",
        )
    })
}

pub(super) fn first_frame(path: &Path) -> AppResult<image::DynamicImage> {
    let output = run(
        ffmpeg()?
            .args(["-protocol_whitelist", "file", "-f", "matroska", "-i"])
            .arg(path)
            .args([
                "-map",
                "0:v:0",
                "-frames:v",
                "1",
                "-vf",
                "scale=400:400:force_original_aspect_ratio=decrease",
                "-f",
                "image2pipe",
                "-c:v",
                "png",
                "pipe:1",
            ]),
        120,
    )?;
    image::load_from_memory(&output.stdout).map_err(|_| AppError::invalid("无法读取 WebM 首帧"))
}

/// 只将元数据引用的帧写到独立目录，使用本地生成的文件名。
pub(super) fn encode(zip: &Path, frames: &[UgoiraFrame], work: &Path) -> AppResult<PathBuf> {
    let mut command = ffmpeg()?;
    let mut archive = zip::ZipArchive::new(std::fs::File::open(zip)?)?;
    let mut list = std::fs::File::create(work.join("frames.txt"))?;
    writeln!(list, "ffconcat version 1.0")?;
    let mut dimensions = None;
    for (index, frame) in frames.iter().enumerate() {
        let mut bytes = Vec::new();
        archive
            .by_name(&frame.file)?
            .take(64 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() > 64 * 1024 * 1024 || frame.delay == 0 {
            return Err(AppError::invalid("动图帧过大或时长无效"));
        }
        let decoded =
            image::load_from_memory(&bytes).map_err(|_| AppError::invalid("动图帧损坏"))?;
        let size = (decoded.width(), decoded.height());
        if *dimensions.get_or_insert(size) != size {
            return Err(AppError::invalid("动图各帧尺寸不一致"));
        }
        let name = format!("frame-{index}.png");
        decoded
            .save(work.join(&name))
            .map_err(|e| AppError::io(std::io::Error::other(e)))?;
        writeln!(list, "file {name}\noption framerate 1000")?;
        // 末帧没有下一帧提供结束时间。在最后 1ms 重复末帧，保留完整停留时间。
        let last = index + 1 == frames.len();
        let delay = frame.delay - u64::from(last);
        if delay > 0 {
            writeln!(list, "duration {}.{:03}", delay / 1000, delay % 1000)?;
            if last {
                writeln!(list, "file {name}\noption framerate 1000")?;
            }
        }
    }
    drop(list);
    let output = run(
        command.current_dir(work).args([
            "-nostdin",
            "-f",
            "concat",
            "-safe",
            "0",
            "-protocol_whitelist",
            "file",
            "-i",
            "frames.txt",
            "-an",
            "-fps_mode",
            "vfr",
            "-enc_time_base",
            "1:1000",
            "-c:v",
            "libvpx-vp9",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "24",
            "-b:v",
            "0",
            "-threads",
            "4",
            "-row-mt",
            "1",
            "-cpu-used",
            "4",
            "-f",
            "webm",
            "video.part",
        ]),
        1800,
    )?;
    let path = work.join("video.part");
    if !output.status.success() || path.metadata()?.len() == 0 {
        let error = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::internal(format!(
            "WebM 编码失败：{}",
            error.chars().take(300).collect::<String>()
        )));
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "需要带 libvpx 的 FFmpeg 和 ffprobe"]
    fn webm_preserves_variable_timing_and_cover() {
        let work = tempfile::Builder::new()
            .prefix("动图 test ")
            .tempdir()
            .unwrap();
        let archive = work.path().join("frames.zip");
        let mut writer = zip::ZipWriter::new(std::fs::File::create(&archive).unwrap());
        let frames: Vec<_> = [83, 117, 41, 499]
            .into_iter()
            .enumerate()
            .map(|(index, delay)| {
                let file = format!("{}.png", 4 - index);
                let pixels =
                    image::RgbImage::from_pixel(65, 63, image::Rgb([255 - index as u8 * 70, 0, 0]));
                let mut buffer = std::io::Cursor::new(Vec::new());
                pixels
                    .write_to(&mut buffer, image::ImageFormat::Png)
                    .unwrap();
                writer
                    .start_file(&file, zip::write::SimpleFileOptions::default())
                    .unwrap();
                writer.write_all(buffer.get_ref()).unwrap();
                UgoiraFrame { file, delay }
            })
            .collect();
        writer.finish().unwrap();
        let video = encode(&archive, &frames, work.path()).unwrap();
        assert_eq!(dimensions(&video), Some((65, 63)));
        let cover = first_frame(&video).unwrap().to_rgb8();
        assert!(cover.get_pixel(0, 0)[0] > 240);
        let output = tool("ffprobe")
            .unwrap()
            .args([
                "-show_entries",
                "frame=pts_time:format=duration",
                "-of",
                "json",
                "-i",
            ])
            .arg(video)
            .output()
            .unwrap();
        let info: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        let pts: Vec<_> = info["frames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|frame| frame["pts_time"].as_str().unwrap())
            .collect();
        assert_eq!(
            pts,
            ["0.000000", "0.083000", "0.200000", "0.241000", "0.739000"]
        );
        assert_eq!(info["format"]["duration"], "0.740000");
    }
}
