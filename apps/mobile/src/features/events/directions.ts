import type { EventPlace } from '@eventshare/shared';
import { Linking, Platform } from 'react-native';

/**
 * Opens the venue in the phone's maps app: the exact point when the host picked it from a map
 * search, otherwise a search for the typed name. No maps SDK or key: Apple Maps' and Android's own
 * links, so it works the same whichever provider the Venue field used.
 */
export function openVenue(location: string, place: EventPlace | null) {
  const q = encodeURIComponent(place ? `${location}, ${place.address}` : location);
  const at = place && `${place.latitude},${place.longitude}`;
  const url =
    Platform.OS === 'android'
      ? at
        ? `geo:${at}?q=${at}(${encodeURIComponent(location)})`
        : `geo:0,0?q=${q}`
      : at
        ? `https://maps.apple.com/?ll=${at}&q=${encodeURIComponent(location)}`
        : `https://maps.apple.com/?q=${q}`;
  void Linking.openURL(url).catch(() => undefined);
}
