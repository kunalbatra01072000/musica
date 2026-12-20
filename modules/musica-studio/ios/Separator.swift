import Foundation

/// Splits a song into vocals and instrumental with the HT-Demucs vocals model (ONNX).
/// The model takes 7.8 s stereo segments at 44.1 kHz; segments overlap by a quarter and are
/// cross-faded. The instrumental is the song minus the vocals, so the music stays untouched.
final class Separator {
  static let rate = 44100.0
  static let segment = 343_980
  private static let vocalsStem = 3

  private let lock = NSLock()
  private var cancelled = false

  /// Set by the module while musica is in the background. iOS kills background apps that use
  /// more than 80% of one core over a minute (even while playing audio), so separation then
  /// rests between segments to average about half a core.
  static var inBackground = false
  private static let backgroundCpuShare = 0.5

  /// CPU seconds this process has used so far (all threads).
  private static func cpuTime() -> Double {
    var usage = rusage()
    getrusage(RUSAGE_SELF, &usage)
    let user = Double(usage.ru_utime.tv_sec) + Double(usage.ru_utime.tv_usec) / 1e6
    let system = Double(usage.ru_stime.tv_sec) + Double(usage.ru_stime.tv_usec) / 1e6
    return user + system
  }

  func cancel() {
    lock.lock()
    cancelled = true
    lock.unlock()
  }

  private var isCancelled: Bool {
    lock.lock()
    defer { lock.unlock() }
    return cancelled
  }

  func run(
    input: URL, outDir: URL, model: URL, progress: (Double) -> Void
  ) throws -> (vocals: URL, instrumental: URL, duration: Double) {
    let mix = try AudioIO.read(url: input, rate: Self.rate, channels: 2)
    let total = mix.frames
    if total == 0 { throw StudioError("No audio found") }

    let threads = Int32(max(2, min(6, ProcessInfo.processInfo.activeProcessorCount)))
    let session = try MusicaOrt(modelPath: model.path, threads: threads)

    let seg = Self.segment
    let transition = seg / 4
    let stride = seg - transition
    let chunks = max(1, (total + stride - 1) / stride)
    var window = [Float](repeating: 1, count: seg)
    for i in 0..<transition {
      let f = Float(i) / Float(transition - 1)
      window[i] = f
      window[seg - 1 - i] = f
    }

    var vocals = [[Float]](repeating: [Float](repeating: 0, count: total), count: 2)
    var weight = [Float](repeating: 0, count: total)
    var inputData = [Float](repeating: 0, count: 2 * seg)
    // The model returns all four Demucs stems; only the vocals are used.
    var stems = [Float](repeating: 0, count: (Self.vocalsStem + 1) * 2 * seg)
    let shape: [NSNumber] = [1, 2, NSNumber(value: seg)]

    for i in 0..<chunks {
      if isCancelled { throw StudioError("Cancelled") }
      let cpuStart = Self.cpuTime()
      let wallStart = Date()
      defer {
        if Self.inBackground {
          let cpu = Self.cpuTime() - cpuStart
          let rest = cpu / Self.backgroundCpuShare - Date().timeIntervalSince(wallStart)
          if rest > 0 { Thread.sleep(forTimeInterval: min(rest, 60)) }
        }
      }
      let start = i * stride
      let end = min(start + seg, total)
      let len = end - start
      for k in 0..<(2 * seg) { inputData[k] = 0 }
      for c in 0..<2 {
        mix.channels[c].withUnsafeBufferPointer { src in
          inputData.withUnsafeMutableBufferPointer { dst in
            (dst.baseAddress! + c * seg).update(from: src.baseAddress! + start, count: len)
          }
        }
      }
      let copied = try autoreleasepool { () -> Int in
        try inputData.withUnsafeBufferPointer { inBuf in
          try stems.withUnsafeMutableBufferPointer { outBuf in
            var err: NSError?
            let n = session.runInput(
              inBuf.baseAddress!, inputCount: 2 * seg, shape: shape, inputName: "mix", outputName: "stems",
              output: outBuf.baseAddress!, outputCount: outBuf.count, error: &err)
            if n < 0 { throw err ?? StudioError("The model failed") }
            return n
          }
        }
      }
      if copied < stems.count { throw StudioError("Unexpected model output") }
      for c in 0..<2 {
        let base = (Self.vocalsStem * 2 + c) * seg
        vocals[c].withUnsafeMutableBufferPointer { v in
          window.withUnsafeBufferPointer { w in
            stems.withUnsafeBufferPointer { out in
              for j in 0..<len { v[start + j] += out[base + j] * w[j] }
            }
          }
        }
      }
      weight.withUnsafeMutableBufferPointer { wt in
        window.withUnsafeBufferPointer { w in
          for j in 0..<len { wt[start + j] += w[j] }
        }
      }
      progress(Double(i + 1) / Double(chunks) * 0.92)
    }

    var instrumental = mix.channels
    for c in 0..<2 {
      for j in 0..<total {
        let v = vocals[c][j] / max(weight[j], 1e-8)
        vocals[c][j] = v
        instrumental[c][j] -= v
      }
    }

    try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
    let vocalsURL = outDir.appendingPathComponent("vocals.m4a")
    let instrumentalURL = outDir.appendingPathComponent("instrumental.m4a")
    try AudioIO.writeAac(Planar(channels: vocals, rate: Self.rate), to: vocalsURL, bitrate: 192_000)
    progress(0.96)
    try AudioIO.writeAac(Planar(channels: instrumental, rate: Self.rate), to: instrumentalURL, bitrate: 256_000)
    progress(1)
    return (vocalsURL, instrumentalURL, Double(total) / Self.rate)
  }
}
