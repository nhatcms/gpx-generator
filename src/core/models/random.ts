/** PRNG có hạt giống. Cùng hạt giống luôn cho cùng chuỗi. */
export interface Rng {
  /** Số thực đều trong [0, 1). */
  next(): number;
  /** Số thực theo phân phối chuẩn, trung bình 0, độ lệch chuẩn 1. */
  gaussian(): number;
}

/**
 * Đưa hạt giống về số nguyên 32-bit.
 *
 * Số nguyên 32-bit (kể cả âm, kết quả của phép XOR trộn luồng) giữ cách quy
 * đổi `>>> 0` cũ để file cũ tái lập được. Số khác (thập phân, quá lớn) được
 * băm FNV-1a trên biểu diễn chuỗi thay vì cắt — phép cắt cho 1,7 và 1 cùng
 * một chuỗi.
 */
function normalizeSeed(seed: number): number {
  if (Number.isInteger(seed) && seed >= -2147483648 && seed < 4294967296) return seed >>> 0;
  let hash = 0x811c9dc5;
  for (const ch of String(seed)) {
    hash ^= ch.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * mulberry32 — nhỏ, nhanh, chất lượng thống kê đủ tốt cho mô phỏng này.
 *
 * Dùng PRNG có hạt giống thay vì Math.random() để test tái lập được, để người
 * dùng tạo lại đúng file cũ bằng cách nhập lại hạt giống, và để gỡ lỗi dễ hơn.
 */
export function createRng(seed: number): Rng {
  let state = normalizeSeed(seed);

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Box–Muller sinh hai giá trị mỗi lần; cache giá trị thứ hai để không lãng
  // phí một nửa và không làm lệch thống kê.
  let spare: number | null = null;

  const gaussian = (): number => {
    if (spare !== null) {
      const value = spare;
      spare = null;
      return value;
    }
    // u phải khác 0 vì log(0) phân kỳ.
    let u = next();
    while (u === 0) u = next();
    const v = next();

    const mag = Math.sqrt(-2 * Math.log(u));
    spare = mag * Math.sin(2 * Math.PI * v);
    return mag * Math.cos(2 * Math.PI * v);
  };

  return { next, gaussian };
}
