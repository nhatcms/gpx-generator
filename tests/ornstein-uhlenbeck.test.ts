import { describe, it, expect } from 'vitest';
import { createRng } from '../src/core/models/random';
import {
  generateOUSeries,
  fromPhysical,
  autocorrelation,
} from '../src/core/models/ornstein-uhlenbeck';

const N = 10_000;

function stats(series: readonly number[]): { mean: number; sd: number } {
  const mean = series.reduce((a, b) => a + b, 0) / series.length;
  const variance =
    series.reduce((a, b) => a + (b - mean) ** 2, 0) / (series.length - 1);
  return { mean, sd: Math.sqrt(variance) };
}

describe('createRng', () => {
  it('cùng hạt giống cho cùng chuỗi', () => {
    const a = createRng(42);
    const b = createRng(42);
    for (let i = 0; i < 100; i += 1) expect(a.next()).toBe(b.next());
  });

  it('khác hạt giống cho chuỗi khác', () => {
    const a = createRng(1);
    const b = createRng(2);
    const sameCount = Array.from({ length: 100 }, () =>
      a.next() === b.next() ? 1 : 0,
    ).reduce<number>((x, y) => x + y, 0);
    expect(sameCount).toBe(0);
  });

  it('next() nằm trong [0, 1)', () => {
    const rng = createRng(7);
    for (let i = 0; i < 10_000; i += 1) {
      const v = rng.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('gaussian() có trung bình 0 và độ lệch chuẩn 1', () => {
    const rng = createRng(123);
    const series = Array.from({ length: 100_000 }, () => rng.gaussian());
    const { mean, sd } = stats(series);
    expect(Math.abs(mean)).toBeLessThan(0.02);
    expect(Math.abs(sd - 1)).toBeLessThan(0.02);
  });

  it('cache giá trị Box–Muller thứ hai, không lãng phí một nửa', () => {
    // Nếu không cache, chuỗi sẽ chỉ gồm các giá trị cos và lệch thống kê.
    const rng = createRng(99);
    const series = Array.from({ length: 50_000 }, () => rng.gaussian());
    const { sd } = stats(series);
    expect(Math.abs(sd - 1)).toBeLessThan(0.03);

    // Kurtosis của phân phối chuẩn là 3.
    const { mean } = stats(series);
    const m4 = series.reduce((a, b) => a + (b - mean) ** 4, 0) / series.length;
    expect(Math.abs(m4 / sd ** 4 - 3)).toBeLessThan(0.2);
  });
});

describe('generateOUSeries', () => {
  it('trung bình hội tụ về μ', () => {
    const rng = createRng(1);
    const params = { ...fromPhysical(30, 4), mu: 0 };
    const series = generateOUSeries(N, 1, params, rng);
    const { mean, sd } = stats(series);
    expect(Math.abs(mean - params.mu)).toBeLessThan(0.05 * sd + 0.2);
  });

  it('độ lệch chuẩn khớp giá trị dừng lý thuyết σ/√(2θ)', () => {
    for (const target of [2.5, 4, 8]) {
      const rng = createRng(target * 100);
      const series = generateOUSeries(N, 1, fromPhysical(30, target), rng);
      const { sd } = stats(series);
      expect(Math.abs(sd - target) / target).toBeLessThan(0.1);
    }
  });

  it('tự tương quan ở độ trễ τ xấp xỉ 1/e — quá trình thực sự có tương quan', () => {
    // Đây là test quan trọng nhất của mục này: nó phân biệt OU với nhiễu trắng.
    for (const tau of [20, 45]) {
      const rng = createRng(tau);
      const series = generateOUSeries(N, 1, fromPhysical(tau, 4), rng);
      const ac = autocorrelation(series, tau);
      expect(Math.abs(ac - 1 / Math.E)).toBeLessThan(0.08);
    }
  });

  it('tự tương quan giảm dần theo độ trễ', () => {
    const rng = createRng(5);
    const series = generateOUSeries(N, 1, fromPhysical(40, 4), rng);
    const lags = [0, 10, 20, 40, 80, 160];
    const acs = lags.map((l) => autocorrelation(series, l));
    expect(acs[0]).toBeCloseTo(1, 5);
    for (let i = 1; i < acs.length; i += 1) {
      expect(acs[i]!).toBeLessThan(acs[i - 1]!);
    }
  });

  it('nhiễu trắng cho tự tương quan gần 0 — xác nhận test trên có ý nghĩa', () => {
    const rng = createRng(11);
    const white = Array.from({ length: N }, () => rng.gaussian() * 4);
    expect(Math.abs(autocorrelation(white, 30))).toBeLessThan(0.05);
  });

  it('cùng hạt giống cho cùng chuỗi, khác hạt giống cho chuỗi khác', () => {
    const p = fromPhysical(30, 4);
    const a = generateOUSeries(500, 1, p, createRng(42));
    const b = generateOUSeries(500, 1, p, createRng(42));
    const c = generateOUSeries(500, 1, p, createRng(43));
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  it('khởi tạo từ phân phối dừng: đoạn đầu không có phương sai nhỏ giả tạo', () => {
    const p = fromPhysical(30, 4);
    const firstValues: number[] = [];
    for (let seed = 0; seed < 2000; seed += 1) {
      firstValues.push(generateOUSeries(1, 1, p, createRng(seed))[0]!);
    }
    const { sd } = stats(firstValues);
    expect(Math.abs(sd - 4) / 4).toBeLessThan(0.15);
  });
});

describe('fromPhysical', () => {
  it('θ là nghịch đảo thời gian tương quan', () => {
    expect(fromPhysical(30, 4).theta).toBeCloseTo(1 / 30, 10);
  });

  it('σ cho ra đúng độ lệch chuẩn dừng', () => {
    const { theta, sigma } = fromPhysical(45, 2.5);
    expect(sigma / Math.sqrt(2 * theta)).toBeCloseTo(2.5, 10);
  });

  it('từ chối thời gian tương quan không dương', () => {
    expect(() => fromPhysical(0, 1)).toThrow();
    expect(() => fromPhysical(-5, 1)).toThrow();
  });
});
