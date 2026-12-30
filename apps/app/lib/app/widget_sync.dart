// 桌面小部件跟着会话列表走（第三批 D3，docs/mobile-app.md §15.9）：从电脑拿到新列表就重算，字没变不写；
// 攒 2 秒写一次（列表推得勤）。缓存读出来的列表不算同步。
import 'dart:async';

import '../connection/connections.dart';
import '../connection/desktop_link.dart';
import '../data/desktop_lists.dart';
import '../data/widget_state.dart';
import '../platform/home_widget.dart';

class WidgetSync {
  WidgetSync(this.widget, {this.delay = const Duration(seconds: 2)});

  final HomeScreenWidget widget;
  final Duration delay;

  WidgetState? _shown;
  Timer? _timer;
  void Function()? _detach;

  void attach(Connections connections, DesktopLists lists) {
    void changed() {
      if (!connections.loaded) return;
      _timer ??= Timer(delay, () {
        _timer = null;
        // 写的时候重新看连接。节流的两秒里可能断线、移除配对或收到新待办。
        final devices = [
          for (final p in connections.pairings)
            if (connections.state(p.deviceId) != LinkState.removed) p.deviceId,
        ];
        final fresh = [
          for (final id in devices)
            if (lists.isCurrent(id)) lists.get(id),
        ];
        _write(
          widgetState(
            [for (final d in fresh) d.sessions],
            syncedAt: lists.lastSync,
            unchecked: fresh.length != devices.length,
            limited: fresh.any((d) => d.limited),
          ),
        );
      });
    }

    lists.addListener(changed);
    connections.addListener(changed);
    _detach = () {
      lists.removeListener(changed);
      connections.removeListener(changed);
    };
    changed();
  }

  void _write(WidgetState state) {
    if (state == _shown) return;
    _shown = state;
    widget.show(state).catchError((Object _) {});
  }

  void dispose() {
    _timer?.cancel();
    _detach?.call();
  }
}
