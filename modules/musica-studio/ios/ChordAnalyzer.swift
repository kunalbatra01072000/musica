import Accelerate
import Foundation

/// Chords for Guitar mode (src/guitar/analyze.ts). A constant-Q spectrogram like librosa.cqt
/// (144 bins, 24 per octave from C1, hop 2048 at 22.05 kHz: BTC's front end), then either the BTC
/// chord model (ONNX, 25 classes: 12 major, 12 minor, no chord) or, without the model, a 12-bin
/// chroma for the template fallback. Writes frames × classes float32 (little endian) to `out`.
/// Mirrors ChordAnalyzer.kt.
enum ChordAnalyzer {
  static let rate = 22050
  static let hop = 2048
  static let bins = 144
  static let bpo = 24
  private static let octaves = bins / bpo
  private static let fmin = 32.70319566257483  // C1
  /// BTC's training statistics of the log-CQT.
  private static let mean: Float = -2.2279364109039306
  private static let std: Float = 1.719106559064301
  /// Frames per BTC window.
  private static let windowFrames = 108
  private static let classes = 25

  /// Half-band low-pass (63 taps, Blackman-windowed sinc) used to halve the rate per octave.
  private static let halfband: [Float] = {
    let n = 63
    var h = (0..<n).map { i -> Double in
      let k = Double(i) - Double(n - 1) / 2
      let sinc = k == 0 ? 1.0 : sin(Double.pi * k / 2) / (Double.pi * k / 2)
      let w = 0.42 - 0.5 * cos(2 * Double.pi * Double(i) / Double(n - 1)) + 0.08 * cos(4 * Double.pi * Double(i) / Double(n - 1))
      return sinc / 2 * w
    }
    let s = h.reduce(0, +)
    h = h.map { $0 / s }
    return h.map { Float($0) }
  }()

  private static func decimate(_ x: [Float]) -> [Float] {
    let h = halfband
    let d = h.count / 2
    var out = [Float](repeating: 0, count: (x.count + 1) / 2)
    x.withUnsafeBufferPointer { xp in
      for m in 0..<out.count {
        let n = 2 * m + d
        var s: Float = 0
        for k in 0..<h.count {
          let i = n - k
          if i >= 0 && i < xp.count { s += h[k] * xp[i] }
        }
        out[m] = s
      }
    }
    return out
  }

  /// log |CQT| per frame, row-major [frames × 144], low bins first.
  static func cqt(_ y: [Float], cancelled: () -> Bool) throws -> (data: [Float], frames: Int) {
    let frames = 1 + y.count / hop
    var out = [Float](repeating: 0, count: frames * bins)
    let q = 1.0 / (pow(2.0, 1.0 / Double(bpo)) - 1)
    var x = y
    var sr = Double(rate)
    var hopO = hop
    for level in 0..<octaves {
      let lo = bins - (level + 1) * bpo
      // librosa scales each halving of the rate by sqrt(2).
      let gain = Double(level) * log(2.0) / 2
      for b in 0..<bpo {
        if cancelled() { throw StudioError("Cancelled") }
        let f = fmin * pow(2.0, Double(lo + b) / Double(bpo))
        let n = Int(ceil(q * sr / f))
        var re = [Float](repeating: 0, count: n)
        var im = [Float](repeating: 0, count: n)
        var l1 = 0.0
        for j in 0..<n {
          let w = 0.5 - 0.5 * cos(2 * Double.pi * Double(j) / Double(n - 1))
          let t = Double(j) - Double(n - 1) / 2
          let ph = 2 * Double.pi * f * t / sr
          re[j] = Float(w * cos(ph))
          im[j] = Float(w * sin(ph))
          l1 += w
        }
        let scale = sqrt(Double(n)) / l1
        let half = n / 2
        x.withUnsafeBufferPointer { xp in
          re.withUnsafeBufferPointer { rp in
            im.withUnsafeBufferPointer { ip in
              for fr in 0..<frames {
                let start = fr * hopO - half
                let j0 = max(0, -start)
                let j1 = min(n, xp.count - start)
                var sr0: Float = 0
                var si0: Float = 0
                if j1 > j0 {
                  let len = vDSP_Length(j1 - j0)
                  vDSP_dotpr(xp.baseAddress! + start + j0, 1, rp.baseAddress! + j0, 1, &sr0, len)
                  vDSP_dotpr(xp.baseAddress! + start + j0, 1, ip.baseAddress! + j0, 1, &si0, len)
                }
                let mag = sqrt(Double(sr0 * sr0 + si0 * si0)) * scale
                out[fr * bins + lo + b] = Float(log(mag + 1e-6) + gain)
              }
            }
          }
        }
      }
      if level < octaves - 1 {
        x = decimate(x)
        sr /= 2
        hopO /= 2
      }
    }
    return (out, frames)
  }

  static func run(
    input: URL, out: URL, model: URL?, cancelled: () -> Bool, progress: (Double) -> Void
  ) throws -> (frames: Int, classes: Int) {
    let audio = try AudioIO.read(url: input, rate: Double(rate), channels: 1)
    let y = audio.channels.first ?? []
    if y.isEmpty { throw StudioError("No audio found") }
    progress(0.1)
    let (logC, frames) = try cqt(y, cancelled: cancelled)
    progress(0.6)
    try FileManager.default.createDirectory(at: out.deletingLastPathComponent(), withIntermediateDirectories: true)
    guard let model, FileManager.default.fileExists(atPath: model.path) else {
      // Fallback: chroma (12 pitch classes) from the CQT magnitudes.
      var chroma = [Float](repeating: 0, count: frames * 12)
      for fr in 0..<frames {
        for b in 0..<bins { chroma[fr * 12 + (b / 2) % 12] += Float(exp(Double(logC[fr * bins + b]))) }
      }
      try write(chroma, to: out)
      progress(1)
      return (frames, 12)
    }
    let threads = Int32(max(1, min(4, ProcessInfo.processInfo.activeProcessorCount / 2)))
    let session = try MusicaOrt(modelPath: model.path, threads: threads)
    var err: NSError?
    var probs = [Float](repeating: 0, count: frames * classes)
    var window = [Float](repeating: 0, count: windowFrames * bins)
    var logits = [Float](repeating: 0, count: windowFrames * classes)
    var start = 0
    while start < frames {
      if cancelled() { throw StudioError("Cancelled") }
      for i in 0..<window.count { window[i] = 0 }
      let len = min(windowFrames, frames - start)
      for i in 0..<len {
        for b in 0..<bins { window[i * bins + b] = (logC[(start + i) * bins + b] - mean) / std }
      }
      let got = session.runInput(
        window, inputCount: window.count, shape: [1, NSNumber(value: windowFrames), NSNumber(value: bins)],
        inputName: "cqt", outputName: "logits", output: &logits, outputCount: logits.count, error: &err)
      if got < 0 { throw err ?? StudioError("The chord model failed") }
      for i in 0..<len {
        var mx = -Float.infinity
        for c in 0..<classes { mx = max(mx, logits[i * classes + c]) }
        var sum: Float = 0
        for c in 0..<classes {
          let e = Foundation.exp(logits[i * classes + c] - mx)
          probs[(start + i) * classes + c] = e
          sum += e
        }
        for c in 0..<classes { probs[(start + i) * classes + c] /= sum }
      }
      start += windowFrames
      progress(0.6 + 0.4 * min(1, Double(start) / Double(frames)))
    }
    try write(probs, to: out)
    return (frames, classes)
  }

  private static func write(_ data: [Float], to url: URL) throws {
    let bytes = data.withUnsafeBufferPointer { Data(buffer: $0) }  // little endian on iOS
    try bytes.write(to: url)
  }
}
