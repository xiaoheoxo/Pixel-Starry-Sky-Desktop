import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pixelsky_app/app/app.dart';
import 'package:pixelsky_app/app/background.dart';
import 'package:pixelsky_app/app/scope.dart';
import 'package:pixelsky_app/app/settings.dart';
import 'package:pixelsky_app/connection/connections.dart';
import 'package:pixelsky_app/connection/pair.dart';
import 'package:pixelsky_app/connection/storage.dart';
import 'package:pixelsky_app/data/desktop_lists.dart';
import 'package:pixelsky_app/data/notify.dart';
import 'package:pixelsky_app/demo/demo.dart';
import 'package:pixelsky_app/platform/notifier.dart';
import 'package:pixelsky_app/ui/theme/type.dart';

// 只让指定的那次核对失败，首页和重试都走演示电脑。
class _Lists extends DesktopLists {
  _Lists(super.connections);

  bool failNext = false;

  @override
  Future<DesktopData?> verifySessions(String deviceId) async {
    if (failNext) {
      failNext = false;
      throw StateError('待办列表读取失败');
    }
    return super.verifySessions(deviceId);
  }
}

void main() {
  for (final (english, width) in [(false, 320), (true, 320), (true, 360)]) {
    final screen = english ? '$width 宽深色英文，核对失败再重试' : '$width 宽浅色中文';
    testWidgets('大字概览逐个处理，稍后处理后返回仍有待办（$screen）', (tester) async {
      tester.view.physicalSize = width == 360
          ? const Size(360, 740)
          : const Size(320, 640);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = maxTextScale;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);

      final demo = DemoDesktop();
      final connections = Connections(
        store: MemoryPairingStore([demo.pairing]),
        connect: demo.accept,
      );
      await connections.load();
      final lists = _Lists(connections);
      final settings = AppSettings(persist: false)
        ..language = english ? LanguageChoice.en : LanguageChoice.zh
        ..appearance = english ? Appearance.dark : Appearance.light;
      final notifier = NoopNotifier();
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
      await tester.pumpAndSettle();

      Future<void> tapAndWait(String label, String next) async {
        await tester.tap(find.text(label).hitTestable());
        // 会话页有持续动画，等目标控件可点后再继续。
        final target = find.text(next).hitTestable();
        for (var i = 0; i < 50 && target.evaluate().isEmpty; i++) {
          await tester.pump(const Duration(milliseconds: 100));
        }
        expect(target, findsOneWidget);
      }

      final review = english ? 'Review one by one' : '逐个处理';
      final later = english ? 'Later' : '稍后处理';
      final back = english ? 'Back to overview' : '回到概览';
      await tapAndWait(review, later);
      final progress = tester.element(find.text('1 / 1'));
      expect(
        Theme.of(progress).brightness,
        english ? Brightness.dark : Brightness.light,
      );
      expect(MediaQuery.textScalerOf(progress).scale(10), 10 * maxTextScale);
      expect(find.text('pnpm add fuse.js'), findsWidgets);

      lists.failNext = english;
      await tapAndWait(later, english ? 'Check again' : back);
      if (english) {
        expect(find.text('Tasks not verified'), findsOneWidget);
        expect(find.text('Deferred 1'), findsNothing);
        expect(find.text('Review remaining tasks'), findsNothing);
        expect(find.text('All caught up'), findsNothing);
        await tapAndWait('Check again', 'Review remaining tasks');
      }
      expect(
        find.text(english ? '1 conversation still needs you' : '仍有 1 个会话待处理'),
        findsOneWidget,
      );
      expect(find.text(english ? 'Deferred 1' : '稍后处理 1'), findsOneWidget);
      expect(
        find.text(english ? 'Review remaining tasks' : '返回处理').hitTestable(),
        findsOneWidget,
      );
      expect(find.text(english ? 'All caught up' : '都处理完了'), findsNothing);
      // 第二条是提问，大字时长按钮也要完整显示并能点到。
      final deny = english ? 'Deny' : '拒绝';
      final skipQuestion = english ? "Don't answer" : '不回答';
      await tapAndWait(english ? 'Review remaining tasks' : '返回处理', deny);
      await tester.tap(find.text(deny).hitTestable());
      for (var i = 0; i < 12; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
      expect(find.text(skipQuestion), findsOneWidget);
      await tester.ensureVisible(find.text(skipQuestion));
      await tester.pump();
      expect(find.text(skipQuestion).hitTestable(), findsOneWidget);
      await tapAndWait(later, english ? 'Deferred 1' : '稍后处理 1');
      await tapAndWait(back, review);
      expect(Navigator.of(tester.element(find.text(review))).canPop(), isFalse);
      expect(find.text(L10n.title2), findsOneWidget);
      expect(waitingIds(lists.get(demo.pairing.deviceId).sessions), ['s2']);

      await tester.pumpWidget(const SizedBox());
      lists.dispose();
      connections.dispose();
      demo.dispose();
      await tester.pump(const Duration(seconds: 30));
    });
  }
}
