/**
 * Hệ số ma sát theo loại mặt đường.
 *
 * Mặt đường thô làm tốn năng lượng hơn, nhưng theo hai cơ chế khác nhau tuỳ
 * môn: chạy bộ mất tốc độ vì bề mặt mềm/ghồ ghề hấp thụ lực đạp (nghiên cứu
 * trên cỏ và cát cho chi phí năng lượng cao hơn nhựa 1,1–1,6 lần); đạp xe thì
 * tăng hệ số cản lăn Crr (nhựa ~0,005, sỏi ~0,012, tức gấp ~2,4 lần).
 *
 * Mốc chuẩn là nhựa đường (hệ số 1). Mặt đường không rõ coi như nhựa — bịa hệ
 * số cho dữ liệu thiếu sẽ tạo biến thiên pace giả.
 */

/** Hệ số nhân tốc độ chạy so với nhựa đường. */
export const RUN_SURFACE_SPEED: Record<string, number> = {
  paved: 1,
  asphalt: 1,
  concrete: 1,
  paving_stones: 0.99,
  metal: 1,
  wood: 0.98,
  cobblestone: 0.96,
  compacted_gravel: 0.98,
  fine_gravel: 0.97,
  gravel: 0.95,
  unpaved: 0.95,
  ground: 0.94,
  dirt: 0.93,
  grass: 0.92,
  grass_paver: 0.94,
  woodchips: 0.88,
  sand: 0.8,
  ice: 0.7,
};

/** Hệ số nhân Crr khi đạp xe so với nhựa đường (Crr nhựa ≈ 0,005). */
export const BIKE_SURFACE_CRR: Record<string, number> = {
  paved: 1,
  asphalt: 1,
  concrete: 1,
  paving_stones: 1.6,
  metal: 1,
  wood: 1.2,
  cobblestone: 2.4,
  compacted_gravel: 1.6,
  fine_gravel: 1.8,
  gravel: 2.4,
  unpaved: 2.2,
  ground: 2.6,
  dirt: 2.4,
  grass: 4,
  grass_paver: 3,
  woodchips: 5,
  sand: 6,
  ice: 1,
};

/** Hệ số tốc độ chạy; mặt đường thiếu hoặc lạ trả 1 (như nhựa). */
export function runSurfaceFactor(surface: string | undefined): number {
  if (!surface) return 1;
  return RUN_SURFACE_SPEED[surface] ?? 1;
}

/** Hệ số nhân Crr khi đạp; mặt đường thiếu hoặc lạ trả 1 (như nhựa). */
export function bikeCrrFactor(surface: string | undefined): number {
  if (!surface) return 1;
  return BIKE_SURFACE_CRR[surface] ?? 1;
}
