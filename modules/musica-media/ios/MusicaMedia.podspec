Pod::Spec.new do |s|
  s.name           = 'MusicaMedia'
  s.version        = '1.0.0'
  s.summary        = 'Audio decoding and Wi-Fi transfer for musica'
  s.description    = 'Decodes audio to 16 kHz mono PCM for on-device analysis, runs a small LAN upload server and keeps the player AirPlay-ready (long-form audio session, AirPlay button).'
  s.author         = ''
  s.homepage       = 'https://github.com/kunalbatra01072000/musica'
  s.license        = { :type => 'MIT' }
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AVFoundation', 'AVKit'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,swift}"
end
