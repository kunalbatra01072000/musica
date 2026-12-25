import AVFoundation
import AVKit
import ExpoModulesCore

/// Keeps the player's audio session on the long-form route-sharing policy, which AirPlay needs.
///
/// expo-audio configures `.playback` without a route-sharing policy, and every `setCategory` call
/// without one (expo-audio's `setAudioModeAsync`, Studio's teardown, a media services reset) puts
/// the policy back to `.default`. With `.default` the app follows the system route instead of the
/// long-form (music) route, so picking a TV or speaker in the Now Playing AirPlay menu doesn't take
/// musica's audio there. Recording categories (Studio, voice input) are never touched.
enum LongFormAudio {
  private static let lock = NSLock()
  private static var enabled = false
  private static var observers: [NSObjectProtocol] = []

  /// Turns the policy on for `.playback` now and whenever the category comes back to `.playback`.
  @discardableResult
  static func enable() -> Bool {
    lock.lock()
    if !enabled {
      enabled = true
      let center = NotificationCenter.default
      let session = AVAudioSession.sharedInstance()
      observers.append(center.addObserver(
        forName: AVAudioSession.routeChangeNotification, object: session, queue: nil
      ) { note in
        guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              AVAudioSession.RouteChangeReason(rawValue: raw) == .categoryChange else { return }
        _ = LongFormAudio.apply()
      })
      observers.append(center.addObserver(
        forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil
      ) { _ in
        // expo-audio reconfigures the session asynchronously after a reset.
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.5) { _ = LongFormAudio.apply() }
      })
    }
    lock.unlock()
    return apply()
  }

  /// True when the session is `.playback` with the long-form policy afterwards.
  @discardableResult
  static func apply() -> Bool {
    let session = AVAudioSession.sharedInstance()
    // Recording (Studio, voice input) or silent-mode categories are left alone.
    guard session.category == .playback else { return false }
    if session.routeSharingPolicy == .longFormAudio { return true }
    do {
      // Long-form audio allows no category options (it never mixes with other audio).
      try session.setCategory(.playback, mode: .default, policy: .longFormAudio, options: [])
      return true
    } catch {
      return false
    }
  }

  static var routeSharingPolicy: String {
    switch AVAudioSession.sharedInstance().routeSharingPolicy {
    case .longFormAudio: return "longFormAudio"
    case .longFormVideo: return "longFormVideo"
    default: return "default"
    }
  }
}

/// The system AirPlay button: opens the route menu (AirPlay TVs and speakers, Bluetooth, iPhone).
final class AirPlayButtonView: ExpoView {
  let picker = AVRoutePickerView()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = false
    picker.backgroundColor = .clear
    picker.prioritizesVideoDevices = false
    picker.tintColor = .white
    addSubview(picker)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    picker.frame = bounds
  }
}
