import AVFoundation
import Foundation

/// Mixes a recorded take with the song offline (same nodes and effects as the live engine). By default
/// the mix runs from the take's start to just after it; `spanFrom` / `spanTo` (song seconds) set the
/// stretch instead, e.g. the whole song for a backing track to sing another layer over.
enum StudioRenderer {
  static func render(
    instrumental: URL, vocals: URL, voice: URL, out: URL, mix: StudioMix, songStart: Double, offsetMs: Double,
    spanFrom: Double? = nil, spanTo: Double? = nil
  ) throws -> Double {
    let mf = try AVAudioFile(forReading: instrumental)
    let gf = try AVAudioFile(forReading: vocals)
    let vf = try AVAudioFile(forReading: voice)
    let fmt = mf.processingFormat
    let rate = fmt.sampleRate
    let voiceRate = vf.processingFormat.sampleRate

    // From where the take starts to a moment after it ends (or the song ends), unless a span is given.
    let from = max(0, spanFrom ?? songStart)
    let startFrame = AVAudioFramePosition(from * rate)
    let voiceSeconds = Double(vf.length) / voiceRate
    let endFrame = min(mf.length, AVAudioFramePosition((spanTo ?? (songStart + voiceSeconds + 1.5)) * rate))
    let length = endFrame - startFrame
    if length <= 0 { throw StudioError("Nothing to mix") }

    let engine = AVAudioEngine()
    let music = AVAudioPlayerNode()
    let guide = AVAudioPlayerNode()
    let songMix = AVAudioMixerNode()
    let pitch = AVAudioUnitTimePitch()
    let voicePlayer = AVAudioPlayerNode()
    let delay = AVAudioUnitDelay()
    let reverb = AVAudioUnitReverb()
    reverb.loadFactoryPreset(.mediumHall)
    for n in [music, guide, songMix, pitch, voicePlayer, delay, reverb] as [AVAudioNode] { engine.attach(n) }
    try engine.enableManualRenderingMode(.offline, format: fmt, maximumFrameCount: 4096)
    engine.connect(music, to: songMix, format: fmt)
    engine.connect(guide, to: songMix, format: gf.processingFormat)
    engine.connect(songMix, to: pitch, format: fmt)
    engine.connect(pitch, to: engine.mainMixerNode, format: fmt)
    engine.connect(voicePlayer, to: delay, format: vf.processingFormat)
    engine.connect(delay, to: reverb, format: vf.processingFormat)
    engine.connect(reverb, to: engine.mainMixerNode, format: vf.processingFormat)

    music.volume = mix.music
    guide.volume = mix.guide
    voicePlayer.volume = mix.voice
    StudioFx.apply(mix, pitch: pitch, delay: delay, reverb: reverb)

    music.scheduleSegment(mf, startingFrame: startFrame, frameCount: AVAudioFrameCount(min(length, mf.length - startFrame)), at: nil)
    if gf.length > startFrame {
      guide.scheduleSegment(gf, startingFrame: startFrame, frameCount: AVAudioFrameCount(min(length, gf.length - startFrame)), at: nil)
    }
    // The take is shifted earlier by the latency (and the user's timing tweak), and starts
    // (songStart - from) into the mix.
    let lead = (max(0, songStart) - from) - offsetMs / 1000
    if lead <= 0 {
      let skip = AVAudioFramePosition(-lead * voiceRate)
      if skip < vf.length {
        voicePlayer.scheduleSegment(vf, startingFrame: skip, frameCount: AVAudioFrameCount(vf.length - skip), at: nil)
      }
    } else {
      let when = AVAudioTime(sampleTime: AVAudioFramePosition(lead * rate), atRate: rate)
      voicePlayer.scheduleFile(vf, at: when)
    }

    try engine.start()
    music.play()
    guide.play()
    voicePlayer.play()

    try? FileManager.default.removeItem(at: out)
    try write(engine: engine, length: length, out: out)
    engine.stop()
    return Double(length) / rate
  }

  /// Separate function so the output file is finalised before the caller uses it.
  private static func write(engine: AVAudioEngine, length: AVAudioFramePosition, out: URL) throws {
    let fmt = engine.manualRenderingFormat
    let settings: [String: Any] = [
      AVFormatIDKey: kAudioFormatMPEG4AAC,
      AVSampleRateKey: fmt.sampleRate,
      AVNumberOfChannelsKey: fmt.channelCount,
      AVEncoderBitRateKey: 256_000,
      AVEncoderAudioQualityKey: AVAudioQuality.max.rawValue,
    ]
    let file = try AVAudioFile(
      forWriting: out, settings: settings, commonFormat: fmt.commonFormat, interleaved: fmt.isInterleaved)
    guard let buffer = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: engine.manualRenderingMaximumFrameCount) else {
      throw StudioError("Couldn't allocate audio buffer")
    }
    while engine.manualRenderingSampleTime < length {
      let left = length - engine.manualRenderingSampleTime
      let frames = AVAudioFrameCount(min(AVAudioFramePosition(buffer.frameCapacity), left))
      switch try engine.renderOffline(frames, to: buffer) {
      case .success:
        try file.write(from: buffer)
      case .insufficientDataFromInputNode, .cannotDoInCurrentContext:
        continue
      case .error:
        throw StudioError("Mixing failed")
      @unknown default:
        throw StudioError("Mixing failed")
      }
    }
  }
}
