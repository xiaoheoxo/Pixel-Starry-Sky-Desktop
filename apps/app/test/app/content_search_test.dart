import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pixelsky_app/app/background.dart';
import 'package:pixelsky_app/app/scope.dart';
import 'package:pixelsky_app/app/settings.dart';
import 'package:pixelsky_app/connection/connections.dart';
import 'package:pixelsky_app/connection/desktop_link.dart';
import 'package:pixelsky_app/connection/pair.dart';
import 'package:pixelsky_app/connection/pairing.dart';
import 'package:pixelsky_app/data/desktop_lists.dart';
import 'package:pixelsky_app/features/drawer/app_drawer.dart';
import 'package:pixelsky_app/features/session/items.dart';
import 'package:pixelsky_app/platform/notifier.dart';
import 'package:pixelsky_app/protocol/json.dart';
import 'package:pixelsky_app/ui/theme/theme.dart';

void main() {
  testWidgets('320 宽深色：第三页命中自动展开原步骤并高亮，返回保留搜索词和列表位置', (t) async {
    final c = _Connections();
    final d = c.desktop..search = () => _results(preceding: 16);
    d.pages.addAll({
      null: _tail(1, long: true),
      'p1': _tail(2),
      'p2': _tail(3, hit: true),
    });
    await _search(t, c, width: 320);
    await t.pumpAndSettle();
    expect(find.textContaining('不含 SSH'), findsOneWidget);
    final result = find.text('修复崩溃');
    await t.dragUntilVisible(
      result,
      find.byType(ListView),
      const Offset(0, -300),
    );
    await t.pumpAndSettle();
    final y = t.getTopLeft(result).dy;
    expect(find.text('客户端'), findsOneWidget);
    final snippet = t.widget<Text>(find.text('echo E42'));
    final spans = (snippet.textSpan! as TextSpan).children!;
    expect(spans.last.style?.backgroundColor, isNotNull);
    await t.tap(result);
    await t.pumpAndSettle();
    expect(d.cursors, [null, 'p1', 'p2']);
    expect(find.text('已定位原消息'), findsOneWidget);
    final step = t.widget<ProcessBlock>(find.byType(ProcessBlock));
    expect(step.highlightId, 'hit');
    final marked = find.byKey(step.highlightKey!);
    expect(t.widget(marked), isA<DecoratedBox>());
    expect(
      find
          .descendant(of: marked, matching: find.text('echo E42'))
          .hitTestable(),
      findsOneWidget,
    );
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    expect(t.getTopLeft(result).dy, closeTo(y, 0.1));
    expect(find.text('E42'), findsOneWidget);
    expect(d.searches, [
      ['E42', null],
    ]);
  });

  testWidgets('从尾部向前查五页就暂停，点继续才读第七页，回退删除后撤去高亮', (t) async {
    final c = _Connections();
    final d = c.desktop;
    d.pages.addAll({
      null: _tail(1),
      for (var i = 1; i <= 6; i++) 'p$i': _tail(i + 1, hit: i == 6),
    });
    await _search(t, c);
    await t.pumpAndSettle();
    await t.tap(find.text('修复崩溃'));
    await t.pumpAndSettle();
    expect(find.text('已向前查找 5 页'), findsOneWidget);
    expect(d.cursors, [null, 'p1', 'p2', 'p3', 'p4', 'p5']);
    await t.tap(find.text('继续查找'));
    await t.pumpAndSettle();
    expect(d.cursors.last, 'p6');
    expect(find.text('已定位原消息'), findsOneWidget);
    expect(find.text('echo E42'), findsOneWidget);
    c.controller.add((
      deviceId: 'a',
      channel: 'engine:event',
      data: {
        'kind': 'session',
        'sessionId': 's',
        'seq': 2,
        'event': {'type': 'items_truncated', 'fromItemId': 'hit'},
      },
    ));
    await t.pumpAndSettle();
    expect(find.text('原消息已不可用'), findsOneWidget);
    expect(find.text('已定位原消息'), findsNothing);
    expect(find.text('echo E42'), findsNothing);
    expect(d.cursors, hasLength(7));
  });

  for (final long in [true, false]) {
    testWidgets(long ? '取消定位后迟到的命中不抢走阅读位置' : '不足一屏时取消定位，手动加载才继续翻页', (t) async {
      final c = _Connections();
      final pending = Completer<Json>();
      c.desktop.pages.addAll({
        null: _tail(1, long: long),
        'p1': pending.future,
        'p2': _tail(3, end: true),
      });
      await _search(t, c, width: 320);
      await t.pumpAndSettle();
      await t.tap(find.text('修复崩溃'));
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));
      await t.pump();
      expect(c.desktop.cursors, [null, 'p1']);
      await t.tap(find.byTooltip('取消定位'));
      await t.pump();
      pending.complete(_tail(2, hit: long));
      await t.pumpAndSettle();
      expect(find.textContaining('定位原消息'), findsNothing);
      expect(c.desktop.cursors, [null, 'p1']);
      if (long) {
        expect(find.text('后续消息 24').hitTestable(), findsOneWidget);
      } else {
        await t.tap(find.text('加载更早的'));
        await t.pumpAndSettle();
        expect(find.text('第 3 页'), findsOneWidget);
        expect(c.desktop.cursors, [null, 'p1', 'p2']);
      }
    });
  }

  testWidgets('游标未前进时停止，重试的页也计入五页上限，查到开头仍未找到提示失效', (t) async {
    final c = _Connections();
    final d = c.desktop;
    d.pages.addAll({null: _tail(1), 'p1': _tail(1)});
    await _search(t, c);
    await t.pumpAndSettle();
    await t.tap(find.text('修复崩溃'));
    await t.pumpAndSettle();
    expect(find.text('定位未完成'), findsOneWidget);
    expect(d.cursors, [null, 'p1']);
    d.pages.addAll({
      for (var i = 1; i <= 6; i++) 'p$i': _tail(i + 1, end: i == 6),
    });
    await t.tap(find.text('重试'));
    await t.pumpAndSettle();
    expect(d.cursors, [null, 'p1', 'p1', 'p2', 'p3', 'p4', 'p5']);
    expect(find.text('已向前查找 5 页'), findsOneWidget);
    await t.tap(find.text('继续查找'));
    await t.pumpAndSettle();
    expect(d.cursors.last, 'p6');
    expect(find.text('原消息已不可用'), findsOneWidget);
  });

  testWidgets('没有条目 ID 就打开会话尾部，不按片段猜位置', (t) async {
    final c = _Connections();
    c.desktop.search = () => _results(id: null);
    c.desktop.pages[null] = _tail(1, long: true);
    await _search(t, c);
    await t.pumpAndSettle();
    await t.tap(find.text('修复崩溃'));
    await t.pumpAndSettle();
    expect(find.text('后续消息 24').hitTestable(), findsOneWidget);
    expect(find.textContaining('原消息'), findsNothing);
    expect(c.desktop.cursors, [null]);
  });

  testWidgets('旧电脑版仍可回抽屉按标题筛选，筛选不触发内容搜索', (t) async {
    final c = _Connections();
    c.desktop.search = () => throw Exception('MOBILE_UNSUPPORTED');
    await _search(t, c, width: 320);
    await t.pumpAndSettle();
    expect(find.textContaining('电脑版暂不支持内容搜索'), findsOneWidget);
    await t.tap(find.byTooltip('返回'));
    await t.pumpAndSettle();
    expect(find.text('E42 排查'), findsOneWidget);
    expect(find.text('开发日志'), findsNothing);
    await t.enterText(find.byType(TextField), '日志');
    await t.pumpAndSettle();
    expect(find.text('开发日志'), findsOneWidget);
    expect(find.text('E42 排查'), findsNothing);
    expect(c.desktop.searches, hasLength(1));
  });

  testWidgets('快速改词立即废弃旧请求，合并输入，清空后忽略迟到的错误', (t) async {
    final c = _Connections();
    final old = Completer<Json>();
    c.desktop.search = () => old.future;
    await _search(t, c);
    final input = find.byType(TextField);
    await t.enterText(input, 'E4');
    old.complete(_results(title: '过期结果'));
    await t.pump(const Duration(milliseconds: 100));
    expect(find.text('过期结果'), findsNothing);
    c.desktop.search = () => _results(title: '当前结果');
    await t.enterText(input, '  E43  ');
    await t.pumpAndSettle();
    expect(find.text('当前结果'), findsOneWidget);
    expect(c.desktop.searches, [
      ['E42', null],
      ['E43', null],
    ]);
    final late = Completer<Json>();
    c.desktop.search = () => late.future;
    await t.enterText(input, 'E44');
    await t.pump(const Duration(milliseconds: 400));
    expect(find.text('当前结果'), findsNothing);
    expect(c.desktop.searches.last, ['E44', null]);
    await t.tap(find.byTooltip('清空'));
    late.completeError(Exception('RPC_TIMEOUT'));
    await t.pumpAndSettle();
    expect(find.text('输入原文或报错关键词'), findsOneWidget);
    expect(find.textContaining('搜索失败'), findsNothing);
  });

  testWidgets('断线清除结果，重连后按原词重新搜索，换电脑拒绝迟到的回复', (t) async {
    final c = _Connections();
    await _search(t, c);
    await t.pumpAndSettle();
    expect(find.text('修复崩溃'), findsOneWidget);
    c.change(state: LinkState.offline);
    await t.pumpAndSettle();
    expect(find.text('修复崩溃'), findsNothing);
    expect(find.textContaining('电脑未连接'), findsOneWidget);
    final pending = Completer<Json>();
    c.desktop.search = () => pending.future;
    c.change(state: LinkState.ready);
    await t.pump(const Duration(milliseconds: 400));
    expect(c.desktop.searches, [
      ['E42', null],
      ['E42', null],
    ]);
    c.change(switchDevice: true);
    pending.complete(_results());
    await t.pumpAndSettle();
    expect(find.textContaining('已切换电脑'), findsOneWidget);
    expect(find.text('修复崩溃'), findsNothing);
    expect(c.desktop.cursors, isEmpty);
  });
}

Json _results({int preceding = 0, String? id = 'hit', String title = '修复崩溃'}) =>
    {
      'results': [
        for (var i = 0; i < preceding; i++)
          {'sessionId': 's$i', 'title': '其他结果 $i'},
        {
          'sessionId': 's',
          'itemId': id,
          'title': title,
          'projectName': '客户端',
          'snippet': [
            {'text': 'echo ', 'match': false},
            {'text': 'E42', 'match': true},
          ],
        },
      ],
    };

// 第一页是最新消息。before 是本页最早的条目 id，命中藏在已折叠的执行过程里。
Json _tail(int n, {bool hit = false, bool long = false, bool end = false}) => {
  'seq': 1,
  if (!end) 'before': 'p$n',
  'snapshot': {
    'record': {'id': 's', 'title': '修复崩溃'},
    'pending': [],
    'items': [
      {'id': 'p$n', 'kind': 'user', 'text': '第 $n 页'},
      if (hit)
        {
          'id': 'hit',
          'kind': 'command',
          'command': 'echo E42',
          'status': 'completed',
        },
      if (long)
        for (var i = 0; i < 25; i++)
          {'id': 'm$i', 'kind': 'user', 'text': '后续消息 $i'},
    ],
  },
};

class _Desktop extends Fake implements DesktopLink {
  @override
  LinkState state = LinkState.ready;
  @override
  int get retries => 0;
  @override
  Hello? get hello => Hello.parse({'access': 'view'});

  final searches = <List<Object?>>[];
  final cursors = <String?>[];
  FutureOr<Json> Function() search = () => _results();
  final pages = <String?, FutureOr<Json>>{};

  @override
  Future<Object?> call(
    String method, [
    List<Object?> args = const [],
    Duration? timeout,
  ]) async {
    switch (method) {
      case 'search':
        searches.add(args);
        return search();
      case 'engine:openSessionTail':
        if (args.first != 's') throw StateError('打开了错误的会话');
        final before = str(obj(args.last)['before']);
        cursors.add(before);
        return pages[before] ?? (throw StateError('意外翻页 $before'));
      case 'engine:sessions':
        return [
          for (final title in ['E42 排查', '开发日志'])
            {
              'record': {'id': title, 'title': title},
              'state': 'idle',
            },
        ];
      default:
        return [];
    }
  }
}

class _Pair extends Fake implements Pairing {
  _Pair(this.deviceId);
  @override
  final String deviceId;
  @override
  String get desktopName => '电脑 $deviceId';
}

class _Connections extends Fake with ChangeNotifier implements Connections {
  final desktop = _Desktop();
  final controller = StreamController<DesktopEvent>.broadcast(sync: true);
  @override
  Stream<DesktopEvent> get events => controller.stream;
  @override
  final pairings = [_Pair('a'), _Pair('b')];
  @override
  late Pairing active = pairings.first;
  @override
  DesktopLink? link(String deviceId) => deviceId == 'a' ? desktop : null;
  @override
  LinkState? state(String deviceId) => link(deviceId)?.state;

  void change({bool switchDevice = false, LinkState? state}) {
    if (switchDevice) active = pairings.last;
    if (state != null) desktop.state = state;
    notifyListeners();
  }
}

Future<void> _search(
  WidgetTester t,
  _Connections c, {
  double width = 360,
}) async {
  t.view.physicalSize = Size(width, 820);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  final lists = DesktopLists(c);
  final settings = AppSettings(persist: false);
  final notifier = NoopNotifier();
  addTearDown(() async {
    lists.dispose();
    c.dispose();
    await c.controller.close();
  });
  await t.pumpWidget(
    AppScope(
      services: AppServices(
        connections: c,
        api: IoBridgeApi(),
        lists: lists,
        settings: settings,
        notifier: notifier,
        watcher: BackgroundWatcher(notifier: notifier, settings: settings),
        demo: true,
      ),
      child: MaterialApp(
        theme: buildTheme(width == 320 ? Brightness.dark : Brightness.light),
        home: const Scaffold(body: AppDrawer()),
      ),
    ),
  );
  await t.pumpAndSettle();
  await t.enterText(find.byType(TextField), 'E42');
  await t.pump();
  await t.tap(find.text('搜内容'));
  await t.pump();
  await t.pump(const Duration(milliseconds: 500));
}
