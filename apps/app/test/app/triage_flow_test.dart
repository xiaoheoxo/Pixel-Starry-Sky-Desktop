// A3：点「有几个任务等你处理」的通知 → 逐个处理（docs/mobile-app.md §8.2）。
// 用演示电脑走真的连接、会话页和审批卡片；通知换成测试里能发「点了」的假通知。
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pixelsky_app/app/app.dart';
import 'package:pixelsky_app/app/background.dart';
import 'package:pixelsky_app/app/scope.dart';
import 'package:pixelsky_app/app/settings.dart';
import 'package:pixelsky_app/connection/connections.dart';
import 'package:pixelsky_app/connection/pair.dart';
import 'package:pixelsky_app/connection/pairing.dart';
import 'package:pixelsky_app/connection/storage.dart';
import 'package:pixelsky_app/data/actions.dart';
import 'package:pixelsky_app/data/desktop_lists.dart';
import 'package:pixelsky_app/data/list_cache.dart';
import 'package:pixelsky_app/data/notify.dart';
import 'package:pixelsky_app/data/tasks.dart';
import 'package:pixelsky_app/data/widget_state.dart' as widgets;
import 'package:pixelsky_app/demo/demo.dart';
import 'package:pixelsky_app/platform/home_widget.dart';
import 'package:pixelsky_app/platform/notifier.dart';

class TapNotifier extends NoopNotifier {
  final tapped = StreamController<NotifyTarget>.broadcast();
  @override
  Stream<NotifyTarget> get taps => tapped.stream;
}

class _Widget extends NoHomeWidget {
  widgets.WidgetState? shown;
  @override
  Future<Uri?> launched() async => Uri.parse(widgetTriageUri);
  @override
  Future<void> show(widgets.WidgetState state) async => shown = state;
}

void main() {
  testWidgets('从小组件冷启动，跳过第一台离线电脑的旧缓存，核对第二台的真实待办', (tester) async {
    final demo = DemoDesktop();
    final stale = Pairing.fromJson({
      ...demo.pairing.toJson(),
      'deviceId': 'other',
      'desktopId': 'old',
      'desktopName': '离线电脑',
      'origin': 'https://offline.invalid',
    })!;
    final connections = Connections(
      store: MemoryPairingStore([stale, demo.pairing]),
      connect: (url, protocols) => url.host == 'offline.invalid'
          ? Future.error(Exception('offline'))
          : demo.accept(url, protocols),
    );
    await connections.load();
    final cache = ListCache(MemoryCacheStore(), interval: Duration.zero);
    cache.save('other', (
      sessions: [
        SessionSummary({
          'record': {'id': 'old', 'projectId': 'p', 'title': '旧待办'},
          'state': 'waiting',
        }),
      ],
      projects: [],
    ));
    final lists = DesktopLists(connections, cache: cache);
    final settings = AppSettings(persist: false)..language = LanguageChoice.zh;
    final notifier = NoopNotifier();
    final homeWidget = _Widget();
    await tester.pumpWidget(
      PixelSkyApp(
        services: AppServices(
          connections: connections,
          api: IoBridgeApi(),
          lists: lists,
          settings: settings,
          homeWidget: homeWidget,
          notifier: notifier,
          watcher: BackgroundWatcher(notifier: notifier, settings: settings),
          demo: true,
        ),
      ),
    );
    for (var i = 0; i < 34; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(lists.get('other').cached, isTrue);
    expect(connections.active?.deviceId, demo.pairing.deviceId);
    expect(find.text('稍后处理'), findsOneWidget);
    expect(find.text('pnpm add fuse.js'), findsWidgets);
    expect(homeWidget.shown?.title, '至少 1 件待处理');
    expect(homeWidget.shown?.body, isNot(contains('旧待办')));
    final actions = SessionActions(connections, demo.pairing.deviceId, 's2');
    for (final id in ['req1', 'req2']) {
      await actions.answer(id, {'type': 'deny'});
    }
    await tester.pump();
    await tester.pump(const Duration(seconds: 3));
    expect(homeWidget.shown?.title, '待办还没核对');
    await tester.pumpWidget(const SizedBox());
    lists.dispose();
    connections.dispose();
    demo.dispose();
    await tester.pump(const Duration(seconds: 30));
  });

  testWidgets('通知往返保留草稿与选区，稍后处理仍计入待办，全部答完才报完成', (tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 2.75;
    addTearDown(tester.view.reset);

    final demo = DemoDesktop();
    final device = demo.pairing.deviceId;
    final connections = Connections(
      store: MemoryPairingStore([demo.pairing]),
      connect: demo.accept,
    );
    await connections.load();
    // 测试环境的系统语言是英文；这里按中文文字找控件
    final settings = AppSettings(persist: false)..language = LanguageChoice.zh;
    final notifier = TapNotifier();
    final lists = DesktopLists(
      connections,
      cache: ListCache(MemoryCacheStore()),
    );
    await tester.pumpWidget(
      PixelSkyApp(
        services: AppServices(
          connections: connections,
          api: IoBridgeApi(),
          lists: lists,
          settings: settings,
          notifier: notifier,
          watcher: BackgroundWatcher(notifier: notifier, settings: settings),
          demo: true,
        ),
      ),
    );

    Future<void> until(bool Function() ok, String what) async {
      for (var i = 0; i < 100 && !ok(); i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
      expect(ok(), isTrue, reason: what);
    }

    List<String> waiting() => waitingIds(lists.get(device).sessions);

    // 演示里 s2 本来就在等；让 s5 也停在审批上（消息带 approve）
    await until(() => waiting().isNotEmpty, '连上并拿到列表');
    expect(waiting(), ['s2']);
    expect(find.text('逐个处理'), findsOneWidget);
    Future<void> openDraft() async {
      notifier.tapped.add(
        NotifyTarget(device: device, session: 's3', waiting: false),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      await until(() => find.byType(TextField).evaluate().length == 1, '打开草稿');
    }

    TextEditingController draft() =>
        tester.widget<TextField>(find.byType(TextField)).controller!;
    await openDraft();
    await tester.enterText(find.byType(TextField), '未发出的草稿');
    await tester.pump();
    await tester.tap(find.byTooltip('全屏编辑'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await tester.enterText(find.byType(TextField), '未发出的草稿\n第二行');
    await tester.tap(find.text('完成编辑'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(draft().text, '未发出的草稿\n第二行');
    const selection = TextSelection(baseOffset: 1, extentOffset: 4);
    draft().selection = selection;
    await tester.pump();
    unawaited(SessionActions(connections, device, 's5').send('please approve'));
    await until(() => waiting().length == 2, 's5 也在等');
    expect(waiting(), ['s5', 's2']);

    notifier.tapped.add(NotifyTarget(device: device, waiting: true));
    await until(() => find.text('1 / 2').evaluate().isNotEmpty, '打开第一个');
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.text('下一个'), findsOneWidget);
    expect(find.text('flutter test'), findsWidgets);

    // 在手机上允许 → 卡片收起，停一下自动去下一个
    await tester.tap(find.text('允许'));
    await until(() => find.text('2 / 2').evaluate().isNotEmpty, '自动去 s2');
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.text('完成'), findsNothing);
    await tester.tap(find.text('稍后处理'));
    await until(() => find.text('仍有 1 个会话待处理').evaluate().isNotEmpty, '核对待办');
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.text('都处理完了'), findsNothing);
    expect(find.text('已答复 1 · 稍后处理 1'), findsOneWidget);
    expect(waiting(), ['s2']);
    await tester.tap(find.text('返回处理'));
    await until(() => find.text('1 / 1').evaluate().isNotEmpty, '再次处理');
    await tester.pump(const Duration(milliseconds: 500));
    await tester.tap(find.text('允许'));
    await tester.pump(const Duration(milliseconds: 900));
    expect(waiting(), ['s2'], reason: '同一会话还有提问');
    expect(find.text('都处理完了'), findsNothing);
    await SessionActions(
      connections,
      device,
      's2',
    ).answer('req2', {'type': 'deny'});
    await until(() => find.text('都处理完了').evaluate().isNotEmpty, '电脑也确认待办清空');
    expect(waiting(), isEmpty);
    await openDraft();
    expect(draft().text, '未发出的草稿\n第二行');
    expect(draft().selection, selection);

    // 收尾：断开演示连接，等它的计时器都停下
    await tester.pumpWidget(const SizedBox());
    connections.dispose();
    lists.dispose();
    demo.dispose();
    await tester.pump(const Duration(seconds: 30));
  });
}
