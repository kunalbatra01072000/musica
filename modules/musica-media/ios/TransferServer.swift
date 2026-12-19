import Foundation
import Network

/// Minimal HTTP/1.1 server for Wi-Fi transfer (Network.framework, no dependencies).
/// GET / serves the upload page; PUT /upload?name=… streams the body into `dir`.
final class TransferServer {
  private let listener: NWListener
  private let queue = DispatchQueue(label: "musica.transfer")
  let dir: URL
  let page: Data
  let onUpload: (String, URL, Int) -> Void

  init(port: UInt16, dir: URL, page: String, onUpload: @escaping (String, URL, Int) -> Void) throws {
    guard let p = NWEndpoint.Port(rawValue: port) else { throw TransferError("Bad port") }
    let params = NWParameters.tcp
    params.allowLocalEndpointReuse = true
    listener = try NWListener(using: params, on: p)
    self.dir = dir
    self.page = Data(page.utf8)
    self.onUpload = onUpload
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    listener.newConnectionHandler = { [weak self] connection in
      guard let self = self else {
        connection.cancel()
        return
      }
      connection.start(queue: self.queue)
      HttpConnection(connection: connection, server: self).readHead()
    }
    listener.start(queue: queue)
  }

  func stop() {
    listener.cancel()
  }
}

struct TransferError: Error, CustomStringConvertible {
  let description: String
  init(_ d: String) { description = d }
}

private final class HttpConnection {
  private let connection: NWConnection
  private let server: TransferServer
  private var buffer = Data()
  private var file: FileHandle?
  private var fileURL: URL?
  private var name = "upload"
  private var expected = 0
  private var received = 0

  init(connection: NWConnection, server: TransferServer) {
    self.connection = connection
    self.server = server
  }

  func readHead() {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isComplete, error in
      if let data = data { self.buffer.append(data) }
      if let range = self.buffer.range(of: Data("\r\n\r\n".utf8)) {
        let head = String(decoding: self.buffer.subdata(in: 0..<range.lowerBound), as: UTF8.self)
        let rest = self.buffer.subdata(in: range.upperBound..<self.buffer.count)
        self.buffer = Data()
        self.route(head: head, body: rest)
      } else if error != nil || isComplete || self.buffer.count > 65536 {
        self.connection.cancel()
      } else {
        self.readHead()
      }
    }
  }

  private func route(head: String, body: Data) {
    let lines = head.components(separatedBy: "\r\n")
    let parts = (lines.first ?? "").split(separator: " ").map(String.init)
    guard parts.count >= 2 else { return respond(400, "text/plain", Data("Bad request".utf8)) }
    var headers: [String: String] = [:]
    for line in lines.dropFirst() {
      guard let i = line.firstIndex(of: ":") else { continue }
      headers[line[..<i].trimmingCharacters(in: .whitespaces).lowercased()] =
        line[line.index(after: i)...].trimmingCharacters(in: .whitespaces)
    }
    let method = parts[0]
    let components = URLComponents(string: "http://local" + parts[1])
    let path = components?.path ?? "/"

    if method == "GET" && (path == "/" || path == "/index.html") {
      return respond(200, "text/html; charset=utf-8", server.page)
    }
    if method == "PUT" && path == "/upload" {
      guard let length = Int(headers["content-length"] ?? "") else {
        return respond(411, "text/plain", Data("Length required".utf8))
      }
      let raw = components?.queryItems?.first(where: { $0.name == "name" })?.value ?? "upload"
      name = sanitize(raw)
      expected = length
      let url = server.dir.appendingPathComponent("\(UInt64(Date().timeIntervalSince1970 * 1000))-\(name)")
      FileManager.default.createFile(atPath: url.path, contents: nil)
      guard let handle = try? FileHandle(forWritingTo: url) else {
        return respond(500, "text/plain", Data("Can't save".utf8))
      }
      file = handle
      fileURL = url
      write(body)
      return readBody()
    }
    respond(404, "text/plain", Data("Not found".utf8))
  }

  private func write(_ data: Data) {
    guard !data.isEmpty else { return }
    let chunk = data.prefix(expected - received)
    file?.write(chunk)
    received += chunk.count
  }

  private func readBody() {
    if received >= expected { return finishUpload() }
    connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { data, _, isComplete, error in
      if let data = data { self.write(data) }
      if self.received >= self.expected {
        self.finishUpload()
      } else if error != nil || isComplete {
        self.file?.closeFile()
        if let url = self.fileURL { try? FileManager.default.removeItem(at: url) }
        self.connection.cancel()
      } else {
        self.readBody()
      }
    }
  }

  private func finishUpload() {
    file?.closeFile()
    file = nil
    if let url = fileURL { server.onUpload(name, url, received) }
    respond(200, "application/json", Data("{\"ok\":true}".utf8))
  }

  private func respond(_ status: Int, _ type: String, _ body: Data) {
    let reason = [200: "OK", 400: "Bad Request", 404: "Not Found", 411: "Length Required", 500: "Internal Server Error"][status] ?? "OK"
    var out = Data("HTTP/1.1 \(status) \(reason)\r\nContent-Type: \(type)\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n".utf8)
    out.append(body)
    connection.send(content: out, completion: .contentProcessed { _ in
      self.connection.cancel()
    })
  }

  private func sanitize(_ s: String) -> String {
    let last = (s as NSString).lastPathComponent
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: " ._()-&,'[]"))
    let cleaned = String(last.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" })
    let trimmed = String(cleaned.prefix(180))
    return trimmed.isEmpty ? "upload" : trimmed
  }
}

/// IPv4 address on Wi-Fi (en0), or another en* interface, or nil.
func lanAddress() -> String? {
  var result: String?
  var ifaddr: UnsafeMutablePointer<ifaddrs>?
  guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return nil }
  defer { freeifaddrs(ifaddr) }
  var cursor: UnsafeMutablePointer<ifaddrs>? = first
  while let ptr = cursor {
    let iface = ptr.pointee
    cursor = iface.ifa_next
    guard let addr = iface.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) else { continue }
    let name = String(cString: iface.ifa_name)
    guard name.hasPrefix("en") else { continue }
    var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
    if getnameinfo(addr, socklen_t(addr.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
      let ip = String(cString: host)
      if name == "en0" { return ip }
      if result == nil { result = ip }
    }
  }
  return result
}
