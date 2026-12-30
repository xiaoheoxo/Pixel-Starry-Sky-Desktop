import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pixelsky_app/app/background.dart';
import 'package:pixelsky_app/app/scope.dart';
import 'package:pixelsky_app/app/settings.dart';
import 'package:pixelsky_app/connection/connections.dart';
import 'package:pixelsky_app/connection/pair.dart';
import 'package:pixelsky_app/connection/storage.dart';
import 'package:pixelsky_app/data/desktop_lists.dart';
import 'package:pixelsky_app/data/queue.dart';
import 'package:pixelsky_app/data/reply_prompt.dart';
import 'package:pixelsky_app/data/session_controller.dart';
import 'package:pixelsky_app/demo/demo.dart';
import 'package:pixelsky_app/features/session/reply_card.dart';
import 'package:pixelsky_app/features/session/session_screen.dart';
import 'package:pixelsky_app/platform/notifier.dart';
import 'package:pixelsky_app/ui/theme/theme.dart';

// 桌面 encodeWrapUp 编码的中文结果。检查真实标记和 UTF-8 解码。
const _step = {
  'id': 'wrap',
  'kind': 'tool',
  'tool': 'mcp',
  'name': 'pixelsky_turn / wrap_up',
  'title': 'wrap_up',
  'status': 'completed',
  'output': '[pixelsky:wrap_up:eyJyZWNhcCI6IuW3suWujOaIkOajgOafpeOAgiIsImFzayI6Iuimgee7p+e7reWQl++8nyIsImFjdGlvbnMiOlsi57un57ut5qOA5p+lIiwi5Yiw5q2k5Li65q2iIl19]',
};

void main() {
  for (final nextStep in [true, false]) {
    testWidgets(nextStep ? '浅色：打开会话点下一步，草稿保留' : '深色：跳过不发消息，收到异步提问后选择并回答', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 820);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final demo = DemoDesktop()..completeItem('s3', _step);
      final connections = Connections(
        store: MemoryPairingStore([demo.pairing]),
        connect: demo.accept,
      );
      await connections.load();
      final device = demo.pairing.deviceId;
      final watch = SessionController(connections, device, 's3');
      final settings = AppSettings(persist: false);
      final notifier = NoopNotifier();
      final lists = DesktopLists(connections);
      await tester.pumpWidget(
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
            theme: buildTheme(nextStep ? Brightness.light : Brightness.dark),
            home: SessionScreen(deviceId: device, sessionId: 's3'),
          ),
        ),
      );

      Future<void> until(bool Function() ok) async {
        for (var i = 0; i < 50 && !ok(); i++) {
          await tester.pump(const Duration(milliseconds: 100));
        }
        expect(ok(), isTrue);
      }

      await until(() => find.text('要继续吗？').evaluate().isNotEmpty);
      expect(find.text('继续检查'), findsOneWidget);
      expect(find.text('到此为止'), findsOneWidget);
      await tester.enterText(find.byType(TextField), '还没写完');
      await tester.pump();
      if (nextStep) {
        await tester.tap(find.text('到此为止'));
      } else {
        await tester.tap(find.text('跳过'));
        await tester.pump();
        expect(find.byType(ReplyCard), findsNothing);
        expect(watch.view.items.last.id, 'wrap');
        demo.completeItem('s3', {
          'id': 'ask',
          'kind': 'assistant',
          'status': 'completed',
          'text': '可以选一种布局。',
          'questions': [
            {
              'question': '放在哪？',
              'allowOther': true,
              'options': [
                {'label': '顶部（推荐）'},
                {'label': '底部'},
                {'label': '左侧'},
              ],
            },
          ],
        });
        await until(() => find.text('放在哪？').evaluate().isNotEmpty);
        expect(find.text('推荐'), findsOneWidget);
        expect(find.text('顶部'), findsOneWidget);
        expect(find.text('左侧'), findsOneWidget);
        await tester.tap(find.text('底部'));
        await tester.pump();
        await tester.tap(find.text('提交回答'));
      }
      final expected = nextStep ? '到此为止' : '底部';
      await until(
        () => watch.view.items.any((i) => i.isUser && i.text == expected),
      );
      expect(
        watch.view.items.where((i) => i.isUser && i.text == expected),
        hasLength(1),
      );
      expect(find.byType(ReplyCard), findsNothing);
      expect(find.text('还没写完'), findsOneWidget);
      if (!nextStep) {
        // 上一条已经开始执行。这次同时提两题，选项与自填内容一起排队。
        demo.completeItem('s3', {
          'id': 'more',
          'kind': 'assistant',
          'status': 'completed',
          'text': '再确认两件事。',
          'questions': [
            {
              'question': '范围',
              'multiSelect': true,
              'options': [
                {'label': '首页'},
                {'label': '详情页'},
              ],
            },
            {'question': '补充'},
          ],
        });
        await until(() => find.text('排队发送').evaluate().isNotEmpty);
        await tester.tap(find.text('首页'));
        await tester.pump();
        await tester.tap(find.text('详情页'));
        await tester.pump();
        await tester.enterText(find.byType(TextFormField), '保留原色');
        await tester.pump();
        await tester.tap(find.text('排队发送'));
        await until(() => queueOf(watch.view.snapshot!).isNotEmpty);
        expect(
          queueOf(watch.view.snapshot!).single.text,
          '范围\n首页, 详情页\n\n补充\n保留原色',
        );
        expect(find.byType(ReplyCard), findsNothing);
        expect(find.text('还没写完'), findsOneWidget);
      }
      watch.dispose();
      await tester.pumpWidget(const SizedBox());
      connections.dispose();
      lists.dispose();
      demo.dispose();
      await tester.pump(const Duration(seconds: 30));
    });
  }

  testWidgets('只看时不可发，失败后能重试，连点只发送一次', (tester) async {
    final sent = <String>[];
    Future<void> show(bool canAct) => tester.pumpWidget(
      MaterialApp(
        theme: buildTheme(Brightness.dark),
        home: Scaffold(
          body: ReplyCard(
            prompt: const NextStep('w', '已完成', '接下来呢？', ['继续', '结束']),
            canAct: canAct,
            running: false,
            onSkip: () {},
            onSend: (text) async {
              sent.add(text);
              if (sent.length == 1) throw Exception('MOBILE_NOT_READY');
            },
          ),
        ),
      ),
    );
    await show(false);
    await tester.tap(find.text('继续'));
    expect(sent, isEmpty);
    await show(true);
    await tester.tap(find.text('继续'));
    await tester.pump();
    expect(find.text('还没连上电脑。'), findsOneWidget);
    await tester.tap(find.text('继续'));
    await tester.tap(find.text('结束'));
    await tester.pump();
    expect(sent, ['继续', '继续']);
  });
}
