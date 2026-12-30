import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pixelsky_app/app/background.dart';
import 'package:pixelsky_app/app/log.dart';
import 'package:pixelsky_app/app/scope.dart';
import 'package:pixelsky_app/app/settings.dart';
import 'package:pixelsky_app/connection/connections.dart';
import 'package:pixelsky_app/connection/desktop_link.dart';
import 'package:pixelsky_app/connection/pair.dart';
import 'package:pixelsky_app/connection/pairing.dart';
import 'package:pixelsky_app/connection/storage.dart';
import 'package:pixelsky_app/data/desktop_lists.dart';
import 'package:pixelsky_app/features/settings/settings_screen.dart';
import 'package:pixelsky_app/i18n/i18n.dart';
import 'package:pixelsky_app/link/link.dart';
import 'package:pixelsky_app/platform/notifier.dart';
import 'package:pixelsky_app/ui/theme/theme.dart';

import '../connection/desktop_link_test.dart' show pendingPairing;
import '../connection/fake_desktop.dart';

Pairing _pair(FakeDesktop d, String id) => Pairing.fromJson({
  ...pendingPairing(d).toJson(),
  'deviceId': id,
  'desktopId': 'desktop-$id',
  'desktopName': 'Workstation $id',
  'origin': 'https://$id.private.example',
  'token': 'sensitive-token',
})!;

void main() {
  for (final english in [false, true]) {
    testWidgets('320 宽 · 多台电脑只看权限、真实同步时间、断线重试与主动接管 ($english)', (t) async {
      language.value = english ? AppLanguage.en : AppLanguage.zh;
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(320, 720);
      t.platformDispatcher.textScaleFactorTestValue = 1.3;
      addTearDown(t.view.reset);
      addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
      final a = FakeDesktop(secret: newPairingSecret());
      final b = FakeDesktop(secret: newPairingSecret());
      for (final desktop in [a, b]) {
        desktop.replies['engine:projects'] = () => [];
      }
      a.replies['engine:sessions'] = () => [];
      b.replies['hello'] = () => {'version': linkVersion, 'access': 'view'};
      final connections = Connections(
        store: MemoryPairingStore([_pair(a, 'a'), _pair(b, 'b')]),
        connect: (uri, protocols) =>
            (uri.host.startsWith('a.') ? a : b).accept(uri, protocols),
        timings: const LinkTimings(firstDelay: Duration(minutes: 1)),
      );
      final lists = DesktopLists(connections);
      final settings = AppSettings(persist: false);
      final notifier = NoopNotifier();
      final watcher = BackgroundWatcher(notifier: notifier, settings: settings);
      Future<void> press(String text) async {
        if (find.text(text).evaluate().isEmpty) {
          await t.scrollUntilVisible(find.text(text), 200);
        }
        final button = find.text(text).last;
        await t.ensureVisible(button);
        await t.tap(button);
        await t.pumpAndSettle();
      }

      try {
        await connections.load();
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
              theme: buildTheme(english ? Brightness.dark : Brightness.light),
              home: const SettingsScreen(),
            ),
          ),
        );
        await t.pumpAndSettle();
        await t.tap(find.byTooltip(L('更多', 'More')).last);
        await t.pumpAndSettle();
        await press(L('连接详情', 'Connection details'));
        expect(connections.active?.deviceId, 'a');
        expect(find.text('Workstation b'), findsOneWidget);
        expect(
          find.text(L('已连接 · 只看', 'Connected · View only')),
          findsOneWidget,
        );
        expect(find.text(L('无法确认', 'Unknown')), findsOneWidget);
        // A 收到了有效列表，B 的初始数据缺少 record 和 state，不能借用 A 的时间。
        expect(lists.lastSyncOf('a'), isNotNull);
        expect(lists.lastSyncOf('b'), isNull);
        expect(find.text(L('尚未同步', 'Not yet synced')), findsOneWidget);
        b.replies['engine:sessions'] = () => [];
        b.calls.clear();
        await press(L('同步列表', 'Sync list'));
        expect(b.calls, ['engine:sessions']);
        final sync = lists.lastSyncOf('b')!;
        expect(find.text(logTime(sync)), findsWidgets);
        await t.pump(const Duration(seconds: 6));
        b.socket!.drop(1006, 'wss://b.private.example?token=sensitive-token');
        await t.pumpAndSettle();
        expect(find.textContaining('private.example'), findsNothing);
        expect(find.textContaining('sensitive-token'), findsNothing);
        expect(find.textContaining('(1006)'), findsOneWidget);
        expect(
          find.textContaining(L('上次连接', 'Previous connection')),
          findsOneWidget,
        );
        expect(
          find.text(L('未连接中转', 'Not connected to a relay')),
          findsOneWidget,
        );
        expect(lists.lastSyncOf('b'), sync);
        expect(lists.isCurrent('b'), isFalse);
        await press(L('立即重试', 'Retry now'));
        expect(connections.state('b'), LinkState.ready);
        expect(b.sockets, hasLength(2));

        b.socket!.drop(closeReplaced);
        await t.pumpAndSettle();
        connections.setForeground(false);
        connections.setForeground(true);
        await t.pump(const Duration(minutes: 2));
        final reconnect = L('重新连接', 'Reconnect');
        await press(reconnect);
        await press(L('取消', 'Cancel'));
        expect(b.sockets, hasLength(2));
        await press(reconnect);
        await press(reconnect);
        expect(b.sockets, hasLength(3));
        expect(connections.state('b'), LinkState.ready);
        b.socket!.drop(closeUnauthorized);
        await t.pumpAndSettle();
        expect(lists.lastSyncOf('b'), isNull);
        expect(find.text(reconnect), findsNothing);
        expect(find.text(L('立即重试', 'Retry now')), findsNothing);
        await connections.forget('a');
        await t.pumpAndSettle();
        expect(lists.lastSyncOf('a'), isNull);
        expect(find.text('Workstation b'), findsOneWidget);
        expect(t.takeException(), isNull);
      } finally {
        await t.pumpWidget(const SizedBox());
        watcher.dispose();
        settings.dispose();
        lists.dispose();
        connections.dispose();
        language.value = AppLanguage.zh;
      }
    });
  }
}
