import AVFoundation
import ExpoModulesCore
import UIKit

private func pathURL(_ uriOrPath: String) -> URL {
  if uriOrPath.hasPrefix("file://"), let url = URL(string: uriOrPath) { return url }
  return URL(fileURLWithPath: uriOrPath)
}

internal final class DecodeException: GenericException<String> {
  override var reason: String { param }
}

/// Audio decoding for on-device analysis, plus the Wi-Fi transfer server. See src/native/media.ts.
public class MusicaMediaModule: Module {
  private var server: TransferServer?

  public func definition() -> ModuleDefinition {
    Name("MusicaMedia")

    Events("onUpload")

    AsyncFunction("remixFeatures") { (pcmPath: String, outPath: String) throws -> Double in
      do {
        return Double(try Features.extract(pcm: pathURL(pcmPath), out: pathURL(outPath)))
      } catch {
        throw DecodeException(PcmDecoder.message(for: error))
      }
    }
    AsyncFunction("decodePcm") { (uri: String, outPath: String, start: Double, duration: Double, format: String) throws -> Double in
      do {
        let count = try PcmDecoder.decode(url: pathURL(uri), out: pathURL(outPath), start: start, duration: duration, format: format)
        return Double(count)
      } catch {
        throw DecodeException(PcmDecoder.message(for: error))
      }
    }

    Function("lanAddress") { () -> String? in
      return lanAddress()
    }

    AsyncFunction("startServer") { (port: Int, dir: String, page: String) throws -> [String: Any] in
      self.server?.stop()
      let s = try TransferServer(port: UInt16(port), dir: pathURL(dir), page: page) { [weak self] name, url, size in
        self?.sendEvent("onUpload", ["name": name, "uri": url.absoluteString, "size": size])
      }
      self.server = s
      var result: [String: Any] = ["port": port]
      if let ip = lanAddress() { result["ip"] = ip }
      return result
    }

    Function("stopServer") {
      self.server?.stop()
      self.server = nil
    }

    Function("setKeepAwake") { (on: Bool) in
      DispatchQueue.main.async {
        UIApplication.shared.isIdleTimerDisabled = on
      }
    }

    Function("enableLongFormAudio") { () -> Bool in
      return LongFormAudio.enable()
    }

    Function("audioRoute") { () -> [String: Any] in
      let session = AVAudioSession.sharedInstance()
      return [
        "category": session.category.rawValue,
        "policy": LongFormAudio.routeSharingPolicy,
        "outputs": session.currentRoute.outputs.map { ["type": $0.portType.rawValue, "name": $0.portName] },
      ]
    }

    View(AirPlayButtonView.self) {
      Prop("color") { (view: AirPlayButtonView, color: UIColor?) in
        view.picker.tintColor = color ?? .white
      }
      Prop("activeColor") { (view: AirPlayButtonView, color: UIColor?) in
        view.picker.activeTintColor = color ?? .systemBlue
      }
    }

    OnDestroy {
      self.server?.stop()
      self.server = nil
    }
  }
}
