[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$Serial,
    [switch]$CompileOnly
)

$ErrorActionPreference = 'Stop'
$taskRoot = $PSScriptRoot
$taskRepo = [IO.Path]::GetFullPath((Join-Path $taskRoot '..\..'))
$taskBuild = Join-Path $taskRoot 'build'
$taskRun = Join-Path $taskBuild ([Guid]::NewGuid().ToString('N'))

function Find-AndroidSdk {
    $candidates = @()
    $properties = Join-Path $taskRepo 'local.properties'
    if (Test-Path -LiteralPath $properties) {
        foreach ($line in Get-Content -LiteralPath $properties) {
            if ($line -match '^\s*sdk\.dir\s*=\s*(.+?)\s*$') {
                $candidates += $Matches[1].Replace('\:', ':').Replace('\\', '\').Replace('\ ', ' ')
            }
        }
    }
    if ($env:ANDROID_HOME) { $candidates += $env:ANDROID_HOME }
    if ($env:ANDROID_SDK_ROOT) { $candidates += $env:ANDROID_SDK_ROOT }
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath (Join-Path $candidate 'platforms')) {
            return [IO.Path]::GetFullPath($candidate)
        }
    }
    throw '未找到 Android SDK；请配置 local.properties 的 sdk.dir 或 ANDROID_HOME。'
}

function Find-JavaHome {
    if ($env:JAVA_HOME -and (Test-Path -LiteralPath (Join-Path $env:JAVA_HOME 'bin\javac.exe'))) {
        return $env:JAVA_HOME
    }
    $javaCommand = Get-Command java -ErrorAction SilentlyContinue
    if ($null -ne $javaCommand) {
        # 使用当前 Java 自报的安装目录，避免依赖个人机器的绝对路径或快捷链接位置。
        $oldPreference = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            $settings = & $javaCommand.Source -XshowSettings:properties -version 2>&1
        } finally {
            $ErrorActionPreference = $oldPreference
        }
        foreach ($line in $settings) {
            if ("$line" -match '^\s*java\.home\s*=\s*(.+?)\s*$') {
                $candidate = $Matches[1]
                if (Test-Path -LiteralPath (Join-Path $candidate 'bin\javac.exe')) { return $candidate }
            }
        }
    }
    throw '未找到完整 JDK；请将 JAVA_HOME 指向包含 java、javac 和 jar 的 JDK。'
}

$taskSdk = Find-AndroidSdk
$taskJavaHome = Find-JavaHome
$taskJavac = Join-Path $taskJavaHome 'bin\javac.exe'
$taskJar = Join-Path $taskJavaHome 'bin\jar.exe'
foreach ($tool in @($taskJavac, $taskJar, (Join-Path $taskJavaHome 'bin\java.exe'))) {
    if (!(Test-Path -LiteralPath $tool)) { throw "JDK 工具不存在：$tool" }
}

$taskPlatform = Get-ChildItem -LiteralPath (Join-Path $taskSdk 'platforms') -Directory |
    Where-Object { $_.Name -match '^android-\d+$' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'android.jar')) } |
    Sort-Object { [int]($_.Name -replace '^android-', '') } -Descending |
    Select-Object -First 1
if ($null -eq $taskPlatform) { throw 'Android SDK 中没有已安装的正式平台 android.jar。' }
$taskAndroidJar = Join-Path $taskPlatform.FullName 'android.jar'
$taskBuildTools = Get-ChildItem -LiteralPath (Join-Path $taskSdk 'build-tools') -Directory |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'd8.bat')) } |
    Sort-Object { [version]$_.Name } -Descending |
    Select-Object -First 1
if ($null -eq $taskBuildTools) { throw 'Android SDK 中没有包含 d8 的正式版 build-tools。' }

New-Item -ItemType Directory -Path (Join-Path $taskRun 'classes'), (Join-Path $taskRun 'dex') -Force | Out-Null
$taskSources = @(
    (Join-Path $taskRepo 'app\src\com\flynn\launcher\TouchPacket.java'),
    (Join-Path $taskRoot 'src\com\flynn\launcher\NativeTouchRegression.java')
)
$taskClassJar = Join-Path $taskRun 'classes.jar'
$taskDexJar = Join-Path $taskRun 'native-touch-tests.jar'
$taskPreviousJavaHome = $env:JAVA_HOME
$taskPreviousConsoleEncoding = [Console]::OutputEncoding
$taskRemote = $null
$taskAdb = Join-Path $taskSdk 'platform-tools\adb.exe'
try {
    $env:JAVA_HOME = $taskJavaHome
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    Write-Output '正在编译生产触摸协议与原生回归测试。'
    & $taskJavac '-J-Dfile.encoding=UTF-8' '-Xlint:-options' -encoding UTF-8 -source 8 -target 8 -cp $taskAndroidJar -d (Join-Path $taskRun 'classes') $taskSources
    if ($LASTEXITCODE -ne 0) { throw '原生触控测试 Java 编译失败。' }
    & $taskJar cf $taskClassJar -C (Join-Path $taskRun 'classes') .
    if ($LASTEXITCODE -ne 0) { throw '原生触控测试类打包失败。' }
    & (Join-Path $taskBuildTools.FullName 'd8.bat') --lib $taskAndroidJar --min-api 26 --output (Join-Path $taskRun 'dex') $taskClassJar
    if ($LASTEXITCODE -ne 0) { throw '原生触控测试 DEX 转码失败。' }
    & $taskJar cf $taskDexJar -C (Join-Path $taskRun 'dex') classes.dex
    if ($LASTEXITCODE -ne 0) { throw '原生触控测试 DEX 打包失败。' }
    if ($CompileOnly) {
        Write-Output "原生触控测试已编译；未连接设备：$taskDexJar"
        return
    }
    if (!(Test-Path -LiteralPath $taskAdb)) { throw 'Android SDK 中没有 platform-tools/adb.exe。' }
    $state = & $taskAdb -s $Serial get-state
    if ($LASTEXITCODE -ne 0 -or "$state".Trim() -ne 'device') { throw "指定设备不可用：$Serial" }
    $taskRemote = '/data/local/tmp/flynn-native-touch-' + [Guid]::NewGuid().ToString('N') + '.jar'
    & $taskAdb -s $Serial push $taskDexJar $taskRemote
    if ($LASTEXITCODE -ne 0) { throw '原生触控测试上传失败。' }
    Write-Output "正在指定设备 $Serial 上验证原生触摸协议；测试不注入窗口事件。"
    $result = & $taskAdb -s $Serial shell "CLASSPATH=$taskRemote app_process / com.flynn.launcher.NativeTouchRegression" 2>&1
    $runExit = $LASTEXITCODE
    $result | ForEach-Object { Write-Output "$_" }
    if ($runExit -ne 0 -or ($result -join "`n") -notmatch '原生触控协议回归通过：7 组') {
        throw '原生触控协议回归失败；请检查上方断言输出。'
    }
} finally {
    $env:JAVA_HOME = $taskPreviousJavaHome
    [Console]::OutputEncoding = $taskPreviousConsoleEncoding
    if ($null -ne $taskRemote -and (Test-Path -LiteralPath $taskAdb)) {
        & $taskAdb -s $Serial shell rm -f $taskRemote | Out-Null
    }
}
