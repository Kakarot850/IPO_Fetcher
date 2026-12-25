import { describe, expect, it } from 'vitest';
import { evaluateThreshold, parseGainCommand, parseGainInput } from '../src/services/threshold';
import { computeDerivedMetrics, computeListingGainPct, deriveStatus } from '../src/services/metrics';
import { fromIst } from '../src/services/time';

describe('evaluateThreshold', () => {
  const strict = { minGainPct: 25, filterMode: 'STRICT' as const };
  const highlight = { minGainPct: 25, filterMode: 'HIGHLIGHT' as const };

  it('STRICT suppresses IPOs below the threshold and unknown GMP', () => {
    expect(evaluateThreshold({ gmpPercentage: 24.99 }, strict)).toEqual({ include: false, highlight: false });
    expect(evaluateThreshold({ gmpPercentage: null }, strict)).toEqual({ include: false, highlight: false });
    expect(evaluateThreshold({ gmpPercentage: 25 }, strict)).toEqual({ include: true, highlight: true });
  });

  it('HIGHLIGHT includes everything and badges qualifiers', () => {
    expect(evaluateThreshold({ gmpPercentage: 10 }, highlight)).toEqual({ include: true, highlight: false });
    expect(evaluateThreshold({ gmpPercentage: 30 }, highlight)).toEqual({ include: true, highlight: true });
  });

  it('a zero threshold filters and badges nothing', () => {
    expect(evaluateThreshold({ gmpPercentage: -5 }, { minGainPct: 0, filterMode: 'STRICT' })).toEqual({
      include: true,
      highlight: false,
    });
  });
});

describe('parseGainInput', () => {
  it.each([
    ['25', 25],
    ['12.5', 12.5],
    ['25%', 25],
    [' 0 ', 0],
  ])('parses %s', (raw, expected) => expect(parseGainInput(raw)).toBe(expected));

  it.each([undefined, '', 'abc', '-5', '1e3', '5000', '₹50', 'rs 20'])('rejects %s', (raw) =>
    expect(parseGainInput(raw)).toBeNull(),
  );
});

describe('parseGainCommand', () => {
  it('parses flexible formats and optional mode', () => {
    expect(parseGainCommand('25')).toEqual({ minGainPct: 25 });
    expect(parseGainCommand('25%')).toEqual({ minGainPct: 25 });
    expect(parseGainCommand('+20%')).toEqual({ minGainPct: 20 });
    expect(parseGainCommand('>= 15%')).toEqual({ minGainPct: 15 });
    expect(parseGainCommand('gmp 20%')).toEqual({ minGainPct: 20 });
    expect(parseGainCommand('25 strict')).toEqual({ minGainPct: 25, filterMode: 'STRICT' });
    expect(parseGainCommand('15 highlight')).toEqual({ minGainPct: 15, filterMode: 'HIGHLIGHT' });
    expect(parseGainCommand('off')).toEqual({ minGainPct: 0 });
    expect(parseGainCommand('reset')).toEqual({ minGainPct: 0 });
    expect(parseGainCommand('gmp off')).toEqual({ minGainPct: 0 });
  });

  it.each([undefined, '', '₹50', 'Rs 100', 'inr 20', '-5', '5000', '20 invalid'])(
    'rejects %s',
    (raw) => expect(parseGainCommand(raw)).toBeNull(),
  );
});

describe('computeDerivedMetrics', () => {
  it('computes GMP %, lot profit and min retail investment', () => {
    expect(computeDerivedMetrics({ priceBandMax: 172, lotSize: 87, gmpAmount: 40 })).toEqual({
      gmpPercentage: 23.26,
      estimatedLotProfit: 3480,
      minRetailInvestment: 14964,
    });
  });

  it('returns nulls when inputs are missing', () => {
    expect(computeDerivedMetrics({ priceBandMax: null, lotSize: 10, gmpAmount: 5 }).gmpPercentage).toBeNull();
    expect(computeDerivedMetrics({ priceBandMax: 100, lotSize: null, gmpAmount: 5 }).estimatedLotProfit).toBeNull();
  });

  it('computes listing gain vs the upper band', () => {
    expect(computeListingGainPct(213.1, 158)).toBe(34.87);
    expect(computeListingGainPct(null, 158)).toBeNull();
  });
});

describe('deriveStatus', () => {
  const ipo = {
    openDate: fromIst(2026, 12, 1, 10),
    closeDate: fromIst(2026, 12, 3, 17),
    allotmentDate: fromIst(2026, 12, 4),
    listingDate: fromIst(2026, 12, 8),
    listingPrice: null,
  };
  it.each([
    [fromIst(2026, 11, 30, 12), 'UPCOMING'],
    [fromIst(2026, 12, 1, 10), 'OPEN'],
    [fromIst(2026, 12, 3, 16, 59), 'OPEN'],
    [fromIst(2026, 12, 3, 17), 'CLOSED'],
    [fromIst(2026, 12, 4, 18), 'ALLOTTED'],
    [fromIst(2026, 12, 8, 10), 'LISTED'],
  ])('at %s is %s', (now, expected) => expect(deriveStatus(ipo, now)).toBe(expected));

  it('upgrades but never downgrades using the source hint', () => {
    expect(deriveStatus(ipo, fromIst(2026, 12, 4, 9), 'ALLOTTED')).toBe('ALLOTTED');
    expect(deriveStatus(ipo, fromIst(2026, 12, 4, 9), 'OPEN')).toBe('CLOSED');
  });
});
