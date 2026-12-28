import AVFoundation
import Foundation

struct StudioMix {
  var music: Float = 1
  var guide: Float = 0
  var voice: Float = 0.8
  var echo: Float = 0
  var reverb: Float = 0.25
  var key: Float = 0
  /// Live engine only: tempo 0.5...1 without changing pitch (Guitar mode practice).
  var speed: Float = 1

  init() {}

  init(_ d: [String: Any]) {
    func f(_ k: String, _ def: Float) -> Float { (d[k] as? NSNumber)?.floatValue ?? def }
    music = f("music", 1)
    guide = f("guide", 0)
    voice = f("voice", 0.8)
    echo = f("echo", 0)
    reverb = f("reverb", 0.25)
    key = f("key", 0)
    speed = max(0.5, min(1, f("speed", 1)))
  }
}

/// Shared effect settings so the live engine and the offline renderer sound the same.
enum StudioFx {
  static func apply(_ mix: StudioMix, pitch: AVAudioUnitTimePitch, delay: AVAudioUnitDelay, reverb: AVAudioUnitReverb) {
    pitch.pitch = max(-1200, min(1200, mix.key * 100))
    pitch.rate = 1
    delay.delayTime = 0.28
    delay.feedback = Float(mix.echo * 55)
    delay.lowPassCutoff = 6000
    delay.wetDryMix = Float(mix.echo * 45)
    reverb.wetDryMix = Float(mix.reverb * 55)
  }
}

/// The live karaoke engine: instrumental + guide vocal (synced, key-shifted), and the mic with echo
/// and reverb for monitoring. The mic is also tapped for recording and live pitch.
final class StudioEngine {
  private let engine = AVAudioEngine()
  private let music = AVAudioPlayerNode()
  private let guide = AVAudioPlayerNode()
  private let songMix = AVAudioMixerNode()
  private let pitchUnit = AVAudioUnitTimePitch()
  private let voiceMix = AVAudioMixerNode()
  private let delay = AVAudioUnitDelay()
  private let reverb = AVAudioUnitReverb()

  private var musicFile: AVAudioFile?
  private var guideFile: AVAudioFile?
  private var rate: Double = 44100
  private(set) var duration: Double = 0
  /// Song frame where the current schedule starts.
  private var startFrame: AVAudioFramePosition = 0
  private(set) var playing = false
  private var hasMic = false
  /// The mic is open (permission was granted when the song loaded).
  var micOn: Bool { hasMic }
  /// Gets the raw mic too while the tuner is open over this engine.
  var tunerSink: TunerStream?
  private var monitorWanted = false
  private var mix = StudioMix()

  private let lock = NSLock()
  private var recorder: AVAudioFile?
  private var recordStart: Double = 0
  private var recordFrames: AVAudioFramePosition = 0
  private var micRate: Double = 48000

  // Live pitch: the mic, decimated to ~16 kHz, in a sliding window.
  private var analysis = [Float](repeating: 0, count: 1024)
  private var scratch = [Float](repeating: 0, count: 1024)
  private var analysisFill = 0
  private var decimPhase: Double = 0
  private(set) var lastPitch: Float = 0
  private(set) var lastLevel: Float = 0
  private var routeObserver: NSObjectProtocol?
  private var interruptObserver: NSObjectProtocol?
  private var configObserver: NSObjectProtocol?
  /// Last position the engine rendered (the render clock is gone once the engine stops).
  private var lastRendered: Double = 0
  /// An alarm, a call or Siri took the audio while playing or recording.
  var onInterrupted: (() -> Void)?

  deinit { teardown() }

  func load(instrumental: URL, vocals: URL) throws -> Double {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playAndRecord, mode: .default, options: [.allowBluetoothA2DP, .defaultToSpeaker])
    try? session.setPreferredIOBufferDuration(0.005)
    try session.setActive(true)

    let mf = try AVAudioFile(forReading: instrumental)
    let gf = try AVAudioFile(forReading: vocals)
    musicFile = mf
    guideFile = gf
    let fmt = mf.processingFormat
    rate = fmt.sampleRate
    duration = Double(mf.length) / rate

    reverb.loadFactoryPreset(.mediumHall)
    for node in [music, guide, songMix, pitchUnit, voiceMix, delay, reverb] as [AVAudioNode] { engine.attach(node) }
    engine.connect(music, to: songMix, format: fmt)
    engine.connect(guide, to: songMix, format: gf.processingFormat)
    engine.connect(songMix, to: pitchUnit, format: fmt)
    engine.connect(pitchUnit, to: engine.mainMixerNode, format: fmt)

    hasMic = session.recordPermission == .granted && session.isInputAvailable
    if hasMic {
      let input = engine.inputNode
      let inFmt = input.outputFormat(forBus: 0)
      if inFmt.sampleRate > 0 && inFmt.channelCount > 0 {
        micRate = inFmt.sampleRate
        engine.connect(input, to: voiceMix, format: inFmt)
        engine.connect(voiceMix, to: delay, format: inFmt)
        engine.connect(delay, to: reverb, format: inFmt)
        engine.connect(reverb, to: engine.mainMixerNode, format: inFmt)
        input.installTap(onBus: 0, bufferSize: 1024, format: inFmt) { [weak self] buffer, _ in
          self?.onMic(buffer)
        }
      } else {
        hasMic = false
      }
    }
    applyMix()
    engine.prepare()
    try engine.start()
    schedule(from: 0)

    routeObserver = NotificationCenter.default.addObserver(
      forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
    ) { [weak self] _ in
      // Unplugging headphones mustn't send the mic to the speaker (feedback).
      self?.applyMix()
    }
    interruptObserver = NotificationCenter.default.addObserver(
      forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
    ) { [weak self] note in
      guard let self, let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
            let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
      if type == .began {
        self.interrupted()
      } else {
        // The engine restarts on the next play().
        try? AVAudioSession.sharedInstance().setActive(true)
      }
    }
    configObserver = NotificationCenter.default.addObserver(
      forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
    ) { [weak self] _ in
      guard let self, !self.engine.isRunning else { return }
      self.interrupted()
    }
    return duration
  }

  /// The system stopped the engine: keep the place, stop "playing", and tell JS (it ends a take).
  private func interrupted() {
    let wasActive = playing || recorder != nil
    let pos = playing ? lastRendered : Double(startFrame) / rate
    playing = false
    schedule(from: AVAudioFramePosition(pos * rate))
    if wasActive { onInterrupted?() }
  }

  func teardown() {
    for o in [routeObserver, interruptObserver, configObserver].compactMap({ $0 }) {
      NotificationCenter.default.removeObserver(o)
    }
    routeObserver = nil
    interruptObserver = nil
    configObserver = nil
    onInterrupted = nil
    lock.lock()
    recorder = nil
    lock.unlock()
    if hasMic { engine.inputNode.removeTap(onBus: 0) }
    music.stop()
    guide.stop()
    engine.stop()
    playing = false
    let session = AVAudioSession.sharedInstance()
    // Back to the player's session: long-form playback, which AirPlay needs (see musica-media AirPlay.swift).
    try? session.setCategory(.playback, mode: .default, policy: .longFormAudio, options: [])
    try? session.setActive(false, options: .notifyOthersOnDeactivation)
  }

  // MARK: Transport

  private func schedule(from frame: AVAudioFramePosition) {
    guard let mf = musicFile, let gf = guideFile else { return }
    music.stop()
    guide.stop()
    startFrame = max(0, min(frame, mf.length))
    let left = mf.length - startFrame
    if left > 0 {
      music.scheduleSegment(mf, startingFrame: startFrame, frameCount: AVAudioFrameCount(left), at: nil)
    }
    let gLeft = gf.length - startFrame
    if gLeft > 0 {
      guide.scheduleSegment(gf, startingFrame: startFrame, frameCount: AVAudioFrameCount(gLeft), at: nil)
    }
  }

  func play() {
    if playing { return }
    if !engine.isRunning {
      // After an interruption (an alarm, a call) the session may not have been reactivated.
      try? AVAudioSession.sharedInstance().setActive(true)
      try? engine.start()
    }
    // Both players start at the same host time, so they stay in sync.
    let when = AVAudioTime(hostTime: mach_absolute_time() + AVAudioTime.hostTime(forSeconds: 0.06))
    music.play(at: when)
    guide.play(at: when)
    playing = true
  }

  func pause() {
    if !playing { return }
    let pos = renderedPosition()
    playing = false
    schedule(from: AVAudioFramePosition(pos * rate))
  }

  func seek(_ seconds: Double) {
    let wasPlaying = playing
    playing = false
    schedule(from: AVAudioFramePosition(max(0, min(duration, seconds)) * rate))
    if wasPlaying { play() }
  }

  /// Position the engine has rendered up to.
  private func renderedPosition() -> Double {
    guard playing, let nodeTime = music.lastRenderTime, let t = music.playerTime(forNodeTime: nodeTime) else {
      return Double(startFrame) / rate
    }
    let p = min(duration, Double(startFrame + max(0, t.sampleTime)) / rate)
    lastRendered = p
    return p
  }

  /// Position you're hearing (after output and key-shift latency), for lyrics and notes.
  func position() -> Double {
    let p = renderedPosition()
    if !playing { return p }
    return max(0, p - outputLatency())
  }

  /// The song has been played to the end.
  var atEnd: Bool { playing && renderedPosition() >= duration - 0.02 }

  private func outputLatency() -> Double {
    let s = AVAudioSession.sharedInstance()
    return s.outputLatency + s.ioBufferDuration + pitchUnit.latency
  }

  func latencyMs() -> Double {
    let s = AVAudioSession.sharedInstance()
    return (outputLatency() + s.inputLatency + s.ioBufferDuration) * 1000
  }

  // MARK: Mix

  func setMix(_ m: StudioMix) {
    mix = m
    applyMix()
  }

  func setMonitor(_ on: Bool) {
    monitorWanted = on
    applyMix()
  }

  static func route() -> (headphones: Bool, bluetooth: Bool) {
    let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
    let wired = outputs.contains { [.headphones, .usbAudio, .lineOut].contains($0.portType) }
    let bt = outputs.contains { [.bluetoothA2DP, .bluetoothHFP, .bluetoothLE, .airPlay].contains($0.portType) }
    return (wired, bt)
  }

  private func applyMix() {
    music.volume = mix.music
    guide.volume = mix.guide
    StudioFx.apply(mix, pitch: pitchUnit, delay: delay, reverb: reverb)
    // TimePitch's rate changes the tempo only (its pitch is the key change).
    pitchUnit.rate = max(0.5, min(1, mix.speed))
    let monitor = monitorWanted && hasMic && Self.route().headphones
    voiceMix.outputVolume = monitor ? mix.voice : 0
  }

  // MARK: Mic

  private func onMic(_ buffer: AVAudioPCMBuffer) {
    guard let data = buffer.floatChannelData else { return }
    let n = Int(buffer.frameLength)
    let x = data[0]
    var sum: Float = 0
    for i in 0..<n { sum += x[i] * x[i] }
    lastLevel = min(1, sqrt(sum / Float(max(1, n))) * 4)
    tunerSink?.feed(x, count: n, rate: micRate)

    // Decimate to ~16 kHz (averaging) into a ring of the last 1024 samples, then run YIN on it.
    let step = micRate / 16000
    var acc: Float = 0
    var count: Float = 0
    for i in 0..<n {
      acc += x[i]
      count += 1
      decimPhase += 1
      if decimPhase >= step {
        decimPhase -= step
        analysis[analysisFill % analysis.count] = acc / count
        analysisFill += 1
        acc = 0
        count = 0
      }
    }
    if analysisFill >= analysis.count {
      let size = analysis.count
      let head = analysisFill % size
      for i in 0..<size { scratch[i] = analysis[(head + i) % size] }
      lastPitch = scratch.withUnsafeBufferPointer { Yin.pitch($0.baseAddress!, count: size, rate: 16000) }
    }

    lock.lock()
    if let r = recorder {
      try? r.write(from: buffer)
      recordFrames += AVAudioFramePosition(n)
    }
    lock.unlock()
  }

  func startRecording(to url: URL) throws {
    guard hasMic else { throw StudioError("Microphone isn't available") }
    let fmt = engine.inputNode.outputFormat(forBus: 0)
    try? FileManager.default.removeItem(at: url)
    let settings: [String: Any] = [
      AVFormatIDKey: kAudioFormatMPEG4AAC,
      AVSampleRateKey: fmt.sampleRate,
      AVNumberOfChannelsKey: fmt.channelCount,
      AVEncoderBitRateKey: 160_000 * Int(fmt.channelCount),
      AVEncoderAudioQualityKey: AVAudioQuality.max.rawValue,
    ]
    let file = try AVAudioFile(
      forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: fmt.isInterleaved)
    lock.lock()
    recordStart = renderedPosition()
    recordFrames = 0
    recorder = file
    lock.unlock()
  }

  func stopRecording() -> (songStart: Double, duration: Double, latencyMs: Double) {
    lock.lock()
    let frames = recordFrames
    let start = recordStart
    recorder = nil
    lock.unlock()
    return (start, Double(frames) / micRate, latencyMs())
  }
}
