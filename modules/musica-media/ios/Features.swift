import Foundation

/// The per-frame measurements behind remix analysis; mirrors Features.kt and
/// src/remix/analyze.ts extractFeatures exactly. See Features.kt for the output layout.
enum Features {
  private static let rate = 16000.0
  private static let hop = 256
  private static let nfft = 1024
  private static let chromaN = 4096
  private static let chromaHop = 2048
  private static let nBands = 12

  private final class Fft {
    let n: Int
    let cosT: [Double]
    let sinT: [Double]
    let rev: [Int]
    let window: [Double]
    var re: [Double]
    var im: [Double]

    init(_ n: Int) {
      self.n = n
      cosT = (0..<n / 2).map { cos(-2 * Double.pi * Double($0) / Double(n)) }
      sinT = (0..<n / 2).map { sin(-2 * Double.pi * Double($0) / Double(n)) }
      let bits = Int(log2(Double(n)).rounded())
      rev = (0..<n).map { i in
        var x = 0
        for b in 0..<bits { x |= ((i >> b) & 1) << (bits - 1 - b) }
        return x
      }
      window = (0..<n).map { 0.5 - 0.5 * cos(2 * Double.pi * Double($0) / Double(n)) }
      re = [Double](repeating: 0, count: n)
      im = [Double](repeating: 0, count: n)
    }

    func magnitudes(_ pcm: UnsafeBufferPointer<Float>, centre: Int, out: inout [Double]) {
      let start = centre - n / 2
      for i in 0..<n {
        let s = start + i
        re[rev[i]] = s >= 0 && s < pcm.count ? Double(pcm[s]) * window[i] : 0
        im[i] = 0
      }
      var size = 2
      while size <= n {
        let half = size >> 1
        let step = n / size
        var i = 0
        while i < n {
          for j in 0..<half {
            let k = j * step
            let a = i + j
            let b = a + half
            let tr = re[b] * cosT[k] - im[b] * sinT[k]
            let ti = re[b] * sinT[k] + im[b] * cosT[k]
            re[b] = re[a] - tr
            im[b] = im[a] - ti
            re[a] += tr
            im[a] += ti
          }
          i += size
        }
        size <<= 1
      }
      for k in 0...(n / 2) { out[k] = (re[k] * re[k] + im[k] * im[k]).squareRoot() }
    }
  }

  static func extract(pcm url: URL, out: URL) throws -> Int {
    // Mapped and read in place: no heap copy of the decoded song.
    let data = try Data(contentsOf: url, options: .alwaysMapped)
    let count = data.count / 4

    var flux: [Float] = []
    var low: [Float] = []
    var bands: [Float] = []
    var rms: [Float] = []
    var chroma: [Float] = []
    var weight: [Float] = []
    let n = count / hop + 1
    let n2 = count / chromaHop + 1

    data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
      let pcm = UnsafeBufferPointer(start: raw.baseAddress?.assumingMemoryBound(to: Float.self), count: count)
      // Frame features.
      let bins = nfft / 2 + 1
      let binHz = rate / Double(nfft)
      let lowBins = Int((160 / binHz).rounded())
      let edges = (0...nBands).map { i in
        max(1, Int(((40 * pow(8000.0 / 40, Double(i) / Double(nBands))) / binHz).rounded()))
      }
      let fft = Fft(nfft)
      var mag = [Double](repeating: 0, count: bins)
      var logv = [Double](repeating: 0, count: bins)
      var prev = [Double](repeating: 0, count: bins)
      flux = [Float](repeating: 0, count: n)
      low = [Float](repeating: 0, count: n)
      bands = [Float](repeating: 0, count: n * nBands)
      rms = [Float](repeating: 0, count: n)
      for f in 0..<n {
        fft.magnitudes(pcm, centre: f * hop, out: &mag)
        var fl = 0.0
        var lo = 0.0
        for k in 1..<bins {
          let v = log1p(10 * mag[k])
          logv[k] = v
          let d = v - prev[k]
          if d > 0 {
            fl += d
            if k <= lowBins { lo += d }
          }
        }
        if f > 0 {
          flux[f] = Float(fl)
          low[f] = Float(lo)
        }
        prev = logv
        for b in 0..<nBands {
          var e = 0.0
          var k = edges[b]
          while k < min(bins, edges[b + 1]) {
            e += mag[k] * mag[k]
            k += 1
          }
          bands[f * nBands + b] = Float(log10(1e-9 + e))
        }
        var s = 0.0
        let o = f * hop
        let m = min(hop, count - o)
        if m > 0 { for i in 0..<m { s += Double(pcm[o + i]) * Double(pcm[o + i]) } }
        rms[f] = m > 0 ? Float((s / Double(m)).squareRoot()) : 0
      }

      // Chroma.
      let cBins = chromaN / 2 + 1
      let cHz = rate / Double(chromaN)
      let kLo = Int(ceil(60 / cHz))
      let kHi = Int(floor(2100 / cHz))
      var pcOf = [Int](repeating: -1, count: cBins)
      var wOf = [Double](repeating: 0, count: cBins)
      for k in kLo...kHi {
        let p = 69 + 12 * log2(Double(k) * cHz / 440)
        let r = (p + 0.5).rounded(.down)
        pcOf[k] = ((Int(r) % 12) + 12) % 12
        wOf[k] = pow(cos(Double.pi * (p - r)), 2)
      }
      let cfft = Fft(chromaN)
      var cmag = [Double](repeating: 0, count: cBins)
      chroma = [Float](repeating: 0, count: n2 * 12)
      weight = [Float](repeating: 0, count: n2)
      for f in 0..<n2 {
        cfft.magnitudes(pcm, centre: f * chromaHop, out: &cmag)
        var acc = [Double](repeating: 0, count: 12)
        var total = 0.0
        for k in kLo...kHi {
          let v = cmag[k].squareRoot() * wOf[k]
          acc[pcOf[k]] += v
          total += v
        }
        weight[f] = Float(total)
        for c in 0..<12 { chroma[f * 12 + c] = Float(total > 0 ? acc[c] / total : acc[c]) }
      }
    }

    var outData = Data()
    for v in [Int32(count), Int32(n), Int32(n2)] {
      var x = v.littleEndian
      outData.append(Data(bytes: &x, count: 4))
    }
    for a in [flux, low, bands, rms, chroma, weight] {
      a.withUnsafeBufferPointer { outData.append(Data(buffer: $0)) }
    }
    try outData.write(to: out)
    return count
  }
}
