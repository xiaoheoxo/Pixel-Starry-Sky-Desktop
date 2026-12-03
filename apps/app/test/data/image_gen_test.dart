import 'package:flutter_test/flutter_test.dart';
import 'package:pixelsky_app/data/image_gen.dart';

void main() {
  test('生图估价：张数 × 档位单价 × 倍率；没配单价估不出来', () {
    final route = ImageRoute({
      'id': '7',
      'name': 'r',
      'rate': 1.5,
      'prices': {'1k': 0.04, '2k': 0.08, '4k': 0},
    });
    expect(imageTier('1024x1024'), '1k');
    expect(imageTier('2048x1152'), '2k');
    expect(imageTier('2160x3840'), '4k');
    expect(imageCost(route, '1536x1024', 2), closeTo(0.24, 1e-9));
    expect(imageCost(route, '3840x2160', 1), isNull);
    expect(
      imageCost(ImageRoute({'id': '8', 'rate': 1}), '1024x1024', 1),
      isNull,
    );
    expect(usdText(0.24), r'$0.24');
    expect(usdText(0.004), r'$0.0040');
  });
}
