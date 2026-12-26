import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import UIKit

/// Lyric video: a 9:16 MP4 of a recording with its artwork (blurred behind, and as a cover), the
/// title, and the lyrics wiping word by word, over the recording's audio. Frames are drawn with
/// Core Graphics into pixel buffers, encoded to H.264 with AVAssetWriter, then the recording's
/// audio is added without re-encoding (a passthrough export). Mirrors LyricVideo.kt; the spec
/// comes from src/studio/video.ts.
enum LyricVideo {
  private struct Word {
    let start: Double
    let end: Double
    let text: String
  }

  private struct Line {
    let start: Double
    let end: Double
    let words: [Word]
  }

  static func render(
    specJson: String, out: URL, cancelled: () -> Bool, progress: (Double) -> Void
  ) throws -> Double {
    guard let data = specJson.data(using: .utf8),
      let spec = try JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { throw StudioError("Bad video spec") }
    let w = (spec["width"] as? Int) ?? 720
    let h = (spec["height"] as? Int) ?? 1280
    let fps = (spec["fps"] as? Int) ?? 24
    guard let duration = (spec["duration"] as? NSNumber)?.doubleValue, duration > 0,
      let audioPath = spec["audio"] as? String
    else { throw StudioError("Bad video spec") }
    let accent = color(hex: (spec["accent"] as? String) ?? "#FFD54A")
    let lines = parseLines(spec["lines"])
    let frames = max(1, Int(duration * Double(fps)))
    let audioURL = fileURL(audioPath)

    let silent = FileManager.default.temporaryDirectory.appendingPathComponent("musica-video-\(UUID().uuidString).mp4")
    defer { try? FileManager.default.removeItem(at: silent) }
    let writer = try AVAssetWriter(outputURL: silent, fileType: .mp4)
    let input = AVAssetWriterInput(
      mediaType: .video,
      outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264,
        AVVideoWidthKey: w,
        AVVideoHeightKey: h,
        AVVideoCompressionPropertiesKey: [
          AVVideoAverageBitRateKey: 4_000_000,
          AVVideoMaxKeyFrameIntervalKey: fps * 2,
        ],
      ])
    input.expectsMediaDataInRealTime = false
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(
      assetWriterInput: input,
      sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: w,
        kCVPixelBufferHeightKey as String: h,
      ])
    guard writer.canAdd(input) else { throw StudioError("The video encoder isn't available") }
    writer.add(input)
    guard writer.startWriting() else {
      throw StudioError(writer.error?.localizedDescription ?? "The video encoder isn't available")
    }
    writer.startSession(atSourceTime: .zero)

    let background = makeBackground(
      artwork: spec["artwork"] as? String, title: (spec["title"] as? String) ?? "",
      subtitle: (spec["subtitle"] as? String) ?? "", w: w, h: h)
    let painter = LyricPainter(w: CGFloat(w), h: CGFloat(h), accent: accent)

    for i in 0..<frames {
      if cancelled() {
        input.markAsFinished()
        writer.cancelWriting()
        throw StudioError("Cancelled")
      }
      while !input.isReadyForMoreMediaData { Thread.sleep(forTimeInterval: 0.005) }
      guard let pool = adaptor.pixelBufferPool else { throw StudioError("The video encoder isn't available") }
      var pb: CVPixelBuffer?
      CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pb)
      guard let buffer = pb else { throw StudioError("Couldn't allocate a video frame") }
      CVPixelBufferLockBaseAddress(buffer, [])
      let t = Double(i) / Double(fps)
      if let ctx = CGContext(
        data: CVPixelBufferGetBaseAddress(buffer), width: w, height: h, bitsPerComponent: 8,
        bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
      {
        // UIKit's drawing is top-down.
        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: 1, y: -1)
        UIGraphicsPushContext(ctx)
        background.draw(in: CGRect(x: 0, y: 0, width: w, height: h))
        painter.draw(lines: lines, t: t, duration: duration)
        UIGraphicsPopContext()
      }
      CVPixelBufferUnlockBaseAddress(buffer, [])
      if !adaptor.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(i), timescale: CMTimeScale(fps))) {
        throw StudioError(writer.error?.localizedDescription ?? "Video encoding failed")
      }
      if i % fps == 0 { progress(min(0.9, Double(i) / Double(frames) * 0.9)) }
    }
    input.markAsFinished()
    let done = DispatchSemaphore(value: 0)
    writer.finishWriting { done.signal() }
    done.wait()
    if writer.status != .completed {
      throw StudioError(writer.error?.localizedDescription ?? "Video encoding failed")
    }

    // The recording's audio, added as it is.
    let composition = AVMutableComposition()
    let video = AVURLAsset(url: silent)
    let audio = AVURLAsset(url: audioURL)
    guard let vTrack = video.tracks(withMediaType: .video).first,
      let cv = composition.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid)
    else { throw StudioError("Video encoding failed") }
    let span = CMTimeRange(start: .zero, duration: CMTime(seconds: duration, preferredTimescale: 600))
    try cv.insertTimeRange(CMTimeRange(start: .zero, duration: min(vTrack.timeRange.duration, span.duration)), of: vTrack, at: .zero)
    if let aTrack = audio.tracks(withMediaType: .audio).first,
      let ca = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
    {
      try ca.insertTimeRange(CMTimeRange(start: .zero, duration: min(aTrack.timeRange.duration, span.duration)), of: aTrack, at: .zero)
    }
    try? FileManager.default.removeItem(at: out)
    try FileManager.default.createDirectory(at: out.deletingLastPathComponent(), withIntermediateDirectories: true)
    guard let export = AVAssetExportSession(asset: composition, presetName: AVAssetExportPresetPassthrough) else {
      throw StudioError("Couldn't save the video")
    }
    export.outputURL = out
    export.outputFileType = .mp4
    let exported = DispatchSemaphore(value: 0)
    export.exportAsynchronously { exported.signal() }
    exported.wait()
    if export.status != .completed {
      throw StudioError(export.error?.localizedDescription ?? "Couldn't save the video")
    }
    progress(1)
    return duration
  }

  private static func fileURL(_ s: String) -> URL {
    if s.hasPrefix("file://"), let url = URL(string: s) { return url }
    return URL(fileURLWithPath: s)
  }

  private static func color(hex: String) -> UIColor {
    var v: UInt64 = 0
    Scanner(string: hex.replacingOccurrences(of: "#", with: "")).scanHexInt64(&v)
    return UIColor(
      red: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255,
      blue: CGFloat(v & 0xff) / 255, alpha: 1)
  }

  private static func parseLines(_ value: Any?) -> [Line] {
    guard let arr = value as? [[String: Any]] else { return [] }
    return arr.compactMap { l in
      guard let s = (l["start"] as? NSNumber)?.doubleValue, let e = (l["end"] as? NSNumber)?.doubleValue
      else { return nil }
      let words = (l["words"] as? [[Any]] ?? []).compactMap { x -> Word? in
        guard x.count >= 3, let ws = (x[0] as? NSNumber)?.doubleValue,
          let we = (x[1] as? NSNumber)?.doubleValue, let text = x[2] as? String
        else { return nil }
        return Word(start: ws, end: we, text: text)
      }
      return Line(start: s, end: e, words: words)
    }
  }

  /// The still part of every frame: blurred artwork, a darkening gradient, the cover and the title.
  private static func makeBackground(artwork: String?, title: String, subtitle: String, w: Int, h: Int) -> UIImage {
    let size = CGSize(width: w, height: h)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let art = artwork.flatMap { UIImage(contentsOfFile: fileURL($0).path) }
    return UIGraphicsImageRenderer(size: size, format: format).image { r in
      let c = r.cgContext
      UIColor(red: 26 / 255, green: 22 / 255, blue: 48 / 255, alpha: 1).setFill()
      c.fill(CGRect(origin: .zero, size: size))
      if let art {
        // A cheap, smooth blur: draw tiny, then scale back up with interpolation.
        let scale = max(size.width / art.size.width, size.height / art.size.height)
        let cover = CGSize(width: art.size.width * scale, height: art.size.height * scale)
        let tinySize = CGSize(width: max(1, cover.width / 24), height: max(1, cover.height / 24))
        let tf = UIGraphicsImageRendererFormat()
        tf.scale = 1
        let tiny = UIGraphicsImageRenderer(size: tinySize, format: tf).image { _ in
          art.draw(in: CGRect(origin: .zero, size: tinySize))
        }
        c.interpolationQuality = .high
        tiny.draw(in: CGRect(x: (size.width - cover.width) / 2, y: (size.height - cover.height) / 2, width: cover.width, height: cover.height))
      }
      let colors = [UIColor(white: 0, alpha: 0.43).cgColor, UIColor(red: 8 / 255, green: 8 / 255, blue: 14 / 255, alpha: 0.84).cgColor] as CFArray
      if let g = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1]) {
        c.drawLinearGradient(g, start: .zero, end: CGPoint(x: 0, y: size.height), options: [])
      }
      let side = size.width * 0.58
      let rect = CGRect(x: (size.width - side) / 2, y: size.height * 0.12, width: side, height: side)
      let path = UIBezierPath(roundedRect: rect, cornerRadius: 28)
      if let art {
        c.saveGState()
        path.addClip()
        let s = max(side / art.size.width, side / art.size.height)
        let dw = art.size.width * s
        let dh = art.size.height * s
        art.draw(in: CGRect(x: rect.midX - dw / 2, y: rect.midY - dh / 2, width: dw, height: dh))
        c.restoreGState()
      } else {
        UIColor(white: 1, alpha: 0.23).setFill()
        path.fill()
      }
      let center = NSMutableParagraphStyle()
      center.alignment = .center
      center.lineBreakMode = .byTruncatingTail
      let titleAttrs: [NSAttributedString.Key: Any] = [
        .font: UIFont.boldSystemFont(ofSize: size.width * 0.058), .foregroundColor: UIColor.white, .paragraphStyle: center,
      ]
      let subAttrs: [NSAttributedString.Key: Any] = [
        .font: UIFont.systemFont(ofSize: size.width * 0.042), .foregroundColor: UIColor(white: 1, alpha: 0.75),
        .paragraphStyle: center,
      ]
      let textW = size.width * 0.86
      let tx = (size.width - textW) / 2
      let ty = rect.maxY + size.width * 0.05
      (title as NSString).draw(in: CGRect(x: tx, y: ty, width: textW, height: size.width * 0.08), withAttributes: titleAttrs)
      if !subtitle.isEmpty {
        (subtitle as NSString).draw(
          in: CGRect(x: tx, y: ty + size.width * 0.075, width: textW, height: size.width * 0.06), withAttributes: subAttrs)
      }
      let markAttrs: [NSAttributedString.Key: Any] = [
        .font: UIFont.systemFont(ofSize: size.width * 0.03), .foregroundColor: UIColor(white: 1, alpha: 0.47),
        .paragraphStyle: center,
      ]
      ("Sung with musica" as NSString).draw(
        in: CGRect(x: 0, y: size.height - size.width * 0.085, width: size.width, height: size.width * 0.05), withAttributes: markAttrs)
    }
  }

  /// The lyrics part of a frame: the line being sung (wiping word by word), the next one, progress.
  private final class LyricPainter {
    let w: CGFloat
    let h: CGFloat
    let accent: UIColor
    let current: UIFont
    let upcoming: UIFont
    let para: NSMutableParagraphStyle

    init(w: CGFloat, h: CGFloat, accent: UIColor) {
      self.w = w
      self.h = h
      self.accent = accent
      current = UIFont.boldSystemFont(ofSize: w * 0.066)
      upcoming = UIFont.systemFont(ofSize: w * 0.046)
      para = NSMutableParagraphStyle()
      para.alignment = .center
    }

    func draw(lines: [Line], t: Double, duration: Double) {
      let textW = w * 0.86
      let x = (w - textW) / 2
      var y = h * 0.66
      // The line being sung (from just before it starts to a second after it ends), then the next.
      let last = lines.lastIndex { $0.start - 0.4 <= t } ?? -1
      if last >= 0, t <= lines[last].end + 1.0 {
        let line = lines[last]
        let sung = line.words.filter { $0.start <= t }.count
        let text = NSMutableAttributedString()
        for (k, word) in line.words.enumerated() {
          text.append(
            NSAttributedString(
              string: word.text + (k < line.words.count - 1 ? " " : ""),
              attributes: [
                .font: current, .paragraphStyle: para,
                .foregroundColor: k < sung ? accent : UIColor(white: 1, alpha: 0.59),
              ]))
        }
        let box = text.boundingRect(
          with: CGSize(width: textW, height: h * 0.2), options: [.usesLineFragmentOrigin], context: nil)
        text.draw(with: CGRect(x: x, y: y, width: textW, height: ceil(box.height)), options: [.usesLineFragmentOrigin], context: nil)
        y += ceil(box.height) + w * 0.04
      }
      if last + 1 < lines.count {
        let up = NSAttributedString(
          string: lines[last + 1].words.map(\.text).joined(separator: " "),
          attributes: [.font: upcoming, .paragraphStyle: para, .foregroundColor: UIColor(white: 1, alpha: 0.55)])
        up.draw(with: CGRect(x: x, y: y, width: textW, height: h * 0.15), options: [.usesLineFragmentOrigin], context: nil)
      }
      let bx = w * 0.07
      let by = h * 0.91
      let bw = w * 0.86
      UIColor(white: 1, alpha: 0.27).setFill()
      UIBezierPath(roundedRect: CGRect(x: bx, y: by, width: bw, height: 6), cornerRadius: 3).fill()
      let p = duration > 0 ? CGFloat(min(1, max(0, t / duration))) : 0
      UIColor.white.setFill()
      UIBezierPath(roundedRect: CGRect(x: bx, y: by, width: bw * p, height: 6), cornerRadius: 3).fill()
    }
  }
}
