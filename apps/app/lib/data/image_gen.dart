// 云端生图（docs/mobile-app.md §24.7）：线路来自电脑网关的 imageRoutes，尺寸、张数、估价照电脑
// apps/desktop/src/shared/cloudImage.ts。生成在电脑上跑，图作为一张卡片出现在对话里。
import '../protocol/json.dart';

const imageSizes = [
  '1024x1024',
  '1536x1024',
  '1024x1536',
  '2048x2048',
  '2048x1152',
  '3840x2160',
  '2160x3840',
];
const imageCounts = [1, 2, 4];

class ImageRoute {
  ImageRoute(Json j)
    : id = str(j['id']) ?? '',
      name = str(j['name']) ?? '',
      rate = (j['rate'] as num?)?.toDouble() ?? 1,
      prices = objOrNull(j['prices']);
  final String id;
  final String name;
  final double rate;

  /// 每张单价（美元，没乘倍率），键是 1k / 2k / 4k；旧云端没有
  final Json? prices;
}

/// 计费档：最长边 ≤1024 是 1k、≤2048 是 2k、更大 4k
String imageTier(String size) {
  final edge = size
      .split('x')
      .map((s) => int.tryParse(s) ?? 0)
      .fold(0, (a, b) => a > b ? a : b);
  return edge <= 1024 ? '1k' : (edge <= 2048 ? '2k' : '4k');
}

/// 估算要扣多少（美元）：张数 × 档位单价 × 倍率；这一档没配单价时为 null（估不出来）
double? imageCost(ImageRoute route, String size, int n) {
  final unit = (route.prices?[imageTier(size)] as num?)?.toDouble() ?? 0;
  return unit > 0 && route.rate >= 0 ? unit * n * route.rate : null;
}

/// 美元金额：小于 1 分时多留两位
String usdText(double usd) =>
    '\$${usd < 0.01 ? usd.toStringAsFixed(4) : usd.toStringAsFixed(2)}';
