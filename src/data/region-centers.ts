import type { GeoPoint } from '../core/types';

/**
 * Trung tâm hành chính của từng tỉnh/thành (đơn vị hành chính sau sáp nhập
 * 1/7/2025), khoá theo tên trong `regions.json`. Chọn khu vực thì bản đồ bay
 * tới đây — tỉnh sau sáp nhập rất rộng, khớp khung theo cả tỉnh thì nhìn
 * không ra đường phố nào.
 */
export const REGION_CENTERS: Readonly<Record<string, GeoPoint>> = {
  'Tỉnh An Giang': { lat: 10.0125, lon: 105.0809 }, // Rạch Giá
  'Thành phố Bắc Ninh': { lat: 21.2731, lon: 106.1946 }, // Bắc Giang
  'Tỉnh Cà Mau': { lat: 9.1769, lon: 105.1524 },
  'Tỉnh Cao Bằng': { lat: 22.6657, lon: 106.2577 },
  'Thành phố Cần Thơ': { lat: 10.0341, lon: 105.788 },
  'Thành phố Đà Nẵng': { lat: 16.0544, lon: 108.2022 },
  'Tỉnh Đắk Lắk': { lat: 12.6667, lon: 108.05 }, // Buôn Ma Thuột
  'Tỉnh Điện Biên': { lat: 21.386, lon: 103.023 },
  'Thành phố Đồng Nai': { lat: 10.9574, lon: 106.8427 }, // Biên Hoà
  'Tỉnh Đồng Tháp': { lat: 10.36, lon: 106.36 }, // Mỹ Tho
  'Tỉnh Gia Lai': { lat: 13.7765, lon: 109.2233 }, // Quy Nhơn
  'Thành phố Hà Nội': { lat: 21.0285, lon: 105.8542 },
  'Tỉnh Hà Tĩnh': { lat: 18.3428, lon: 105.9057 },
  'Thành phố Hải Phòng': { lat: 20.8449, lon: 106.6881 },
  'Thành phố Hồ Chí Minh': { lat: 10.7769, lon: 106.7009 },
  'Thành phố Huế': { lat: 16.4637, lon: 107.5909 },
  'Tỉnh Hưng Yên': { lat: 20.6464, lon: 106.0511 },
  'Tỉnh Khánh Hòa': { lat: 12.2388, lon: 109.1967 }, // Nha Trang
  'Tỉnh Lai Châu': { lat: 22.3964, lon: 103.4582 },
  'Tỉnh Lạng Sơn': { lat: 21.8537, lon: 106.761 },
  'Tỉnh Lào Cai': { lat: 21.7229, lon: 104.9113 }, // Yên Bái
  'Tỉnh Lâm Đồng': { lat: 11.9404, lon: 108.4583 }, // Đà Lạt
  'Tỉnh Nghệ An': { lat: 18.6796, lon: 105.6813 }, // Vinh
  'Tỉnh Ninh Bình': { lat: 20.2506, lon: 105.9745 },
  'Tỉnh Phú Thọ': { lat: 21.3227, lon: 105.4019 }, // Việt Trì
  'Tỉnh Quảng Ngãi': { lat: 15.1214, lon: 108.8044 },
  'Thành phố Quảng Ninh': { lat: 20.9517, lon: 107.08 }, // Hạ Long
  'Tỉnh Quảng Trị': { lat: 17.4689, lon: 106.6223 }, // Đồng Hới
  'Tỉnh Sơn La': { lat: 21.3256, lon: 103.9188 },
  'Tỉnh Tây Ninh': { lat: 10.5359, lon: 106.4137 }, // Tân An
  'Tỉnh Thái Nguyên': { lat: 21.5928, lon: 105.8442 },
  'Tỉnh Thanh Hóa': { lat: 19.8067, lon: 105.7852 },
  'Tỉnh Tuyên Quang': { lat: 21.8233, lon: 105.218 },
  'Tỉnh Vĩnh Long': { lat: 10.2537, lon: 105.9722 },
};
