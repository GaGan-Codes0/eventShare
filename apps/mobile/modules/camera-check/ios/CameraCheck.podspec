Pod::Spec.new do |s|
  s.name           = 'CameraCheck'
  s.version        = '1.0.0'
  s.summary        = 'Whether the system photo screen has a camera to open'
  s.license        = 'UNLICENSED'
  s.author         = 'Klyra'
  s.homepage       = 'https://klyra.co.in'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'UIKit'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
