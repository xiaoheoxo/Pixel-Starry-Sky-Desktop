import 'dart:async';

import 'package:flutter/foundation.dart'
    show debugDefaultTargetPlatformOverride;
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
import 'package:pixelsky_app/features/settings/alerts_section.dart';
import 'package:pixelsky_app/i18n/i18n.dart';
import 'package:pixelsky_app/platform/notifier.dart';
import 'package:pixelsky_app/ui/theme/theme.dart';

class _Notifier extends NoopNotifier {
  bool permitted = false;
  bool channelBlocked = false;
  bool fail = false;
  int sent = 0;
  int requested = 0;
  int settingsOpened = 0;
  final attempts = <Completer<bool>>[];

  @override
  Future<NotifyPermission> permission() async {
    if (!permitted) return NotifyPermission.denied;
    return channelBlocked
        ? NotifyPermission.channelBlocked
        : NotifyPermission.allowed;
  }

  @override
  Future<bool> openSettings() async {
    settingsOpened++;
    return true;
  }

  @override
  Future<bool> requestPermission() async {
    requested++;
    return permitted = true;
  }

  @override
  Future<void> showTest() async {
    if (fail) throw StateError('test');
    sent++;
  }

  @override
  Future<bool> keepAlive(String? text) {
    if (text == null) return Future.value(false);
    attempts.add(Completer<bool>());
    return attempts.last.future;
  }
}

class _Pair extends Fake implements Pairing {
  @override
  String get deviceId => 'device';
  @override
  String get desktopName => '工作电脑';
  @override
  PairingStatus get status => PairingStatus.paired;
}

class _Connections extends Fake with ChangeNotifier implements Connections {
  @override
  final Pairing active = _Pair();
  @override
  List<Pairing> get pairings => [active];
  @override
  LinkState state(String deviceId) => LinkState.offline;
  @override
  Stream<DesktopEvent> get events => const Stream.empty();
}

void main() {
  final settings = AppSettings(persist: false);
  late _Notifier notifier;
  late BackgroundWatcher watcher;
  late _Connections connections;
  late DesktopLists lists;
  setUp(() {
    notifier = _Notifier();
    connections = _Connections();
    lists = DesktopLists(connections);
    watcher = BackgroundWatcher(notifier: notifier, settings: settings)
      ..attach(connections, lists);
  });
  tearDown(() {
    watcher.dispose();
    lists.dispose();
    connections.dispose();
    language.value = AppLanguage.zh;
  });

  test('上次服务的迟到结果不会覆盖新结果，已受理和电脑离线可同时成立', () async {
    watcher.setForeground(false, keepAliveText: keepAliveText(connections));
    watcher.setForeground(true);
    watcher.setForeground(false, keepAliveText: keepAliveText(connections));
    notifier.attempts.last.complete(true);
    await pumpEventQueue();
    notifier.attempts.first.completeError(StateError('old'));
    await pumpEventQueue();
    expect(watcher.lastStart, BackgroundStart.started);
    expect(watcher.lastConnection('device'), LinkState.offline);
    watcher.forget('device');
    expect(watcher.lastConnection('device'), isNull);
  });

  for (final android in [true, false]) {
    testWidgets('320 宽，大字号，系统权限、保活与本机测试分开显示，Android=$android', (t) async {
      final en = !android;
      language.value = en ? AppLanguage.en : AppLanguage.zh;
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(320, 800);
      t.platformDispatcher.textScaleFactorTestValue = 1.3;
      addTearDown(t.view.reset);
      addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
      debugDefaultTargetPlatformOverride = android
          ? TargetPlatform.android
          : TargetPlatform.iOS;
      try {
        watcher.setForeground(false, keepAliveText: '电脑');
        notifier.attempts.single.complete(false);
        watcher.setForeground(true);
        await t.pumpWidget(
          AppScope(
            services: AppServices(
              connections: connections,
              lists: lists,
              watcher: watcher,
              api: IoBridgeApi(),
              notifier: notifier,
              settings: settings,
            ),
            child: MaterialApp(
              theme: buildTheme(en ? Brightness.dark : Brightness.light),
              home: const Scaffold(
                body: SingleChildScrollView(child: AlertsSection()),
              ),
            ),
          ),
        );
        await t.pumpAndSettle();
        expect(
          find.byType(SwitchListTile),
          android ? findsOneWidget : findsNothing,
        );
        expect(
          find.textContaining(android ? '上次启动失败' : 'iOS suspends'),
          findsOneWidget,
        );
        expect(
          find.textContaining(android ? '网络断了' : 'Offline.'),
          findsOneWidget,
        );
        final send = find.text(L('发送测试通知', 'Send test notification'));
        final permission = find.text(L('系统通知权限', 'Notification permission'));
        await t.tap(send);
        await t.pumpAndSettle();
        expect(notifier.sent, 0);
        expect(notifier.requested, 0);
        expect(
          find.textContaining(en ? 'Allow notifications' : '请在手机系统设置'),
          findsOneWidget,
        );
        await t.tap(permission);
        await t.pumpAndSettle();
        expect(notifier.requested, 1);
        expect(find.text(L('已允许', 'Allowed')), findsOneWidget);
        await t.tap(send);
        await t.pumpAndSettle();
        expect(notifier.sent, 1);
        expect(
          find.textContaining(en ? 'Sent to the system' : '已提交给系统'),
          findsOneWidget,
        );
        notifier.fail = true;
        await t.tap(send);
        await t.pumpAndSettle();
        expect(
          find.textContaining(en ? 'Could not send' : '测试通知发送失败'),
          findsOneWidget,
        );
        if (android) {
          notifier.channelBlocked = true;
          await t.tap(send);
          await t.pumpAndSettle();
          expect(find.textContaining('「任务提醒」已关闭'), findsOneWidget);
          expect(notifier.sent, 1);
          await t.tap(permission);
          await t.pumpAndSettle();
          expect(notifier.settingsOpened, 1);
        }
        notifier.permitted = false;
        t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
        t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        await t.pumpAndSettle();
        expect(find.textContaining(en ? 'Off. Tap' : '未允许'), findsOneWidget);
      } finally {
        debugDefaultTargetPlatformOverride = null;
      }
    });
  }
}
