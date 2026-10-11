/**
 * Cập nhật danh sách tỉnh/thành từ OpenStreetMap vào `src/data/regions.json`.
 *
 * Danh sách đóng gói sẵn trong repo để ô chọn khu vực không phụ thuộc vào
 * Overpass công cộng (chậm, hay quá tải). Chạy lại khi địa giới hành chính
 * đổi — như đợt sáp nhập tỉnh năm 2025 (63 → 34 đơn vị).
 *
 *   npm run places:regions
 */
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseRegions, queryOverpass, regionsQuery } from '../src/services/places/overpass';

const target = resolve(process.cwd(), 'src/data/regions.json');

console.log('Đang tải danh sách tỉnh/thành từ Overpass (có thể mất vài chục giây)...');
const regions = parseRegions(await queryOverpass(regionsQuery(), { rounds: 4 }));
if (regions.length < 20) {
  console.error(`Chỉ nhận được ${regions.length} khu vực — dữ liệu có vẻ thiếu, không ghi đè.`);
  process.exit(1);
}
await writeFile(target, `${JSON.stringify(regions, null, 2)}\n`, 'utf8');
console.log(`Đã ghi ${regions.length} khu vực vào ${target}.`);
