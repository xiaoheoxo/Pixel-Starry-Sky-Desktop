// 每台电脑的会话列表和项目（照网页版 data/desktop.ts）：全 App 一份，抽屉、概览、会话页共用。
// 连上 / 重连时取一次，之后跟着电脑推来的事件更新。
// 最近一次的列表存在本机（list_cache.dart，A3）：打开时先显示（cached 为 true），连上取到新的再换。
import 'dart:async';

import 'package:flutter/foundation.dart';

import '../connection/connections.dart';
import '../connection/desktop_link.dart';
import 'list_cache.dart';
import 'session_drafts.dart';
import 'tasks.dart';

class DesktopData {
  const DesktopData({
    this.sessions = const [],
    this.projects = const [],
    this.loaded = false,
    this.cached = false,
  });
  final List<SessionSummary> sessions;
  final List<Project> projects;

  /// 取到过列表了（显示的是本机缓存时也是 true）
  final bool loaded;

  /// 显示的是上次存在本机的列表，这次还没从电脑取到新的
  final bool cached;

  /// 电脑网关 phoneSessions 只发最近 200 个未归档会话。满页时缺席不代表已删除。
  bool get limited => sessions.length >= 200;
}

class DesktopLists extends ChangeNotifier {
  DesktopLists(this._connections, {this._cache}) {
    _connections.addListener(_check);
    _events = _connections.events.listen(_onEvent);
    _check();
  }

  final Connections _connections;
  final ListCache? _cache;
  final drafts = SessionDrafts();
  final _requests = <String, Object>{};
  final _current = <String, DateTime>{};
  final _lastSync = <String, DateTime>{};

  /// 连接详情显示这台电脑最后一次通过校验的会话列表。普通断线保留，不拿缓存充数。
  DateTime? lastSyncOf(String deviceId) => _lastSync[deviceId];

  /// 当前这次连接已收到有效列表。断线时旧标题可读，但不能用于断言待办已经清空。
  bool isCurrent(String deviceId) => _current.containsKey(deviceId);
  DateTime? get lastSync => _current.isEmpty
      ? null
      : _current.values.reduce((a, b) => a.isAfter(b) ? a : b);

  /// 每次配对只读一次缓存，忘掉电脑时让未完成的读取失效。
  final _cacheRead = <String, Object>{};
  late final StreamSubscription<DesktopEvent> _events;
  final _data = <String, DesktopData>{};
  final _states = <String, LinkState?>{};

  /// 每台电脑收到过几次推送：取列表期间推来过，回来的结果不比推送新，不拿它覆盖
  final _pushes = <String, ({int sessions, int projects})>{};

  DesktopData get(String deviceId) => _data[deviceId] ?? const DesktopData();

  void _set(
    String deviceId, {
    List<SessionSummary>? sessions,
    List<Project>? projects,
    bool? loaded,
    bool cached = false,
  }) {
    // 请求回来时这台电脑已经被忘掉了：丢掉
    if (!_cacheRead.containsKey(deviceId)) return;
    final old = get(deviceId);
    final next = DesktopData(
      sessions: sessions ?? old.sessions,
      projects: projects ?? old.projects,
      loaded: loaded ?? old.loaded,
      cached: cached || sessions == null && old.cached,
    );
    if (!cached && sessions != null) {
      _current[deviceId] = _lastSync[deviceId] = DateTime.now();
      drafts.reconcile(
        deviceId,
        {for (final s in old.sessions) s.id},
        {for (final s in sessions) s.id},
        limited: next.limited,
      );
    }
    _data[deviceId] = next;
    // 电脑给的才存（缓存读出来的不再写回）
    if (!next.cached && next.loaded) {
      _cache?.save(deviceId, (
        sessions: next.sessions,
        projects: next.projects,
      ));
    }
    notifyListeners();
  }

  ({int sessions, int projects}) _count(String id) =>
      _pushes[id] ?? (sessions: 0, projects: 0);

  // 不要用容错解析后的空数组判断「都处理完了」或删除草稿。
  List<SessionSummary>? _sessions(Object? raw) {
    if (raw is! List) return null;
    final rows = summariesOf(raw);
    if (rows.length != raw.length ||
        rows.any(
          (s) =>
              s.record['id'] is! String ||
              s.id.isEmpty ||
              s['state'] is! String,
        )) {
      return null;
    }
    return rows;
  }

  void _onEvent(DesktopEvent e) {
    if (e.channel != 'engine:event' ||
        _connections.state(e.deviceId) != LinkState.ready) {
      return;
    }
    final data = e.data;
    if (data is! Map) return;
    final c = _count(e.deviceId);
    if (data['kind'] == 'sessions') {
      final rows = _sessions(data['sessions']);
      if (rows == null) return;
      _pushes[e.deviceId] = (sessions: c.sessions + 1, projects: c.projects);
      _set(e.deviceId, sessions: rows, loaded: true);
    } else if (data['kind'] == 'projects') {
      _pushes[e.deviceId] = (sessions: c.sessions, projects: c.projects + 1);
      _set(e.deviceId, projects: projectsOf(data['projects']));
    }
  }

  /// 逐个处理的入口和收尾只用当前连接核对后的会话列表。null 表示还不能确认。
  Future<DesktopData?> verifySessions(String deviceId) async {
    final link = _connections.link(deviceId);
    if (link == null || link.state != LinkState.ready) return null;
    final request = _requests[deviceId] = Object();
    final before = _count(deviceId).sessions;
    final raw = await link.call('engine:sessions');
    if (_requests[deviceId] != request ||
        link.state != LinkState.ready ||
        _connections.link(deviceId) != link) {
      return null;
    }
    if (_count(deviceId).sessions == before) {
      final rows = _sessions(raw);
      if (rows == null) return null;
      _set(deviceId, sessions: rows, loaded: true);
    }
    return get(deviceId);
  }

  Future<void> _projects(String deviceId, DesktopLink link) async {
    final before = _count(deviceId).projects;
    final raw = await link.call('engine:projects');
    if (_connections.link(deviceId) == link &&
        link.state == LinkState.ready &&
        _count(deviceId).projects == before &&
        _states.containsKey(deviceId)) {
      _set(deviceId, projects: projectsOf(raw));
    }
  }

  /// 重新取（下拉刷新）
  Future<void> refresh(String deviceId) async {
    final link = _connections.link(deviceId);
    if (link == null || link.state != LinkState.ready) return;
    await Future.wait([verifySessions(deviceId), _projects(deviceId, link)]);
  }

  /// 变成「已连接」时取一次（断开期间漏掉的推送靠这一次补上）；忘掉的电脑清掉
  void _check() {
    final paired = {for (final p in _connections.pairings) p.deviceId};
    var cleared = false;
    for (final id in {..._states.keys, ...paired}) {
      final state = _connections.state(id);
      final before = _states[id];
      if (!paired.contains(id) || state != LinkState.ready) {
        if (_current.remove(id) != null) cleared = true;
      }
      if (paired.contains(id)) {
        _states[id] = state;
      } else {
        _states.remove(id);
      }
      // 已撤销的电脑仍留在配对页，重启后也不能从缓存里恢复它的会话。
      if (!paired.contains(id) || state == LinkState.removed) {
        if (before != LinkState.removed) {
          drafts.forget(id);
          _lastSync.remove(id);
          _requests.remove(id);
          _pushes.remove(id);
          _cacheRead.remove(id);
          _cache?.drop(id);
          if (_data.remove(id) != null) cleared = true;
        }
        continue;
      }
      if (!_cacheRead.containsKey(id)) _loadCache(id);
      if (state != LinkState.ready) _requests.remove(id);
      if (state == LinkState.ready && before != LinkState.ready) {
        refresh(id).catchError((Object _) {});
      }
    }
    if (cleared) notifyListeners();
  }

  /// 打开时先显示上次的列表；电脑的已经到了就不用了
  Future<void> _loadCache(String id) async {
    final token = _cacheRead[id] = Object();
    final lists = await _cache?.load(id);
    if (lists == null || _cacheRead[id] != token || get(id).loaded) return;
    _set(
      id,
      sessions: lists.sessions,
      projects: lists.projects,
      loaded: true,
      cached: true,
    );
  }

  /// 切到后台前把等着的写掉
  Future<void> flushCache() async => _cache?.flush();

  @override
  void dispose() {
    _requests.clear();
    _lastSync.clear();
    _cacheRead.clear();
    _states.clear();
    drafts.dispose();
    _connections.removeListener(_check);
    _events.cancel();
    super.dispose();
  }
}
