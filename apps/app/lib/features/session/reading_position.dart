// 倒序列表：回到原条目，避免离开期间的新消息把阅读位置挤走。
import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

import '../../data/session_controller.dart';
import '../../data/session_drafts.dart';
import 'items.dart';

enum LocateStatus { looking, paused, failed, missing, found }

class ReadingPosition extends ChangeNotifier {
  ReadingPosition(this._scroll, this._draft, this._session, {String? focusItem})
    : _item = focusItem,
      _status = focusItem == null ? null : LocateStatus.looking;
  final ScrollController _scroll;
  final SessionDraft _draft;
  final SessionController _session;
  final listKey = GlobalKey();
  final highlightKey = GlobalKey();
  String? _item;
  LocateStatus? _status;
  LocateStatus? get status => _status;
  String? get highlightId =>
      _status == LocateStatus.looking || _status == LocateStatus.found
      ? _item
      : null;
  int? _history;
  int? _generation;
  ReadingPoint? _target;
  int _pages = 0;
  int _jumps = 0;
  bool _scheduled = false;
  String? _prompt;
  bool manualPaging = false;

  bool get restoring => _target != null || _status == LocateStatus.looking;
  bool get autoPaging => !manualPaging && _status == null && !restoring;

  void loadEarlier() {
    manualPaging = false;
    _session.loadOlder();
  }

  void cancel() {
    _target = null;
    _item = null;
    if (_status == null) return;
    // 停止定位以后，短页也不能触发自动补满，保留手动翻页入口。
    manualPaging =
        _status != LocateStatus.found && _session.view.before != null;
    _status = null;
    notifyListeners();
  }

  /// 用户明确指定的消息优先于自动恢复。每次最多向前查五页，避免一次加载整段历史。
  void locate(String id) {
    final retry = _status == LocateStatus.failed;
    _item = id;
    manualPaging = false;
    _status = LocateStatus.looking;
    _target = null;
    _pages = _jumps = 0;
    _history = _session.historyRevision;
    if (retry && _session.olderFailed) {
      _pages++;
      _session.loadOlder();
    }
    notifyListeners();
  }

  void resume() {
    if (_item != null) locate(_item!);
  }

  bool get _scrolling =>
      _scroll.hasClients && _scroll.position.isScrollingNotifier.value;

  /// 提问卡插在倒序列表头部。用户在看旧消息时，先记下屏幕上的原文再重新布局。
  void promptChanged(String? identity) {
    if (_prompt == identity) return;
    _prompt = identity;
    if (_generation != _session.generation ||
        _item != null ||
        restoring ||
        !_scroll.hasClients ||
        _scrolling ||
        _scroll.offset < 80) {
      return;
    }
    _remember();
    _target = _draft.reading;
    _pages = _jumps = 0;
  }

  /// 每次取得新快照时尝试一次；加载更早的历史后，再从同一个目标继续。
  void sync() {
    if (!_session.synchronized || _draft.removed) return;
    if (_item != null && _history != _session.historyRevision) {
      _history = _session.historyRevision;
      if (_status == LocateStatus.found &&
          !_session.view.items.any((i) => i.id == _item)) {
        _status = LocateStatus.missing;
      }
    }
    if (_generation != _session.generation) {
      _generation = _session.generation;
      if (_status == LocateStatus.found) _status = LocateStatus.looking;
      _target = _scrolling || _item != null ? null : _draft.reading;
      _pages = _jumps = 0;
    }
    if (!restoring || _scheduled || _session.loadingOlder) return;
    _scheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _scheduled = false;
      if (_generation != _session.generation ||
          !_session.synchronized ||
          _draft.removed ||
          !_scroll.hasClients) {
        return;
      }
      if (restoring) _restore(_target);
    });
  }

  // 只看当前已布局的子项。SliverList 前面可能还有待发回复、提问等，不按固定下标推算。
  RenderSliverList? get _list =>
      listKey.currentContext?.findRenderObject() as RenderSliverList?;

  List<Widget> get _rows {
    final list = listKey.currentWidget as SliverList;
    return (list.delegate as SliverChildListDelegate).children;
  }

  bool onScroll(ScrollNotification event) {
    if (event.depth != 0 || !_session.synchronized && !_session.previewing) {
      return false;
    }
    if (event is ScrollStartNotification && event.dragDetails != null ||
        event is UserScrollNotification &&
            event.direction != ScrollDirection.idle) {
      if (restoring) cancel();
    }
    if (restoring || event is! ScrollEndNotification) return false;
    if (event.metrics.pixels < 80) {
      _draft.reading = null;
      return false;
    }
    // 拖动结束和 jumpTo 都可能先发通知、后布局，等到本帧结束再认条目。
    final generation = _session.generation;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_draft.removed &&
          generation == _session.generation &&
          !restoring &&
          _scroll.hasClients &&
          !_scrolling) {
        _remember();
      }
    });
    WidgetsBinding.instance.ensureVisualUpdate();
    return false;
  }

  void _remember() {
    final list = _list;
    if (list == null || _scroll.offset < 80) return;
    final rows = _rows;
    for (var box = list.firstChild; box != null; box = list.childAfter(box)) {
      final row = rows[list.indexOf(box)];
      final inset =
          list.constraints.scrollOffset - list.childScrollOffset(box)!;
      if (inset <= -_scroll.position.viewportDimension) break;
      if (row is EntryView && box.size.height > 0 && inset < box.size.height) {
        _draft.reading = (
          key: entryKey(row.entry),
          inset: inset,
          pixels: _scroll.offset,
        );
        return;
      }
    }
    _draft.reading = null;
  }

  void _reset() {
    _draft.reading = null;
    _scroll.jumpTo(0);
    cancel();
  }

  void _pause(LocateStatus status) {
    _status = status;
    notifyListeners();
  }

  void _restore(ReadingPoint? target) {
    final list = _list;
    if (list == null) {
      cancel();
      return;
    }
    final rows = _rows;
    final index = rows.indexWhere(
      (w) =>
          w is EntryView &&
          (target == null
              ? entryContains(w.entry, _item!)
              : entryKey(w.entry) == target.key),
    );
    if (index == -1) {
      // 只补有限页，回退、分页失败或条目已不可见时，不跳到无关消息。
      if (_session.view.before != null &&
          !_session.olderFailed &&
          _pages++ < 5) {
        _session.loadOlder();
      } else if (target == null) {
        _pause(
          _session.olderFailed
              ? LocateStatus.failed
              : _session.view.before == null
              ? LocateStatus.missing
              : LocateStatus.paused,
        );
      } else {
        _reset();
      }
      return;
    }
    final pos = _scroll.position;
    for (var box = list.firstChild; box != null; box = list.childAfter(box)) {
      if (list.indexOf(box) != index) continue;
      if (target == null) {
        final child = highlightKey.currentContext?.findRenderObject();
        if (child is! RenderBox || !child.hasSize) {
          if (++_jumps > 10) {
            _pause(LocateStatus.missing);
          } else {
            sync();
            WidgetsBinding.instance.scheduleFrame();
          }
          return;
        }
        final align = child.size.height > pos.viewportDimension ? 1.0 : 0.5;
        final to = RenderAbstractViewport.of(list)
            .getOffsetToReveal(child, align)
            .offset;
        _pause(LocateStatus.found);
        _scroll.jumpTo(to.clamp(0, pos.maxScrollExtent));
        return;
      }
      // 刚回到页面时滚动量为 0，SliverPadding 的留白还没滚出去，也要计入。
      final start = RenderAbstractViewport.of(list)
          .getOffsetToReveal(box, 0)
          .offset;
      final to = start + (target.inset < box.size.height ? target.inset : 0);
      cancel();
      _scroll.jumpTo(to.clamp(0, pos.maxScrollExtent));
      return;
    }
    // 目标还没布局。先回原偏移，若新增了许多消息再按可见行的实际高度靠近它。
    if (list.firstChild == null || ++_jumps > 12) {
      if (target == null) {
        _pause(LocateStatus.failed);
      } else {
        _reset();
      }
      return;
    }
    final first = list.firstChild!;
    final last = list.lastChild!;
    final height =
        (list.childScrollOffset(last)! +
            last.size.height -
            list.childScrollOffset(first)!) /
        (list.indexOf(last) - list.indexOf(first) + 1);
    final offset = _jumps == 1 && target != null
        ? target.pixels
        : list.childScrollOffset(first)! +
              (index - list.indexOf(first)) * height;
    _scroll.jumpTo(offset.clamp(0, pos.maxScrollExtent));
    sync();
    WidgetsBinding.instance.scheduleFrame();
  }
}
