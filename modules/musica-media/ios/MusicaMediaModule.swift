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
  private var siriObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("MusicaMedia")

    Events("onUpload", "onSiri")

    // Siri & Shortcuts (MusicaSiri.swift in the app target) store a pending command and post this
    // notification; JS then takes the command. Constants must match MusicaSiri.swift.
    OnCreate {
      self.siriObserver = NotificationCenter.default.addObserver(
        forName: Notification.Name("MusicaSiriCommand"), object: nil, queue: .main
      ) { [weak self] _ in
        self?.sendEvent("onSiri", [:])
      }
    }

    Function("takeSiriCommand") { () -> [String: String]? in
      let key = "musica.siri.pending"
      guard let cmd = UserDefaults.standard.dictionary(forKey: key) as? [String: String] else { return nil }
      UserDefaults.standard.removeObject(forKey: key)
      return cmd
    }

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

    OnDestroy {
      self.server?.stop()
      self.server = nil
      if let o = self.siriObserver { NotificationCenter.default.removeObserver(o) }
      self.siriObserver = nil
    }
  }
}
