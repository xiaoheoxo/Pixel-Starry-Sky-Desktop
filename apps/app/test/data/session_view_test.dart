import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pixelsky_app/connection/connections.dart';
import 'package:pixelsky_app/connection/desktop_link.dart';
import 'package:pixelsky_app/data/session_controller.dart';
import 'package:pixelsky_app/data/quick_answer.dart';
import 'package:pixelsky_app/data/session_view.dart';
import 'package:pixelsky_app/features/session/items.dart';
import 'package:pixelsky_app/i18n/i18n.dart';
import 'package:pixelsky_app/protocol/json.dart';
import 'package:pixelsky_app/protocol/turn_fold.dart';
import 'package:pixelsky_app/ui/theme/theme.dart';
import 'package:pixelsky_app/ui/theme/type.dart';

Json page(int first, int end, int seq) => {
  'seq': seq,
  'before': first > 0 ? 'i$first' : null,
  'snapshot': {
    'record': {'id': 's'},
    'pending': <Json>[],
    'items': [
      for (int i = first; i < end; i++) {'kind': 'assistant', 'id': 'i$i'},
    ],
  },
  'truncated': ['i$first', 'i${end - 1}'],
};

Json rewind(String id) => {'type': 'items_truncated', 'fromItemId': id};

void main() {
  final samples = objList(
    jsonDecode(File('test/fixtures/phone_session.json').readAsStringSync()),
  );
  for (final sample in samples) {
    test('桌面推送和重开、翻页、详情、重置一致，输出 ${sample['length']} 字符', () {
      final buffered = applyEvent(const SessionView(), 8, obj(sample['event']));
      final v = applyTail(
        buffered,
        const Tail(snapshot: {'items': []}, seq: 7, before: 'cmd'),
      );
      expect(v.truncated, sample['tailCuts']);
      final preview = v.items.single;
      final full = Item({
        ...preview,
        'output': 'x' * (sample['detailLength'] as int),
      });
      final cut = sample['detailCut'] == true;
      final got = replaceItem(v, full, cut);
      expect(got.limited, cut ? ['cmd'] : isEmpty);
      final older = prependOlder(
        got,
        Tail(
          snapshot: {
            'items': [
              {'id': 'a', 'kind': 'assistant'},
              preview,
            ],
          },
          seq: 8,
          truncated: const ['cmd'],
        ),
        'cmd',
      );
      expect(older.truncated, got.truncated);
      expect(older.items.last, full);
      final reset = applyEvent(older, 9, {
        'type': 'items_reset',
        'items': [preview],
        'truncated': sample['tailCuts'],
      });
      expect(reset.limited, isEmpty);
      expect(reset.truncated, sample['tailCuts']);
      final next = applyEvent(reset, 10, {
        'type': 'item_completed',
        'item': {'kind': 'assistant', 'id': 'cmd', 'text': 'new'},
      });
      expect(next.truncated, isEmpty);
      final removed = applyEvent(next, 11, rewind('cmd'));
      expect(replaceItem(removed, full, cut), same(removed));
    });
  }
  for (final brightness in Brightness.values) {
    testWidgets('命令面板显示详情、超过上限时的提示以及回退结果 $brightness', (tester) async {
      tester.view.physicalSize = const Size(320, 640);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = maxTextScale;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      language.value = brightness == Brightness.dark
          ? AppLanguage.en
          : AppLanguage.zh;
      addTearDown(() => language.value = AppLanguage.zh);
      final c = _Connections();
      final session = SessionController(c, 'device', 's');
      addTearDown(() async {
        session.dispose();
        await c.controller.close();
        c.dispose();
      });
      final event = obj(
        samples.firstWhere((s) => s['length'] == 6000)['event'],
      );
      c.desktop.calls.single.complete(page(0, 0, 7));
      c.push(8, event);
      await tester.pump();
      final preview = session.view.items.single;
      await tester.pumpWidget(
        MaterialApp(
          theme: buildTheme(brightness),
          home: Scaffold(
            body: ListenableBuilder(
              listenable: session,
              builder: (_, _) => session.visibleItems.isEmpty
                  ? const SizedBox.shrink()
                  : EntryView(
                      ItemEntry(session.visibleItems.single),
                      session: session,
                    ),
            ),
          ),
        ),
      );
      await tester.tap(find.byType(StepRow));
      await tester.pumpAndSettle();
      expect(c.desktop.details, isEmpty);
      final button = find.text(L('加载详情', 'Load details'));
      final text = find.byType(SelectableText);
      final end = find.text(L('末尾', 'End'));
      final start = find.text(L('开头', 'Start'));
      String visible() => tester.widget<SelectableText>(text).data!;
      const error = '\nERROR: missing app_icon.png';
      String? copied;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'Clipboard.setData') {
            copied = obj(call.arguments)['text'] as String;
          }
          return null;
        },
      );
      for (final cut in [false, true]) {
        if (cut) {
          c.push(9, event);
          await tester.pumpAndSettle();
        }
        await tester.tap(button);
        final output = 'x' * ((cut ? 300000 : 50000) - error.length) + error;
        final received = cut ? output.substring(0, 262144) : output;
        c.desktop.details.last.complete({
          'item': {...preview, 'output': received},
          'truncated': cut,
        });
        await tester.pumpAndSettle();
        expect(button, findsNothing);
        expect(visible(), startsWith('ls\n\n'));
        expect(visible().length, lessThanOrEqualTo(4096));
        expect(find.textContaining('${received.length}'), findsOneWidget);
        expect(
          find.textContaining(L('部分输出', 'Partial output')),
          cut ? findsOneWidget : findsNothing,
        );
        expect(
          find.textContaining(
            L('内容超出手机显示上限', 'Content exceeds the mobile limit'),
          ),
          cut ? findsOneWidget : findsNothing,
        );
        await tester.tap(find.byTooltip(L('下一段', 'Next section')));
        await tester.pumpAndSettle();
        expect(visible(), isNot(startsWith('ls')));
        await tester.tap(end);
        await tester.pumpAndSettle();
        expect(find.textContaining('–${received.length} / '), findsOneWidget);
        expect(
          visible(),
          endsWith(received.substring(received.length - error.length)),
        );
        final scroll = tester.state<ScrollableState>(
          find.ancestor(of: text, matching: find.byType(Scrollable)).first,
        );
        expect(scroll.position.extentAfter, 0);
        if (!cut) {
          final edit = tester.state<EditableTextState>(
            find.byType(EditableText),
          );
          final offset = visible().indexOf('app_icon.png');
          edit.userUpdateTextEditingValue(
            TextEditingValue(
              text: visible(),
              selection: TextSelection(
                baseOffset: offset + 12,
                extentOffset: offset,
              ),
            ),
            SelectionChangedCause.longPress,
          );
          await tester.pump();
          await tester.tap(find.text(L('复制所选', 'Copy selection')));
          await tester.pump();
          expect(copied, 'app_icon.png');
        }
        await tester.tap(start);
        await tester.pumpAndSettle();
        expect(visible(), startsWith('ls\n\n'));
        expect(scroll.position.extentBefore, 0);
      }
      c.push(10, event);
      await tester.pumpAndSettle();
      await tester.tap(button);
      c.push(11, rewind('cmd'));
      c.desktop.details.last.complete({
        'item': {...preview, 'output': '过期内容'},
      });
      await tester.pumpAndSettle();
      expect(session.view.items, isEmpty);
      expect(
        find.text(L('内容已不可用', 'Content is no longer available')),
        findsOneWidget,
      );
    });
  }
  testWidgets('旧电脑缺少截断标记仍能手动加载，断线保留预览，重连后只接受本次重试', (t) async {
    final c = _Connections();
    final session = SessionController(c, 'device', 's');
    addTearDown(() async {
      session.dispose();
      await c.controller.close();
      c.dispose();
    });
    final item = Item({
      'kind': 'tool',
      'tool': 'read',
      'name': 'read',
      'id': 'tool',
      'status': 'completed',
      'output': '预览',
    });
    final snapshot = {
      'seq': 1,
      'snapshot': {
        'record': {'id': 's'},
        'pending': [],
        'items': [item],
      },
    };
    c.desktop.calls.single.complete({
      'seq': 1,
      'snapshot': {
        ...obj(snapshot['snapshot']),
        'items': [
          {...item, 'status': 'running'},
        ],
      },
    });
    await t.pump();
    await t.pumpWidget(
      MaterialApp(
        theme: buildTheme(Brightness.light),
        home: Scaffold(body: EntryView(ItemEntry(item), session: session)),
      ),
    );
    await t.tap(find.byType(StepRow));
    await t.pumpAndSettle();
    final load = find.text('加载详情');
    final retry = find.text('查看失败，重试');
    final details = c.desktop.details;
    expect(details, isEmpty);
    expect(load, findsNothing);
    c.push(2, {'type': 'item_completed', 'item': item});
    await t.pumpAndSettle();
    await t.tap(load);
    await t.pump();
    c.current = LinkState.offline;
    c.changed();
    await t.pumpAndSettle();
    expect(find.text('预览'), findsOneWidget);
    expect(find.textContaining('重新连接后可重试'), findsOneWidget);
    expect(load, findsNothing);
    c.current = LinkState.ready;
    c.changed();
    c.desktop.calls.last.complete(snapshot);
    await t.pumpAndSettle();
    expect(details, hasLength(1));
    await t.tap(load);
    details.last.completeError(TimeoutException('timeout'));
    await t.pumpAndSettle();
    expect(find.text('预览'), findsOneWidget);
    await t.tap(retry);
    // 即使重置后同一 id 和内容都完全一样，旧详情也不能写回。
    c.push(2, {
      'type': 'items_reset',
      'items': [item],
    });
    details.last.complete({
      'item': {...item, 'output': '重置前的输出'},
    });
    await t.pumpAndSettle();
    expect(find.text('预览'), findsOneWidget);
    await t.tap(load);
    details.last.complete({
      'item': {...item, 'output': '本次结果'},
    });
    details.first.complete({
      'item': {...item, 'output': '断线前的输出'},
    });
    await t.pumpAndSettle();
    expect(find.text('本次结果'), findsOneWidget);
    expect(details, hasLength(4));
    expect(load, findsNothing);
  });
  testWidgets('切到另一台电脑的同名会话后，迟到的详情不会展示或替换当前条目', (t) async {
    final c = _Connections();
    final a = SessionController(c, 'device', 's');
    final b = SessionController(c, 'other', 's');
    addTearDown(() async {
      a.dispose();
      b.dispose();
      await c.controller.close();
      c.dispose();
    });
    final item = Item({
      'kind': 'command',
      'id': 'cmd',
      'command': 'ls',
      'status': 'failed',
      'output': '预览',
    });
    for (final request in c.desktop.calls) {
      request.complete({
        'seq': 1,
        'snapshot': {
          'record': {'id': 's'},
          'pending': [],
          'items': [item],
        },
      });
    }
    await t.pump();
    Widget showing(SessionController session) => MaterialApp(
      theme: buildTheme(Brightness.light),
      home: Scaffold(body: EntryView(ItemEntry(item), session: session)),
    );
    await t.pumpWidget(showing(a));
    await t.tap(find.byType(StepRow));
    await t.pumpAndSettle();
    await t.tap(find.text('加载详情'));
    await t.pumpWidget(showing(b));
    c.desktop.details.single.complete({
      'item': {...item, 'output': '上一台的输出'},
    });
    await t.pumpAndSettle();
    expect(find.textContaining('上一台的输出'), findsNothing);
    expect(b.view.items.single['output'], '预览');
  });
  testWidgets('短暂切后台不取消，长时间离开归还订阅，待办读页不重启正文，回来同步一次', (t) async {
    final c = _Connections();
    final session = SessionController(c, 'device', 's');
    final desktop = c.desktop;
    addTearDown(() async {
      session.dispose();
      await c.controller.close();
      c.dispose();
    });
    desktop.calls.single.complete(page(1, 2, 1));
    await t.pump();
    session.setVisible(false);
    await t.pump(const Duration(seconds: 14));
    session.setVisible(true);
    await t.pump(const Duration(seconds: 2));
    expect(session.synchronized, isTrue);
    expect(desktop.unwatched, isEmpty);
    expect(desktop.calls, hasLength(1));

    final loading = session.loadOlder();
    final stale = desktop.calls.last;
    session.setVisible(false);
    await t.pump(const Duration(seconds: 10));
    session.setVisible(false);
    await t.pump(const Duration(seconds: 5));
    expect(session.synchronized, isFalse);
    expect(session.previewing, isTrue);
    expect(desktop.unwatched, ['s']);
    stale.complete(page(0, 1, 1));
    await loading;
    c.simulateReconnect();
    expect(desktop.calls, hasLength(2));
    final peek = peekPending(c, 'device', 's');
    expect(desktop.calls, hasLength(3));
    desktop.calls.last.complete(page(1, 3, 2));
    await peek;
    expect(desktop.unwatched, ['s', 's']);
    expect(session.synchronized, isFalse);
    c.current = LinkState.handshaking;
    c.changed();
    session.setVisible(true);
    expect(desktop.calls, hasLength(3));
    c.current = LinkState.ready;
    c.changed();
    session.setVisible(true);
    expect(desktop.calls, hasLength(4));
    expect(session.synchronized, isFalse);
    desktop.calls.last.complete(page(1, 5, 8));
    await t.pump();
    expect(session.synchronized, isTrue);
    expect(session.view.items.last.id, 'i4');
    expect(session.view.seq, 8);
  });

  testWidgets('后台期间释放最后一个读者后，同连接直接恢复也会等新快照', (t) async {
    final c = _Connections();
    final a = SessionController(c, 'device', 's');
    final b = SessionController(c, 'device', 's');
    final desktop = c.desktop;
    for (final call in desktop.calls) {
      call.complete(page(0, 1, 1));
    }
    await t.pump();
    a.setVisible(false);
    await t.pump(const Duration(seconds: 15));
    expect(desktop.unwatched, isEmpty);
    expect(b.synchronized, isTrue);
    b.dispose();
    expect(desktop.unwatched, ['s']);
    a.setVisible(true);
    expect(a.synchronized, isFalse);
    expect(desktop.calls, hasLength(3));
    desktop.calls.last.complete(page(0, 2, 2));
    await t.pump();
    expect(a.view.items.last.id, 'i1');
    a.setVisible(false);
    a.dispose();
    await t.pump(const Duration(seconds: 16));
    expect(desktop.unwatched, ['s', 's']);
    await c.controller.close();
    c.dispose();
  });

  test('同一会话开两层、临时通知、断线重连和换连接都只在最后一个读者退出时取消', () async {
    final c = _Connections();
    final a = SessionController(c, 'device', 's');
    final b = SessionController(c, 'device', 's');
    final old = c.desktop;
    for (final call in old.calls) {
      call.complete(page(0, 1, 1));
    }
    await pumpEventQueue();
    final peek = peekPending(c, 'device', 's');
    b.dispose();
    old.calls.last.complete(page(0, 1, 1));
    await peek;
    expect(old.unwatched, isEmpty);
    c.simulateReconnect();
    old.calls.last.complete(page(0, 1, 8));
    await pumpEventQueue();
    c.push(9, {
      'type': 'item_completed',
      'item': {'kind': 'assistant', 'id': 'ok', 'text': '新回复'},
    });
    expect(a.view.items.last.text, '新回复');
    expect(old.unwatched, isEmpty);
    // 同一连接短断留正文；换连接时连同旧事件缓冲、迟到的详情和快照一起作废。
    final detail = a.detail('ok');
    c.current = LinkState.offline;
    c.changed();
    expect(a.visibleItems.last.text, '新回复');
    expect(a.synchronized, isFalse);
    c.current = LinkState.ready;
    c.changed();
    expect(a.previewing, isTrue);
    c.push(11, {
      'type': 'item_completed',
      'item': {'kind': 'assistant', 'id': 'old', 'text': '旧连接的消息'},
    });
    c.desktop = _Desktop();
    c.changed();
    expect(old.unwatched, ['s']);
    expect(a.visibleItems, isEmpty);
    expect(c.desktop.calls, hasLength(1));
    c.desktop.calls.single.complete(page(0, 1, 10));
    old.calls.last.complete(page(0, 3, 11));
    old.details.single.complete({
      'item': {'kind': 'assistant', 'id': 'ok', 'text': '上一连接的详情'},
    });
    await detail;
    await pumpEventQueue();
    expect(a.synchronized, isTrue);
    expect(a.visibleItems.single.id, 'i0');
    final next = SessionController(c, 'device', 's');
    a.dispose();
    expect(c.desktop.unwatched, isEmpty);
    next.dispose();
    expect(c.desktop.unwatched, ['s']);
    c.desktop.calls.last.complete(page(0, 1, 10));
    await pumpEventQueue();
    await c.controller.close();
    c.dispose();
  });
  test('只有分页正文、缺少审批列表时，断线不能留下可操作的快照或预览', () async {
    final c = _Connections();
    final session = SessionController(c, 'device', 's');
    addTearDown(() async {
      session.dispose();
      await c.controller.close();
      c.dispose();
    });
    final incomplete = page(0, 1, 1);
    obj(incomplete['snapshot']).remove('pending');
    c.desktop.calls.single.complete(incomplete);
    await pumpEventQueue();
    expect(session.synchronized, isFalse);
    expect(session.syncFailed, isTrue);
    c.current = LinkState.offline;
    c.changed();
    expect(session.previewing, isFalse);
    expect(session.visibleItems, isEmpty);
  });
  final tail = Tail.parse(page(12, 72, 100));
  for (final id in ['i3', 'i12']) {
    test('回退到 $id 使尾页和游标失效', () {
      final v = applyEvent(
        applyTail(const SessionView(), tail),
        101,
        rewind(id),
      );
      expect(v.stale, isTrue);
      expect(v.snapshot, isNull);
      expect(v.before, isNull);
      expect(v.truncated, isEmpty);
      expect(v.seq, 100);
      final fresh = applyTail(
        v,
        Tail.parse(page(0, int.parse(id.substring(1)), 101)),
      );
      expect(
        prependOlder(fresh, Tail.parse(page(0, 12, 100)), 'i12'),
        same(fresh),
      );
      expect(fresh.items.last.id, id == 'i3' ? 'i2' : 'i11');
    });
  }

  test('同页回退保留有效游标和截断标记，完整视图缺少目标时保持幂等', () {
    final v = applyEvent(
      applyTail(const SessionView(), tail),
      101,
      rewind('i14'),
    );
    expect(v.stale, isFalse);
    expect(v.before, 'i12');
    expect(v.truncated, ['i12']);
    expect(v.items.map((i) => i.id), ['i12', 'i13']);
    final full = prependOlder(v, Tail.parse(page(0, 12, 101)), 'i12');
    expect(applyEvent(full, 102, rewind('i14')).snapshot, same(full.snapshot));
    expect(applyEvent(full, 102, rewind('i3')).items.length, 3);
  });

  test('缓冲回退和实时回退都会重取尾页，之前的翻页响应不能把撤回内容带回来', () async {
    final connections = _Connections();
    final session = SessionController(connections, 'device', 's');
    addTearDown(() async {
      session.dispose();
      await connections.controller.close();
      connections.dispose();
    });
    final calls = connections.desktop.calls;
    connections.push(101, rewind('i3'));
    connections.push(102, {
      'type': 'item_started',
      'item': {'kind': 'assistant', 'id': 'new'},
    });
    calls.first.complete(page(12, 72, 100));
    await pumpEventQueue();
    expect(session.view.snapshot, isNull);
    expect(calls, hasLength(2));
    calls[1].complete(page(0, 3, 102));
    await pumpEventQueue();
    expect(session.view.items.map((i) => i.id), ['i0', 'i1', 'i2']);
    connections.simulateReconnect();
    calls[2].complete(page(12, 72, 120));
    await pumpEventQueue();
    final older = session.loadOlder();
    connections.push(121, rewind('i3'));
    expect(session.view.snapshot, isNull);
    calls[4].complete(page(0, 3, 121));
    await pumpEventQueue();
    calls[3].complete(page(0, 12, 120));
    await older;
    expect(session.view.seq, 121);
    expect(session.view.items.map((i) => i.id), ['i0', 'i1', 'i2']);
    expect(session.loadingOlder, isFalse);
    expect(session.error, isNull);
  });
}

class _Desktop extends Fake implements DesktopLink {
  final unwatched = <String>[];
  @override
  final Hello hello = Hello.parse({'access': 'view'});
  @override
  LinkState get state => LinkState.ready;
  final calls = <Completer<Object?>>[];
  final details = <Completer<Object?>>[];
  @override
  Future<Object?> call(
    String method, [
    List<Object?> args = const [],
    Duration? timeout,
  ]) {
    if (method == 'unwatch') {
      unwatched.add(args.first as String);
      return Future.value();
    }
    final call = Completer<Object?>();
    if (method == 'engine:itemDetail') {
      details.add(call);
    } else {
      expect(method, 'engine:openSessionTail');
      calls.add(call);
    }
    return call.future;
  }
}

class _Connections extends Fake with ChangeNotifier implements Connections {
  var desktop = _Desktop();
  void changed() => notifyListeners();
  final controller = StreamController<DesktopEvent>.broadcast(sync: true);
  LinkState? current = LinkState.ready;
  @override
  DesktopLink link(String deviceId) => desktop;
  @override
  LinkState? state(String deviceId) => current;
  @override
  Stream<DesktopEvent> get events => controller.stream;

  void simulateReconnect() {
    current = null;
    notifyListeners();
    current = LinkState.ready;
    notifyListeners();
  }

  void push(int seq, Json event) => controller.add((
    deviceId: 'device',
    channel: 'engine:event',
    data: {'kind': 'session', 'sessionId': 's', 'seq': seq, 'event': event},
  ));
}
