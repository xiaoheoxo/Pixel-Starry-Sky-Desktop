// 手机网关的 search 搜索这台电脑上的本机会话。标题筛选仍由抽屉独立完成。
import 'dart:async';

import 'package:flutter/foundation.dart';

import '../connection/connections.dart';
import '../connection/desktop_link.dart';
import '../protocol/json.dart';

class SearchHit {
  SearchHit(Json data)
    : sessionId = str(data['sessionId']) ?? '',
      itemId = str(data['itemId']),
      title = str(data['title']) ?? '',
      project = str(data['projectName']) ?? '',
      parts = [
        for (final part in objList(data['snippet']))
          if (str(part['text']) case final String text)
            (text: text, match: part['match'] == true),
      ];

  final String sessionId;
  final String? itemId;
  final String title;
  final String project;
  final List<({String text, bool match})> parts;
}

class SearchPage {
  SearchPage._(this.hits, this.truncated, this.partial);

  static SearchPage parse(Object? raw) {
    final data = obj(raw);
    final results = data['results'];
    if (results is! List) throw const FormatException('MOBILE_BAD_SEARCH');
    final hits = objList(results).take(limit).map(SearchHit.new).toList();
    if (hits.length != results.take(limit).length ||
        hits.any((h) => h.sessionId.isEmpty)) {
      throw const FormatException('MOBILE_BAD_SEARCH');
    }
    return SearchPage._(
      hits,
      results.length > limit || data['truncated'] == true,
      data['partial'] == true,
    );
  }

  static const limit = 30;
  final List<SearchHit> hits;
  final bool truncated;
  final bool partial;
}

enum SearchStatus {
  empty,
  loading,
  ready,
  offline,
  unsupported,
  failed,
  changed,
}

class ContentSearch extends ChangeNotifier {
  ContentSearch(this._connections, this.deviceId, {String initial = ''}) {
    _connections.addListener(_sync);
    _sync();
    edit(initial);
  }

  final Connections _connections;
  final String deviceId;
  DesktopLink? _link;
  Timer? _timer;
  String _query = '';
  int _revision = 0;
  SearchStatus status = SearchStatus.empty;
  SearchPage? page;

  bool get _active => _connections.active?.deviceId == deviceId;
  DesktopLink? get _current {
    final link = _connections.link(deviceId);
    return _active && link?.state == LinkState.ready ? link : null;
  }

  void _sync() {
    final next = _current;
    if (identical(next, _link) &&
        (status == SearchStatus.changed) == !_active) {
      return;
    }
    _link = next;
    edit(_query);
  }

  // 不论是否马上发请求，输入变化和切换连接都立即让旧响应失效。
  void edit(String text, {bool immediately = false}) {
    _timer?.cancel();
    final gen = ++_revision;
    final query = _query = text.trim();
    page = null;
    final link = _link;
    if (!_active) {
      status = SearchStatus.changed;
    } else if (link == null) {
      status = SearchStatus.offline;
    } else if (query.isEmpty) {
      status = SearchStatus.empty;
    } else {
      status = SearchStatus.loading;
      _timer = Timer(
        immediately ? Duration.zero : const Duration(milliseconds: 280),
        () => _run(gen, link, query),
      );
    }
    notifyListeners();
  }

  Future<void> _run(int gen, DesktopLink link, String query) async {
    try {
      final raw = await link.call('search', [query, null]);
      if (gen != _revision || !identical(link, _current)) return;
      page = SearchPage.parse(raw);
      status = SearchStatus.ready;
    } catch (e) {
      if (gen != _revision || !identical(link, _current)) return;
      status = '$e'.contains('MOBILE_UNSUPPORTED')
          ? SearchStatus.unsupported
          : SearchStatus.failed;
    }
    notifyListeners();
  }

  @override
  void dispose() {
    _revision++;
    _timer?.cancel();
    _connections.removeListener(_sync);
    super.dispose();
  }
}
