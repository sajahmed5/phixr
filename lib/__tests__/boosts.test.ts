import { boostPointsCost } from '@/lib/boost-pricing';

describe('boostPointsCost', () => {
  it('prices whole packages at the per-1k rate', () => {
    expect(boostPointsCost(1000, 100)).toBe(100);
    expect(boostPointsCost(2000, 100)).toBe(200);
    expect(boostPointsCost(50000, 100)).toBe(5000);
  });

  it('rounds part-thousands up, never down', () => {
    expect(boostPointsCost(1500, 100)).toBe(150);
    expect(boostPointsCost(1001, 100)).toBe(101); // 100.1 → 101
  });

  it('follows a changed server rate', () => {
    expect(boostPointsCost(5000, 80)).toBe(400);
  });
});
