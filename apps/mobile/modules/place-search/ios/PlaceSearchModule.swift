import ExpoModulesCore
import MapKit

/// Venue suggestions from Apple Maps, for the event's Venue field.
///
/// The JavaScript side only sees two calls, `suggest(query)` and `resolve(id)`, with plain
/// dictionaries back. That is the whole contract (see ../README.md): an Android module backed by
/// Google Places, or a Flutter plugin, implements the same two calls and nothing else changes.
///
/// Everything here runs on the main thread. MapKit's completer and its delegate are main-thread
/// objects, and Expo resolves promises from any thread, so there is never a hop to a background
/// queue that could end up calling UIKit or MapKit from the wrong place (the crash Nightcap
/// shipped in build 46).
public class PlaceSearchModule: Module {
  private lazy var completer = Completer()

  public func definition() -> ModuleDefinition {
    Name("PlaceSearch")

    /// Up to eight places and addresses matching what the host has typed so far.
    AsyncFunction("suggest") { (query: String, promise: Promise) in
      self.completer.suggest(query) { promise.resolve($0) }
    }.runOnQueue(.main)

    /// The name, one-line address and map point of a suggestion `suggest` returned,
    /// or null when Apple Maps no longer knows it.
    AsyncFunction("resolve") { (id: String, promise: Promise) in
      guard let completion = self.completer.completion(for: id) else {
        promise.resolve(nil)
        return
      }
      let search = MKLocalSearch(request: MKLocalSearch.Request(completion: completion))
      search.start { response, _ in
        // MKLocalSearch calls back on the main thread; resolve stays thread-safe either way.
        guard let item = response?.mapItems.first else {
          promise.resolve(nil)
          return
        }
        let point = Self.coordinate(of: item)
        let address = [completion.title, completion.subtitle]
          .map { $0.trimmingCharacters(in: .whitespaces) }
          .filter { !$0.isEmpty }
          .joined(separator: ", ")
        promise.resolve([
          "name": item.name ?? completion.title,
          "address": address,
          "latitude": point.latitude,
          "longitude": point.longitude,
        ])
      }
    }.runOnQueue(.main)
  }

  private static func coordinate(of item: MKMapItem) -> CLLocationCoordinate2D {
    if #available(iOS 26.0, *) {
      return item.location.coordinate
    }
    return item.placemark.coordinate
  }
}

/// Wraps MKLocalSearchCompleter, which answers through a delegate, as one callback per query.
/// A newer query answers the older one with no results, so a slow answer never overwrites a fresh one.
private final class Completer: NSObject, MKLocalSearchCompleterDelegate {
  private let completer = MKLocalSearchCompleter()
  private var waiting: (([[String: String]]) -> Void)?
  private var timeout: DispatchWorkItem?
  /// The suggestions handed out most recently, by id, so `resolve` can look them up.
  private var known: [String: MKLocalSearchCompletion] = [:]

  override init() {
    super.init()
    completer.delegate = self
    completer.resultTypes = [.address, .pointOfInterest]
  }

  func suggest(_ query: String, answer: @escaping ([[String: String]]) -> Void) {
    finish(with: [])
    let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard text.count >= 2 else {
      answer([])
      return
    }
    // The completer stays quiet when the text hasn't changed, so answer from what it already has.
    if text == completer.queryFragment, !completer.results.isEmpty {
      answer(rows(completer.results))
      return
    }
    waiting = answer
    let late = DispatchWorkItem { [weak self] in self?.finish(with: []) }
    timeout = late
    DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: late)
    completer.queryFragment = text
  }

  func completion(for id: String) -> MKLocalSearchCompletion? { known[id] }

  func completerDidUpdateResults(_ completer: MKLocalSearchCompleter) {
    finish(with: rows(completer.results))
  }

  func completer(_ completer: MKLocalSearchCompleter, didFailWithError error: Error) {
    finish(with: [])
  }

  private func rows(_ results: [MKLocalSearchCompletion]) -> [[String: String]] {
    known = [:]
    return results.prefix(8).enumerated().map { index, result in
      let id = "\(index):\(result.title)|\(result.subtitle)"
      known[id] = result
      return ["id": id, "title": result.title, "subtitle": result.subtitle]
    }
  }

  private func finish(with rows: [[String: String]]) {
    timeout?.cancel()
    timeout = nil
    let answer = waiting
    waiting = nil
    answer?(rows)
  }
}
