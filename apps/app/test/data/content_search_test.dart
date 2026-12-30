import 'package:flutter_test/flutter_test.dart';
import 'package:pixelsky_app/data/content_search.dart';

void main() {
  test('保留片段顺序与匹配标记，允许只命中会话，区分未读全和结果截断', () {
    final page = SearchPage.parse({
      'partial': true,
      'results': [
        {
          'sessionId': 's',
          'itemId': null,
          'projectName': '手机端',
          'title': '排查错误',
          'snippet': [
            {'text': '错误 ', 'match': false},
            {'text': 'E42', 'match': true},
          ],
        },
      ],
    });
    final hit = page.hits.single;
    expect(
      (hit.sessionId, hit.itemId, hit.project, hit.title),
      ('s', null, '手机端', '排查错误'),
    );
    expect(hit.parts, [
      (text: '错误 ', match: false),
      (text: 'E42', match: true),
    ]);
    expect(page.partial, isTrue);
    expect(page.truncated, isFalse);
  });

  test('网关声明截断或返回超过 30 条时提示缩小范围，刚好 30 条不误报', () {
    final rows = [
      for (var i = 0; i < 30; i++) {'sessionId': 's$i'},
    ];
    expect(SearchPage.parse({'results': rows}).truncated, isFalse);
    expect(
      SearchPage.parse({'results': rows, 'truncated': true}).truncated,
      isTrue,
    );
    rows.add({'sessionId': 's30'});
    final page = SearchPage.parse({'results': rows});
    expect(page.hits, hasLength(30));
    expect(page.hits.last.sessionId, 's29');
    expect(page.truncated, isTrue);
    expect(page.partial, isFalse);
  });

  test('缺失结果列表或会话身份时拒绝整页，不显示成空结果', () {
    for (final results in [
      null,
      [null],
      [
        {'sessionId': ''},
      ],
      [
        {'sessionId': 1},
      ],
    ]) {
      expect(
        () => SearchPage.parse({'results': results}),
        throwsFormatException,
      );
    }
  });
}
