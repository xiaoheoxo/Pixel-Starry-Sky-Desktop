// 打开一个会话（照网页版 data/hooks.ts 的 useSession）：连上（或重连）时取尾部快照，
// 之后按 seq 应用电脑推来的事件；seq 接不上就重新取。关掉时告诉电脑不用再推（unwatch）。
import 'dart:async';

import 'package:flutter/foundation.dart';

import '../connection/connections.dart';
import '../connection/desktop_link.dart';
import '../i18n/i18n.dart';
import '../protocol/json.dart';
import 'session_view.dart';

// 网关对同一条连接上的会话去重。叠开的页面和通知临时取页共用一个订阅，归还给原连接。
final _readers = Expando<Map<String, int>>();

VoidCallback retainSession(DesktopLink link, String sessionId) {
  final counts = _readers[link] ??= {};
  counts[sessionId] = (counts[sessionId] ?? 0) + 1;
  return () {
    final remaining = counts[sessionId]! - 1;
    if (remaining > 0) {
      counts[sessionId] = remaining;
      return;
    }
    counts.remove(sessionId);
    if (link.state == LinkState.ready) {
      link.call('unwatch', [sessionId]).catchError((Object _) => null);
    }
  };
}

class SessionController extends ChangeNotifier {
  SessionController(this._connections, this.deviceId, this.sessionId) {
    _connections.addListener(_check);
    _events = _connections.events.listen(_onEvent);
    _check();
  }

  final Connections _connections;
  final String deviceId;
  final String sessionId;

  DesktopLink? _bound;
  VoidCallback? _release;
  late final StreamSubscription<DesktopEvent> _events;

  SessionView view = const SessionView();
  // 重连时仅留可阅读的条目，旧快照的 pending、队列和操作入口立即失效。
  List<Item>? _preview;
  DateTime? lastSync;
  bool get _hasPage =>
      _state == LinkState.ready && view.snapshot != null && !view.stale;
  // 只有正文的分页结果不能证明没有审批，也不能作为恢复操作的依据。
  bool get synchronized =>
      _hasPage &&
      obj(view.snapshot?['record'])['id'] == sessionId &&
      view.snapshot?['pending'] is List;
  bool get syncFailed => !synchronized && (error != null || _hasPage);
  bool get previewing => _preview != null;
  List<Item> get visibleItems =>
      _preview ?? (synchronized ? view.items : const []);
  int get generation => _generation;
  // 回退后即便出现同名条目，也不能把回退之前的详情合并进去。
  int _historyRevision = 0;
  int get historyRevision => _historyRevision;
  String? error;
  bool loadingOlder = false;

  /// 上一次取更早的没成：不再自动接着取，页面上给一个按钮重试
  bool olderFailed = false;
  LinkState? _state;

  /// 每次重新打开加一：旧的请求回来时丢掉
  int _generation = 0;

  DesktopLink? get _link => _connections.link(deviceId);

  Timer? _away;
  bool _suspended = false;

  /// 短暂切换不打断阅读。超过连接本来就要重新探测的时间才释放会话订阅。
  /// 电脑列表与临时核对待办的读者独立保留，最后一个读者离开才 unwatch。
  void setVisible(bool visible) {
    if (visible) {
      _away?.cancel();
      _away = null;
      if (!_suspended) return;
      _suspended = false;
      _check();
    } else {
      _away ??= Timer(const LinkTimings().staleAfter, () {
        _suspended = true;
        _release?.call();
        _release = null;
        _check();
      });
    }
  }

  void _check() {
    final actual = _connections.state(deviceId);
    final suspended = _suspended && actual == LinkState.ready;
    final state = suspended ? null : actual;
    final link = _link;
    if (state == _state && identical(link, _bound)) return;
    if (!identical(link, _bound)) {
      _release?.call();
      _release = null;
      _bound = link;
      // 换了连接，不能把原连接的预览或缓冲事件混进新快照。
      _preview = null;
      view = const SessionView();
    }
    final hadSnapshot = synchronized;
    _state = state;
    if (state == LinkState.ready && link != null) {
      _release ??= retainSession(link, sessionId);
      _open();
      return;
    }
    _generation++;
    if (suspended ||
        state == LinkState.offline ||
        state == LinkState.desktopOffline ||
        state == LinkState.connecting ||
        state == LinkState.handshaking) {
      if (hadSnapshot) _preview = view.items;
    } else {
      _preview = null;
    }
    view = const SessionView();
    loadingOlder = false;
    olderFailed = false;
    error = null;
    notifyListeners();
  }

  void retry() {
    if (_state == LinkState.ready && syncFailed) _open();
  }

  void _open() {
    final link = _link;
    if (link == null || _state != LinkState.ready) return;
    final gen = ++_generation;
    error = null;
    loadingOlder = false;
    olderFailed = false;
    // 已经有快照时清掉缓冲（重新取的快照会补上）；还没有时留着先到的事件
    if (view.stale) _preview = null;
    view = SessionView(
      buffer: view.snapshot != null || view.stale ? const [] : view.buffer,
    );
    notifyListeners();
    link
        .call('engine:openSessionTail', [sessionId])
        .then((raw) {
          if (gen != _generation) return;
          final tail = Tail.parse(raw);
          final id = obj(tail.snapshot['record'])['id'];
          final pending = tail.snapshot['pending'];
          if (obj(raw)['seq'] is! int ||
              tail.snapshot['items'] is! List ||
              id != null && id != sessionId ||
              pending != null &&
                  (pending is! List ||
                      pending.any(
                        (p) => (str(obj(p)['requestId']) ?? '').isEmpty,
                      ))) {
            throw const FormatException('MOBILE_BAD_SNAPSHOT');
          }
          _update(applyTail(view, tail));
        })
        .catchError((Object e) {
          if (gen != _generation) return;
          _preview = null;
          error = '$e';
          notifyListeners();
        });
  }

  void _onEvent(DesktopEvent e) {
    if (e.deviceId != deviceId || e.channel != 'engine:event') return;
    final data = e.data;
    if (data is! Map ||
        data['kind'] != 'session' ||
        data['sessionId'] != sessionId) {
      return;
    }
    final seq = (data['seq'] as num?)?.toInt();
    if (seq == null) return;
    final event = obj(data['event']);
    final resetsHistory =
        event['type'] == 'items_truncated' || event['type'] == 'items_reset';
    if (resetsHistory && seq > view.seq) _historyRevision++;
    if (_preview != null && resetsHistory) {
      _preview = null;
      if (_state != LinkState.ready) notifyListeners();
    }
    if (_state != LinkState.ready) return;
    _update(applyEvent(view, seq, event));
  }

  // 拉取期间暂存的事件也可能让刚到的快照失效。
  void _update(SessionView next) {
    view = next;
    if (view.stale) {
      _open();
    } else {
      if (_hasPage) _preview = null;
      if (synchronized) lastSync = DateTime.now();
      notifyListeners();
    }
  }

  /// 向上翻页
  Future<void> loadOlder() async {
    final link = _link;
    final before = view.before;
    if (!_hasPage || link == null || before == null || loadingOlder) return;
    final gen = _generation;
    final revision = historyRevision;
    loadingOlder = true;
    olderFailed = false;
    notifyListeners();
    try {
      final raw = await link.call('engine:openSessionTail', [
        sessionId,
        {'before': before},
      ]);
      if (gen != _generation || revision != historyRevision) return;
      final page = Tail.parse(raw);
      final recordId = obj(page.snapshot['record'])['id'];
      if (page.snapshot['items'] is! List ||
          page.before == before ||
          recordId != null && recordId != sessionId) {
        throw const FormatException('MOBILE_BAD_PAGE');
      }
      view = prependOlder(view, page, before);
    } catch (e) {
      if (gen != _generation || revision != historyRevision) return;
      olderFailed = true;
      if (!linkDropped(e)) error = '$e';
    } finally {
      if (gen == _generation) {
        loadingOlder = false;
        notifyListeners();
      }
    }
  }

  /// 「查看完整」：取一条完整的内容
  Future<bool> detail(String itemId) async {
    final gen = _generation;
    final revision = historyRevision;
    final original = view.items.where((item) => item.id == itemId).firstOrNull;
    if (original == null) return false;
    final raw = await _link?.call('engine:itemDetail', [sessionId, itemId]);
    if (gen != _generation || revision != historyRevision) return false;
    final current = view.items.where((item) => item.id == itemId).firstOrNull;
    if (current == null || !mapEquals(original, current)) return false;
    final m = objOrNull(raw);
    final item = obj(m?['item']);
    if (m == null || item['id'] != itemId || item['kind'] != original.kind) {
      throw Exception(L('内容已不可用', 'Content is no longer available'));
    }
    view = replaceItem(
      view,
      Item(item),
      m['truncated'] == true || item['cutChars'] != null,
    );
    notifyListeners();
    return true;
  }

  @override
  void dispose() {
    _away?.cancel();
    _generation++;
    _state = null;
    _connections.removeListener(_check);
    _events.cancel();
    _release?.call();
    super.dispose();
  }
}
