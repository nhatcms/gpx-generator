import type { Rng } from './random';

export interface OUParams {
  /** Tốc độ hồi quy về trung bình. */
  theta: number;
  /** Giá trị trung bình mà quá trình hồi quy về. */
  mu: number;
  /** Cường độ nhiễu. */
  sigma: number;
}

/**
 * Một bước của quá trình Ornstein–Uhlenbeck: dx = θ(μ − x)dt + σ·dW
 *
 * Dùng nghiệm chính xác thay vì Euler–Maruyama để ổn định số học khi dt lớn.
 * Quá trình này mean-reverting và liên tục, nên nó mô hình hoá được nhiễu GPS
 * có tương quan thời gian — thứ mà nhiễu Gauss độc lập không làm được.
 */
export function stepOU(
  current: number,
  dt: number,
  theta: number,
  mu: number,
  sigma: number,
  rng: Rng,
): number {
  const decay = Math.exp(-theta * dt);
  const mean = mu + (current - mu) * decay;
  // Phương sai của phân phối dừng, co lại theo dt.
  const variance = (sigma ** 2 / (2 * theta)) * (1 - decay ** 2);
  return mean + Math.sqrt(variance) * rng.gaussian();
}

/**
 * Chuyển từ hai đại lượng có ý nghĩa vật lý trực tiếp sang (θ, σ).
 *
 * Code gọi nên nghĩ theo thời gian tương quan τ (giây) và độ lệch chuẩn dừng s
 * (mét hoặc %), vì đó là thứ đo được từ dữ liệu thật ở phase 6.
 */
export function fromPhysical(tau: number, stationarySd: number): OUParams {
  if (tau <= 0) throw new Error('Thời gian tương quan phải dương.');
  const theta = 1 / tau;
  // s = σ/√(2θ)  ⟹  σ = s·√(2θ)
  const sigma = stationarySd * Math.sqrt(2 * theta);
  return { theta, mu: 0, sigma };
}

/** Sinh cả chuỗi OU, bắt đầu từ phân phối dừng chứ không từ μ. */
export function generateOUSeries(
  n: number,
  dt: number,
  params: OUParams,
  rng: Rng,
): number[] {
  const { theta, mu, sigma } = params;
  const stationarySd = sigma / Math.sqrt(2 * theta);

  const out: number[] = new Array(n);
  // Khởi tạo từ phân phối dừng: nếu bắt đầu từ μ thì đoạn đầu chuỗi có phương
  // sai nhỏ giả tạo, và trên tuyến ngắn đoạn đó chiếm phần đáng kể.
  let x = mu + stationarySd * rng.gaussian();

  for (let i = 0; i < n; i += 1) {
    out[i] = x;
    x = stepOU(x, dt, theta, mu, sigma, rng);
  }
  return out;
}

/** Tự tương quan của một chuỗi tại độ trễ `lag`. */
export function autocorrelation(series: readonly number[], lag: number): number {
  const n = series.length;
  if (lag >= n) return 0;

  let mean = 0;
  for (const v of series) mean += v;
  mean /= n;

  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < n; i += 1) {
    const d = series[i]! - mean;
    denominator += d * d;
    if (i + lag < n) numerator += d * (series[i + lag]! - mean);
  }
  return denominator === 0 ? 0 : numerator / denominator;
}
