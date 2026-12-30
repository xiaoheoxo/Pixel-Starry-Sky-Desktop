import 'dart:async';
import 'dart:convert';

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
import 'package:pixelsky_app/features/session/approval_card.dart';
import 'package:pixelsky_app/features/session/reply_card.dart';
import 'package:pixelsky_app/features/session/session_screen.dart';
import 'package:pixelsky_app/i18n/i18n.dart';
import 'package:pixelsky_app/platform/notifier.dart';
import 'package:pixelsky_app/protocol/json.dart';
import 'package:pixelsky_app/ui/theme/theme.dart';

Json _ask({int count = 2, bool multi = true}) => {
  'id': 'ask',
  'kind': 'assistant',
  'status': 'completed',
  'text': 'Confirm the scope.',
  'questions': [
    {
      'question': 'Which pages?',
      'multiSelect': multi,
      'allowOther': true,
      'options': [
        for (var i = 1; i <= count; i++) {'label': 'Page $i'},
      ],
    },
  ],
};

Json _step() {
  final payload = jsonEncode({
    'recap': 'Tests passed.',
    'ask': 'Continue?',
    'actions': ['Continue', 'Stop here'],
  });
  return {
    'id': 'wrap',
    'kind': 'tool',
    'tool': 'mcp',
    'name': 'pixelsky_turn / wrap_up',
    'status': 'completed',
    'output': '[pixelsky:wrap_up:${base64Encode(utf8.encode(payload))}]',
  };
}

void main() {
  for (final english in [false, true]) {
    final mode = english ? '320 英文深色' : '360 中文浅色';

    testWidgets('$mode · 读旧消息时新卡片不抢位置，浮钮定位长提问的题干和下一步', (t) async {
      final c = await _open(t, english, [
        for (var i = 0; i < 80; i++)
          {'id': 'u$i', 'kind': 'user', 'text': 'Message $i'},
      ]);
      final list = find.byType(CustomScrollView);
      final controller = t.widget<CustomScrollView>(list).controller!;
      for (final step in [false, true]) {
        controller.jumpTo(1900);
        await t.pumpAndSettle();
        // 倒序列表插入条目后偏移量可以不变，比较屏幕中段同一条消息的位置。
        final old = find.textContaining('Message ').hitTestable().at(4);
        final text = t.widget<Text>(old).data!;
        final y = t.getCenter(old).dy;
        await c.complete(step ? _step() : _ask(count: 18));
        await t.pumpAndSettle();
        expect(t.getCenter(find.text(text)).dy, closeTo(y, 1));
        final jump = step
            ? L('查看下一步', 'View next step')
            : L('查看提问', 'View questions');
        final question = find.text(step ? 'Continue?' : 'Which pages?');
        expect(question.hitTestable(), findsNothing);
        await t.tap(find.text(jump));
        await t.pumpAndSettle();
        expect(find.byType(ReplyCard), findsOneWidget);
        expect(question.hitTestable(), findsOneWidget);
        if (!step) {
          expect(
            t.getSize(find.byType(ReplyCard)).height,
            greaterThan(t.getSize(list).height),
          );
        }
        await t.tap(find.text(L('跳过', 'Skip')));
        await t.pumpAndSettle();
        await c.disconnectAndRecover();
        expect(find.byType(ReplyCard), findsNothing);
        expect(find.text(jump), findsNothing);
        expect(c.desktop.sent, isEmpty);
      }
    });

    testWidgets('$mode · 审批结束恢复多选和自填，等待排队回执期间重建卡片也不重复发送', (t) async {
      final c = await _open(t, english, [_ask()]);
      await c.event({'type': 'turn_started', 'turnId': 't'});
      for (final label in [
        'Page 1',
        'Page 2',
        L('其他（自己填）', 'Other (write your own)'),
      ]) {
        await t.tap(find.text(label));
        await t.pump();
      }
      await t.enterText(find.byType(TextFormField), 'Help');
      await t.pump();
      await c.interrupt();
      expect(find.text('Help'), findsOneWidget);
      expect(find.byIcon(Icons.check_box), findsNWidgets(3));
      final submit = find.text(L('排队发送', 'Queue reply'));
      await t.ensureVisible(submit);
      await t.pump();
      await t.tap(submit);
      await t.tap(submit);
      await t.pump();
      expect(c.desktop.sent.single['text'], 'Page 1, Page 2, Help');
      await c.interrupt();
      await t.tap(submit);
      await t.pump();
      expect(c.desktop.sent, hasLength(1));
      c.desktop.receipt.complete({
        'queueId': c.desktop.sent.single['clientMessageId'],
        'status': 'queued',
      });
      await t.pump();
      await t.pump(const Duration(milliseconds: 350));
      expect(find.text(L('已排队', 'Queued')), findsOneWidget);
      expect(find.byType(ReplyCard), findsNothing);
    });
  }

  testWidgets('同一条目同一题干的选项变化，不沿用之前的选择，也不沿用跳过状态', (t) async {
    final c = await _open(t, false, [_ask(multi: false)]);
    await t.tap(find.text('Page 1'));
    await t.pump();
    await c.disconnectAndRecover();
    expect(find.byIcon(Icons.radio_button_checked), findsOneWidget);
    final old = t.widget<ReplyCard>(find.byType(ReplyCard));
    await c.complete(_ask(count: 3, multi: false));
    expect(find.text('Page 3'), findsOneWidget);
    expect(find.byIcon(Icons.radio_button_checked), findsNothing);
    await expectLater(old.onSend('Page 1'), throwsA(isA<LinkNotReady>()));
    await t.tap(find.text('提交回答'));
    await t.tap(find.text('跳过'));
    await t.pump();
    expect(find.byType(ReplyCard), findsNothing);
    await c.complete(_ask(count: 4, multi: false));
    expect(find.text('Page 4'), findsOneWidget);
    expect(c.desktop.sent, isEmpty);
  });
}

class _Desktop extends Fake implements DesktopLink {
  _Desktop(this.items);
  final List<Json> items;
  final sent = <Json>[];
  final receipt = Completer<Json>();
  int seq = 1;
  @override
  LinkState state = LinkState.ready;
  @override
  int get retries => 0;
  @override
  Hello? get hello =>
      state == LinkState.ready ? Hello.parse({'access': 'act'}) : null;

  @override
  Future<Object?> call(
    String method, [
    List<Object?> args = const [],
    Duration? timeout,
  ]) async {
    switch (method) {
      case 'engine:openSessionTail':
        return {
          'seq': seq,
          'snapshot': {
            'record': {'id': 's', 'title': 'Test'},
            'state': 'idle',
            'pending': [],
            'items': List.of(items),
          },
        };
      case 'engine:send':
        sent.add(obj(args.last));
        return receipt.future;
      case 'engine:sessions':
      case 'engine:projects':
      case 'prs':
      case 'reviews':
      case 'unwatch':
        return [];
      default:
        fail('Unexpected RPC: $method');
    }
  }
}

class _Pair extends Fake implements Pairing {
  @override
  String get deviceId => 'device';
}

class _Connections extends Fake with ChangeNotifier implements Connections {
  _Connections(this.t, this.desktop);
  final WidgetTester t;
  final _Desktop desktop;
  final controller = StreamController<DesktopEvent>.broadcast(sync: true);
  @override
  List<Pairing> get pairings => [_Pair()];
  @override
  bool get loaded => true;
  @override
  DesktopLink link(String deviceId) => desktop;
  @override
  LinkState state(String deviceId) => desktop.state;
  @override
  Stream<DesktopEvent> get events => controller.stream;

  Future<void> event(Json event) async {
    controller.add((
      deviceId: 'device',
      channel: 'engine:event',
      data: {
        'kind': 'session',
        'sessionId': 's',
        'seq': ++desktop.seq,
        'event': event,
      },
    ));
    await t.pump();
  }

  Future<void> complete(Json item) {
    desktop.items.removeWhere((e) => e['id'] == item['id']);
    desktop.items.add(item);
    return event({'type': 'item_completed', 'item': item});
  }

  Future<void> interrupt() async {
    await event({
      'type': 'approval_request',
      'request': {'kind': 'command', 'requestId': 'r', 'command': 'test'},
    });
    expect(find.byType(ApprovalCard), findsOneWidget);
    expect(find.byType(ReplyCard), findsNothing);
    await event({'type': 'approval_resolved', 'requestId': 'r'});
    expect(find.byType(ReplyCard), findsOneWidget);
  }

  Future<void> disconnectAndRecover() async {
    desktop.state = LinkState.offline;
    notifyListeners();
    await t.pump();
    desktop.state = LinkState.ready;
    notifyListeners();
    await t.pumpAndSettle();
    expect(find.text('Test'), findsOneWidget);
  }
}

Future<_Connections> _open(
  WidgetTester t,
  bool english,
  List<Json> items,
) async {
  final previous = language.value;
  language.value = english ? AppLanguage.en : AppLanguage.zh;
  addTearDown(() => language.value = previous);
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = Size(english ? 320 : 360, 820);
  addTearDown(t.view.reset);
  final c = _Connections(t, _Desktop(items));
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
        theme: buildTheme(english ? Brightness.dark : Brightness.light),
        home: const SessionScreen(deviceId: 'device', sessionId: 's'),
      ),
    ),
  );
  await t.pumpAndSettle();
  return c;
}
