import AVFoundation
import Foundation

/// Writes 16 kHz mono samples as raw float32 LE ("f32") or a 16-bit PCM WAV ("wav").
final class SampleWriter {
  private let handle: FileHandle
  private let wav: Bool
  private(set) var count = 0
  private var pending = Data()

  init(url: URL, wav: Bool) throws {
    FileManager.default.createFile(atPath: url.path, contents: nil)
    handle = try FileHandle(forWritingTo: url)
    self.wav = wav
    if wav { handle.write(Data(count: 44)) }
  }

  func write(_ samples: UnsafePointer<Float>, count n: Int) {
    if wav {
      var ints = [Int16](repeating: 0, count: n)
      for i in 0..<n {
        let v = max(-1, min(1, samples[i]))
        ints[i] = Int16(v * 32767)
      }
      ints.withUnsafeBufferPointer { pending.append(Data(buffer: $0)) }
    } else {
      pending.append(Data(bytes: samples, count: n * MemoryLayout<Float>.size))
    }
    count += n
    if pending.count > 1 << 18 { flush() }
  }

  private func flush() {
    if pending.isEmpty { return }
    handle.write(pending)
    pending.removeAll(keepingCapacity: true)
  }

  func close() {
    flush()
    if wav {
      let dataBytes = UInt32(count * 2)
      var h = Data()
      func u32(_ v: UInt32) { var x = v.littleEndian; h.append(Data(bytes: &x, count: 4)) }
      func u16(_ v: UInt16) { var x = v.littleEndian; h.append(Data(bytes: &x, count: 2)) }
      h.append("RIFF".data(using: .ascii)!)
      u32(36 + dataBytes)
      h.append("WAVE".data(using: .ascii)!)
      h.append("fmt ".data(using: .ascii)!)
      u32(16)
      u16(1)
      u16(1)
      u32(16000)
      u32(32000)
      u16(2)
      u16(16)
      h.append("data".data(using: .ascii)!)
      u32(dataBytes)
      handle.seek(toFileOffset: 0)
      handle.write(h)
    }
    handle.closeFile()
  }
}

enum PcmDecoder {
  struct DecodeError: LocalizedError, CustomStringConvertible {
    let description: String
    var errorDescription: String? { description }
  }

  /// A readable message for any decode error, keeping NSError domain/code for diagnosis.
  static func message(for error: Error) -> String {
    if let e = error as? DecodeError { return e.description }
    let ns = error as NSError
    return "\(ns.localizedDescription) (\(ns.domain) \(ns.code))"
  }

  /// Decodes [start, start + duration) (duration <= 0: to the end) to 16 kHz mono; returns samples written.
  static func decode(url: URL, out: URL, start: Double, duration: Double, format: String) throws -> Int {
    let file = try AVAudioFile(forReading: url)
    let inFormat = file.processingFormat
    let rate = inFormat.sampleRate
    let startFrame = AVAudioFramePosition(max(0, start) * rate)
    if startFrame >= file.length { return 0 }
    file.framePosition = startFrame
    var remaining: AVAudioFramePosition = duration > 0
      ? min(file.length - startFrame, AVAudioFramePosition(duration * rate))
      : file.length - startFrame
    let wanted = Double(remaining) * 16000 / rate

    guard let outFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false),
          let converter = AVAudioConverter(from: inFormat, to: outFormat)
    else { throw DecodeError(description: "Unsupported audio format") }
    converter.downmix = true

    let writer = try SampleWriter(url: out, wav: format == "wav")
    defer { writer.close() }

    let chunk: AVAudioFrameCount = 8192
    let outCapacity = AVAudioFrameCount(Double(chunk) * 16000 / rate) + 1024
    var readError: Error?
    var finished = false

    while !finished {
      guard let outBuffer = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: outCapacity) else { break }
      var convError: NSError?
      let status = converter.convert(to: outBuffer, error: &convError) { _, inputStatus in
        if remaining <= 0 {
          inputStatus.pointee = .endOfStream
          return nil
        }
        let n = AVAudioFrameCount(min(AVAudioFramePosition(chunk), remaining))
        guard let inBuffer = AVAudioPCMBuffer(pcmFormat: inFormat, frameCapacity: n) else {
          inputStatus.pointee = .endOfStream
          return nil
        }
        do {
          try file.read(into: inBuffer, frameCount: n)
        } catch {
          readError = error
          inputStatus.pointee = .endOfStream
          return nil
        }
        if inBuffer.frameLength == 0 {
          remaining = 0
          inputStatus.pointee = .endOfStream
          return nil
        }
        remaining -= AVAudioFramePosition(inBuffer.frameLength)
        inputStatus.pointee = .haveData
        return inBuffer
      }
      if let e = convError { throw e }
      if outBuffer.frameLength > 0, let channels = outBuffer.floatChannelData {
        writer.write(channels[0], count: Int(outBuffer.frameLength))
      }
      if status == .endOfStream || status == .error { finished = true }
    }
    // A damaged last frame (common in downloaded MP3s) fails to read, often without an NSError,
    // because the file's length counts it: that's just the end of the song.
    if readError != nil && Double(writer.count) < wanted * 0.9 {
      throw DecodeError(description: "Couldn't read this song's audio (the file may be damaged)")
    }
    return writer.count
  }
}
