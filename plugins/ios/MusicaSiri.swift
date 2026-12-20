import AppIntents
import Foundation
import SQLite3
import UIKit

// Siri & Shortcuts for musica, built on App Intents. Unlike SiriKit media intents this needs no
// entitlement, so it works when the app is sideloaded with a free Apple ID.
//
// Copied into the app target by plugins/withMusicaSiri.js. Intents don't play anything here:
// they hand the command to JavaScript (src/siri.ts) through UserDefaults plus a notification that
// modules/musica-media forwards as the `onSiri` event.

enum MusicaSiri {
  static let pendingKey = "musica.siri.pending"
  static let notification = Notification.Name("MusicaSiriCommand")

  /// Called from AppDelegate: keeps Siri's list of song, album, artist and playlist names current.
  static func start() {
    MusicaShortcuts.updateAppShortcutParameters()
    _ = NotificationCenter.default.addObserver(
      forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
    ) { _ in
      MusicaShortcuts.updateAppShortcutParameters()
    }
  }

  static func send(_ command: [String: String]) {
    var cmd = command
    cmd["at"] = String(Date().timeIntervalSince1970)
    UserDefaults.standard.set(cmd, forKey: pendingKey)
    NotificationCenter.default.post(name: notification, object: nil)
  }
}

// MARK: - Library (read straight from the app's SQLite database)

enum MusicaLibrary {
  /// Every playable thing as (id, name, kind). IDs match src/auto/tree.ts list IDs.
  private static let all = """
    SELECT 'pl:' || id AS id, name, 'Playlist' AS kind, 0 AS rank FROM playlists
    UNION ALL SELECT 'album:' || id, title, 'Album', 1 FROM albums
    UNION ALL SELECT 'artist:' || id, name, 'Artist', 2 FROM artists
      WHERE id IN (SELECT artist_id FROM track_artists)
    UNION ALL SELECT * FROM (SELECT 'song:' || id, title, 'Song', 3 FROM tracks
      ORDER BY play_count DESC, added_at DESC LIMIT 1000)
    """

  /// Names Siri learns for "Play <name> in musica". Every name multiplies each parameterized
  /// phrase and iOS caps an app at 1,000 phrases, so this keeps playlists plus the most played
  /// artists and albums. Anything else is reachable through "Search musica" and the Shortcuts app.
  private static let spoken = """
    SELECT id, name, kind FROM (
      SELECT 'pl:' || id AS id, name, 'Playlist' AS kind, 1e12 AS score FROM playlists
      UNION ALL SELECT 'artist:' || a.id, a.name, 'Artist', SUM(t.play_count) + 0.5
        FROM artists a JOIN track_artists ta ON ta.artist_id = a.id
        JOIN tracks t ON t.id = ta.track_id GROUP BY a.id
      UNION ALL SELECT 'album:' || al.id, al.title, 'Album', SUM(t.play_count)
        FROM albums al JOIN tracks t ON t.album_id = al.id GROUP BY al.id
    ) ORDER BY score DESC, name COLLATE NOCASE LIMIT 120
    """

  static func suggested() -> [LibraryItem] {
    query(spoken)
  }

  static func matching(_ text: String) -> [LibraryItem] {
    let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if q.isEmpty { return [] }
    return query(
      """
      SELECT id, name, kind FROM (\(all)) WHERE name LIKE ? ESCAPE '\\'
      ORDER BY (lower(name) = lower(?)) DESC, rank, length(name) LIMIT 30
      """,
      ["%\(escapeLike(q))%", q])
  }

  static func items(ids: [String]) -> [LibraryItem] {
    if ids.isEmpty { return [] }
    let marks = Array(repeating: "?", count: ids.count).joined(separator: ",")
    return query("SELECT id, name, kind FROM (\(all)) WHERE id IN (\(marks))", ids)
  }

  private static func escapeLike(_ s: String) -> String {
    s.replacingOccurrences(of: "\\", with: "\\\\")
      .replacingOccurrences(of: "%", with: "\\%")
      .replacingOccurrences(of: "_", with: "\\_")
  }

  private static func query(_ sql: String, _ args: [String] = []) -> [LibraryItem] {
    // expo-sqlite keeps databases in Documents/SQLite (see src/db/client.ts for the name).
    guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
    else { return [] }
    let path = docs.appendingPathComponent("SQLite/musica.db").path
    guard FileManager.default.fileExists(atPath: path) else { return [] }
    var db: OpaquePointer?
    // Read-write open (only SELECTs run) so the WAL journal used by the app can be read.
    guard sqlite3_open_v2(path, &db, SQLITE_OPEN_READWRITE, nil) == SQLITE_OK else {
      sqlite3_close(db)
      return []
    }
    defer { sqlite3_close(db) }
    sqlite3_busy_timeout(db, 2000)
    var stmt: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return [] }
    defer { sqlite3_finalize(stmt) }
    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    for (i, arg) in args.enumerated() {
      sqlite3_bind_text(stmt, Int32(i + 1), arg, -1, transient)
    }
    var out: [LibraryItem] = []
    while sqlite3_step(stmt) == SQLITE_ROW {
      guard let id = sqlite3_column_text(stmt, 0), let name = sqlite3_column_text(stmt, 1) else {
        continue
      }
      let kind = sqlite3_column_text(stmt, 2).map { String(cString: $0) } ?? ""
      out.append(LibraryItem(id: String(cString: id), name: String(cString: name), kind: kind))
    }
    return out
  }
}

// MARK: - Entity

struct LibraryItem: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Music"
  static let defaultQuery = LibraryItemQuery()

  let id: String
  let name: String
  let kind: String

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(name)", subtitle: "\(kind)")
  }
}

struct LibraryItemQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [LibraryItem] {
    MusicaLibrary.items(ids: identifiers)
  }

  func entities(matching string: String) async throws -> [LibraryItem] {
    MusicaLibrary.matching(string)
  }

  func suggestedEntities() async throws -> [LibraryItem] {
    MusicaLibrary.suggested()
  }
}

// MARK: - Intents

struct PlayInMusicaIntent: AppIntent {
  static let title: LocalizedStringResource = "Play in musica"
  static let description = IntentDescription(
    "Plays a song, album, artist or playlist from your musica library.")
  static let openAppWhenRun = true

  @Parameter(title: "Music")
  var item: LibraryItem

  func perform() async throws -> some IntentResult {
    MusicaSiri.send(["action": "play", "id": item.id, "name": item.name])
    return .result()
  }
}

struct ShuffleMusicaIntent: AppIntent {
  static let title: LocalizedStringResource = "Shuffle all music"
  static let description = IntentDescription("Shuffles your whole musica library.")
  static let openAppWhenRun = true

  func perform() async throws -> some IntentResult {
    MusicaSiri.send(["action": "play", "id": "shuffle"])
    return .result()
  }
}

struct SearchMusicaIntent: AppIntent {
  static let title: LocalizedStringResource = "Search and play"
  static let description = IntentDescription(
    "Asks what to play, then plays the best match from your musica library.")
  static let openAppWhenRun = true

  @Parameter(title: "Song, album or artist", requestValueDialog: IntentDialog("What should I play?"))
  var query: String

  func perform() async throws -> some IntentResult {
    MusicaSiri.send(["action": "search", "query": query])
    return .result()
  }
}

/// Words Siri understands for each mood (one case per word: synonyms need iOS 17).
enum MusicaMood: String, AppEnum {
  case sad, slow, chill, calm, relaxing, happy, upbeat, dance, party, energetic, workout

  /// MoodId in src/mood/moods.ts.
  var moodId: String {
    switch self {
    case .sad, .slow: return "low"
    case .chill, .calm, .relaxing: return "chill"
    case .happy, .upbeat: return "happy"
    case .dance, .party: return "dance"
    case .energetic, .workout: return "energy"
    }
  }

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Mood"
  static let caseDisplayRepresentations: [MusicaMood: DisplayRepresentation] = [
    .sad: "sad", .slow: "slow", .chill: "chill", .calm: "calm", .relaxing: "relaxing",
    .happy: "happy", .upbeat: "upbeat", .dance: "dance", .party: "party",
    .energetic: "energetic", .workout: "workout",
  ]
}

struct PlayMoodIntent: AppIntent {
  static let title: LocalizedStringResource = "Play a mood"
  static let description = IntentDescription(
    "Shuffles songs from your musica library that fit a mood: sad, chill, happy, dance or energetic.")
  static let openAppWhenRun = true

  @Parameter(title: "Mood")
  var mood: MusicaMood

  func perform() async throws -> some IntentResult {
    MusicaSiri.send(["action": "play", "id": "col:mood-\(mood.moodId)"])
    return .result()
  }
}

// MARK: - Siri phrases
//
// iOS caps an app at 1,000 phrases, counting every name a \(\.$item) phrase can take (see
// MusicaLibrary.spoken). Phrases that don't start with "Play" or "Shuffle" are listed too: Siri may
// send those verbs to its media handling, which a free Apple ID can't support.

struct MusicaShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: PlayInMusicaIntent(),
      phrases: [
        "Play \(\.$item) in \(.applicationName)",
        "Play \(\.$item) on \(.applicationName)",
        "Start \(\.$item) in \(.applicationName)",
        "Put on \(\.$item) in \(.applicationName)",
        "\(.applicationName) play \(\.$item)",
      ])
    AppShortcut(
      intent: ShuffleMusicaIntent(),
      phrases: [
        "Shuffle \(.applicationName)",
        "Shuffle my \(.applicationName)",
        "Mix up \(.applicationName)",
        "Start \(.applicationName)",
        "Play \(.applicationName)",
        "Play music in \(.applicationName)",
        "\(.applicationName) shuffle",
      ])
    AppShortcut(
      intent: SearchMusicaIntent(),
      phrases: [
        "Search \(.applicationName)",
        "Search in \(.applicationName)",
        "Find a song in \(.applicationName)",
        "Ask \(.applicationName) for a song",
        "\(.applicationName) request",
      ])
    AppShortcut(
      intent: PlayMoodIntent(),
      phrases: [
        "Play \(\.$mood) music in \(.applicationName)",
        "Play \(\.$mood) songs in \(.applicationName)",
        "Play something \(\.$mood) in \(.applicationName)",
        "Start a \(\.$mood) mix in \(.applicationName)",
        "\(.applicationName) I'm feeling \(\.$mood)",
      ])
  }
}
