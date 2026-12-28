import AVFoundation

/// The tuner's mic feed: mic samples halved in rate (about 24 kHz) in hops of 1024. Pitch
/// detection is in JS (src/guitar/tuner.ts).
final class TunerStream {
  private let hop = 1024
  private var out: [Float]
  private var fill = 0
  private var odd = false
  private var held: Float = 0
  private let emit: ([Float], Double) -> Void

  init(emit: @escaping ([Float], Double) -> Void) {
    self.emit = emit
    out = [Float](repeating: 0, count: hop)
  }

  func feed(_ x: UnsafePointer<Float>, count n: Int, rate: Double) {
    for i in 0..<n {
      if !odd {
        held = x[i]
        odd = true
        continue
      }
      odd = false
      out[fill] = (held + x[i]) * 0.5
      fill += 1
      if fill == hop {
        emit(out, rate / 2)
        fill = 0
      }
    }
  }
}

/// Its own mic, when no Studio engine has one open (the tuner on its own).
final class TunerMic {
  private let engine = AVAudioEngine()
  private let stream: TunerStream
  private var tapped = false

  init(stream: TunerStream) { self.stream = stream }

  func start() throws {
    let session = AVAudioSession.sharedInstance()
    // Measurement mode: no automatic gain or voice processing bending the note.
    try session.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker, .allowBluetoothA2DP])
    try session.setActive(true)
    guard session.isInputAvailable else { throw StudioException("The microphone isn't available") }
    let input = engine.inputNode
    let fmt = input.outputFormat(forBus: 0)
    guard fmt.sampleRate > 0, fmt.channelCount > 0 else { throw StudioException("The microphone isn't available") }
    let rate = fmt.sampleRate
    input.installTap(onBus: 0, bufferSize: 2048, format: fmt) { [weak self] buffer, _ in
      guard let self, let data = buffer.floatChannelData else { return }
      self.stream.feed(data[0], count: Int(buffer.frameLength), rate: rate)
    }
    tapped = true
    engine.prepare()
    try engine.start()
  }

  func stop() {
    if tapped { engine.inputNode.removeTap(onBus: 0) }
    tapped = false
    engine.stop()
  }
}
