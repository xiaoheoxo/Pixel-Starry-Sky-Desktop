import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pixelsky_app/app/background.dart';
import 'package:pixelsky_app/app/scope.dart';
import 'package:pixelsky_app/app/settings.dart';
import 'package:pixelsky_app/connection/connections.dart';
import 'package:pixelsky_app/connection/pair.dart';
import 'package:pixelsky_app/connection/pairing.dart';
import 'package:pixelsky_app/connection/storage.dart';
import 'package:pixelsky_app/data/desktop_lists.dart';
import 'package:pixelsky_app/demo/demo.dart';
import 'package:pixelsky_app/features/session/session_screen.dart';
import 'package:pixelsky_app/features/tools/common.dart';
import 'package:pixelsky_app/platform/notifier.dart';
import 'package:pixelsky_app/ui/theme/theme.dart';

void main() {
  for (final switchDevice in [false, true]) {
    testWidgets(switchDevice ? '切换电脑关闭原电脑的工具侧栏' : '平板缩窄后恢复宽屏不重开工具侧栏', (
      t,
    ) async {
      const wide = Size(1280, 900);
      t.view.physicalSize = wide;
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);

      final demo = DemoDesktop();
      final other = DemoDesktop();
      final second = Pairing.fromJson({
        ...other.pairing.toJson(),
        'deviceId': 'other',
        'desktopId': 'second',
        'origin': 'https://second.invalid',
      })!;
      final connections = Connections(
        store: MemoryPairingStore([demo.pairing, second]),
        connect: (url, protocols) => url.host == 'second.invalid'
            ? other.accept(url, protocols)
            : demo.accept(url, protocols),
      );
      await connections.load();
      final lists = DesktopLists(connections);
      final settings = AppSettings(persist: false);
      final notifier = NoopNotifier();
      await t.pumpWidget(
        AppScope(
          services: AppServices(
            connections: connections,
            api: IoBridgeApi(),
            lists: lists,
            settings: settings,
            notifier: notifier,
            watcher: BackgroundWatcher(notifier: notifier, settings: settings),
            demo: true,
          ),
          child: MaterialApp(
            theme: buildTheme(
              switchDevice ? Brightness.dark : Brightness.light,
            ),
            home: SessionScreen(
              deviceId: demo.pairing.deviceId,
              sessionId: 's3',
            ),
          ),
        ),
      );
      // 会话页有持续动画，等列表同步后再用常驻抽屉打开会话的文件。
      Future<void> until(bool Function() ready) async {
        for (var i = 0; i < 50 && !ready(); i++) {
          await t.pump(const Duration(milliseconds: 100));
        }
        expect(ready(), isTrue);
      }

      await until(() => lists.get(demo.pairing.deviceId).sessions.isNotEmpty);
      await t.tap(find.text('工具与项目'));
      final files = find.text('文件').hitTestable();
      await until(() => files.evaluate().isNotEmpty);
      await t.tap(files);
      final bar = find.byType(WorkspaceBar, skipOffstage: false);
      await until(() => bar.evaluate().isNotEmpty);
      // 同一台电脑的连接通知不应关闭侧栏。
      await connections.select(demo.pairing.deviceId);
      await t.pump();
      expect(t.widget<WorkspaceBar>(bar).tool.sessionId, 's3');
      expect(find.byType(SessionScreen), findsOneWidget);

      if (switchDevice) {
        await connections.select(second.deviceId);
      } else {
        t.view.physicalSize = const Size(1279, 900);
        await t.pump();
        expect(bar, findsNothing);
        t.view.physicalSize = wide;
      }
      await t.pump();
      expect(bar, findsNothing);
      expect(find.byType(SessionScreen), findsOneWidget);

      await t.pumpWidget(const SizedBox());
      lists.dispose();
      connections.dispose();
      demo.dispose();
      other.dispose();
      await t.pump(const Duration(seconds: 30));
    });
  }
}
