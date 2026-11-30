Pod::Spec.new do |s|
  s.name           = 'PhixrVideo'
  s.version        = '1.0.0'
  s.summary        = 'Cuts a video to the part that was chosen'
  s.description    = 'Cuts a video to the part that was chosen'
  s.license        = 'UNLICENSED'
  s.author         = 'Phixr'
  s.homepage       = 'https://joinphixr.com'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
