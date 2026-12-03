/**
 * Town-level labels for the post location picker (3 December 2026). A post's place may be
 * an area — a neighbourhood, town, region or country — and for under-18s it may only ever
 * be one. Address search results can be full street addresses, so the label is rebuilt
 * from the area parts alone: never a street, house number or postcode.
 */

/** Apple Maps Server API `structuredAddress` (only the parts we use). */
export type StructuredAddress = {
  subLocality?: string;
  dependentLocalities?: string[];
  locality?: string;
  subAdministrativeArea?: string;
  administrativeArea?: string;
};

/** A part is usable when it's a name: anything with a digit could be a postcode or number. */
const clean = (s: string | undefined | null): string | null => {
  const t = (s ?? '').trim();
  return t && !/\d/.test(t) ? t : null;
};

/** "Didsbury, Manchester", "Manchester, England", "England, United Kingdom" or "France". */
export function areaLabel(a: StructuredAddress | null | undefined, country?: string | null): string | null {
  const small = clean(a?.subLocality) ?? clean(a?.dependentLocalities?.[0]);
  const town = clean(a?.locality) ?? clean(a?.subAdministrativeArea);
  const region = clean(a?.administrativeArea);
  const land = clean(country);
  if (small && town && small !== town) return `${small}, ${town}`;
  if (town) return region && region !== town ? `${town}, ${region}` : land && land !== town ? `${town}, ${land}` : town;
  if (region) return land && land !== region ? `${region}, ${land}` : region;
  return land;
}

/** Google place types that are areas, not places or addresses. */
export const GOOGLE_AREA_TYPES = new Set([
  'locality', 'sublocality', 'sublocality_level_1', 'neighborhood', 'postal_town', 'colloquial_area',
  'administrative_area_level_1', 'administrative_area_level_2', 'administrative_area_level_3', 'country',
]);

/** Keep one of each label, in order. */
export function uniqueByLabel<T extends { label: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => !seen.has(r.label.toLowerCase()) && !!seen.add(r.label.toLowerCase()));
}
