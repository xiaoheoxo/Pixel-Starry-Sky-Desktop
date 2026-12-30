// 两台内存电脑故意使用同一个会话和请求编号，检查通知实际打开和答复的对象。
import 'dart:async';

import 'package:flutter/services.dart';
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
import 'package:pixelsky_app/data/desktop_lists.dart';
import 'package:pixelsky_app/data/notify.dart';
import 'package:pixelsky_app/features/session/session_screen.dart';
import 'package:pixelsky_app/link/link.dart';
import 'package:pixelsky_app/platform/notifier.dart';

import '../connection/desktop_link_test.dart' show pendingPairing;
import '../connection/fake_desktop.dart';

class _Notices extends NoopNotifier {
  final clicks = StreamController<NotifyTarget>.broadcast();
  final actions = StreamController<NotifyAnswer>.broadcast();
  NotifyTarget? initial;

  @override
  Stream<NotifyTarget> get taps => clicks.stream;
  @override
  Stream<NotifyAnswer> get answers => actions.stream;
  @override
  Future<NotifyTarget?> launchTarget() async => initial;
}

const _a = NotifyTarget(device: 'a', session: 's', waiting: true, request: 'r');
const _b = NotifyTarget(device: 'b', session: 's', waiting: true, request: 'r');
const _tail = 'engine:openSessionTail';
const _answer = 'engine:answer';

void main() {
  late FakeDesktop a, b;
  late Connections connections;
  late _Notices notices;
  var unlocked = false;

  Future<void> unlock(WidgetTester t) async {
    expect(find.text('像素星空已锁定'), findsOneWidget);
    unlocked = true;
    await t.tap(find.text('解锁'));
    await t.pump();
    unlocked = false;
  }

  Future<void> run(
    WidgetTester t,
    Future<void> Function() check, {
    NotifyTarget? initial,
    bool lock = false,
    bool viewOnly = false,
  }) async {
    unlocked = false;
    const auth = MethodChannel('plugins.flutter.io/local_auth');
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      auth,
      (call) async => call.method == 'authenticate' && unlocked,
    );
    Pairing pair(FakeDesktop desktop, String id) {
      final record = {'id': 's', 'title': '任务 $id'};
      desktop.replies['engine:projects'] = () => [];
      desktop.replies['engine:sessions'] = () => [
        {'record': record, 'state': 'waiting'},
      ];
      desktop.replies[_tail] = () => {
        'seq': 1,
        'snapshot': {
          'record': record,
          'items': [],
          'pending': [
            {'requestId': 'r', 'kind': 'command', 'command': 'test $id'},
          ],
        },
      };
      desktop.replies[_answer] = () => null;
      return Pairing.fromJson({
        ...pendingPairing(desktop).toJson(),
        'deviceId': id,
        'desktopId': id,
        'origin': 'https://$id.example',
      })!;
    }

    a = FakeDesktop(secret: newPairingSecret());
    b = FakeDesktop(secret: newPairingSecret());
    if (viewOnly) {
      b.replies['hello'] = () => {'version': linkVersion, 'access': 'view'};
    }
    connections = Connections(
      store: MemoryPairingStore([pair(a, 'a'), pair(b, 'b')]),
      connect: (url, protocols) =>
          (url.host == 'a.example' ? a : b).accept(url, protocols),
    );
    final lists = DesktopLists(connections);
    final settings = AppSettings(persist: false)
      ..language = LanguageChoice.zh
      ..lock = lock;
    notices = _Notices()..initial = initial;
    try {
      await connections.load();
      await t.pumpWidget(
        PixelSkyApp(
          services: AppServices(
            connections: connections,
            api: IoBridgeApi(),
            lists: lists,
            settings: settings,
            notifier: notices,
            watcher: BackgroundWatcher(notifier: notices, settings: settings),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(lists.isCurrent('a') && lists.isCurrent('b'), isTrue);
      await check();
    } finally {
      await t.pumpWidget(const SizedBox());
      lists.dispose();
      connections.dispose();
      settings.dispose();
      await notices.clicks.close();
      await notices.actions.close();
    }
  }

  testWidgets('通知冷启动先解锁，切到目标电脑。旧审批已处理时仍展示新审批', (t) async {
    const old = NotifyTarget(
      device: 'b',
      session: 's',
      waiting: true,
      request: 'old',
    );
    await run(
      t,
      () async {
        expect(connections.active?.deviceId, 'a');
        expect(b.calls, isNot(contains(_tail)));
        final page = Completer<Object?>();
        final reply = b.replies[_tail]!;
        b.replies[_tail] = () => page.future;
        await unlock(t);
        await t.pump(const Duration(milliseconds: 500));
        expect(connections.active?.deviceId, 'b');
        expect(b.calls, contains(_tail));
        expect(a.calls, isNot(contains(_tail)));
        final handled = find.text('这个请求已经在电脑上处理了');
        expect(handled, findsNothing);
        page.complete(reply());
        await t.pumpAndSettle();
        expect(handled, findsOneWidget);
        expect(find.text('test b'), findsWidgets);
        notices.clicks.add(_a);
        await t.pumpAndSettle();
        expect(find.text('test a'), findsWidgets);
        expect(handled, findsNothing);
        expect([...a.calls, ...b.calls], isNot(contains(_answer)));
      },
      initial: old,
      lock: true,
    );
  });

  testWidgets('点汇总通知只核对目标电脑，等待新列表时不跳进旧待办', (t) async {
    await run(t, () async {
      final update = Completer<Object?>();
      b.replies['engine:sessions'] = () => update.future;
      notices.clicks.add(const NotifyTarget(device: 'b', waiting: true));
      await t.idle();
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));
      expect(connections.active?.deviceId, 'b');
      expect(find.text('正在核对待办…'), findsOneWidget);
      expect(find.text('当前没有待办'), findsNothing);
      update.complete([]);
      await t.pumpAndSettle();
      expect(find.text('当前没有待办'), findsOneWidget);
      expect([...a.calls, ...b.calls], isNot(contains(_tail)));
    });
  });

  testWidgets('锁屏时不查不答，解锁后重复动作只答一次。切到后台后等回前台', (t) async {
    await run(t, () async {
      for (var i = 0; i < 2; i++) {
        notices.actions.add((target: _b, allow: true));
      }
      await t.pumpAndSettle();
      expect(b.calls, isNot(contains(_tail)));
      expect(b.calls, isNot(contains(_answer)));
      await unlock(t);
      await t.pumpAndSettle();
      expect(b.calls.where((m) => m == _tail || m == _answer), [
        _tail,
        _answer,
      ]);
      expect(find.text('已允许 · 任务 b'), findsOneWidget);
      expect(a.calls, isNot(contains(_answer)));
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      notices.actions.add((target: _a, allow: false));
      await t.idle();
      expect(a.calls, isNot(contains(_tail)));
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await t.pumpAndSettle();
      expect(a.calls, contains(_answer));
    }, lock: true);
  });

  testWidgets('离开满一分钟后点快捷审批，重新解锁后核对电脑上已经处理的请求', (t) async {
    await run(t, () async {
      await unlock(t);
      await t.pumpAndSettle();
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      await t.pump(const Duration(minutes: 1));
      notices.actions.add((target: _b, allow: true));
      await t.idle();
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await t.pumpAndSettle();
      expect(b.calls, isNot(contains(_tail)));
      expect(b.calls, isNot(contains(_answer)));
      b.replies[_tail] = () => {
        'snapshot': {
          'record': {'id': 's'},
          'pending': [],
        },
      };
      await unlock(t);
      await t.pumpAndSettle();
      expect(b.calls.where((m) => m == _tail), hasLength(1));
      expect([...a.calls, ...b.calls], isNot(contains(_answer)));
      expect(find.text('这条已经处理过了'), findsOneWidget);
    }, lock: true);
  });

  testWidgets('只看不能快捷审批，忘掉电脑后点旧通知不打开同名会话', (t) async {
    await run(t, () async {
      notices.actions.add((target: _b, allow: true));
      await t.pumpAndSettle();
      expect(find.textContaining('只看'), findsOneWidget);
      await t.pump(const Duration(seconds: 5));
      await t.pumpAndSettle();
      await connections.forget('b');
      notices.clicks.add(_b);
      await t.pumpAndSettle();
      expect(find.textContaining('已解除配对'), findsOneWidget);
      expect(connections.active?.deviceId, 'a');
      expect(find.byType(SessionScreen), findsNothing);
      expect([...a.calls, ...b.calls], isNot(contains(_tail)));
      expect([...a.calls, ...b.calls], isNot(contains(_answer)));
    }, viewOnly: true);
  });
}
