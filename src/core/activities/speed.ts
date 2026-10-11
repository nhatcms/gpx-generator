import { runSpeedAtGrade } from '../models/pace-run';
import {
  bikeSpeedAtGrade,
  powerForFlatSpeed,
  powerRequired,
  type BikeParams,
} from '../models/pace-bike';
import { runSurfaceFactor, bikeCrrFactor } from '../models/surface';
import { toblerFactor } from '../models/locomotion';
import type { ActivityProfile, MotorAssist } from './types';

/** Tốc độ ở một vị trí, theo độ dốc và mặt đường tại đó. */
export type SpeedAtGrade = (grade: number, surface: string | undefined) => number;

/**
 * Hệ số mặt đường cho người đi bộ/chạy, khuếch đại theo mức kỹ thuật của
 * môn: chạy trail trên đá và rễ cây mất tốc độ nhiều hơn chạy phố trên cùng
 * loại mặt đường, vì phải chọn chỗ đặt chân.
 */
function footSurface(surface: string | undefined, exponent: number): number {
  const factor = runSurfaceFactor(surface);
  return exponent === 1 ? factor : factor ** exponent;
}

/**
 * Dựng hàm tốc độ theo địa hình cho một môn, ở mức nỗ lực tương ứng với
 * `flatSpeed` trên đường bằng.
 *
 * Hàm trả về có trạng thái (mô hình công suất dùng tốc độ trước làm điểm khởi
 * đầu cho Newton), nên mỗi lượt quét tuyến dựng một hàm mới.
 */
export function makeSpeedAtGrade(
  profile: ActivityProfile,
  flatSpeed: number,
  overrides: { totalMassKg?: number } = {},
): SpeedAtGrade {
  const model = profile.speed;

  if (model.kind === 'minetti') {
    const exponent = model.surfaceExponent ?? 1;
    // Mặt đường mềm/thô hấp thụ lực đạp — giảm tốc độ ở cùng nỗ lực.
    return (grade, surface) =>
      runSpeedAtGrade(flatSpeed, grade, model.downhillCap) * footSurface(surface, exponent);
  }

  if (model.kind === 'tobler') {
    const exponent = model.surfaceExponent ?? 1;
    // Đi bộ: hàm Tobler cho tốc độ theo dốc, đỉnh ở dốc xuống nhẹ (−5%).
    return (grade, surface) => flatSpeed * toblerFactor(grade) * footSurface(surface, exponent);
  }

  const bike: BikeParams = {
    ...model.bike,
    ...(overrides.totalMassKg !== undefined ? { totalMass: overrides.totalMassKg } : {}),
  };
  const solve = makePowerSolver(bike, flatSpeed);

  if (!model.assist) {
    const power = powerForFlatSpeed(flatSpeed, bike);
    return (grade, surface) => solve(power, grade, surface);
  }

  const assist = model.assist;
  const flatPower = powerForFlatSpeed(flatSpeed, bike);
  // Trên trần tốc độ motor ngắt nên người đạp gánh hết; dưới trần, người đạp
  // chỉ gánh một phần, motor bù phần còn lại.
  const riderPower = flatSpeed > assist.cutoffSpeed ? flatPower : flatPower * assist.riderShare;
  const cruise = Math.min(flatSpeed, assist.cutoffSpeed);
  return (grade, surface) =>
    assistedSpeed(riderPower, cruise, grade, surface, assist, bike, solve);
}

type PowerSolver = (power: number, grade: number, surface: string | undefined) => number;

function makePowerSolver(bike: BikeParams, initialSpeed: number): PowerSolver {
  let lastSpeed = initialSpeed;
  return (power, grade, surface) => {
    // Mặt đường thô tăng cản lăn; giữ nguyên công suất, giải lại tốc độ.
    const crrFactor = bikeCrrFactor(surface);
    const params = crrFactor === 1 ? bike : { ...bike, crr: bike.crr * crrFactor };
    lastSpeed = bikeSpeedAtGrade(power, grade, params, lastSpeed);
    return lastSpeed;
  };
}

/**
 * Tốc độ xe đạp điện.
 *
 * Motor bù phần công suất còn thiếu để giữ tốc độ hành trình, tối đa
 * `maxMotorPower` — nên dốc vừa phải gần như không làm xe chậm lại, chỉ dốc
 * gắt (cần quá 250W bù) mới chậm. Motor ngắt ở tốc độ trần (luật EU và Việt
 * Nam: 25 km/h): xuống dốc người đạp tự lăn vượt trần được, nhưng motor không
 * đẩy xe vượt trần trên đường bằng.
 */
function assistedSpeed(
  riderPower: number,
  cruise: number,
  grade: number,
  surface: string | undefined,
  assist: MotorAssist,
  bike: BikeParams,
  solve: PowerSolver,
): number {
  const needed = powerRequired(cruise, grade, { ...bike, crr: bike.crr * bikeCrrFactor(surface) });
  const motor = Math.max(0, Math.min(assist.maxMotorPower, needed - riderPower));
  const withMotor = solve(riderPower + motor, grade, surface);
  if (withMotor <= assist.cutoffSpeed) return withMotor;
  const unassisted = solve(riderPower, grade, surface);
  return Math.max(unassisted, assist.cutoffSpeed);
}
