import AVFoundation
import ExpoModulesCore
import UIKit
import UserNotifications

private func fileURL(_ uriOrPath: String) -> URL {
  if uriOrPath.hasPrefix("file://"), let url = URL(string: uriOrPath) { return url }
  return URL(fileURLWithPath: uriOrPath)
}

internal final class StudioException: GenericException<String> {
  override var reason: String { param }
}

/// Karaoke: vocal separation, the live engine and offline mixing. See src/native/studio.ts.
public class MusicaStudioModule: Module {
  private var separator: Separator?
  private var engine: StudioEngine?
  private var ticker: Timer?
  private let work = DispatchQueue(label: "musica.studio.work", qos: .userInitiated)
  /// Separation takes minutes; it gets its own queue so loading and mixing aren't held up.
  private let separating = DispatchQueue(label: "musica.studio.separate", qos: .userInitiated)
  /// Remixes render on their own queue (long mixes take a while).
  private let remixing = DispatchQueue(label: "musica.studio.remix", qos: .utility)
  private var remixCancelled = false
  /// Lyric videos encode on their own queue.
  private let filming = DispatchQueue(label: "musica.studio.video", qos: .utility)
  /// Chord analysis (Guitar mode) runs on its own queue.
  private let charting = DispatchQueue(label: "musica.studio.chords", qos: .utility)
  private var chordsCancelled = false
  private var videoCancelled = false
  /// The tuner's own mic, when it isn't sharing the engine's.
  private var tunerMic: TunerMic?

  private var lifecycleObservers: [NSObjectProtocol] = []

  public func definition() -> ModuleDefinition {
    Name("MusicaStudio")

    // render() takes spanFrom / spanTo (vocal layering).
    Constant("renderSpan") { true }

    // What renderMix understands beyond the first remixes (src/remix/plan.ts checks before using).
    // What the live engine's setMix understands beyond the key (src/guitar checks before offering it).
    Constant("liveFeatures") { ["speed"] }

    Constant("mixFeatures") { ["tape", "reverb", "crackle", "spanCache"] }

    OnCreate {
      let center = NotificationCenter.default
      self.lifecycleObservers = [
        center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
          Separator.inBackground = true
        },
        center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
          Separator.inBackground = false
        },
      ]
      DispatchQueue.main.async {
        Separator.inBackground = UIApplication.shared.applicationState == .background
      }
    }

    Events("onSeparateProgress", "onTick", "onEnded", "onInterrupted", "onRemixProgress", "onVideoProgress", "onChordsProgress", "onTunerFrame")

    AsyncFunction("analyzeChords") { (input: String, outPath: String, modelPath: String?, promise: Promise) in
      self.chordsCancelled = false
      self.charting.async {
        do {
          var last = -1.0
          let r = try ChordAnalyzer.run(
            input: fileURL(input), out: fileURL(outPath), model: modelPath.map { fileURL($0) },
            cancelled: { self.chordsCancelled }
          ) { p in
            if p - last >= 0.05 || p >= 1 {
              last = p
              self.sendEvent("onChordsProgress", ["progress": p])
            }
          }
          promise.resolve([
            "frames": r.frames, "classes": r.classes,
            "hop": Double(ChordAnalyzer.hop) / Double(ChordAnalyzer.rate),
          ])
        } catch {
          promise.reject(StudioException(StudioError.message(error)))
        }
      }
    }

    Function("cancelChords") {
      self.chordsCancelled = true
    }

    // Tuner: streams the mic as onTunerFrame { samples, rate }. Shares the engine's mic when one is
    // open (Guitar mode), so two captures never fight; otherwise opens its own.
    AsyncFunction("startTuner") { () throws -> [String: Bool] in
      self.stopTuner()
      guard AVAudioSession.sharedInstance().recordPermission == .granted else {
        throw StudioException("Allow microphone access for musica to use the tuner")
      }
      let stream = TunerStream { [weak self] x, rate in
        let samples = x.map { Double($0) }
        DispatchQueue.main.async { self?.sendEvent("onTunerFrame", ["samples": samples, "rate": rate]) }
      }
      if let e = self.engine, e.micOn {
        e.tunerSink = stream
        return ["shared": true]
      }
      let m = TunerMic(stream: stream)
      do {
        try m.start()
      } catch {
        m.stop()
        throw StudioException(StudioError.message(error))
      }
      self.tunerMic = m
      return ["shared": false]
    }.runOnQueue(.main)

    Function("stopTuner") { self.stopTuner() }

    AsyncFunction("renderVideo") { (specJson: String, outPath: String, promise: Promise) in
      self.videoCancelled = false
      self.filming.async {
        do {
          let out = fileURL(outPath)
          var last = -1.0
          let duration = try LyricVideo.render(
            specJson: specJson, out: out, cancelled: { self.videoCancelled }
          ) { p in
            if p - last >= 0.01 || p >= 1 {
              last = p
              self.sendEvent("onVideoProgress", ["progress": p])
            }
          }
          promise.resolve(["path": out.absoluteString, "duration": duration])
        } catch {
          promise.reject(StudioException(StudioError.message(error)))
        }
      }
    }

    Function("cancelVideo") {
      self.videoCancelled = true
    }

    AsyncFunction("renderMix") { (planJson: String, outPath: String, promise: Promise) in
      self.remixCancelled = false
      self.remixing.async {
        do {
          let out = fileURL(outPath)
          let duration = try RemixRenderer.render(
            planJson: planJson, out: out, cancelled: { self.remixCancelled }
          ) { p in self.sendEvent("onRemixProgress", ["progress": p]) }
          promise.resolve(["path": out.absoluteString, "duration": duration])
        } catch {
          promise.reject(StudioException(StudioError.message(error)))
        }
      }
    }

    Function("cancelRemix") {
      self.remixCancelled = true
    }

    AsyncFunction("collage") { (paths: [String], outPath: String, promise: Promise) in
      self.remixing.async {
        do {
          try RemixRenderer.collage(paths: paths, out: fileURL(outPath))
          promise.resolve(fileURL(outPath).absoluteString)
        } catch {
          promise.reject(StudioException(StudioError.message(error)))
        }
      }
    }

    AsyncFunction("separate") { (input: String, outDir: String, modelPath: String, promise: Promise) in
      let sep = Separator()
      self.separator = sep
      self.separating.async {
        do {
          var last = -1.0
          let r = try sep.run(input: fileURL(input), outDir: fileURL(outDir), model: fileURL(modelPath)) { p in
            if p - last >= 0.01 || p >= 1 {
              last = p
              self.sendEvent("onSeparateProgress", ["progress": p])
            }
          }
          promise.resolve(["vocals": r.vocals.absoluteString, "instrumental": r.instrumental.absoluteString, "duration": r.duration])
        } catch {
          promise.reject(StudioException(StudioError.message(error)))
        }
        self.separator = nil
      }
    }

    Function("cancelSeparation") {
      self.separator?.cancel()
    }

    AsyncFunction("pitchTrack") { (input: String, hopMs: Double, promise: Promise) in
      self.work.async {
        do {
          let audio = try AudioIO.read(url: fileURL(input), rate: 16000, channels: 1)
          let hop = max(1, Int(16000 * hopMs / 1000))
          promise.resolve(Yin.track(audio.channels[0], rate: 16000, hop: hop).map { Double($0) })
        } catch {
          promise.reject(StudioException(StudioError.message(error)))
        }
      }
    }

    AsyncFunction("load") { (instrumental: String, vocals: String) throws -> [String: Double] in
      self.stopTicker()
      self.engine?.teardown()
      let e = StudioEngine()
      do {
        let duration = try e.load(instrumental: fileURL(instrumental), vocals: fileURL(vocals))
        e.onInterrupted = { [weak self] in self?.sendEvent("onInterrupted", [:]) }
        self.engine = e
        self.startTicker()
        return ["duration": duration]
      } catch {
        e.teardown()
        throw StudioException(StudioError.message(error))
      }
    }.runOnQueue(.main)

    Function("play") { self.engine?.play() }
    Function("pause") { self.engine?.pause() }
    Function("seek") { (seconds: Double) in self.engine?.seek(seconds) }
    Function("setMix") { (mix: [String: Any]) in self.engine?.setMix(StudioMix(mix)) }
    Function("setMonitor") { (on: Bool) in self.engine?.setMonitor(on) }

    Function("route") { () -> [String: Any] in
      let r = StudioEngine.route()
      return ["headphones": r.headphones, "bluetooth": r.bluetooth, "latencyMs": self.engine?.latencyMs() ?? 0]
    }

    AsyncFunction("startRecording") { (outPath: String) throws in
      guard let e = self.engine else { throw StudioException("Nothing loaded") }
      do {
        try e.startRecording(to: fileURL(outPath))
      } catch {
        throw StudioException(StudioError.message(error))
      }
    }.runOnQueue(.main)

    AsyncFunction("stopRecording") { (promise: Promise) in
      guard let e = self.engine else {
        promise.reject(StudioException("Nothing loaded"))
        return
      }
      let r = e.stopRecording()
      // Let the file finish writing on the mic thread.
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
        promise.resolve(["songStart": r.songStart, "duration": r.duration, "latencyMs": r.latencyMs])
      }
    }.runOnQueue(.main)

    Function("unload") {
      self.engine?.tunerSink = nil
      self.stopTicker()
      self.engine?.teardown()
      self.engine = nil
    }

    AsyncFunction("render") { (opts: [String: Any], promise: Promise) in
      self.work.async {
        do {
          guard let instrumental = opts["instrumental"] as? String, let vocals = opts["vocals"] as? String,
                let voice = opts["voice"] as? String, let out = opts["out"] as? String
          else { throw StudioError("Missing files to mix") }
          let mix = StudioMix(opts["mix"] as? [String: Any] ?? [:])
          let duration = try StudioRenderer.render(
            instrumental: fileURL(instrumental), vocals: fileURL(vocals), voice: fileURL(voice), out: fileURL(out),
            mix: mix, songStart: (opts["songStart"] as? NSNumber)?.doubleValue ?? 0,
            offsetMs: (opts["offsetMs"] as? NSNumber)?.doubleValue ?? 0,
            spanFrom: (opts["spanFrom"] as? NSNumber)?.doubleValue,
            spanTo: (opts["spanTo"] as? NSNumber)?.doubleValue)
          promise.resolve(["path": fileURL(out).absoluteString, "duration": duration])
        } catch {
          promise.reject(StudioException(StudioError.message(error)))
        }
      }
    }

    // "Karaoke ready" notifications. Local only: no push entitlement, so free Apple IDs work.
    AsyncFunction("requestNotifications") { (promise: Promise) in
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
        promise.resolve(granted)
      }
    }

    Function("notify") { (title: String, body: String) in
      let content = UNMutableNotificationContent()
      content.title = title
      content.body = body
      content.sound = .default
      UNUserNotificationCenter.current().add(
        UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }

    OnDestroy {
      self.lifecycleObservers.forEach { NotificationCenter.default.removeObserver($0) }
      self.stopTuner()
      self.stopTicker()
      self.engine?.teardown()
      self.engine = nil
    }
  }

  private func startTicker() {
    let t = Timer(timeInterval: 1.0 / 30, repeats: true) { [weak self] _ in
      guard let self, let e = self.engine else { return }
      let pos = e.position()
      self.sendEvent("onTick", ["position": pos, "playing": e.playing, "pitch": e.lastPitch, "level": e.lastLevel])
      if e.atEnd {
        e.pause()
        e.seek(e.duration)
        self.sendEvent("onEnded", [:])
      }
    }
    RunLoop.main.add(t, forMode: .common)
    ticker = t
  }

  private func stopTicker() {
    ticker?.invalidate()
    ticker = nil
  }

  private func stopTuner() {
    engine?.tunerSink = nil
    tunerMic?.stop()
    tunerMic = nil
  }
}
