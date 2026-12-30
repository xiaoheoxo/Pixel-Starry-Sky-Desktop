import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pixelsky_app/connection/connections.dart';
import 'package:pixelsky_app/connection/desktop_link.dart';
import 'package:pixelsky_app/connection/pairing.dart';
import 'package:pixelsky_app/data/desktop_lists.dart';
import 'package:pixelsky_app/data/list_cache.dart';
import 'package:pixelsky_app/data/notify.dart';
import 'package:pixelsky_app/data/session_drafts.dart';
import 'package:pixelsky_app/data/tasks.dart';

SessionSummary _row(String id, [String state = 'waiting']) => SessionSummary({
  'record': {'id': id, 'projectId': 'p'},
  'state': state,
});

void main() {
  test('离线的空缓存、损坏的响应和过期的空列表不能确认待办已清空', () async {
    final c = _Connections(offline: true, emptyCache: true);
    final lists = c.lists;
    await pumpEventQueue();
    expect(lists.get('pc').cached, isTrue);
    expect(await lists.verifySessions('pc'), isNull);

    c.changeState(LinkState.ready);
    final refresh = c.desktop.calls.single;
    final check = lists.verifySessions('pc');
    c.desktop.calls.last.complete([_row('a'), null]);
    expect(await check, isNull);
    refresh.complete([]);
    await pumpEventQueue();
    expect(lists.get('pc').cached, isTrue);

    final retry = lists.verifySessions('pc');
    c.desktop.calls.last.complete([]);
    final data = (await retry)!;
    expect(data.cached, isFalse);
    expect(data.sessions, isEmpty);
  });

  test('换连接后，旧连接迟到的空列表不能结束核对或覆盖新列表', () async {
    final c = _Connections();
    final old = c.desktop;
    final check = c.lists.verifySessions('pc');
    c.replaceDesktop();
    c.push([_row('new')]);
    for (final call in old.calls) {
      call.complete([]);
    }
    expect(await check, isNull);
    expect(c.lists.get('pc').sessions.single.id, 'new');
  });

  test('核对期间先到的推送优先于迟到的空缓存和旧请求', () async {
    final c = _Connections(emptyCache: true);
    final check = c.lists.verifySessions('pc');
    c.push([_row('new')]);
    await pumpEventQueue();
    for (final call in c.desktop.calls) {
      call.complete([]);
    }
    final data = (await check)!;
    expect(data.cached, isFalse);
    expect(Triage.start(data.sessions)!.ids, ['new']);
  });

  test('非法推送不能清掉已有草稿或让核对忽略有效响应', () async {
    final c = _Connections();
    c.push([_row('a')]);
    final draft = c.draft('a');
    final check = c.lists.verifySessions('pc');
    c.push(null);
    c.push([{}]);
    c.desktop.calls.last.complete([_row('a'), _row('b')]);
    expect(waitingIds((await check)!.sessions), unorderedEquals(['a', 'b']));
    expect(draft.text, '草稿');
  });

  test('按会话汇总，重复请求、再次等待和列表外的会话不多算完成', () {
    final batch = Triage.start([
      for (final id in ['a', 'a', 'b', 'c', 'd', 'missing']) _row(id),
    ])!;
    expect(batch.ids, hasLength(5));
    batch.answered.addAll(['a', 'b', 'missing']);
    batch.deferred.addAll(['c', 'd']);
    expect(
      batch.summary([
        _row('a', 'idle'),
        _row('b'),
        _row('c'),
        _row('d', 'running'),
        _row('new'),
        _row('new'),
      ]),
      '已答复 1 · 稍后处理 1 · 电脑已处理 1 · 新增 1',
    );
  });

  test('最近 200 条列表外暂留草稿，完整列表确认移除后才清理', () {
    final c = _Connections();
    c.push([_row('old')]);
    final draft = c.draft('old');
    final other = c.draft('old', device: 'other');
    final recent = [for (var i = 0; i < 200; i++) _row('s$i', 'idle')];
    c.push(recent);
    expect(c.lists.get('pc').limited, isTrue);
    expect(draft.text, '草稿');
    c.push(recent.sublist(1));
    expect(c.lists.get('pc').limited, isFalse);
    expect(draft.removed, isTrue);
    expect(draft.text, isEmpty);
    expect(other.text, '草稿');
  });

  for (final forget in [true, false]) {
    test('${forget ? '手机忘掉电脑' : '电脑移除配对'}时清除草稿，普通断线保留', () {
      final c = _Connections();
      c.push([_row('a')]);
      final draft = c.draft('a');
      c.changeState(LinkState.offline);
      c.push([]);
      expect(draft.text, '草稿');
      if (forget) c.pairings.clear();
      c.changeState(LinkState.removed);
      expect(draft.removed, isTrue);
      expect(draft.text, isEmpty);
      expect(c.lists.get('pc').loaded, isFalse);
    });
  }

  test('撤销配对要清掉持久缓存，迟到的读取也不能恢复旧待办', () async {
    final cache = ListCache(MemoryCacheStore(), interval: Duration.zero);
    cache.save('pc', (sessions: [_row('old')], projects: []));
    final c = _Connections(offline: true, cache: cache);
    c.changeState(LinkState.removed);
    await pumpEventQueue();
    expect(c.lists.get('pc').loaded, isFalse);
    expect(await cache.load('pc'), isNull);
  });
}

class _Pairing extends Fake implements Pairing {
  @override
  String get deviceId => 'pc';
}

class _Desktop extends Fake implements DesktopLink {
  @override
  LinkState state = LinkState.ready;
  final calls = <Completer<Object?>>[];

  @override
  Future<Object?> call(
    String method, [
    List<Object?> args = const [],
    Duration? timeout,
  ]) {
    if (method == 'engine:projects') return Future.value([]);
    expect(method, 'engine:sessions');
    final call = Completer<Object?>();
    calls.add(call);
    return call.future;
  }
}

class _Connections extends Fake with ChangeNotifier implements Connections {
  _Connections({
    bool offline = false,
    bool emptyCache = false,
    ListCache? cache,
  }) {
    if (offline) desktop.state = LinkState.offline;
    if (emptyCache) {
      cache = ListCache(MemoryCacheStore(), interval: Duration.zero);
      cache.save('pc', (sessions: [], projects: []));
    }
    lists = DesktopLists(this, cache: cache);
    addTearDown(() async {
      lists.dispose();
      await _events.close();
      dispose();
    });
  }

  late final DesktopLists lists;
  var desktop = _Desktop();
  final _events = StreamController<DesktopEvent>.broadcast(sync: true);
  @override
  final pairings = <Pairing>[_Pairing()];
  @override
  bool get loaded => true;
  @override
  Stream<DesktopEvent> get events => _events.stream;
  @override
  DesktopLink link(String deviceId) => desktop;
  @override
  LinkState state(String deviceId) => desktop.state;

  SessionDraft draft(String id, {String device = 'pc'}) {
    final draft = lists.drafts.open(device, id)..text = '草稿';
    addTearDown(() => lists.drafts.close(draft));
    return draft;
  }

  void changeState(LinkState next) {
    desktop.state = next;
    notifyListeners();
  }

  void replaceDesktop() {
    desktop = _Desktop();
    notifyListeners();
  }

  void push(Object? rows) => _events.add((
    deviceId: 'pc',
    channel: 'engine:event',
    data: {'kind': 'sessions', 'sessions': rows},
  ));
}
