// 在后台时（docs/mobile-app.md §8.2）：安卓起前台服务保持连接；连接还在时自己比较会话列表，有任务等你处理 / 完成 / 出错
// 就弹本机提醒（每台电脑攒 2 秒，同类合成一条）。回到前台时停掉服务、攒着的不提醒了。
// iOS 切到后台后很快被系统挂起，这里基本收不到；锁屏提醒要靠 A3b 的系统推送。
import 'dart:async';

import 'package:flutter/foundation.dart';

import '../connection/connections.dart';
import '../connection/desktop_link.dart';
import '../connection/pairing.dart';
import '../data/channels.dart';
import '../data/desktop_lists.dart';
import '../data/notify.dart';
import '../data/quick_answer.dart';
import '../data/tasks.dart';
import '../data/team_inbox.dart';
import '../protocol/json.dart';
import '../i18n/i18n.dart';
import '../platform/notifier.dart';
import 'log.dart';
import 'settings.dart';

/// 最近一次离开 App 时的保活请求结果，不能据此推断电脑还在线。
enum BackgroundStart { none, disabled, unpaired, starting, started, failed }

class BackgroundWatcher extends ChangeNotifier {
  BackgroundWatcher({
    required this.notifier,
    required this.settings,
    this.delay = const Duration(seconds: 2),
    this.approvalFor,
  });

  final Notifier notifier;
  final AppSettings settings;
  final Duration delay;

  /// 只有一个会话在等时，看它等的是不是能在通知上直接处理的审批（§15.7）；attach 时接上连接
  Future<QuickApproval?> Function(String device, String session)? approvalFor;

  bool _foreground = true;
  final _prev = <String, List<SessionSummary>>{};
  final _pending = <String, ({NotifySessions sessions, Timer timer})>{};
  final _checking = <String, Object>{};
  final _lastConnections = <String, LinkState?>{};
  BackgroundStart _lastStart = BackgroundStart.none;
  int _attempt = 0;

  bool get foreground => _foreground;
  BackgroundStart get lastStart => _lastStart;
  LinkState? lastConnection(String id) => _lastConnections[id];

  /// 电脑给的新列表（缓存读出来的不算：fromDesktop 为 false 时只记下，不比较）
  void update(
    String device,
    List<SessionSummary> sessions, {
    bool fromDesktop = true,
  }) {
    final prev = _prev[device];
    _prev[device] = sessions;
    if (!fromDesktop || _foreground) return;
    final changes = notifyChanges(prev, sessions);
    if (changes.values.every((ids) => ids.isEmpty)) return;
    if (changes[NotifyKind.waiting]!.isNotEmpty) _checking.remove(device);
    final pending = _pending[device];
    if (pending != null) {
      mergeNotify(pending.sessions, changes);
      return;
    }
    _pending[device] = (
      sessions: changes,
      timer: Timer(delay, () {
        final p = _pending.remove(device);
        if (p == null || _foreground) return;
        // 旧通知会被这条替换。还有新待办时，带上电脑列表里仍在等的旧待办，
        // 让汇总数量和点开后「逐个处理」的范围一致。攒批期间已处理的跳过。
        final added = p.sessions[NotifyKind.waiting]!;
        if (added.isNotEmpty) {
          final waiting = waitingIds(_prev[device]!);
          p.sessions[NotifyKind.waiting] = waiting.any(added.contains)
              ? waiting.toSet()
              : {};
        }
        for (final payload in notifyPayloads(p.sessions)) {
          unawaited(_show(payload, device));
        }
      }),
    );
  }

  Future<void> _show(NotifyPayload payload, String device) async {
    final session = payload.session, find = approvalFor;
    if (payload.kind == NotifyKind.waiting && session != null && find != null) {
      final check = _checking[device] = Object();
      payload = payload.withApproval(await find(device, session));
      if (_foreground || _checking[device] != check) return;
      _checking.remove(device);
      if (!_prev[device]!.any(
        (s) => s.id == session && s.state == 'waiting' && !s.archived,
      )) {
        return;
      }
    }
    await notifier
        .show(payload, device, unlockFirst: settings.lock)
        .catchError((Object _) {});
  }

  final _inbox = <String, List<InboxItem>>{};

  /// 电脑给的团队收件箱（§16.2）：在后台时，新来的「@ 你」「等你同意」「失败」弹一条，点了打开收件箱
  void teamInbox(String device, List<InboxItem> items) {
    final prev = _inbox[device];
    _inbox[device] = items;
    if (_foreground) return;
    final alerts = inboxAlerts(
      prev,
      items,
      DateTime.now().millisecondsSinceEpoch,
    );
    if (alerts.isEmpty) return;
    notifier
        .show(
          NotifyPayload(
            NotifyKind.team,
            alerts.length > 99 ? 99 : alerts.length,
            null,
          ),
          device,
        )
        .catchError((Object _) {});
  }

  final _needs = <String, List<ChannelNeed>>{};

  /// 电脑给的本机频道「需要你」（im-channel-ease §2 C）：在后台时，新来的拟好的计划、流程停下、交付等你确认等弹一条，
  /// 只涉及一个频道时点了打开它
  void channelNeeds(String device, List<ChannelNeed> needs) {
    final prev = _needs[device];
    _needs[device] = needs;
    if (_foreground) return;
    final alerts = channelAlerts(prev, needs);
    if (alerts.isEmpty) return;
    final ids = {for (final n in alerts) n.channelId};
    notifier
        .show(
          NotifyPayload(
            NotifyKind.channel,
            alerts.length > 99 ? 99 : alerts.length,
            null,
            channel: ids.length == 1 ? ids.first : null,
          ),
          device,
        )
        .catchError((Object _) {});
  }

  /// 忘掉的电脑
  void forget(String device) {
    _seen.remove(device);
    _checking.remove(device);
    _lastConnections.remove(device);
    _prev.remove(device);
    _inbox.remove(device);
    _needs.remove(device);
    _pending.remove(device)?.timer.cancel();
  }

  /// 前后台切换；keepAliveText 是前台服务通知上的字（null：不需要保持连接）
  void setForeground(bool foreground, {String? keepAliveText}) {
    if (_foreground == foreground) return;
    _foreground = foreground;
    if (foreground) {
      for (final p in _pending.values) {
        p.timer.cancel();
      }
      _pending.clear();
      _checking.clear();
      notifier.keepAlive(null).catchError((Object _) => false);
      return;
    }
    final attempt = ++_attempt;
    _lastConnections.clear();
    _rememberConnections?.call();
    if (keepAliveText == null) {
      _lastStart = BackgroundStart.unpaired;
    } else if (!settings.keepAlive) {
      _lastStart = BackgroundStart.disabled;
      appLog.info('后台', '切到后台；「后台保持连接」关着，系统可能会断开连接');
    } else {
      _lastStart = BackgroundStart.starting;
      unawaited(_start(attempt, keepAliveText));
    }
    notifyListeners();
  }

  Future<void> _start(int attempt, String text) async {
    var started = false;
    try {
      started = await notifier.keepAlive(text);
      if (started) appLog.info('后台', '切到后台，已开保持连接');
    } catch (e) {
      appLog.warn('后台', '切到后台，保持连接没开成：${'$e'.split('\n').first}');
    }
    if (attempt != _attempt) return;
    _lastStart = started ? BackgroundStart.started : BackgroundStart.failed;
    notifyListeners();
  }

  VoidCallback? _rememberConnections;
  VoidCallback? _detach;

  /// 接上 App 的连接和列表
  void attach(Connections connections, DesktopLists lists) {
    _detach?.call();
    approvalFor ??= (device, session) {
      final s = lists.get(device).sessions.where((s) => s.id == session);
      return quickApprovalFor(
        connections,
        device,
        session,
        sessionTitle: s.isEmpty ? '' : taskTitle(s.first),
      );
    };
    Map<String, String> devices = const {};
    void remember() {
      if (!_foreground) {
        for (final id in devices.keys) {
          _lastConnections[id] = connections.state(id);
        }
      }
    }

    _rememberConnections = remember;
    void syncDevices() {
      final next = {
        for (final p in connections.pairings)
          if (p.status == PairingStatus.paired) p.deviceId: p.desktopName,
      };
      if (!mapEquals(next, devices)) {
        for (final id in devices.keys) {
          if (!next.containsKey(id)) forget(id);
        }
        devices = next;
        notifier.setDevices(devices);
      }
      remember();
    }

    void sync() {
      syncDevices();
      for (final id in devices.keys) {
        final data = lists.get(id);
        if (!data.loaded) continue;
        if (identical(_seen[id], data)) continue;
        _seen[id] = data;
        update(id, data.sessions, fromDesktop: !data.cached);
      }
    }

    lists.addListener(sync);
    connections.addListener(syncDevices);
    _detach = () {
      lists.removeListener(sync);
      connections.removeListener(syncDevices);
    };
    sync();
    // 电脑说频道变了（收件箱也在里面）：取一次收件箱和本机频道的「需要你」比较；旧电脑不认就不管
    _channelEvents?.cancel();
    _channelEvents = connections.events.listen((e) async {
      if (e.channel != 'channels:changed') return;
      final link = connections.link(e.deviceId);
      if (link == null) return;
      bool current() =>
          devices.containsKey(e.deviceId) &&
          connections.link(e.deviceId) == link &&
          link.state == LinkState.ready;
      try {
        final r = obj(await link.call('channelNeeds'));
        if (!current()) return;
        channelNeeds(e.deviceId, [
          for (final n in objList(r['needs'])) ChannelNeed(n),
        ]);
      } catch (_) {}
      if (!current()) return;
      try {
        final r = obj(await link.call('teamInbox'));
        if (!current() || r['supported'] != true) return;
        teamInbox(e.deviceId, [
          for (final i in objList(r['items'])) InboxItem(i),
        ]);
      } catch (_) {}
    });
  }

  StreamSubscription<DesktopEvent>? _channelEvents;

  final _seen = <String, DesktopData>{};

  @override
  void dispose() {
    _attempt++;
    _detach?.call();
    _channelEvents?.cancel();
    setForeground(true);
    super.dispose();
  }
}

/// 前台服务通知上的字：一台电脑写名字，几台写台数
String? keepAliveText(Connections connections) {
  final list = connections.pairings.where(
    (p) => p.status == PairingStatus.paired,
  );
  if (list.isEmpty) return null;
  return list.length == 1
      ? L(
          '在后台保持与「${list.first.desktopName}」的连接',
          'Keeping the connection to “${list.first.desktopName}” in the background',
        )
      : L(
          '保持和 ${list.length} 台电脑的连接',
          'Staying connected to ${list.length} computers',
        );
}
