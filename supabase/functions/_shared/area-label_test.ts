import { assertEquals } from 'jsr:@std/assert@1';

import { areaLabel, uniqueByLabel } from './area-label.ts';

Deno.test('a neighbourhood keeps its town', () => {
  assertEquals(areaLabel({ subLocality: 'Didsbury', locality: 'Manchester', administrativeArea: 'England' }), 'Didsbury, Manchester');
});

Deno.test('a town keeps its region', () => {
  assertEquals(areaLabel({ locality: 'Manchester', administrativeArea: 'England' }, 'United Kingdom'), 'Manchester, England');
});

Deno.test('a street address becomes just its area — never the street or postcode', () => {
  // Apple puts the street in thoroughfare / fullThoroughfare, which areaLabel never reads.
  const a = { locality: 'London', administrativeArea: 'England', subLocality: 'Westminster' } as Record<string, string>;
  a.fullThoroughfare = '10 Downing Street';
  a.postCode = 'SW1A 2AA';
  assertEquals(areaLabel(a), 'Westminster, London');
});

Deno.test('parts with digits are dropped', () => {
  assertEquals(areaLabel({ subLocality: 'M20 2', locality: 'Manchester' }, 'United Kingdom'), 'Manchester, United Kingdom');
});

Deno.test('a region or country on its own', () => {
  assertEquals(areaLabel({ administrativeArea: 'Bangkok' }, 'Thailand'), 'Bangkok, Thailand');
  assertEquals(areaLabel({}, 'France'), 'France');
});

Deno.test('nothing usable gives no label', () => {
  assertEquals(areaLabel(null, null), null);
  assertEquals(areaLabel({ subLocality: '12' }, ''), null);
});

Deno.test('duplicates are dropped, ignoring case', () => {
  assertEquals(uniqueByLabel([{ label: 'Manchester, England' }, { label: 'manchester, england' }, { label: 'Leeds' }]).length, 2);
});
