import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isPoBox,
  mapCareOfferingsToCrmType,
  nameSimilarity,
  normalizeAddressKey,
  normalizeFacilityName,
  normalizeStreet,
} from '../src/normalize.js';

test('normalizeStreet standardizes directionals and street suffixes', () => {
  assert.equal(normalizeStreet('980 West Michigan Avenue'), normalizeStreet('980 W Michigan Ave'));
  assert.equal(normalizeStreet('4850 Northwest Sylvania Avenue'), normalizeStreet('4850 NW Sylvania Ave'));
  assert.equal(normalizeStreet('199 Barks Road West'), normalizeStreet('199 Barks Rd W'));
  assert.equal(normalizeStreet('3313 Wilmington Pike'), normalizeStreet('3313 Wilmington Pk'));
  assert.equal(normalizeStreet('1125 Logan Boulevard'), normalizeStreet('1125 Logan Blvd'));
});

test('isPoBox detects PO Box variations and excludes them from physical address keys', () => {
  assert.equal(isPoBox('PO Box 517'), true);
  assert.equal(isPoBox('P.O. Box 12'), true);
  assert.equal(isPoBox('3156 W Prospect Rd'), false);
  assert.equal(normalizeAddressKey('PO Box 517', 'Ashtabula', 'OH'), '');
});

test('normalizeFacilityName and nameSimilarity distinguish minor formatting from major rebrands', () => {
  assert.equal(
    normalizeFacilityName('Bellhaven Rehab and Nursing of Grove City'),
    normalizeFacilityName('Bellhaven Rehabilitation & Nursing of Grove City')
  );
  assert.equal(
    normalizeFacilityName('Bellhaven Health Care Center of Ashland'),
    normalizeFacilityName('Bellhaven Healthcare Centre of Ashland')
  );
  assert.ok(nameSimilarity('Arbors at Bellhaven Dayton', 'The Arbors at Bellhaven - Dayton') >= 0.9);
  assert.ok(nameSimilarity('Riverbend Manor Care Center', 'Bellhaven of Chagrin Falls') < 0.35);
});

test('mapCareOfferingsToCrmType maps website labels to CRM care_type values', () => {
  assert.equal(mapCareOfferingsToCrmType(['Short-Term Rehabilitation & Nursing']), 'Skilled Nursing');
  assert.equal(mapCareOfferingsToCrmType(['Memory Support']), 'Memory Care');
  assert.equal(mapCareOfferingsToCrmType(['Assisted Living', 'Memory Support']), 'Assisted Living');
});
