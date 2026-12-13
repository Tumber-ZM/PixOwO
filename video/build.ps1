# Rebuild the PixOwO intro video: music -> frames -> final mp4
# Usage: powershell video/build.ps1 [-Jobs 4]
# (ASCII only, so Windows PowerShell 5.1 reads the file without a BOM)
param(
  [int]$Jobs = 4,
  [string]$Gain = '-1.4dB'   # music gain; final mix is about -15 LUFS
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$out = Join-Path $here 'out'
New-Item -ItemType Directory -Force -Path $out | Out-Null

Write-Host '==> music'
python (Join-Path $here 'make-music.py') (Join-Path $out 'music.wav')

Write-Host "==> frames and encode ($Jobs browsers in parallel)"
node (Join-Path $here 'render.mjs') --jobs $Jobs

Write-Host '==> mux'
$final = Join-Path $here 'PixOwO-intro.mp4'
ffmpeg -y -loglevel error `
  -i (Join-Path $out 'video.mp4') -i (Join-Path $out 'music.wav') `
  -map 0:v -map 1:a -c:v copy -af "volume=$Gain" -c:a aac -b:a 192k `
  -movflags +faststart -shortest $final

ffprobe -v error -show_entries format=duration,size -show_entries stream=codec_name,width,height,r_frame_rate -of default=nw=1 $final
Write-Host "==> done: $final"
