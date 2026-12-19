<#
  Builds musica for Android locally on Windows and installs it on a running emulator/phone.

  Usage:   powershell -ExecutionPolicy Bypass -File scripts\android-local.ps1 [-Abi x86_64|arm64-v8a] [-NoInstall]

  Needs (all free, user-level): Node, JDK 17, Android SDK with platform 37, build-tools 37,
  NDK 27.1.12297006 and CMake 4.2+ (sdkmanager "cmake;4.4.5"). See docs/INSTALL.md.

  Windows' 260-character path limit breaks React Native's C++ build unless "long paths" is enabled
  (admin). This script avoids that without admin: it builds with CMake 4.x and gives every object
  file a short hashed name (OBJECT_NAME) so paths stay short.
#>
param(
  [ValidateSet('x86_64', 'arm64-v8a')] [string]$Abi = 'x86_64',
  [switch]$NoInstall
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

# --- Toolchain discovery ---
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:LOCALAPPDATA\Android\Sdk" }
if (-not (Test-Path $sdk)) { throw "Android SDK not found at $sdk" }
if (-not $env:JAVA_HOME) {
  $jdk = Get-ChildItem "$env:LOCALAPPDATA\Programs\jdk" -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($jdk) { $env:JAVA_HOME = $jdk.FullName } else { throw 'Set JAVA_HOME to a JDK 17' }
}
$cmake = Get-ChildItem "$sdk\cmake" -Directory -ErrorAction SilentlyContinue |
  Where-Object { [version]$_.Name -ge [version]'4.2' } | Sort-Object { [version]$_.Name } | Select-Object -Last 1
if (-not $cmake) { throw 'Install CMake 4.2+: sdkmanager "cmake;4.4.5"' }
$env:ANDROID_HOME = $sdk
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
$env:NODE_ENV = 'production'
# Some libraries still declare cmake_minimum_required < 3.5, which CMake 4 rejects by default.
$env:CMAKE_POLICY_VERSION_MINIMUM = '3.5'

Set-Location $root
Write-Host '> expo prebuild' -ForegroundColor Cyan
$env:CI = '1'
npx expo prebuild --platform android --no-install --clean | Out-Host
if ($LASTEXITCODE) { throw 'prebuild failed' }

# --- Short object names (see header) ---
Copy-Item "$PSScriptRoot\shorten-objects.cmake" "$root\android\app\shorten-objects.cmake" -Force
$gradle = "$root\android\app\build.gradle"
$g = Get-Content $gradle -Raw
$marker = 'buildConfigField "String", "REACT_NATIVE_RELEASE_LEVEL"'
if (-not $g.Contains('shorten-objects.cmake')) {
  $inject = 'externalNativeBuild { cmake { arguments "-DCMAKE_PROJECT_INCLUDE=${projectDir.absolutePath.replace(''\\'', ''/'')}/shorten-objects.cmake" } }'
  $g = $g.Replace($marker, "$inject`n        $marker")
  Set-Content $gradle $g -NoNewline
}
$esc = { param($p) $p.Replace('\', '\\').Replace(':', '\:') }
"sdk.dir=$(& $esc $sdk)`ncmake.dir=$(& $esc $cmake.FullName)" | Set-Content "$root\android\local.properties" -Encoding ascii
Add-Content "$root\android\gradle.properties" "`norg.gradle.jvmargs=-Xmx6g -XX:MaxMetaspaceSize=1g"

# --- Build ---
Write-Host "> gradle assembleRelease ($Abi, CMake $($cmake.Name))" -ForegroundColor Cyan
Set-Location "$root\android"
.\gradlew.bat assembleRelease "-PreactNativeArchitectures=$Abi" --console=plain
if ($LASTEXITCODE) { throw 'gradle build failed' }
$apk = "$root\android\app\build\outputs\apk\release\app-release.apk"
Write-Host "APK: $apk" -ForegroundColor Green

if (-not $NoInstall) {
  $adb = "$sdk\platform-tools\adb.exe"
  & $adb install -r $apk
  $pkg = if ($env:MUSICA_BUNDLE_ID) { $env:MUSICA_BUNDLE_ID } else { 'com.musica.player' }
  & $adb shell monkey -p $pkg -c android.intent.category.LAUNCHER 1 | Out-Null
}
