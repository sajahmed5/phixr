import AVFoundation
import ExpoModulesCore

/// Cuts a video to the part that was chosen. Nothing is re-encoded (the compressor does
/// that next), so it takes a second or two and loses no quality.
public class PhixrVideoModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PhixrVideo")

    AsyncFunction("trim") { (source: URL, startMs: Double, endMs: Double, promise: Promise) in
      let asset = AVURLAsset(url: source, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
      guard let export = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetPassthrough) else {
        promise.reject("ERR_TRIM", "This video can't be trimmed.")
        return
      }
      let out = FileManager.default.temporaryDirectory.appendingPathComponent("trim-\(UUID().uuidString).mov")
      let start = CMTime(value: CMTimeValue(startMs), timescale: 1000)
      let end = CMTime(value: CMTimeValue(endMs), timescale: 1000)
      export.outputURL = out
      export.outputFileType = .mov
      export.timeRange = CMTimeRange(start: start, end: end)
      export.exportAsynchronously {
        if export.status == .completed {
          promise.resolve(out.absoluteString)
        } else {
          try? FileManager.default.removeItem(at: out)
          promise.reject("ERR_TRIM", export.error?.localizedDescription ?? "This video can't be trimmed.")
        }
      }
    }
  }
}
