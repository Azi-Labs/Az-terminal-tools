# Windows 安装向导只接收固定尺寸的 BMP。更换 app-icon.png 后运行
# npm run tauri -- icon app-icon.png，再从项目根目录运行 .\scripts\installer-art.ps1。
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$icons = Join-Path $PSScriptRoot '../src-tauri/icons'
$output = [IO.Directory]::CreateDirectory((Join-Path $icons 'windows')).FullName

function Write-InstallerBitmap([string]$Name, [int]$Width, [int]$Height, [switch]$Header) {
    $bitmap = [Drawing.Bitmap]::new($Width, $Height, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.Clear([Drawing.Color]::White)
        $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        if ($Header) {
            # 左边留给向导标题。
            $graphics.DrawImage($badge, ($Width - 62), 5, 48, 48)
        } else {
            # WiX 的正文覆盖在右侧白底上，NSIS 单独加载左侧栏。
            $band = [Drawing.Rectangle]::new(0, 0, 164, $Height)
            $start = [Drawing.ColorTranslator]::FromHtml('#e2e9ff')
            $end = [Drawing.ColorTranslator]::FromHtml('#b4aff6')
            $wash = [Drawing.Drawing2D.LinearGradientBrush]::new($band, $start, $end, [single]67)
            try { $graphics.FillRectangle($wash, $band) } finally { $wash.Dispose() }
            $graphics.DrawImage($badge, 16, 81, 132, 132)
        }
        $bitmap.Save((Join-Path $output $Name), [Drawing.Imaging.ImageFormat]::Bmp)
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}

$badge = [Drawing.Image]::FromFile((Join-Path $icons '128x128@2x.png'))
try {
    Write-InstallerBitmap 'wix-banner.bmp' 493 58 -Header
    Write-InstallerBitmap 'wix-dialog.bmp' 493 312
    Write-InstallerBitmap 'nsis-header.bmp' 150 57 -Header
    Write-InstallerBitmap 'nsis-sidebar.bmp' 164 314
} finally {
    $badge.Dispose()
}
