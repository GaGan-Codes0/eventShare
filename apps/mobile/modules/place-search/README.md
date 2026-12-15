# place-search

Venue suggestions for the event's Venue field, from the phone's own maps.

| Platform | Provider | Status |
| --- | --- | --- |
| iPhone, iPad, Mac (Designed for iPad) | Apple Maps (`MKLocalSearchCompleter`) | `ios/PlaceSearchModule.swift` |
| Android | Google Places (needs an API key with billing) | not built: the Venue field is plain text |

## The contract

A provider registers a native module named `PlaceSearch` with two async calls. Nothing else in
the app knows which maps service answered.

- `suggest(query: string) → [{ id, title, subtitle }]`
  At most 8 rows. `title` is the place ("Taj Lake Palace"), `subtitle` the area
  ("Pichola, Udaipur, Rajasthan"). Answer `[]` for fewer than 2 characters, no results or any error;
  never reject. A newer call may answer an older one with `[]`.
- `resolve(id: string) → { name, address, latitude, longitude } | null`
  `id` is one `suggest` returned last. `address` is one line, at most 300 characters.

The server stores `address`, `latitude` and `longitude` with the typed venue
(`eventPlaceSchema` in packages/shared). Opening directions (`src/features/events/directions.ts`)
needs no provider: it uses the maps app's own link.

## Adding Android (Google Places)

Add `"android": { "modules": ["…placesearch.PlaceSearchModule"] }` to expo-module.config.json and a
Kotlin `Module` named `PlaceSearch` with the two calls above, backed by the Places SDK's
`findAutocompletePredictions` and `fetchPlace`. A Flutter app would expose the same two calls over a
method channel.

## Rules (from the Nightcap Swift migration)

- MapKit work stays on the main thread: both calls use `.runOnQueue(.main)`. Don't add `async`
  delegate methods that finish on a background thread.
- No entitlement or permission is needed: suggestions don't use the phone's location.
- Run it on this Mac ("My Mac (Designed for iPad)") before any TestFlight upload.
