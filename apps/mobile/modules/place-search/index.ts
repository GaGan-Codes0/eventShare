import { requireOptionalNativeModule } from 'expo-modules-core';

/** One row in the Venue field's suggestion list. */
export type PlaceSuggestion = { id: string; title: string; subtitle: string };

/** A picked place: what to show, the one-line address, and the point to open in a maps app. */
export type PickedPlace = { name: string; address: string; latitude: number; longitude: number };

/**
 * The whole contract between the app and a maps provider. Apple Maps implements it on iPhone
 * (ios/PlaceSearchModule.swift). Google Places on Android, or a Flutter plugin, implements the
 * same two calls under the same native name, "PlaceSearch", and the app needs no other change.
 */
export type PlaceSearchProvider = {
  /** Places matching what's been typed so far; an empty list when there are none or it failed. */
  suggest(query: string): Promise<PlaceSuggestion[]>;
  /** The full place for a suggestion `suggest` just returned, or null if it can't be found. */
  resolve(id: string): Promise<PickedPlace | null>;
};

/** Null where no provider is built in (Android today, web): the Venue field is then plain text. */
export const placeSearch = requireOptionalNativeModule<PlaceSearchProvider>('PlaceSearch');
