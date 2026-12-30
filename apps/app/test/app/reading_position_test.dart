import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pixelsky_app/data/session_controller.dart';
import 'package:pixelsky_app/data/session_drafts.dart';
import 'package:pixelsky_app/data/session_view.dart';
import 'package:pixelsky_app/features/session/items.dart';
import 'package:pixelsky_app/features/session/reading_position.dart';
import 'package:pixelsky_app/protocol/json.dart';
import 'package:pixelsky_app/protocol/turn_fold.dart';

class _Session extends Fake implements SessionController {
  @override
  int generation = 1;
  @override
  bool previewing = false;
  @override
  bool get synchronized => !previewing;
  @override
  bool loadingOlder = false;
  @override
  bool olderFailed = false;
  @override
  SessionView view = const SessionView();
  int pages = 0;
  @override
  Future<void> loadOlder() async {
    expect(loadingOlder, isFalse);
    pages++;
    loadingOlder = true;
  }
}

// 复用会话页的条目和键，隔离 Markdown、图片等异步排版因素。
class _Row extends EntryView {
  _Row(this.id) : super(ItemEntry(Item({'id': 'm$id'})), key: ValueKey('m$id'));
  final int id;

  @override
  Widget build(BuildContext context) =>
      SizedBox(height: id == 81 ? 3400 : 50 + id % 4 * 12.0);
}

void main() {
  late _Session session;
  late ScrollController scroll;
  late SessionDraft draft;
  late ReadingPosition reading;

  setUp(() {
    session = _Session();
    scroll = ScrollController(keepScrollOffset: false);
    final drafts = SessionDrafts();
    draft = drafts.open('device', 'session');
    reading = ReadingPosition(scroll, draft, session);
    addTearDown(() {
      scroll.dispose();
      drafts.close(draft);
      drafts.dispose();
    });
  });

  Future<void> show(
    WidgetTester tester, {
    int first = 1,
    int last = 50,
    double queue = 42,
  }) async {
    reading.sync();
    await tester.pumpWidget(
      Directionality(
        textDirection: TextDirection.ltr,
        child: NotificationListener<ScrollNotification>(
          onNotification: reading.onScroll,
          child: CustomScrollView(
            reverse: true,
            controller: scroll,
            slivers: [
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
                sliver: SliverList.list(
                  key: reading.listKey,
                  children: [
                    SizedBox(height: queue),
                    for (var id = last; id >= first; id--) _Row(id),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> drag(WidgetTester tester) async {
    await tester.drag(find.byType(CustomScrollView), const Offset(0, 327));
    await tester.pumpAndSettle();
  }

  testWidgets('通知切走再回来，排队区变高并插入新消息，仍停在原文同一行', (tester) async {
    await show(tester);
    await drag(tester);
    final point = draft.reading!;
    final row = find.byKey(ValueKey(point.key));
    final y = tester.getBottomLeft(row).dy;
    expect(y - point.inset, closeTo(scroll.position.viewportDimension, 0.01));

    await tester.pumpWidget(const SizedBox());
    reading = ReadingPosition(scroll, draft, session);
    await show(tester, last: 53, queue: 100);
    expect(tester.getBottomLeft(row).dy, closeTo(y, 0.01));
    expect(draft.reading?.key, point.key);
    expect(reading.restoring, isFalse);
  });

  testWidgets('断线时可继续读，重连后新增几十条消息，恢复到只读时最后看的那条', (tester) async {
    await show(tester);
    await drag(tester);
    final original = draft.reading!.key;
    session.previewing = true;
    await show(tester);
    await drag(tester);
    final point = draft.reading!;
    expect(point.key, isNot(original));
    final row = find.byKey(ValueKey(point.key));
    final y = tester.getBottomLeft(row).dy;
    session.previewing = false;
    session.generation++;
    await show(tester, last: 87);
    expect(tester.getBottomLeft(row).dy, closeTo(y, 0.01));
    expect(draft.reading?.key, point.key);
  });

  testWidgets('原文不在尾页时逐页查找，找到后精确定位', (tester) async {
    draft.reading = (key: 'm9', inset: 18, pixels: 302);
    session.view = const SessionView(before: 'm31');
    await show(tester, first: 31);
    expect(session.pages, 1);
    expect(reading.restoring, isTrue);
    session.loadingOlder = false;
    session.view = const SessionView(before: 'm11');
    await show(tester, first: 11);
    expect(session.pages, 2);
    session.loadingOlder = false;
    session.view = const SessionView();
    await show(tester);
    expect(
      tester.getBottomLeft(find.byKey(const ValueKey('m9'))).dy,
      closeTo(scroll.position.viewportDimension + 18, 0.01),
    );
    expect(draft.reading?.key, 'm9');
    expect(reading.restoring, isFalse);
  });

  testWidgets('回退删掉原文时清空失效位置，不按旧像素跳到无关内容', (tester) async {
    await show(tester);
    await drag(tester);
    expect(draft.reading, isNotNull);
    session.generation++;
    await show(tester, last: 25);
    expect(scroll.offset, 0);
    expect(draft.reading, isNull);
    expect(reading.restoring, isFalse);
  });

  testWidgets('补页失败停止查找，不反复请求', (tester) async {
    draft.reading = (key: 'm9', inset: 18, pixels: 302);
    session.view = const SessionView(before: 'm31');
    await show(tester, first: 31);
    session.loadingOlder = false;
    session.olderFailed = true;
    await show(tester, first: 31);
    expect(session.pages, 1);
    expect(reading.restoring, isFalse);
    expect(scroll.offset, 0);
  });

  testWidgets('回到最新后丢弃原文位置，下一次重连仍在底部', (tester) async {
    await show(tester);
    await drag(tester);
    expect(draft.reading, isNotNull);
    scroll.jumpTo(0);
    await tester.pumpAndSettle();
    session.generation++;
    await show(tester, last: 60);
    expect(scroll.offset, 0);
    expect(draft.reading, isNull);
  });

  testWidgets('等旧页时主动拖动，迟到的翻页结果不能把人拉回去', (tester) async {
    draft.reading = (key: 'm9', inset: 18, pixels: 302);
    session.view = const SessionView(before: 'm31');
    await show(tester, first: 31);
    await drag(tester);
    expect(reading.restoring, isFalse);
    final point = draft.reading!;
    expect(point.key, isNot('m9'));
    session.loadingOlder = false;
    session.view = const SessionView();
    await show(tester);
    expect(scroll.offset, point.pixels);
    expect(draft.reading, point);
  });
}
