import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pixelsky_app/features/session/items.dart';
import 'package:pixelsky_app/features/session/step_output.dart';
import 'package:pixelsky_app/protocol/json.dart';
import 'package:pixelsky_app/protocol/turn_fold.dart';
import 'package:pixelsky_app/ui/theme/theme.dart';

Widget _screen(Widget child) => MaterialApp(
  theme: buildTheme(Brightness.light),
  home: Scaffold(body: SingleChildScrollView(child: child)),
);

void main() {
  test('长行、短行混排分段不丢字，避免在 emoji 或 CRLF 中间拆开', () {
    for (final text in [
      '${'x' * 4095}😀${'y' * 8000}',
      '${'x' * 4095}\r\n${'z' * 6000}',
      '1234\n' * 60000,
      '',
    ]) {
      final offsets = outputOffsets(text);
      final chunks = [
        for (int i = 1; i < offsets.length; i++)
          text.substring(offsets[i - 1], offsets[i]),
      ];
      expect(chunks.join(), text);
      for (final chunk in chunks) {
        expect(chunk.length, inInclusiveRange(1, 4096));
        expect(chunk.split('\n').length, lessThanOrEqualTo(161));
        expect(chunk.codeUnitAt(chunk.length - 1), isNot(0xd83d));
        expect(chunk.endsWith('\r'), isFalse);
      }
    }
  });

  testWidgets('历史修改按当时记录分段，400 行之后及最后一个文件都能查看', (t) async {
    final item = Item({
      'id': 'edit',
      'kind': 'file_change',
      'changes': [
        {'path': 'lib/main.dart', 'diff': '+line\n' * 450 + '-last old line'},
        {'path': 'lib/theme.dart', 'diff': '+last new line'},
      ],
    });
    await t.pumpWidget(_screen(StepRow(item)));
    await t.tap(find.byType(StepRow));
    await t.pumpAndSettle();
    String shown() => t
        .widget<SelectableText>(find.byType(SelectableText))
        .textSpan!
        .toPlainText();
    expect(shown(), startsWith('lib/main.dart\n+line'));
    expect(shown(), isNot(contains('last old line')));
    await t.tap(find.text('末尾'));
    await t.pumpAndSettle();
    expect(
      shown(),
      endsWith('-last old line\n\nlib/theme.dart\n+last new line'),
    );
    await t.tap(find.byTooltip('上一段'));
    await t.pumpAndSettle();
    expect(shown(), isNot(contains('last new line')));
  });

  testWidgets('定位明确绑定条目，能展开已结束过程、运行中较早的步骤与隐藏的信息提示', (t) async {
    final items = [
      Item({'kind': 'notice', 'id': 'info', 'level': 'info', 'text': '中间提示'}),
      for (var i = 0; i < 10; i++)
        Item({'kind': 'command', 'id': 'c$i', 'command': 'cmd $i'}),
    ];
    final anchor = GlobalKey();
    Future<void> show(bool running, String? target) async {
      final entry = ProcessEntry(
        key: 'process',
        items: items,
        running: running,
        durationMs: null,
      );
      expect(entryContains(entry, 'missing'), isFalse);
      if (target != null) expect(entryContains(entry, target), isTrue);
      await t.pumpWidget(
        _screen(
          EntryView(
            entry,
            key: ValueKey(running),
            highlightId: target,
            highlightKey: anchor,
          ),
        ),
      );
      await t.pumpAndSettle();
    }

    for (final running in [false, true]) {
      await show(running, null);
      expect(find.text('cmd 0'), findsNothing);
      await show(running, 'c0');
      expect(
        find.descendant(of: find.byKey(anchor), matching: find.text('cmd 0')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: find.byKey(anchor), matching: find.text('cmd 9')),
        findsNothing,
      );
      await show(running, 'info');
      expect(
        find.descendant(of: find.byKey(anchor), matching: find.text('中间提示')),
        findsOneWidget,
      );
    }
    final message = ItemEntry(
      Item({'id': 'user', 'kind': 'user', 'text': '独立消息'}),
    );
    expect(entryContains(message, 'user'), isTrue);
    await t.pumpWidget(
      _screen(EntryView(message, highlightId: 'user', highlightKey: anchor)),
    );
    expect(
      find.descendant(of: find.byKey(anchor), matching: find.text('独立消息')),
      findsOneWidget,
    );
  });
}
