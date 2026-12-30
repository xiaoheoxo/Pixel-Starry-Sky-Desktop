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
import 'package:pixelsky_app/data/actions.dart';
import 'package:pixelsky_app/data/desktop_lists.dart';
import 'package:pixelsky_app/data/notify.dart';
import 'package:pixelsky_app/features/session/approval_card.dart';
import 'package:pixelsky_app/features/session/composer.dart';
import 'package:pixelsky_app/features/session/session_screen.dart';
import 'package:pixelsky_app/link/bytes.dart';
import 'package:pixelsky_app/platform/notifier.dart';
import 'package:pixelsky_app/protocol/json.dart';
import 'package:pixelsky_app/ui/theme/theme.dart';

void main() {
  testWidgets('未核对的消息已经排队，直接撤回不把原文追加两次', (t) async {
    final c = await _open(t);
    final id = await c.unconfirmed();
    c.event(2, {
      'type': 'queue',
      'items': [
        {'id': id, 'status': 'queued', 'text': '只发一次'},
      ],
    });
    await t.pump();
    await t.tap(find.text('撤回'));
    await t.pump();
    expect(c.desktop.writes.last.$1, 'engine:cancelQueued');
    expect(c.desktop.writes.last.$2, ['s', id]);
    expect(
      t.widget<TextField>(find.byType(TextField)).controller!.text,
      '只发一次',
    );
    expect(find.text('结果待确认'), findsNothing);
    c.event(3, {'type': 'queue', 'items': []});
    await t.pump();
    await t.tap(find.byTooltip('发送'));
    await t.pump();
    expect(obj(c.desktop.writes.last.$2.last)['clientMessageId'], isNot(id));
  });

  testWidgets('回退重发打断上轮核对，原样编辑重发也必须有新编号', (t) async {
    final c = await _open(t);
    final first = await c.unconfirmed(support: true);
    final receipt = c.desktop.receipt = Completer<Json?>();
    await t.tap(find.text('核对'));
    await t.pump();
    await t.enterText(find.byType(TextField), '');
    c.event(2, {
      'type': 'item_completed',
      'item': {'kind': 'user', 'id': 'sent', 'text': '只发一次'},
    });
    await t.pump();
    await t.longPress(find.text('只发一次'));
    await t.pumpAndSettle();
    await t.tap(find.text('编辑重发'));
    await t.pumpAndSettle();
    expect(c.desktop.writes.last.$1, 'engine:rewind');
    receipt.complete({'queueId': first, 'status': 'accepted'});
    await t.pump();
    expect(find.text('撤销'), findsOneWidget);
    expect(find.text('结果待确认'), findsNothing);
    expect(
      t.widget<TextField>(find.byType(TextField)).controller!.text,
      '只发一次',
    );
    await t.tap(find.byTooltip('发送'));
    await t.pump();
    expect(c.desktop.writes.last.$1, 'engine:send');
    expect(obj(c.desktop.writes.last.$2.last)['clientMessageId'], isNot(first));
  });

  testWidgets('超过网关上限不发送半条消息', (t) async {
    final c = await _open(t);
    final send = t.widget<Composer>(find.byType(Composer)).onSend;
    await expectLater(send('字' * 100001, []), throwsA(isA<Exception>()));
    expect(c.desktop.writes, isEmpty);
    await send('字' * 100000, []);
    expect(c.desktop.writes.single.$1, 'engine:send');
  });

  testWidgets('弱网只按编号核对队列，核对不能重发或清除后来编辑的草稿', (t) async {
    final c = await _open(t);
    final sent = await c.unconfirmed();
    c.event(2, {
      'type': 'queue',
      'items': [
        {'id': 'other', 'status': 'queued', 'text': '只发一次'},
      ],
    });
    await t.pump();
    await t.tap(find.text('核对'));
    await t.pump();
    expect(find.textContaining('未查到回执'), findsOneWidget);
    expect(find.text('结果待确认'), findsOneWidget);
    // 旧版也能通过会话队列查到。只看编号，相同文本不作证据。
    c.event(3, {
      'type': 'queue',
      'items': [
        {'id': sent, 'status': 'queued', 'text': '只发一次'},
      ],
    });
    await t.pump();
    await t.enterText(find.byType(TextField), '新的内容');
    await t.pump();
    await t.tap(find.text('核对'));
    await t.pump();
    expect(find.text('结果待确认'), findsNothing);
    expect(find.text('新的内容'), findsOneWidget);
    expect(c.desktop.writes, hasLength(1));
    expect(c.desktop.checks, isEmpty);
  });

  testWidgets('核对回执只读且不能连点，原样草稿收到确认才清空', (t) async {
    final c = await _open(t);
    final id = await c.unconfirmed(support: true);
    final receipt = c.desktop.receipt = Completer<Json?>();
    await t.tap(find.text('核对'));
    await t.tap(find.text('核对'));
    await t.pump();
    expect(c.desktop.checks, [
      ['s', id],
    ]);
    expect(find.text('只发一次'), findsOneWidget);
    receipt.complete({'queueId': id, 'status': 'accepted'});
    await t.pump();
    await t.pump();
    expect(find.text('电脑已接收'), findsOneWidget);
    expect(
      t.getBottomLeft(find.text('电脑已接收')).dy,
      lessThan(t.getTopLeft(find.byType(Composer)).dy),
    );
    expect(find.byType(TextField).hitTestable(), findsOneWidget);
    expect(find.text('只发一次'), findsNothing);
    expect(find.text('结果待确认'), findsNothing);
    expect(c.desktop.writes, hasLength(1));
  });

  testWidgets('换代后的旧回执、其他编号和未知回执不能清稿，撤回后原样发送换编号', (t) async {
    final c = await _open(t);
    final id = await c.unconfirmed(support: true);
    final first = c.desktop.receipt = Completer<Json?>();
    await t.tap(find.text('核对'));
    await t.pump();
    await c.change(LinkState.offline);
    first.complete({'queueId': id, 'status': 'accepted'});
    await t.pump();
    await c.change(LinkState.ready);
    c.desktop.hello = Hello.parse({'access': 'act', 'sendStatus': true});
    await c.snapshot('重连成功');
    for (final r in <Json?>[
      null,
      {'queueId': 'other', 'status': 'accepted'},
      {'queueId': id, 'status': 'failed'},
      {'queueId': id, 'status': 'uncertain'},
      {'queueId': id, 'status': 'cancelled'},
    ]) {
      expect(find.text('结果待确认'), findsOneWidget);
      c.desktop.receipt = Completer<Json?>()..complete(r);
      await t.tap(find.text('核对'));
      await t.pump();
      expect(find.text('只发一次'), findsOneWidget);
      expect(c.desktop.writes, hasLength(1));
    }
    expect(find.text('结果待确认'), findsNothing);
    await t.tap(find.byTooltip('发送'));
    await t.pump();
    expect(c.desktop.writes, hasLength(2));
    expect(obj(c.desktop.writes.last.$2.last)['clientMessageId'], isNot(id));
  });

  testWidgets('快捷回答丢回执后核对只关闭原题，不清普通草稿', (t) async {
    final c = await _open(t);
    await t.enterText(find.byType(TextField), '未发送的普通草稿');
    c.event(2, {
      'type': 'item_completed',
      'item': {
        'id': 'question',
        'kind': 'assistant',
        'text': '请选一下',
        'status': 'completed',
        'questions': [
          {
            'question': '确认吗？',
            'options': [
              {'label': '可以'},
              {'label': '再等等'},
            ],
          },
        ],
      },
    });
    await t.pump();
    await t.tap(find.text('可以'));
    await t.pump();
    c.desktop.hello = Hello.parse({'access': 'act', 'sendStatus': true});
    c.desktop.closeDuringSend = true;
    await t.tap(find.text('提交回答'));
    await t.pump();
    expect(find.text('回答结果待确认'), findsOneWidget);
    final id = obj(c.desktop.writes.single.$2.last)['clientMessageId'];
    c.desktop.receipt = Completer<Json?>()
      ..complete({'queueId': id, 'status': 'queued'});
    await t.tap(find.text('核对'));
    await t.pump();
    await t.pump();
    expect(find.text('提交回答'), findsNothing);
    expect(find.text('已排队'), findsOneWidget);
    expect(find.text('未发送的普通草稿'), findsOneWidget);
    expect(c.desktop.writes, hasLength(1));
  });

  testWidgets('发送回执丢失后重进会话，同一草稿沿用发送编号，快捷回复和新消息各用新编号', (t) async {
    final c = await _open(t);
    await t.enterText(find.byType(TextField), '执行一次');
    await t.pump();
    c.desktop.loseResponse = true;
    await t.tap(find.byTooltip('发送'));
    await t.pump();
    expect(find.text('执行一次'), findsOneWidget);
    expect(c.desktop.writes, hasLength(1));
    final quick = SessionActions(c, 'device', 's');
    await quick.send('快捷回复');
    openSession(t.element(find.byType(Composer)), 'device', 's', replace: true);
    await t.pump();
    await c.snapshot('已重新同步');
    await t.pump(const Duration(seconds: 1));
    expect(find.text('执行一次'), findsOneWidget);
    for (var i = 0; i < 2; i++) {
      if (i == 1) await t.enterText(find.byType(TextField), '执行一次');
      await t.pump();
      await t.tap(find.byTooltip('发送'));
      await t.pump();
      expect(find.text('执行一次'), findsNothing);
    }
    final ids = [
      for (final (_, args) in c.desktop.writes)
        obj(args.last)['clientMessageId'],
    ];
    expect(ids, hasLength(4));
    expect(ids[2], ids[0]);
    expect(ids.toSet(), hasLength(3));
  });

  testWidgets('断线前打开的生图面板在新连接上不能提交旧设置', (t) async {
    final c = await _open(t);
    await t.enterText(find.byType(TextField), '画一座灯塔');
    t.widget<Composer>(find.byType(Composer)).onGenerate!();
    await t.pumpAndSettle();
    await c.change(LinkState.offline);
    await c.change(LinkState.ready);
    await c.snapshot('已重新同步');
    final go = find.text('生成 · 按实际扣费');
    await t.ensureVisible(go);
    await t.tap(go);
    await t.pump();
    expect(find.textContaining('请重新打开生成图片面板'), findsOneWidget);
    expect(c.desktop.writes, isEmpty);
  });

  testWidgets('短断保留正文和草稿，拿到新快照前不发送，之后只发送续写的草稿', (t) async {
    final c = await _open(t);
    await t.enterText(find.byType(TextField), '未写完');
    final send = t.widget<Composer>(find.byType(Composer)).onSend;
    await c.change(LinkState.offline);
    expect(find.text('旧正文'), findsOneWidget);
    expect(find.textContaining('上次同步'), findsOneWidget);
    expect(find.text('未写完'), findsOneWidget);
    await t.enterText(find.byType(TextField), '断网时继续写');
    await c.change(LinkState.ready);
    expect(find.textContaining('正在同步会话'), findsOneWidget);
    expect(find.text('旧正文'), findsOneWidget);
    await t.tap(find.byTooltip('发送'));
    await expectLater(send('未写完', []), throwsA(isA<LinkNotReady>()));
    expect(c.desktop.writes, isEmpty);
    await c.snapshot('新正文');
    expect(find.text('旧正文'), findsNothing);
    expect(find.text('新正文'), findsOneWidget);
    expect(find.text('断网时继续写'), findsOneWidget);
    await t.tap(find.byTooltip('发送'));
    await t.pump();
    final (method, args) = c.desktop.writes.single;
    expect(method, 'engine:send');
    expect(obj(args.last)['text'], '断网时继续写');
    expect(find.text('断网时继续写'), findsNothing);
  });

  testWidgets('连续断线，重试成功后不接纳前一次连接迟到的快照，遵守只看权限', (t) async {
    final c = await _open(t);
    await t.enterText(find.byType(TextField), '保留');
    final send = t.widget<Composer>(find.byType(Composer)).onSend;
    await c.change(LinkState.offline);
    await c.change(LinkState.ready);
    final stale = c.desktop.tail;
    await c.change(LinkState.desktopOffline);
    await c.change(LinkState.ready, access: 'view');
    c.desktop.tail.completeError(Exception('RPC_TIMEOUT'));
    await t.pump();
    await t.pump();
    expect(find.text('同步失败，请重试'), findsOneWidget);
    await t.tap(find.text('重试'));
    await c.snapshot('最新正文');
    stale.complete(_tail('过期正文', 'old'));
    await t.pump();
    await t.pump();
    expect(find.text('最新正文'), findsOneWidget);
    expect(find.text('过期正文'), findsNothing);
    expect(find.byType(ApprovalCard), findsNothing);
    expect(find.text('保留'), findsOneWidget);
    await t.tap(find.byTooltip('发送'));
    await expectLater(
      send('保留', []),
      throwsA(
        isA<Exception>().having(
          (e) => '$e',
          '权限错误',
          contains('MOBILE_FORBIDDEN'),
        ),
      ),
    );
    expect(c.desktop.writes, isEmpty);
  });

  testWidgets('重连时缺少会话身份、待办损坏或收到另一会话的快照都不能恢复发送', (t) async {
    final c = await _open(t);
    final send = t.widget<Composer>(find.byType(Composer)).onSend;
    await c.change(LinkState.offline);
    await c.change(LinkState.ready);
    for (final bad in [
      {'items': []},
      {
        'record': {'id': 's'},
        'items': [],
        'pending': [null],
      },
      {
        'record': {'id': 'other'},
        'items': [],
        'pending': [],
      },
    ]) {
      c.desktop.tail.complete({'seq': 1, 'snapshot': bad});
      await t.pump();
      await t.pump();
      expect(find.text('同步失败，请重试'), findsOneWidget);
      await expectLater(send('未确认', []), throwsA(isA<LinkNotReady>()));
      await t.tap(find.text('重试'));
      await t.pump();
    }
    expect(c.desktop.writes, isEmpty);
    await c.snapshot('已核实');
    expect(find.text('已核实'), findsOneWidget);
  });

  testWidgets('审批后计时期间来了新请求，留在当前会话；旧卡片不能回答同名的新请求', (t) async {
    final c = await _open(t, triage: true);
    final answer = t.widget<ApprovalCard>(find.byType(ApprovalCard)).onAnswer;
    await c.resolve();
    c.event(3, {'type': 'approval_request', 'request': _request('second')});
    await t.pump();
    await t.pump(const Duration(seconds: 1));
    expect(c.desktop.opened, ['s']);
    expect(find.text('1 / 2'), findsOneWidget);
    expect(find.text('second'), findsOneWidget);
    await c.change(LinkState.offline);
    await c.change(LinkState.ready);
    expect(find.byType(ApprovalCard), findsNothing);
    const allow = {'type': 'allow'};
    await expectLater(answer(allow), throwsA(isA<LinkNotReady>()));
    await c.snapshot('新正文', 'first');
    await expectLater(answer(allow), throwsA(isA<LinkNotReady>()));
    expect(c.desktop.writes, isEmpty);
    await t.tap(find.text('允许'));
    await t.pump();
    expect(c.desktop.writes.single.$1, 'engine:answer');
  });

  testWidgets('审批后断线，超过 700ms 仍等新快照，先到的审批事件也能阻止自动前进', (t) async {
    final c = await _open(t, triage: true);
    await c.resolve();
    await c.change(LinkState.offline);
    await c.change(LinkState.ready);
    await t.pump(const Duration(seconds: 1));
    expect(find.textContaining('正在同步会话'), findsOneWidget);
    expect(find.text('下一个'), findsNothing);
    c.event(3, {'type': 'approval_request', 'request': _request('second')});
    await c.snapshot('新正文', null, 2);
    await t.pump(const Duration(seconds: 1));
    expect(c.desktop.opened, ['s', 's']);
    expect(find.text('1 / 2'), findsOneWidget);
    expect(find.text('second'), findsOneWidget);
    expect(c.desktop.writes, isEmpty);
  });
}

Json _request(String id) => {'kind': 'command', 'requestId': id, 'command': id};

Json _tail(String text, [String? request, int seq = 1]) => {
  'seq': seq,
  'snapshot': {
    'record': {'id': 's', 'title': '会话'},
    'items': [
      {'id': 'u', 'kind': 'user', 'text': text},
    ],
    'pending': [if (request != null) _request(request)],
  },
};

class _Desktop extends Fake implements DesktopLink {
  @override
  LinkState state = LinkState.ready;
  @override
  int get retries => 0;
  @override
  Hello? hello = Hello.parse({'access': 'act'});
  late Completer<Json> tail;
  final opened = <Object?>[];
  final writes = <(String, List<Object?>)>[];
  bool loseResponse = false;
  bool closeDuringSend = false;
  final checks = <List<Object?>>[];
  Completer<Json?>? receipt;

  @override
  Future<Object?> call(
    String method, [
    List<Object?> args = const [],
    Duration? timeout,
  ]) async {
    switch (method) {
      case 'sendStatus':
        checks.add(args);
        return receipt?.future;
      case 'engine:openSessionTail':
        opened.add(args.first);
        tail = Completer<Json>();
        return tail.future;
      case 'engine:sessions':
        return [
          for (final id in ['s', 'next'])
            {
              'record': {'id': id},
              'state': 'waiting',
            },
        ];
      case 'imageRoutes':
        return {
          'routes': [
            {'id': 'demo', 'name': '演示'},
          ],
        };
      case 'engine:projects':
      case 'prs':
      case 'reviews':
      case 'unwatch':
        return [];
      default:
        writes.add((method, args));
        if (method == 'engine:cancelQueued') return '只发一次';
        if (method == 'engine:rewind') {
          return {'text': '只发一次', 'undoable': true};
        }
        if (method == 'engine:send' && closeDuringSend) {
          closeDuringSend = false;
          throw const LinkException('LINK_CLOSED');
        }
        if (method == 'engine:send' && loseResponse) {
          loseResponse = false;
          throw TimeoutException('RPC_TIMEOUT');
        }
        return null;
    }
  }
}

class _Pair extends Fake implements Pairing {
  @override
  String get deviceId => 'device';
}

class _Connections extends Fake with ChangeNotifier implements Connections {
  _Connections(this.t);
  final WidgetTester t;
  final desktop = _Desktop();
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

  Future<String> unconfirmed({bool support = false}) async {
    desktop.hello = Hello.parse({'access': 'act', 'sendStatus': support});
    desktop.loseResponse = true;
    await t.enterText(find.byType(TextField), '只发一次');
    await t.pump();
    await t.tap(find.byTooltip('发送'));
    await t.pump();
    expect(find.text('结果待确认'), findsOneWidget);
    expect(find.text('只发一次'), findsOneWidget);
    return obj(desktop.writes.single.$2.last)['clientMessageId'] as String;
  }

  Future<void> change(LinkState state, {String access = 'act'}) async {
    desktop.state = state;
    desktop.hello = state == LinkState.ready
        ? Hello.parse({'access': access})
        : null;
    notifyListeners();
    await t.pump();
  }

  Future<void> snapshot(String text, [String? request, int seq = 1]) async {
    desktop.tail.complete(_tail(text, request, seq));
    await t.pump();
    await t.pump();
  }

  void event(int seq, Json event) => controller.add((
    deviceId: 'device',
    channel: 'engine:event',
    data: {'kind': 'session', 'sessionId': 's', 'seq': seq, 'event': event},
  ));

  Future<void> resolve() async {
    expect(find.text('first'), findsOneWidget);
    event(2, {'type': 'approval_resolved', 'requestId': 'first'});
    await t.pump();
    expect(find.byType(ApprovalCard), findsNothing);
    await t.pump(const Duration(milliseconds: 500));
  }
}

Future<_Connections> _open(WidgetTester t, {bool triage = false}) async {
  t.view.physicalSize = const Size(360, 820);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  final c = _Connections(t);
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
        theme: buildTheme(triage ? Brightness.dark : Brightness.light),
        home: SessionScreen(
          deviceId: 'device',
          sessionId: 's',
          triage: triage ? Triage(['s', 'next']) : null,
        ),
      ),
    ),
  );
  await c.snapshot('旧正文', triage ? 'first' : null);
  return c;
}
