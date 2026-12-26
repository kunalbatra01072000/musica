import AVFoundation
import Foundation
import UIKit

/// Renders a remix plan (src/remix/plan.ts) offline: each clip is time-stretched / key-shifted with
/// WSOLA (grain centres sit exactly on the planned timeline, so beats of overlapping songs stay
/// locked), shaped by its automation (volume, bass, high/low-pass, echo send), summed with the
/// risers and impacts, limited and encoded to AAC. Mirrors RemixRenderer.kt.
enum RemixRenderer {
  static let rate = 44100.0

  final class Lane {
    private let t: [Double]
    private let v: [Double]
    private let log: Bool
    private let fallback: Double
    private var i = 0

    init(_ json: Any?, log: Bool, fallback: Double) {
      let pts = (json as? [[Any]]) ?? []
      t = pts.map { ($0.first as? NSNumber)?.doubleValue ?? 0 }
      v = pts.map {
        let x = ($0.count > 1 ? ($0[1] as? NSNumber)?.doubleValue : nil) ?? fallback
        return log ? Foundation.log(Swift.max(1, x)) : x
      }
      self.log = log
      self.fallback = fallback
    }

    var max: Double { v.isEmpty ? fallback : v.map { log ? exp($0) : $0 }.max()! }

    /// Value at timeline seconds `s`; call with non-decreasing times.
    func at(_ s: Double) -> Double {
      if v.isEmpty { return fallback }
      while i + 1 < t.count && t[i + 1] <= s { i += 1 }
      let y: Double
      if s <= t[0] { y = v[0] } else if i + 1 >= t.count { y = v[v.count - 1] } else {
        let a = t[i], b = t[i + 1]
        y = b > a ? v[i] + (v[i + 1] - v[i]) * (s - a) / (b - a) : v[i + 1]
      }
      return log ? exp(y) : y
    }

    func maxFrom(_ s: Double) -> Double {
      var m = 0.0
      for k in t.indices where t[k] >= s { m = Swift.max(m, log ? exp(v[k]) : v[k]) }
      return m
    }
  }

  /// Playback speed by source position (seconds), linear between points.
  struct RateCurve {
    let x: [Double]
    let y: [Double]

    init(_ json: Any?) {
      let pts = (json as? [[Any]]) ?? []
      x = pts.map { ($0.first as? NSNumber)?.doubleValue ?? 0 }
      y = pts.map { ($0.count > 1 ? ($0[1] as? NSNumber)?.doubleValue : nil) ?? 1 }
    }

    func at(_ s: Double) -> Double {
      if x.isEmpty { return 1 }
      if s <= x[0] { return y[0] }
      for k in 1..<x.count where s <= x[k] {
        return x[k] > x[k - 1] ? y[k - 1] + (y[k] - y[k - 1]) * (s - x[k - 1]) / (x[k] - x[k - 1]) : y[k]
      }
      return y[y.count - 1]
    }
  }

  /// A decoded span of a source file (float stereo at `rate`), frames counted from `offset`.
  final class Span {
    let l: [Float]
    let r: [Float]
    let offset: Int

    init(l: [Float], r: [Float], offset: Int) {
      self.l = l
      self.r = r
      self.offset = offset
    }

    @inline(__always) func get(_ frame: Int, _ ch: Int) -> Float {
      let k = frame - offset
      if k < 0 || k >= l.count { return 0 }
      return ch == 0 ? l[k] : r[k]
    }

    /// Cubic (Catmull-Rom) interpolated sample.
    func at(_ pos: Double, _ ch: Int) -> Float {
      let i = Int(floor(pos))
      let f = Float(pos - Double(i))
      if f == 0 { return get(i, ch) }
      let y0 = get(i - 1, ch), y1 = get(i, ch), y2 = get(i + 1, ch), y3 = get(i + 2, ch)
      let c1 = 0.5 * (y2 - y0)
      let c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3
      let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2)
      return ((c3 * f + c2) * f + c1) * f + y1
    }
  }

  /// WSOLA time-stretch + resampling key shift (see RemixRenderer.kt).
  final class Stretcher {
    static let hop = 1024
    static let n = 2048
    static let seek = 384

    private let src: Span
    private let curve: RateCurve
    private let pitch: Double
    private let window: [Float]
    private var centre: Double
    private var lastStart: Double
    private var tail = [[Float]](repeating: [Float](repeating: 0, count: Stretcher.hop), count: 2)
    private var buf = [[Float]](repeating: [Float](repeating: 0, count: Stretcher.hop), count: 2)
    private var bufPos = Stretcher.hop
    private var ref = [Float](repeating: 0, count: Stretcher.hop / 4)
    private var region = [Float](repeating: 0, count: 2 * Stretcher.seek + Stretcher.hop * 2 + 16)

    init(src: Span, curve: RateCurve, semitones: Double, fromSec: Double) {
      self.src = src
      self.curve = curve
      pitch = pow(2, semitones / 12)
      window = (0..<Stretcher.n).map { Float(0.5 - 0.5 * cos(2 * Double.pi * Double($0) / Double(Stretcher.n))) }
      let from = fromSec * RemixRenderer.rate
      centre = from - Double(Stretcher.hop) * curve.at(fromSec)
      lastStart = centre - Double(Stretcher.hop) * pitch
      grain(lastStart, into: false)
      centre = from
    }

    private func mono(_ pos: Double) -> Float { 0.5 * (src.at(pos, 0) + src.at(pos, 1)) }

    private func grain(_ start: Double, into: Bool) {
      let hop = Stretcher.hop
      for j in 0..<Stretcher.n {
        let p = start + Double(j) * pitch
        let w = window[j]
        if j < hop {
          if into { for c in 0..<2 { buf[c][j] = tail[c][j] + src.at(p, c) * w } }
        } else {
          for c in 0..<2 { tail[c][j - hop] = src.at(p, c) * w }
        }
      }
    }

    private func bestStart() -> Double {
      let hop = Double(Stretcher.hop)
      let seek = Stretcher.seek
      let nominal = centre - hop * pitch
      let target = lastStart + hop * pitch
      for j in ref.indices { ref[j] = mono(target + 4 * Double(j) * pitch) }
      let base = Int(floor(nominal)) - seek
      let steps = ref.indices.map { Int(4 * Double($0) * pitch) }
      let need = Swift.min(2 * seek + steps[steps.count - 1] + 2, region.count)
      for k in 0..<need { region[k] = 0.5 * (src.get(base + k, 0) + src.get(base + k, 1)) }
      var scores = [Double](repeating: -1, count: seek + 1)
      var top = -2.0
      for i in 0...seek {
        let d = 2 * i
        var xy = 0.0
        var yy = 0.0
        for j in ref.indices {
          let k = d + steps[j]
          let y = k < region.count ? Double(region[k]) : 0
          xy += Double(ref[j]) * y
          yy += y * y
        }
        scores[i] = yy > 1e-12 ? xy / yy.squareRoot() : -1
        top = Swift.max(top, scores[i])
      }
      // Of the good fits, the one nearest the exact position (see RemixRenderer.kt).
      var bestD = seek
      var bestDist = Int.max
      for i in 0...seek {
        let s = scores[i]
        let peak = (i == 0 || s >= scores[i - 1]) && (i == seek || s >= scores[i + 1])
        if peak && s >= top - 0.15 * abs(top) {
          let dist = abs(2 * i - seek)
          if dist < bestDist {
            bestDist = dist
            bestD = 2 * i
          }
        }
      }
      return nominal + Double(bestD - seek)
    }

    /// Next output frame.
    func next(_ out: inout (Float, Float)) {
      let hop = Double(Stretcher.hop)
      if bufPos >= Stretcher.hop {
        let r = curve.at(centre / RemixRenderer.rate)
        let identity = pitch == 1 && abs(r - 1) < 1e-9 && abs((centre - hop) - (lastStart + hop)) < 1e-6
        let start = identity ? centre - hop : bestStart()
        grain(start, into: true)
        lastStart = start
        centre += hop * r
        bufPos = 0
      }
      out = (buf[0][bufPos], buf[1][bufPos])
      bufPos += 1
    }
  }

  /// Tape / turntable playback for brakes and spin-backs (see RemixRenderer.kt).
  final class TapeReader {
    private let src: Span
    private let speed: Lane
    private var pos: Double

    init(src: Span, fromSec: Double, speed: Lane) {
      self.src = src
      self.speed = speed
      pos = fromSec * RemixRenderer.rate
    }

    func next(_ sec: Double, _ out: inout (Float, Float)) {
      out = (src.at(pos, 0), src.at(pos, 1))
      pos += speed.at(sec)
    }
  }

  /// Freeverb (Schroeder–Moorer: 8 damped combs, 4 allpasses per channel), shared by all clips.
  final class Reverb {
    private final class Comb {
      private var buf: [Float]
      private var i = 0
      private var store: Float = 0
      init(_ size: Int) { buf = [Float](repeating: 0, count: size) }
      @inline(__always) func process(_ x: Float, _ feedback: Float, _ damp: Float) -> Float {
        let y = buf[i]
        store = y * (1 - damp) + store * damp
        buf[i] = x + store * feedback
        i = (i + 1) % buf.count
        return y
      }
    }

    private final class Allpass {
      private var buf: [Float]
      private var i = 0
      init(_ size: Int) { buf = [Float](repeating: 0, count: size) }
      @inline(__always) func process(_ x: Float) -> Float {
        let b = buf[i]
        buf[i] = x + b * 0.5
        i = (i + 1) % buf.count
        return b - x
      }
    }

    private static let combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617]
    private static let allpasses = [556, 441, 341, 225]
    private let combL = Reverb.combs.map { Comb($0) }
    private let combR = Reverb.combs.map { Comb($0 + 23) }
    private let apL = Reverb.allpasses.map { Allpass($0) }
    private let apR = Reverb.allpasses.map { Allpass($0 + 23) }
    private let feedback: Float = 0.84 * 0.28 + 0.7
    private let damp: Float = 0.2

    /// Adds the wet signal for mono input `x` to `out`.
    func process(_ x: Float, _ out: inout (Float, Float)) {
      let input = x * 0.015
      var l: Float = 0
      var r: Float = 0
      for c in combL { l += c.process(input, feedback, damp) }
      for c in combR { r += c.process(input, feedback, damp) }
      for a in apL { l = a.process(l) }
      for a in apR { r = a.process(r) }
      out.0 += l * 3
      out.1 += r * 3
    }
  }

  /// RBJ biquad, stereo.
  final class Biquad {
    private var b0 = 1.0, b1 = 0.0, b2 = 0.0, a1 = 0.0, a2 = 0.0
    private var z1 = [0.0, 0.0], z2 = [0.0, 0.0]

    func highPass(_ f: Double) { pass(f, high: true) }
    func lowPass(_ f: Double) { pass(f, high: false) }

    private func pass(_ fc: Double, high: Bool) {
      let f = Swift.min(Swift.max(fc, 10), RemixRenderer.rate * 0.45)
      let w = 2 * Double.pi * f / RemixRenderer.rate
      let alpha = sin(w) / (2 * 0.7071)
      let c = cos(w)
      let a0 = 1 + alpha
      if high {
        b0 = (1 + c) / 2 / a0
        b1 = -(1 + c) / a0
      } else {
        b0 = (1 - c) / 2 / a0
        b1 = (1 - c) / a0
      }
      b2 = b0
      a1 = -2 * c / a0
      a2 = (1 - alpha) / a0
    }

    func lowShelf(_ db: Double, f: Double = 200) {
      let a = pow(10, db / 40)
      let w = 2 * Double.pi * f / RemixRenderer.rate
      let c = cos(w)
      let alpha = sin(w) / 2 * 2.0.squareRoot()
      let sq = 2 * a.squareRoot() * alpha
      let a0 = (a + 1) + (a - 1) * c + sq
      b0 = a * ((a + 1) - (a - 1) * c + sq) / a0
      b1 = 2 * a * ((a - 1) - (a + 1) * c) / a0
      b2 = a * ((a + 1) - (a - 1) * c - sq) / a0
      a1 = -2 * ((a - 1) + (a + 1) * c) / a0
      a2 = ((a + 1) + (a - 1) * c - sq) / a0
    }

    @inline(__always) func process(_ x: Float, _ ch: Int) -> Float {
      let xd = Double(x)
      let y = b0 * xd + z1[ch]
      z1[ch] = b1 * xd - a1 * y + z2[ch]
      z2[ch] = b2 * xd - a2 * y
      return Float(y)
    }
  }

  /// Ping-pong echo with a darkening feedback path.
  final class Echo {
    private let size: Int
    private var l: [Float]
    private var r: [Float]
    private var i = 0
    private var lpL: Float = 0
    private var lpR: Float = 0

    init(delay: Double) {
      size = Swift.max(1, Int(delay * RemixRenderer.rate))
      l = [Float](repeating: 0, count: size)
      r = [Float](repeating: 0, count: size)
    }

    func process(_ inL: Float, _ inR: Float, send: Float) -> (Float, Float) {
      let wl = l[i], wr = r[i]
      lpL += 0.45 * (wl - lpL)
      lpR += 0.45 * (wr - lpR)
      l[i] = (inL + inR) * 0.5 * send + lpR * 0.48
      r[i] = lpL * 0.48
      i = (i + 1) % size
      return (wl * 0.8, wr * 0.8)
    }
  }

  final class ClipState {
    let json: [String: Any]
    let startFrame: Int
    let endFrame: Int
    let tailFrames: Int
    var span: Span?
    var stretcher: Stretcher?
    var tape: TapeReader?
    var done = false
    let isTape: Bool
    let path: String
    let gain: Float
    let vol, hp, lp, bass, echoSend, reverbSend, speed: Lane
    let echo: Echo?
    let fHp = Biquad(), fLp = Biquad(), fBass = Biquad()
    var fHz = -1.0, fLz = -1.0, fBz = 999.0

    init(json: [String: Any], startFrame: Int, endFrame: Int, tailFrames: Int) {
      self.json = json
      self.startFrame = startFrame
      self.endFrame = endFrame
      self.tailFrames = tailFrames
      isTape = (json["tape"] as? Bool) ?? false
      path = json["path"] as? String ?? ""
      gain = Float((json["gain"] as? NSNumber)?.doubleValue ?? 1)
      vol = Lane(json["vol"], log: false, fallback: 1)
      hp = Lane(json["hp"], log: true, fallback: 20)
      lp = Lane(json["lp"], log: true, fallback: 20000)
      bass = Lane(json["bass"], log: false, fallback: 0)
      reverbSend = Lane(json["reverb"], log: false, fallback: 0)
      speed = Lane(json["speed"], log: false, fallback: 1)
      let send = Lane(json["echo"], log: false, fallback: 0)
      echoSend = send
      let delay = Swift.min(Swift.max((json["echoDelay"] as? NSNumber)?.doubleValue ?? 0.375, 0.05), 1.5)
      echo = send.max > 0 ? Echo(delay: delay) : nil
    }
  }

  /// Noise riser / impact generators.
  final class FxState {
    let type: String
    let start: Int
    let length: Int
    let gain: Float
    private var seed: UInt32
    private var low: [[Double]] = [[0, 0], [0, 0]]
    private var phase = 0.0
    private var clickLeft = 0
    private var clickAmp: Float = 0

    init(type: String, start: Int, length: Int, gain: Float) {
      self.type = type
      self.start = start
      self.length = length
      self.gain = gain
      seed = 0x9E37_79B9 ^ UInt32(truncatingIfNeeded: start)
    }

    private func noise() -> Float {
      seed ^= seed << 13
      seed ^= seed >> 17
      seed ^= seed << 5
      return Float(Int32(bitPattern: seed)) / 2_147_483_648
    }

    private func svf(_ x: Float, _ f: Double, _ ch: Int) -> Float {
      let g = 2 * sin(Double.pi * Swift.min(f, RemixRenderer.rate * 0.2) / RemixRenderer.rate)
      low[ch][0] += g * low[ch][1]
      let high = Double(x) - low[ch][0] - 0.7 * low[ch][1]
      low[ch][1] += g * high
      return Float(low[ch][1])
    }

    func add(_ frame: Int, _ out: inout (Float, Float)) {
      let k = frame - start
      if k < 0 || k >= length { return }
      let t = Double(k) / Double(length)
      if type == "riser" {
        let f = 400 * pow(9000.0 / 400, t)
        let env = Float(t * t) * gain
        out.0 += svf(noise(), f, 0) * env * 0.9
        out.1 += svf(noise(), f, 1) * env * 0.9
      } else if type == "crackle" {
        // Vinyl: a soft hiss and random dust clicks (about ten a second), fading in and out.
        let edge = Float(Swift.min(1, Double(Swift.min(k, length - k)) / RemixRenderer.rate))
        let hiss = svf(noise(), 6000, 0) * 0.012
        var click: Float = 0
        if clickLeft > 0 {
          clickLeft -= 1
          click = clickAmp * noise() * (Float(clickLeft) / 40)
        } else if abs(noise()) < Float(10 / RemixRenderer.rate) {
          clickLeft = 40
          clickAmp = 0.05 + 0.25 * abs(noise())
        }
        let v = (hiss + click) * gain * edge
        out.0 += v
        out.1 += v
      } else if type == "impact" {
        let sec = Double(k) / RemixRenderer.rate
        let f = 38 + 34 * exp(-sec / 0.12)
        phase += 2 * Double.pi * f / RemixRenderer.rate
        let boom = sin(phase) * exp(-sec / 0.45)
        let hit = Double(noise()) * exp(-sec / 0.05) * 0.35
        let v = Float((boom + hit) * Double(gain))
        out.0 += v
        out.1 += v
      }
    }
  }

  /// Look-ahead peak limiter (≈ -1 dBFS ceiling).
  final class Limiter {
    static let ahead = 256
    private let ceiling: Float = 0.89
    private var dl = [Float](repeating: 0, count: Limiter.ahead)
    private var dr = [Float](repeating: 0, count: Limiter.ahead)
    private var need = [Float](repeating: 1, count: Limiter.ahead)
    private var i = 0
    private var g: Float = 1
    private let release = Float(exp(-1.0 / (0.12 * RemixRenderer.rate)))

    func process(_ frame: inout (Float, Float)) {
      let peak = Swift.max(abs(frame.0), abs(frame.1))
      need[i] = peak > ceiling ? ceiling / peak : 1
      var target: Float = 1
      for k in 0..<Limiter.ahead { target = Swift.min(target, need[k]) }
      g = target < g ? target : target + (g - target) * release
      let ol = dl[i], or = dr[i]
      dl[i] = frame.0
      dr[i] = frame.1
      i = (i + 1) % Limiter.ahead
      frame = (Swift.min(1, Swift.max(-1, ol * g)), Swift.min(1, Swift.max(-1, or * g)))
    }
  }

  /// Decodes the whole file (as the analysis does, so positions agree) keeping [from − 2 s, to + 2 s].
  static func decodeSpan(url: URL, from: Double, to: Double) throws -> Span {
    let file = try AVAudioFile(forReading: url)
    let inFormat = file.processingFormat
    if inFormat.channelCount == 0 || file.length == 0 { throw StudioError("No audio found") }
    guard let outFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 2, interleaved: false),
          let converter = AVAudioConverter(from: inFormat, to: outFormat)
    else { throw StudioError("Unsupported audio format") }
    if inFormat.channelCount == 1 { converter.channelMap = [0, 0] }
    let first = Swift.max(0, Int((from - 2) * rate))
    let last = Int((to + 2) * rate)
    var l: [Float] = []
    var r: [Float] = []
    l.reserveCapacity(last - first)
    r.reserveCapacity(last - first)
    var frame = 0
    let chunk: AVAudioFrameCount = 32768
    let outCapacity = AVAudioFrameCount(Double(chunk) * rate / inFormat.sampleRate) + 1024
    var readError: Error?
    while frame <= last {
      guard let outBuffer = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: outCapacity) else { break }
      var convError: NSError?
      let status = converter.convert(to: outBuffer, error: &convError) { _, inputStatus in
        let left = file.length - file.framePosition
        guard left > 0, let inBuffer = AVAudioPCMBuffer(pcmFormat: inFormat, frameCapacity: chunk) else {
          inputStatus.pointee = .endOfStream
          return nil
        }
        do {
          try file.read(into: inBuffer, frameCount: AVAudioFrameCount(Swift.min(AVAudioFramePosition(chunk), left)))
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
        let a = Swift.max(first, frame)
        let b = Swift.min(last + 1, frame + n)
        if b > a {
          l.append(contentsOf: UnsafeBufferPointer(start: data[0] + (a - frame), count: b - a))
          r.append(contentsOf: UnsafeBufferPointer(start: data[outFormat.channelCount > 1 ? 1 : 0] + (a - frame), count: b - a))
        }
        frame += n
      }
      if status == .endOfStream || status == .error { break }
    }
    // A cut-short last MP3 frame reads as an error: the decoded part is still good.
    if readError != nil && l.isEmpty { throw StudioError("Couldn't read a song's audio") }
    return Span(l: l, r: r, offset: first)
  }

  /// Timeline length (s) of playing source [s0, s1] at the curve's speeds (matches plan.ts playTime).
  static func playTime(_ rate: RateCurve, _ s0: Double, _ s1: Double) -> Double {
    var t = 0.0
    var s = s0
    while s < s1 {
      let d = Swift.min(0.01, s1 - s)
      t += d / rate.at(s + d / 2)
      s += d
    }
    return t
  }

  static func render(planJson: String, out: URL, cancelled: () -> Bool, progress: (Double) -> Void) throws -> Double {
    guard let data = planJson.data(using: .utf8),
          let plan = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let clipsJson = plan["clips"] as? [[String: Any]]
    else { throw StudioError("Bad remix plan") }
    let fxJson = plan["fx"] as? [[String: Any]] ?? []
    let total = Int(((plan["duration"] as? NSNumber)?.doubleValue ?? 0) * rate)
    if total <= 0 { throw StudioError("Nothing to mix") }

    let clips: [ClipState] = clipsJson.map { c in
      let at = (c["at"] as? NSNumber)?.doubleValue ?? 0
      let from = (c["from"] as? NSNumber)?.doubleValue ?? 0
      let to = (c["to"] as? NSNumber)?.doubleValue ?? 0
      let tape = (c["tape"] as? Bool) ?? false
      let len = tape ? ((c["len"] as? NSNumber)?.doubleValue ?? 0) : playTime(RateCurve(c["rate"]), from, to)
      let echo = Lane(c["echo"], log: false, fallback: 0)
      let tail = echo.maxFrom(at + len - 1.5) > 0.01 ? Int(3.5 * rate) : 0
      return ClipState(
        json: c, startFrame: Int(at * rate) - (tape ? 0 : Stretcher.hop), endFrame: Int((at + len) * rate),
        tailFrames: tail)
    }.sorted { $0.startFrame < $1.startFrame }
    let fxs = fxJson.map { f in
      FxState(
        type: f["type"] as? String ?? "riser",
        start: Int(((f["at"] as? NSNumber)?.doubleValue ?? 0) * rate),
        length: Int(((f["length"] as? NSNumber)?.doubleValue ?? 0) * rate),
        gain: Float((f["gain"] as? NSNumber)?.doubleValue ?? 0.5))
    }

    try? FileManager.default.removeItem(at: out)
    let written = try mix(clips: clips, fxs: fxs, total: total, out: out, cancelled: cancelled, progress: progress)
    progress(1)
    return Double(written) / rate
  }

  /// One decoded file shared by every clip that plays from it (loops, rolls and edits reuse a song
  /// many times), released after its last clip.
  final class SharedSpan {
    var from: Double
    var to: Double
    var users = 0
    var span: Span?
    init(from: Double, to: Double) {
      self.from = from
      self.to = to
    }
  }

  /// Renders the timeline frame by frame into an AAC file; returns the frames written.
  private static func mix(
    clips: [ClipState], fxs: [FxState], total: Int, out: URL, cancelled: () -> Bool, progress: (Double) -> Void
  ) throws -> Int {
    var shared: [String: SharedSpan] = [:]
    for c in clips {
      let from = (c.json["from"] as? NSNumber)?.doubleValue ?? 0
      let to = (c.json["to"] as? NSNumber)?.doubleValue ?? 0
      let sh = shared[c.path] ?? SharedSpan(from: from, to: to)
      sh.from = Swift.min(sh.from, from)
      sh.to = Swift.max(sh.to, to)
      sh.users += 1
      shared[c.path] = sh
    }
    let reverb = clips.contains { $0.reverbSend.max > 0 } ? Reverb() : nil
    let settings: [String: Any] = [
      AVFormatIDKey: kAudioFormatMPEG4AAC,
      AVSampleRateKey: rate,
      AVNumberOfChannelsKey: 2,
      AVEncoderBitRateKey: 256_000,
      AVEncoderAudioQualityKey: AVAudioQuality.max.rawValue,
    ]
    let file = try AVAudioFile(forWriting: out, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
    let cap = 8192
    guard let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(cap)),
          let outL = buffer.floatChannelData?[0], let outR = buffer.floatChannelData?[1]
    else { throw StudioError("Couldn't allocate audio buffer") }
    let limiter = Limiter()
    let end = total + Limiter.ahead
    var fill = 0
    var written = 0
    var lastReport = -1.0
    var next = 0
    var active: [ClipState] = []
    for n in 0..<end {
      if n & 1023 == 0 {
        if cancelled() { throw StudioError("Cancelled") }
        while next < clips.count && clips[next].startFrame <= n + 1024 {
          active.append(clips[next])
          next += 1
        }
        active.removeAll { $0.done }
        let p = Double(n) / Double(end)
        if p - lastReport >= 0.01 {
          lastReport = p
          progress(p)
        }
      }
      var frame: (Float, Float) = (0, 0)
      var reverbIn: Float = 0
      if n < total {
        let sec = Double(n) / rate
        for c in active where !c.done && n >= c.startFrame {
          if n >= c.endFrame + c.tailFrames {
            c.done = true
            c.span = nil
            c.stretcher = nil
            c.tape = nil
            if let sh = shared[c.path] {
              sh.users -= 1
              if sh.users <= 0 { sh.span = nil }
            }
            continue
          }
          if c.span == nil {
            let from = (c.json["from"] as? NSNumber)?.doubleValue ?? 0
            guard let sh = shared[c.path] else { continue }
            if sh.span == nil {
              let url = c.path.hasPrefix("file://") ? (URL(string: c.path) ?? URL(fileURLWithPath: c.path)) : URL(fileURLWithPath: c.path)
              sh.span = try decodeSpan(url: url, from: sh.from, to: sh.to)
            }
            let span = sh.span!
            c.span = span
            if c.isTape {
              c.tape = TapeReader(src: span, fromSec: from, speed: c.speed)
            } else {
              c.stretcher = Stretcher(
                src: span, curve: RateCurve(c.json["rate"]),
                semitones: (c.json["semitones"] as? NSNumber)?.doubleValue ?? 0, fromSec: from)
            }
          }
          var s: (Float, Float) = (0, 0)
          if n < c.endFrame {
            if let t = c.tape { t.next(sec, &s) } else { c.stretcher!.next(&s) }
          }
          if n & 31 == 0 {
            let h = c.hp.at(sec), l = c.lp.at(sec), b = c.bass.at(sec)
            if abs(h - c.fHz) > 0.5 { c.fHp.highPass(h); c.fHz = h }
            if abs(l - c.fLz) > 1 { c.fLp.lowPass(Swift.min(l, rate * 0.45)); c.fLz = l }
            if abs(b - c.fBz) > 0.05 { c.fBass.lowShelf(b); c.fBz = b }
          }
          let g = c.gain * Float(c.vol.at(sec))
          s.0 = c.fLp.process(c.fHp.process(c.fBass.process(s.0, 0), 0), 0) * g
          s.1 = c.fLp.process(c.fHp.process(c.fBass.process(s.1, 1), 1), 1) * g
          frame.0 += s.0
          frame.1 += s.1
          if let e = c.echo {
            let w = e.process(s.0, s.1, send: Float(c.echoSend.at(sec)))
            frame.0 += w.0
            frame.1 += w.1
          }
          if reverb != nil { reverbIn += (s.0 + s.1) * 0.5 * Float(c.reverbSend.at(sec)) }
        }
        reverb?.process(reverbIn, &frame)
        for f in fxs { f.add(n, &frame) }
      }
      limiter.process(&frame)
      if n < Limiter.ahead { continue }
      outL[fill] = frame.0
      outR[fill] = frame.1
      fill += 1
      if fill == cap {
        buffer.frameLength = AVAudioFrameCount(fill)
        try file.write(from: buffer)
        written += fill
        fill = 0
      }
    }
    if fill > 0 {
      buffer.frameLength = AVAudioFrameCount(fill)
      try file.write(from: buffer)
      written += fill
    }
    return written
  }

  /// Square cover from up to four artworks (2×2 grid; fewer fill the space).
  static func collage(paths: [String], out: URL, size: CGFloat = 1000) throws {
    let images = paths.compactMap { p -> UIImage? in
      let url = p.hasPrefix("file://") ? URL(string: p) : URL(fileURLWithPath: p)
      return url.flatMap { UIImage(contentsOfFile: $0.path) }
    }.prefix(4)
    if images.isEmpty { throw StudioError("No artwork") }
    let h = size / 2
    let cells: [CGRect]
    switch images.count {
    case 1: cells = [CGRect(x: 0, y: 0, width: size, height: size)]
    case 2: cells = [CGRect(x: 0, y: 0, width: h, height: size), CGRect(x: h, y: 0, width: h, height: size)]
    case 3:
      cells = [CGRect(x: 0, y: 0, width: h, height: size), CGRect(x: h, y: 0, width: h, height: h), CGRect(x: h, y: h, width: h, height: h)]
    default:
      cells = [CGRect(x: 0, y: 0, width: h, height: h), CGRect(x: h, y: 0, width: h, height: h),
               CGRect(x: 0, y: h, width: h, height: h), CGRect(x: h, y: h, width: h, height: h)]
    }
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let image = UIGraphicsImageRenderer(size: CGSize(width: size, height: size), format: format).image { ctx in
      for (i, img) in images.enumerated() {
        let cell = cells[i]
        let scale = max(cell.width / img.size.width, cell.height / img.size.height)
        let w = img.size.width * scale, hh = img.size.height * scale
        ctx.cgContext.saveGState()
        ctx.cgContext.clip(to: cell)
        img.draw(in: CGRect(x: cell.midX - w / 2, y: cell.midY - hh / 2, width: w, height: hh))
        ctx.cgContext.restoreGState()
      }
    }
    guard let jpeg = image.jpegData(compressionQuality: 0.9) else { throw StudioError("Couldn't save the cover") }
    try jpeg.write(to: out)
  }
}
