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
  s.dependency 'onnxruntime-objc', '~> 1.30.0'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,swift}"
end
