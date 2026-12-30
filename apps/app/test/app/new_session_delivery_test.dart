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
import 'package:pixelsky_app/data/session_drafts.dart';
import 'package:pixelsky_app/features/new_session/new_session_screen.dart';
import 'package:pixelsky_app/features/session/composer.dart';
import 'package:pixelsky_app/features/session/session_screen.dart';
import 'package:pixelsky_app/platform/notifier.dart';
import 'package:pixelsky_app/protocol/json.dart';
import 'package:pixelsky_app/ui/theme/theme.dart';

void main() {
  testWidgets('建立首轮时仍可编辑，全屏页不被回执替换，保留新稿', (t) async {
    final pc = await _start(t);
    await t.tap(find.byTooltip('全屏编辑'));
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextField), '新稿');
    await pc.created(t);
    pc.first.complete({'queueId': pc.id, 'status': 'queued'});
    await t.pumpAndSettle();
    expect(find.text('完成编辑'), findsOneWidget);
    await t.tap(find.text('完成编辑'));
    await t.pumpAndSettle();
    expect(find.byType(SessionScreen), findsOneWidget);
    expect(find.text('新稿'), findsOneWidget);
    expect(pc.sends.single['text'], '首条');
  });

  testWidgets('首条超时后重进会话，用原编号核对，不清后来编辑的草稿', (t) async {
    final pc = await _start(t);
    await pc.created(t);
    pc.first.completeError(TimeoutException('RPC_TIMEOUT'));
    await t.pumpAndSettle();
    expect(find.text('结果待确认'), findsOneWidget);
    openSession(t.element(find.byType(Composer)), 'pc', 's', replace: true);
    await t.pumpAndSettle();
    expect(find.text('首条'), findsOneWidget);
    await t.enterText(find.byType(TextField), '新稿');
    await t.tap(find.text('核对'));
    await t.pump();
    expect(pc.checks.single, ['s', pc.id]);
    expect(find.text('结果待确认'), findsNothing);
    expect(find.text('新稿'), findsOneWidget);
    expect(pc.sends, hasLength(1));
  });

  testWidgets('首条发送失败后仍在同一个会话内重试', (t) async {
    final pc = await _start(t);
    await pc.created(t);
    pc.first.completeError(Exception('发送出错'));
    await t.pumpAndSettle();
    expect(find.text('发送出错'), findsOneWidget);
    await t.pump(const Duration(seconds: 5));
    await t.pumpAndSettle();
    expect(find.text('首条'), findsOneWidget);
    await t.tap(find.byTooltip('发送'));
    await t.pump();
    expect(pc.createdCount, 1);
    expect(pc.sends, hasLength(2));
    expect(pc.sends.last['clientMessageId'], pc.id);
    expect(find.text('首条'), findsNothing);
  });

  testWidgets('会话编号回来前已切页，首条超时仍可在新会话核对，不干扰当前页', (t) async {
    final pc = await _start(t);
    Navigator.of(t.element(find.byType(Composer))).pushReplacement(
      MaterialPageRoute<void>(
        builder: (_) => const Scaffold(body: Text('通知页面')),
      ),
    );
    await t.pumpAndSettle();
    expect(find.byType(NewSessionScreen, skipOffstage: false), findsNothing);
    await pc.created(t);
    pc.first.completeError(TimeoutException('RPC_TIMEOUT'));
    await t.pumpAndSettle();
    expect(find.text('通知页面'), findsOneWidget);
    openSession(t.element(find.text('通知页面')), 'pc', 's');
    await t.pumpAndSettle();
    expect(find.text('首条'), findsOneWidget);
    expect(find.text('结果待确认'), findsOneWidget);
    await t.tap(find.text('核对'));
    await t.pump();
    expect(pc.checks.single, ['s', pc.id]);
    expect(find.text('首条'), findsNothing);
    expect(pc.sends, hasLength(1));
  });

  test('临时草稿不替换已有会话草稿，忘掉电脑后旧响应不能重新绑定', () {
    final drafts = SessionDrafts();
    final existing = drafts.open('pc', 's')..text = '已有草稿';
    final creating = drafts.create('pc', '新会话草稿');
    expect(drafts.bind(creating, 's'), isFalse);
    expect(existing.text, '已有草稿');
    expect(creating.text, '新会话草稿');
    drafts.forget('pc');
    expect(drafts.bind(creating, 'other'), isFalse);
    drafts.close(creating);
    drafts.close(existing);
    drafts.dispose();
  });
}

class _Desktop extends Fake implements DesktopLink {
  @override
  LinkState get state => LinkState.ready;
  @override
  Hello get hello => Hello.parse({'access': 'act', 'sendStatus': true});
  final creation = Completer<Json>();
  final first = Completer<Json>();
  int createdCount = 0;
  final sends = <Json>[];
  final checks = <List<Object?>>[];
  String get id => sends.first['clientMessageId'] as String;

  Future<void> created(WidgetTester t) async {
    creation.complete({'id': 's'});
    await t.pump();
    await t.pump();
    expect(sends, hasLength(1));
  }

  @override
  Future<Object?> call(
    String method, [
    List<Object?> args = const [],
    Duration? timeout,
  ]) async {
    switch (method) {
      case 'engine:projects':
        return [
          {'id': 'p', 'name': '项目'},
        ];
      case 'engine:createSession':
        createdCount++;
        return creation.future;
      case 'engine:send':
        expect(args.first, 's');
        sends.add(obj(args.last));
        if (sends.length == 1) return first.future;
        return {'queueId': sends.last['clientMessageId'], 'status': 'queued'};
      case 'sendStatus':
        checks.add(args);
        return {'queueId': id, 'status': 'accepted'};
      case 'engine:openSessionTail':
        return {
          'seq': 1,
          'snapshot': {
            'record': {'id': 's'},
            'items': [],
            'pending': [],
          },
        };
      default:
        return [];
    }
  }
}

class _Pair extends Fake implements Pairing {
  @override
  String get deviceId => 'pc';
  @override
  String get desktopName => '电脑';
}

class _Connections extends Fake with ChangeNotifier implements Connections {
  final desktop = _Desktop();
  @override
  List<Pairing> get pairings => [_Pair()];
  @override
  bool get loaded => true;
  @override
  DesktopLink link(String deviceId) => desktop;
  @override
  LinkState state(String deviceId) => desktop.state;
  @override
  Stream<DesktopEvent> get events => const Stream.empty();
}

Future<_Desktop> _start(WidgetTester t) async {
  final c = _Connections();
  final lists = DesktopLists(c);
  final settings = AppSettings(persist: false);
  final notifier = NoopNotifier();
  addTearDown(() {
    lists.dispose();
    c.dispose();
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
        theme: buildTheme(Brightness.light),
        home: const NewSessionScreen(deviceId: 'pc', draft: '首条'),
      ),
    ),
  );
  await t.pumpAndSettle();
  await t.tap(find.byTooltip('发送'));
  await t.pump();
  return c.desktop;
}
