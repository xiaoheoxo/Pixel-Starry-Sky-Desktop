// 一个会话在手机上的状态：快照 + 按 seq 应用的事件（照网页版 apps/mobile/src/data/session.ts）。
// 纯函数，测试在 test/data/session_view_test.dart。
import '../protocol/json.dart';
import '../protocol/reduce.dart';

class SessionView {
  const SessionView({
    this.snapshot,
    this.seq = 0,
    this.before,
    this.truncated = const [],
    this.limited = const [],
    this.buffer = const [],
    this.stale = false,
  });

  final Json? snapshot;
  final int seq;

  /// 还有更早的条目时，向上翻页用的 id
  final String? before;

  /// 被截断过的条目（显示「查看完整」）
  final List<String> truncated;

  /// 已经取了详情，仍超过手机能显示的长度。
  final List<String> limited;

  /// 快照还没到时先存下来的事件
  final List<({int seq, Json event})> buffer;

  /// seq 接不上或回退越过了当前页，需要重新打开
  final bool stale;

  List<Item> get items => itemsOf(snapshot?['items']);

  SessionView copyWith({
    Json? snapshot,
    int? seq,
    String? before,
    bool clearBefore = false,
    List<String>? truncated,
    List<String>? limited,
    List<({int seq, Json event})>? buffer,
    bool? stale,
  }) => SessionView(
    snapshot: snapshot ?? this.snapshot,
    seq: seq ?? this.seq,
    before: clearBefore ? null : before ?? this.before,
    truncated: truncated ?? this.truncated,
    limited: limited ?? this.limited,
    buffer: buffer ?? this.buffer,
    stale: stale ?? this.stale,
  );
}

/// engine:openSessionTail 的回复
class Tail {
  const Tail({
    required this.snapshot,
    required this.seq,
    this.before,
    this.truncated = const [],
  });
  final Json snapshot;
  final int seq;
  final String? before;
  final List<String> truncated;

  static Tail parse(Object? raw) {
    final m = obj(raw);
    return Tail(
      snapshot: obj(m['snapshot']),
      seq: (m['seq'] as num?)?.toInt() ?? 0,
      before: str(m['before']),
      truncated: [
        for (final t in (m['truncated'] as List? ?? const []))
          if (t is String) t,
      ],
    );
  }
}

List<String> _mark(List<String> ids, String id, bool add) {
  if (ids.contains(id) == add) return ids;
  return add ? [...ids, id] : ids.where((i) => i != id).toList();
}

SessionView _applyOne(SessionView view, int seq, Json event) {
  if (seq <= view.seq) return view;
  if (seq != view.seq + 1) return view.copyWith(stale: true);
  final snapshot = reduce(view.snapshot!, event);
  if (event['type'] == 'items_truncated') {
    final items = itemsOf(snapshot['items']);
    // 回退越过尾页或删掉首条时，不能再用原游标加载旧内容。
    if (view.before != null &&
        (identical(snapshot, view.snapshot) || items.isEmpty)) {
      return SessionView(seq: view.seq, stale: true);
    }
    final kept = {for (final item in items) item.id};
    return view.copyWith(
      seq: seq,
      snapshot: snapshot,
      truncated: view.truncated.where(kept.contains).toList(),
      limited: view.limited.where(kept.contains).toList(),
    );
  }
  final cuts = event['truncated'] as List? ?? const [];
  if (event['type'] == 'items_reset') {
    return SessionView(
      snapshot: snapshot,
      seq: seq,
      truncated: cuts.whereType<String>().toList(),
    );
  }
  if (event['type'] == 'item_started' || event['type'] == 'item_completed') {
    final item = Item(obj(event['item']));
    final cut = cuts.contains(item.id) || item['cutChars'] != null;
    return view.copyWith(
      seq: seq,
      snapshot: snapshot,
      truncated: _mark(view.truncated, item.id, cut),
      limited: _mark(view.limited, item.id, false),
    );
  }
  if (event['type'] == 'item_delta' &&
      cuts.contains(event['itemId']) &&
      !identical(snapshot, view.snapshot)) {
    return view.copyWith(
      seq: seq,
      snapshot: snapshot,
      truncated: _mark(view.truncated, event['itemId'] as String, true),
    );
  }
  return view.copyWith(seq: seq, snapshot: snapshot);
}

/// 收到会话事件
SessionView applyEvent(SessionView view, int seq, Json event) {
  if (view.stale) return view;
  if (view.snapshot == null) {
    return view.copyWith(buffer: [...view.buffer, (seq: seq, event: event)]);
  }
  return _applyOne(view, seq, event);
}

/// 快照到了：替换，再补上之前存下的、seq 更大的事件
SessionView applyTail(SessionView view, Tail tail) {
  var next = SessionView(
    snapshot: tail.snapshot,
    seq: tail.seq,
    before: tail.before,
    truncated: tail.truncated,
  );
  final buffered = [...view.buffer]..sort((a, b) => a.seq.compareTo(b.seq));
  for (final b in buffered) {
    next = _applyOne(next, b.seq, b.event);
    if (next.stale) break;
  }
  return next;
}

/// 向上翻页：更早的条目接在前面（按 id 去重）
SessionView prependOlder(SessionView view, Tail older, String before) {
  final snapshot = view.snapshot;
  if (snapshot == null || view.stale || view.before != before) return view;
  final have = {for (final i in view.items) i.id};
  return SessionView(
    snapshot: {
      ...snapshot,
      'items': [
        ...itemsOf(older.snapshot['items']).where((i) => !have.contains(i.id)),
        ...view.items,
      ],
    },
    seq: view.seq,
    before: older.before,
    truncated: [
      ...older.truncated.where((id) => !have.contains(id)),
      ...view.truncated,
    ],
    limited: view.limited,
    buffer: view.buffer,
    stale: view.stale,
  );
}

/// 点了「查看完整」：换成完整的那一条
SessionView replaceItem(SessionView view, Item item, bool truncated) {
  final snapshot = view.snapshot;
  if (snapshot == null ||
      view.stale ||
      !view.items.any((i) => i.id == item.id)) {
    return view;
  }
  return view.copyWith(
    snapshot: {
      ...snapshot,
      'items': [for (final i in view.items) i.id == item.id ? item : i],
    },
    truncated: _mark(view.truncated, item.id, truncated),
    limited: _mark(view.limited, item.id, truncated),
  );
}
