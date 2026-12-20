import AVFoundation
import Foundation

struct StudioError: LocalizedError, CustomStringConvertible {
  let description: String
  init(_ d: String) { description = d }
  var errorDescription: String? { description }

  static func message(_ error: Error) -> String {
    if let e = error as? StudioError { return e.description }
    let ns = error as NSError
    return "\(ns.localizedDescription) (\(ns.domain) \(ns.code))"
  }
}

/// Planar float audio held in memory.
struct Planar {
  var channels: [[Float]]
  let rate: Double
  var frames: Int { channels.first?.count ?? 0 }
}

enum AudioIO {
  /// Decodes a whole file to planar float at `rate` with `channels` (1 or 2); mono is duplicated to stereo.
  static func read(url: URL, rate: Double, channels: Int) throws -> Planar {
    let file = try AVAudioFile(forReading: url)
    let inFormat = file.processingFormat
    if inFormat.channelCount == 0 || file.length == 0 { throw StudioError("No audio found") }
    let decodeChannels = AVAudioChannelCount(min(channels, Int(inFormat.channelCount)))
    guard let outFormat = AVAudioFormat(
      commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: decodeChannels, interleaved: false),
      let converter = AVAudioConverter(from: inFormat, to: outFormat)
    else { throw StudioError("Unsupported audio format") }
    converter.downmix = decodeChannels < inFormat.channelCount

    let expected = Int(Double(file.length) * rate / inFormat.sampleRate) + 4096
    var out = [[Float]](repeating: [], count: Int(decodeChannels))
    for c in out.indices { out[c].reserveCapacity(expected) }
    let chunk: AVAudioFrameCount = 32768
    let outCapacity = AVAudioFrameCount(Double(chunk) * rate / inFormat.sampleRate) + 1024
    var readError: Error?
    while true {
      guard let outBuffer = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: outCapacity) else { break }
      var convError: NSError?
      let status = converter.convert(to: outBuffer, error: &convError) { _, inputStatus in
        let left = file.length - file.framePosition
        guard left > 0, let inBuffer = AVAudioPCMBuffer(pcmFormat: inFormat, frameCapacity: chunk) else {
          inputStatus.pointee = .endOfStream
          return nil
        }
        do {
          try file.read(into: inBuffer, frameCount: AVAudioFrameCount(min(AVAudioFramePosition(chunk), left)))
        } catch {
          readError = error
          inputStatus.pointee = .endOfStream
          return nil
        }
        inputStatus.pointee = inBuffer.frameLength > 0 ? .haveData : .endOfStream
        return inBuffer.frameLength > 0 ? inBuffer : nil
      }
      if let e = convError { throw e }
      let n = Int(outBuffer.frameLength)
      if n > 0, let data = outBuffer.floatChannelData {
        for c in out.indices { out[c].append(contentsOf: UnsafeBufferPointer(start: data[c], count: n)) }
      }
      if status == .endOfStream || status == .error { break }
    }
    // A damaged last frame (common in downloaded MP3s) fails to read, often without an NSError,
    // because the file's length counts it: that's just the end of the song.
    if readError != nil {
      let decoded = out.first?.count ?? 0
      if Double(decoded) < Double(expected - 4096) * 0.9 {
        throw StudioError("Couldn't read this song's audio (the file may be damaged)")
      }
    }
    if channels == 2 && out.count == 1 { out.append(out[0]) }
    return Planar(channels: out, rate: rate)
  }

  /// Writes planar float audio as AAC (.m4a) at `bitrate` bits/s.
  static func writeAac(_ audio: Planar, to url: URL, bitrate: Int) throws {
    try? FileManager.default.removeItem(at: url)
    try write(audio, url: url, bitrate: bitrate)
    let size = (try FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.intValue ?? 0
    if size == 0 { throw StudioError("Nothing was written") }
  }

  /// Separate function so the file is released (and finalised) before it's checked.
  private static func write(_ audio: Planar, url: URL, bitrate: Int) throws {
    let channels = AVAudioChannelCount(audio.channels.count)
    let settings: [String: Any] = [
      AVFormatIDKey: kAudioFormatMPEG4AAC,
      AVSampleRateKey: audio.rate,
      AVNumberOfChannelsKey: channels,
      AVEncoderBitRateKey: bitrate,
      AVEncoderAudioQualityKey: AVAudioQuality.max.rawValue,
    ]
    let file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
    let chunk = 32768
    guard let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(chunk)) else {
      throw StudioError("Couldn't allocate audio buffer")
    }
    var pos = 0
    while pos < audio.frames {
      let n = min(chunk, audio.frames - pos)
      guard let data = buffer.floatChannelData else { break }
      for c in 0..<Int(channels) {
        audio.channels[c].withUnsafeBufferPointer { src in
          data[c].update(from: src.baseAddress! + pos, count: n)
        }
      }
      buffer.frameLength = AVAudioFrameCount(n)
      try file.write(from: buffer)
      pos += n
    }
  }
}

/// YIN pitch detection (de Cheveigné & Kawahara), for singing.
enum Yin {
  /// Fundamental frequency in Hz of `count` samples at `rate`, or 0 when unvoiced / too quiet.
  static func pitch(_ x: UnsafePointer<Float>, count n: Int, rate: Double, threshold: Float = 0.15) -> Float {
    let w = n / 2
    let tauMin = max(2, Int(rate / 1100))
    let tauMax = min(w - 2, Int(rate / 70))
    if tauMax <= tauMin { return 0 }
    var energy: Float = 0
    for i in 0..<n { energy += x[i] * x[i] }
    if sqrt(energy / Float(n)) < 0.01 { return 0 }

    var d = [Float](repeating: 0, count: tauMax + 2)
    for tau in 1...(tauMax + 1) {
      var s: Float = 0
      for j in 0..<w {
        let diff = x[j] - x[j + tau]
        s += diff * diff
      }
      d[tau] = s
    }
    // Cumulative mean normalised difference.
    var running: Float = 0
    var cmnd = [Float](repeating: 1, count: tauMax + 2)
    for tau in 1...(tauMax + 1) {
      running += d[tau]
      cmnd[tau] = running > 0 ? d[tau] * Float(tau) / running : 1
    }
    var tau = tauMin
    while tau <= tauMax {
      if cmnd[tau] < threshold {
        while tau + 1 <= tauMax && cmnd[tau + 1] < cmnd[tau] { tau += 1 }
        break
      }
      tau += 1
    }
    if tau > tauMax { return 0 }
    // Parabolic interpolation around the minimum.
    let a = cmnd[tau - 1], b = cmnd[tau], c = cmnd[tau + 1]
    let denom = a + c - 2 * b
    let shift = denom != 0 ? (a - c) / (2 * denom) : 0
    let period = Float(tau) + max(-1, min(1, shift))
    return period > 0 ? Float(rate) / period : 0
  }

  /// Pitch every `hop` samples over a whole signal (window 1024 at 16 kHz).
  static func track(_ x: [Float], rate: Double, hop: Int, window: Int = 1024) -> [Float] {
    if x.count < window { return [] }
    var out: [Float] = []
    out.reserveCapacity(x.count / hop + 1)
    x.withUnsafeBufferPointer { p in
      var start = 0
      while start + window <= x.count {
        out.append(pitch(p.baseAddress! + start, count: window, rate: rate))
        start += hop
      }
    }
    return out
  }
}
