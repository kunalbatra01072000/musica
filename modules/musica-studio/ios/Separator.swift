import Foundation
import onnxruntime_objc

/// Splits a song into vocals and instrumental with the HT-Demucs vocals model (ONNX).
/// The model takes 7.8 s stereo segments at 44.1 kHz; segments overlap by a quarter and are
/// cross-faded. The instrumental is the song minus the vocals, so the music stays untouched.
final class Separator {
  static let rate = 44100.0
  static let segment = 343_980
  private static let vocalsStem = 3

  private let lock = NSLock()
  private var cancelled = false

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

    let env = try ORTEnv(loggingLevel: ORTLoggingLevel.warning)
    let options = try ORTSessionOptions()
    try options.setGraphOptimizationLevel(.all)
    try options.setIntraOpNumThreads(Int32(max(2, min(6, ProcessInfo.processInfo.activeProcessorCount))))
    let session = try ORTSession(env: env, modelPath: model.path, sessionOptions: options)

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
    guard let inputData = NSMutableData(length: 2 * seg * MemoryLayout<Float>.size) else {
      throw StudioError("Out of memory")
    }
    let shape: [NSNumber] = [1, 2, NSNumber(value: seg)]

    for i in 0..<chunks {
      if isCancelled { throw StudioError("Cancelled") }
      let start = i * stride
      let end = min(start + seg, total)
      let len = end - start
      let inPtr = inputData.mutableBytes.assumingMemoryBound(to: Float.self)
      inPtr.initialize(repeating: 0, count: 2 * seg)
      for c in 0..<2 {
        mix.channels[c].withUnsafeBufferPointer { src in
          (inPtr + c * seg).update(from: src.baseAddress! + start, count: len)
        }
      }
      let tensor = try ORTValue(tensorData: inputData, elementType: .float, shape: shape)
      let outputs = try autoreleasepool {
        try session.run(withInputs: ["mix": tensor], outputNames: ["stems"], runOptions: nil)
      }
      guard let stems = outputs["stems"] else { throw StudioError("The model returned nothing") }
      let data = try stems.tensorData()
      let needed = (Self.vocalsStem + 1) * 2 * seg * MemoryLayout<Float>.size
      if data.length < needed { throw StudioError("Unexpected model output") }
      let outPtr = data.bytes.assumingMemoryBound(to: Float.self)
      for c in 0..<2 {
        let base = (Self.vocalsStem * 2 + c) * seg
        vocals[c].withUnsafeMutableBufferPointer { v in
          window.withUnsafeBufferPointer { w in
            for j in 0..<len { v[start + j] += outPtr[base + j] * w[j] }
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
