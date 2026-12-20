Pod::Spec.new do |s|
  s.name           = 'MusicaStudio'
  s.version        = '1.0.0'
  s.summary        = 'Karaoke studio for musica'
  s.description    = 'Vocal separation (ONNX Runtime), a live karaoke engine with key change, effects and recording, and offline mixing.'
  s.author         = ''
  s.homepage       = 'https://github.com/kunalbatra01072000/musica'
  s.license        = { :type => 'MIT' }
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'

  # ONNX Runtime's CocoaPods archives are no longer downloadable, so CI unpacks the iOS
  # xcframework from the official NuGet package into vendor/ (see .github/workflows/ios.yml).
  s.vendored_frameworks = 'vendor/onnxruntime.xcframework'
  s.weak_frameworks = 'CoreML'
  s.frameworks = 'CoreFoundation', 'Foundation', 'Network', 'Security', 'SystemConfiguration', 'UIKit', 'UserNotifications'
  s.libraries = 'c++'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17',
    'HEADER_SEARCH_PATHS' => '"${PODS_TARGET_SRCROOT}/vendor/Headers"'
  }

  s.source_files = "*.{h,m,mm,swift}"
  s.public_header_files = "MusicaOrt.h"
end
