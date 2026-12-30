// 到一台电脑的连接（照网页版 apps/mobile/src/connection/link.ts，docs/mobile-remote.md §13.3）：
// 连云端中转 → （没配对完时）发配对请求 → Noise 握手 → 加密通道 + RPC。
// 和网页版的差别（docs/mobile-app.md A1）：中转地址来自配对记录（主站或跟随的节点），WebSocket 不协商压缩，
// 调用超时时探一下 hello，电脑那边悄悄丢了加密会话就马上重新握手（网页版要等回到前台）。
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:clock/clock.dart';
import 'package:flutter/foundation.dart' show ChangeNotifier;

import '../app/log.dart';
import '../link/link.dart';
import 'lan.dart';
import 'pairing.dart';
import 'route.dart';
import 'socket.dart';

/// 调用失败记进日志的错误：只留第一行、最多 200 字（电脑回的错误文字可能带路径）
String _brief(Object e) {
  final line = '$e'.split('\n').first;
  return line.length > 200 ? '${line.substring(0, 200)}…' : line;
}

enum LinkState {
  /// 正在连中转
  connecting,

  /// 中转连上了，电脑不在线（关机、睡眠、没开手机连接）
  desktopOffline,

  /// 扫码后等电脑上确认
  waitingConfirm,
  handshaking,
  ready,

  /// 被电脑移除，或令牌作废：不再重连，要重新扫码
  removed,

  /// 电脑说没有这部手机的配对；结果帧不可信，不删配对，过一会儿再试
  unrecognized,

  /// 电脑版和手机版的连接协议版本不一致
  incompatible,

  /// 连不上中转（没网），稍后自动重试
  offline,

  /// 账号的远程席位用满，被新连上的设备顶掉（4010）：不自动重连，点「重新连接」才连
  replaced,
}

/// 详情页只展示固定的错误类别和关闭码。异常、关闭原因原文可能带路径、地址或令牌。
enum LinkFailure {
  lanUnavailable,
  lanTimeout,
  lanClosed,
  relayUnavailable,
  relayTimeout,
  relayTls,
  relayUpgrade,
  relayClosed,
  duplicate,
  rateLimited,
  slowConsumer,
  reset,
  heartbeat,
  desktopOffline,
  handshake,
  handshakeTimeout,
  probe,
  unrecognized,
  incompatible,
  removed,
  replaced,
  requestTimeout,
  forbidden,
  request,
}

enum LinkRoute { lan, cdn, direct, ip, node, custom, unknown }

/// 中转关闭码见 services/cloud/internal/bridge/bridge.go。
/// 4000 是同一手机重复连入，4010 的席位接管由 _lost 单独处理。
LinkFailure _disconnect(int? code, String? reason) => switch (code) {
  4000 => LinkFailure.duplicate,
  4008 => LinkFailure.rateLimited,
  4009 => LinkFailure.slowConsumer,
  _ when reason == 'ping timeout' => LinkFailure.heartbeat,
  _ when reason == 'Connection reset by peer' => LinkFailure.reset,
  _ => LinkFailure.relayClosed,
};

/// 只让正在看的连接详情刷新，不向整个 App 广播每条回复和流式事件。
class LinkHealth extends ChangeNotifier {
  LinkRoute? _route;
  LinkRoute? get route => _route;
  DateTime? _lastContact;
  DateTime? get lastContact => _lastContact;
  ({DateTime at, LinkFailure reason, int? code})? _failure;
  ({DateTime at, LinkFailure reason, int? code})? get failure => _failure;

  void _setRoute(LinkRoute? route) {
    if (_route == route) return;
    _route = route;
    notifyListeners();
  }

  void _contact() {
    final previous = _lastContact;
    final now = _lastContact = clock.now();
    // 界面精确到秒。仍记住每次通信的实际时间。
    if (previous == null ||
        previous.millisecondsSinceEpoch ~/ 1000 !=
            now.millisecondsSinceEpoch ~/ 1000) {
      notifyListeners();
    }
  }

  void _failed(LinkFailure reason, [int? code]) {
    _failure = (at: clock.now(), reason: reason, code: code);
    notifyListeners();
  }
}

/// hello 的回复
class Hello {
  const Hello({
    required this.version,
    required this.name,
    required this.access,
    this.tools = false,
    this.workspaceRead = false,
    this.sendStatus = false,
    this.queueMoveBefore = false,
  });
  final num version;
  final String name;

  /// view：只看；act：能操作
  final String access;

  /// 电脑能给手机用 Git / 文件 / 产物 / 任务工具、加项目；旧版电脑没有
  final bool tools;

  /// 电脑能按会话核对工作树，副本只读。
  final bool workspaceRead;

  /// 可以按会话与发送编号核对本机最近的回执。
  final bool sendStatus;

  /// 电脑认得队列调序的 { before: 消息 id | null }
  final bool queueMoveBefore;

  static Hello parse(Object? raw) {
    final m = raw is Map ? raw : const {};
    return Hello(
      version: m['version'] is num ? m['version'] as num : -1,
      name: m['name'] is String ? m['name'] as String : '',
      access: m['access'] == 'act' ? 'act' : 'view',
      tools: m['tools'] == true,
      workspaceRead: m['workspaceRead'] == true,
      sendStatus: m['sendStatus'] == true,
      queueMoveBefore: m['queueMoveBefore'] == true,
    );
  }
}

/// 电脑把流式增量打包成一帧发来的样子（gateway.ts 的 flush）
List<Object?> unbatch(Object? data) =>
    data is Map && data['kind'] == 'batch' && data['events'] is List
    ? data['events'] as List<Object?>
    : [data];

/// 中转关闭码（services/cloud/internal/bridge）：令牌失效
const closeUnauthorized = 4001;

/// 被同账号新连上的设备顶掉（docs/cloud-admin-seats-plan.md §3）
const closeReplaced = 4010;

class LinkTimings {
  const LinkTimings({
    this.handshakeTimeout = const Duration(seconds: 10),
    this.retrySoon = const Duration(seconds: 10),
    this.retryLater = const Duration(seconds: 60),
    this.deadAfter = const Duration(seconds: 60),
    this.callTimeout = const Duration(seconds: 20),
    this.helloTimeout = const Duration(seconds: 10),
    this.firstDelay = const Duration(seconds: 1),
    this.maxDelay = const Duration(seconds: 30),
    this.staleAfter = const Duration(seconds: 15),
    this.resumeProbe = const Duration(seconds: 3),
  });

  /// 发出握手后这么久还没到 ready：断开重连
  final Duration handshakeTimeout;

  /// 电脑暂时不能握手 / 握手失败后多久再试
  final Duration retrySoon;

  /// 电脑说不认识这部手机后多久再试（真被移除时云端会 4001）
  final Duration retryLater;

  /// 云端每 20 秒发一条文本心跳；收到过之后这么久什么都没收到，就当连接已经死了
  final Duration deadAfter;
  final Duration callTimeout;
  final Duration helloTimeout;
  final Duration firstDelay;
  final Duration maxDelay;

  /// 在后台待了这么久再回来：连接可能早被系统掐断，先探通再当连着（docs/mobile-app.md §23）
  final Duration staleAfter;

  /// 回前台时探连接等多久
  final Duration resumeProbe;
}

class LinkHooks {
  const LinkHooks({
    required this.onState,
    required this.onEvent,
    required this.onPairing,
  });
  final void Function(LinkState state) onState;

  /// 电脑推来的事件：通道名 + 内容（批量的已拆开）
  final void Function(String channel, Object? data) onEvent;

  /// 配对状态变了（确认 / 移除），要存下来
  final void Function(Pairing pairing) onPairing;
}

/// 调用是因为连接断了才失败的（重连后各页会按连上重新取，不用报错）
bool linkDropped(Object e) => e is LinkException && e.message == 'LINK_CLOSED';

class LinkNotReady implements Exception {
  const LinkNotReady();
  @override
  String toString() => 'MOBILE_NOT_READY';
}

class DesktopLink {
  DesktopLink(
    this.pairing,
    this._hooks, {
    required this._connect,
    this.timings = const LinkTimings(),
    Random? random,
  }) : _random = random ?? Random();

  Pairing pairing;
  Map<String, bool> get _hello => {
    'batch': true,
    if (pairing.preferLan) 'lan': true,
  };
  final LinkHooks _hooks;
  final SocketFactory _connect;
  final LinkTimings timings;
  final Random _random;

  LinkState state = LinkState.connecting;
  Hello? hello;
  final health = LinkHealth();

  /// 断开后连续重连了几次（连上清零），断线横幅写「第几次」
  int retries = 0;

  /// 下一次自动重连的时间；没排着时为 null
  DateTime? retryAt;

  RelaySocket? _ws;
  RpcCore? _rpc;
  SecureChannel? _channel;
  Initiator? _initiator;
  Timer? _timer;

  /// 握手超时、稍后重试握手：换连接、停止、到 ready 时清掉
  Timer? _guard;
  Timer? _watchdog;
  late Duration _delay = timings.firstDelay;
  bool _stopped = true;
  bool _direct = false;
  bool _trial = false;
  int _unknownLanRetries = 0;
  Timer? _lanTimer;

  bool get _canTryLan =>
      !pairing.lanOnly &&
      pairing.preferLan &&
      pairing.directUrl != null &&
      pairing.status == PairingStatus.paired;

  void setPreferLan(bool enabled) {
    if (pairing.lanOnly || pairing.preferLan == enabled) return;
    pairing = pairing.copyWith(preferLan: enabled);
    _hooks.onPairing(pairing);
    if (!enabled && _direct) {
      _rerouteWanted = true;
      _maybeReroute();
    } else if (enabled && _ws == null && !_stopped) {
      wake();
    } else {
      if (enabled && state == LinkState.ready && pairing.lan == null) _probe();
      _scheduleLan(immediate: enabled);
    }
  }

  void _endpoint(Object? raw) {
    if (pairing.lanOnly) return;
    final endpoint = lanEndpoint(raw)?.toString();
    if (pairing.lan == endpoint) return;
    pairing = pairing.copyWith(lan: endpoint, clearLan: endpoint == null);
    _hooks.onPairing(pairing);
    _scheduleLan(immediate: true);
  }

  bool changeLanAddress(String ip) {
    final value = lanEndpoint('ws://$ip:47836/lan');
    if (!pairing.lanOnly || value == null) return false;
    pairing = pairing.copyWith(lan: value.toString());
    _hooks.onPairing(pairing);
    if (!_stopped) {
      _rerouteWanted = true;
      if (_ws == null) {
        _timer?.cancel();
        _open();
      } else {
        _maybeReroute();
      }
    }
    return true;
  }

  bool get _busy =>
      (_rpc?.pending ?? 0) > 0 ||
      clock.now().difference(_lastCall) < const Duration(seconds: 3);

  void _scheduleLan({bool immediate = false}) {
    _lanTimer?.cancel();
    if (_stopped ||
        _direct ||
        !_canTryLan ||
        _hiddenAt != null ||
        (state != LinkState.ready && state != LinkState.desktopOffline)) {
      return;
    }
    _lanTimer = Timer(
      immediate ? Duration.zero : const Duration(seconds: 45),
      _upgrade,
    );
  }

  Future<void> _upgrade() async {
    if (_trial || _stopped || _direct || !_canTryLan || _hiddenAt != null) {
      return;
    }
    if (_busy) {
      _lanTimer = Timer(const Duration(seconds: 4), _upgrade);
      return;
    }
    final current = _ws;
    final url = pairing.directUrl;
    _trial = true;
    try {
      final candidate = await LanTrial.open(pairing, _connect);
      if (!identical(current, _ws) ||
          _stopped ||
          !_canTryLan ||
          _hiddenAt != null ||
          pairing.directUrl != url ||
          candidate.closed ||
          _busy ||
          (state != LinkState.ready && state != LinkState.desktopOffline)) {
        candidate.close();
        return;
      }
      _unguard();
      _drop();
      _reset();
      _attach(candidate, direct: true);
    } catch (_) {
      // 离开局域网或路由器隔离设备时继续使用原中转。
    } finally {
      _trial = false;
      _scheduleLan();
    }
  }

  void start() {
    if (!_stopped) return;
    if (pairing.status == PairingStatus.removed) {
      state = LinkState.removed;
      return;
    }
    _stopped = false;
    _open();
  }

  void stop() {
    _stopped = true;
    _timer?.cancel();
    _rerouteTimer?.cancel();
    _rerouteTimer = null;
    _rerouteWanted = false;
    _unguard();
    _reset();
    _drop();
  }

  /// 被顶掉后用户点「重新连接」：重新连上（会顶掉别的设备）
  void reconnect() {
    if (state != LinkState.replaced || !_stopped) return;
    _timer?.cancel();
    _stopped = false;
    _delay = timings.firstDelay;
    _open();
  }

  /// 仅供用户点「立即重试」。中转还连着时 wake 不会重试离线电脑或未识别的配对。
  void retryNow() {
    if (_stopped) return;
    switch (state) {
      case LinkState.offline:
        wake();
      case LinkState.desktopOffline:
        _open();
      case LinkState.unrecognized:
        if (_ws == null) {
          wake();
        } else {
          _handshake();
        }
      default:
        break;
    }
  }

  bool _rerouteWanted = false;
  Timer? _rerouteTimer;
  DateTime _lastCall = DateTime.fromMillisecondsSinceEpoch(0);

  /// 线路后台试探通了（docs/mobile-app.md §20）：空闲时（没有等回复的调用、3 秒内没新调用）断开重连到新线路。
  /// 跟随优质节点、非正式站的连接不受线路影响，不用换
  void rerouteWhenIdle() {
    if (_stopped ||
        _direct ||
        pairing.lanOnly ||
        !isOfficialHost(pairing.relayUrl.host)) {
      return;
    }
    _rerouteWanted = true;
    _maybeReroute();
  }

  void _maybeReroute() {
    if (!_rerouteWanted || _stopped) return;
    // 没连着：下次连接本来就按新线路
    if (_ws == null) {
      _rerouteWanted = false;
      return;
    }
    if (_busy) {
      _rerouteTimer ??= Timer(const Duration(seconds: 5), () {
        _rerouteTimer = null;
        _maybeReroute();
      });
      return;
    }
    _rerouteWanted = false;
    appLog.info('线路', '${pairing.desktopName} 空闲，重连到新线路');
    _delay = timings.firstDelay;
    _open();
  }

  /// 回到前台 / 点「立即重试」：没连着就马上重连，连着就探一下
  void wake() {
    if (_stopped) return;
    final hidden = _hiddenAt;
    _hiddenAt = null;
    _scheduleLan(immediate: true);
    if (_ws == null) {
      _timer?.cancel();
      _delay = timings.firstDelay;
      _open();
    } else if (state == LinkState.ready) {
      hidden != null && clock.now().difference(hidden) >= timings.staleAfter
          ? _recheck()
          : _probe();
    }
  }

  /// 进后台的时间：回来时据此判断要不要先探连接
  DateTime? _hiddenAt;
  int _probeId = 0;

  // 电脑可以在连接保持期间修改访问权限。恢复可操作状态前要采用这次 hello 的结果。
  bool _acceptHello(Object? raw) {
    final h = Hello.parse(raw);
    if (h.version != linkVersion) {
      _reset();
      _set(LinkState.incompatible);
      return false;
    }
    if (raw is Map && raw.containsKey('lanEndpoint')) {
      _endpoint(raw['lanEndpoint']);
    }
    final old = hello;
    if (state != LinkState.ready ||
        old?.access != h.access ||
        old?.tools != h.tools ||
        old?.workspaceRead != h.workspaceRead ||
        old?.sendStatus != h.sendStatus ||
        old?.queueMoveBefore != h.queueMoveBefore ||
        old?.name != h.name) {
      hello = h;
      if (state == LinkState.ready) _hooks.onState(state);
    }
    return true;
  }

  /// 后台待久了回来：先标成「正在确认」，各页不发请求；探通了回到 ready（各页按连上重新取），不通马上重连
  void _recheck() {
    final rpc = _rpc;
    final ws = _ws;
    if (rpc == null) return;
    _probeId++;
    _set(LinkState.handshaking);
    rpc
        .call('hello', [_hello], timings.resumeProbe)
        .then(
          (raw) {
            if (identical(_rpc, rpc) && state == LinkState.handshaking) {
              if (!_acceptHello(raw)) return;
              _set(LinkState.ready);
              // 回前台时那条「在前台了」因为没 ready 没发出去：补上，不然电脑还按后台推送
              away(false);
            }
          },
          onError: (Object e) {
            // 连接报错断开（_lost 已在重连）、电脑下线 / 上线换了加密会话：别再重连
            if (!identical(_ws, ws) || !identical(_rpc, rpc) || _stopped) {
              return;
            }
            health._failed(LinkFailure.probe);
            appLog.info(
              '连接',
              '${pairing.desktopName} 回到前台时连接不通（${_brief(e)}），重新连接',
            );
            _delay = timings.firstDelay;
            _open();
          },
        );
  }

  /// 切到后台 / 回到前台：告诉电脑，后台时它照样推送提醒（旧版电脑不认，不管报错）
  void away(bool hidden) {
    if (hidden) _hiddenAt ??= clock.now();
    if (state == LinkState.ready) {
      final rpc = _rpc;
      final requestLan = !hidden && pairing.preferLan && !_direct;
      call('away', [hidden, if (requestLan) true]).then<void>((reply) {
        if (requestLan &&
            identical(rpc, _rpc) &&
            reply is Map &&
            reply.containsKey('lanEndpoint')) {
          _endpoint(reply['lanEndpoint']);
        }
      }, onError: (Object _) {});
    }
  }

  /// timeout：等得久的调用（旁聊要等 AI 回答）另给；默认 timings.callTimeout
  Future<Object?> call(
    String method, [
    List<Object?> args = const [],
    Duration? timeout,
  ]) {
    final rpc = _rpc;
    if (rpc == null || state != LinkState.ready) {
      return Future.error(const LinkNotReady());
    }
    _lastCall = clock.now();
    return rpc
        .call(method, args, timeout ?? timings.callTimeout)
        .then(
          (value) {
            if (identical(_rpc, rpc)) health._contact();
            return value;
          },
          onError: (Object e) {
            // 超时可能是电脑那边悄悄丢了加密会话（篡改 / 电脑重启）：探一下，不通就重新握手
            if (e is LinkException && e.message.startsWith('RPC_TIMEOUT')) {
              if (identical(_rpc, rpc)) {
                health._failed(LinkFailure.requestTimeout);
                _probe();
              }
            } else if (identical(_rpc, rpc) &&
                method != 'away' &&
                !linkDropped(e)) {
              health._failed(
                e is LinkException && e.message == 'MOBILE_FORBIDDEN'
                    ? LinkFailure.forbidden
                    : LinkFailure.request,
              );
            }
            // 日志只记方法名和错误码，参数不记（§19）；连接断了的不逐条记，断线那行已经写了
            if (method != 'away' && !linkDropped(e)) {
              appLog.warn(
                '调用',
                '${pairing.desktopName} · $method 失败：${_brief(e)}',
              );
            }
            throw e;
          },
        );
  }

  void _probe() {
    final rpc = _rpc;
    if (rpc == null) return;
    final probe = ++_probeId;
    rpc
        .call('hello', [_hello], timings.helloTimeout)
        .then(
          (raw) {
            if (identical(_rpc, rpc) &&
                probe == _probeId &&
                _acceptHello(raw)) {
              health._contact();
            }
          },
          onError: (Object _) {
            // 探的期间已经换了加密会话（重新握手）就别动新的
            if (identical(_rpc, rpc) && probe == _probeId) {
              health._failed(LinkFailure.probe);
              _handshake();
            }
          },
        );
  }

  void _unguard() {
    _guard?.cancel();
    _guard = null;
  }

  /// 在当前连接上过一会儿重新握手（连接换了就作废）
  void _retryHandshake(Duration wait) {
    _unguard();
    final ws = _ws;
    _guard = Timer(wait, () {
      _guard = null;
      if (identical(_ws, ws) && !_stopped) _handshake();
    });
  }

  void _set(LinkState next) {
    if (state == next) return;
    if (next == LinkState.ready) {
      _unknownLanRetries = 0;
      retries = 0;
      retryAt = null;
      health._contact();
    }
    final failure = switch (next) {
      LinkState.desktopOffline => LinkFailure.desktopOffline,
      LinkState.removed => LinkFailure.removed,
      LinkState.replaced => LinkFailure.replaced,
      LinkState.unrecognized => LinkFailure.unrecognized,
      LinkState.incompatible => LinkFailure.incompatible,
      _ => null,
    };
    if (failure != null) health._failed(failure);
    state = next;
    _scheduleLan();
    _logState(next);
    _hooks.onState(next);
  }

  /// 连接状态进日志（§19）：连接中、握手中这些过渡状态不记
  void _logState(LinkState s) {
    final name = pairing.desktopName;
    switch (s) {
      case LinkState.ready:
        appLog.info('连接', '$name 已连上');
      case LinkState.desktopOffline:
        appLog.info('连接', '$name 不在线（中转连上了，电脑没连）');
      // 没网时每 30 秒重试一次：前 3 次记，之后每 10 次记一条
      case LinkState.offline when retries <= 3 || retries % 10 == 0:
        appLog.warn(
          '连接',
          '$name 连接失败（第 $retries 次，${_closeText()}），'
              '${retryAt == null ? '' : '${retryAt!.difference(clock.now()).inSeconds} 秒后重试'}',
        );
      case LinkState.removed:
        appLog.warn('连接', '$name 已在电脑上移除这部手机，或配对被拒绝');
      case LinkState.unrecognized:
        appLog.warn('连接', '$name 不认识这部手机的配对');
      case LinkState.incompatible:
        appLog.error('连接', '$name 的连接协议版本和手机不一致');
      case LinkState.replaced:
        appLog.warn('连接', '$name：远程席位用满，被别的设备顶掉');
      case LinkState.offline ||
          LinkState.connecting ||
          LinkState.handshaking ||
          LinkState.waitingConfirm:
        break;
    }
  }

  int _lastClose = 0;
  String? _lastReason;

  /// 断线原因：有关闭码写关闭码（和中转给的原因），没有时只写原因
  String _closeText() {
    final reason = _lastReason;
    if (_lastClose == 0) return reason ?? '原因不明';
    return reason == null || reason.isEmpty
        ? '关闭码 $_lastClose'
        : '关闭码 $_lastClose：$reason';
  }

  void _reset() {
    _rpc?.close();
    _rpc = null;
    _channel = null;
    _initiator = null;
    hello = null;
  }

  void _drop() {
    _direct = false;
    _lanTimer?.cancel();
    _watchdog?.cancel();
    _watchdog = null;
    final ws = _ws;
    _ws = null;
    health._setRoute(null);
    ws?.close();
  }

  void _open({bool relayOnly = false}) {
    _timer?.cancel();
    _rerouteWanted = false;
    retryAt = null;
    _unguard();
    _reset();
    _drop();
    _set(LinkState.connecting);
    final direct = pairing.lanOnly || (!relayOnly && _canTryLan);
    final pending = pairing.lanOnly
        ? _connect(pairing.directUrl!, const [])
        : direct
        ? LanTrial.open(pairing, _connect)
        : _connect(pairing.relayUrl, bridgeProtocols(pairing.token));
    // 用一个占位记下「正在连的这一次」：连上之前又 stop / open 了就丢掉
    final attempt = Object();
    _attempt = attempt;
    pending.then(
      (ws) {
        if (!identical(_attempt, attempt) || _stopped) {
          ws.close();
          return;
        }
        if (direct &&
            !pairing.lanOnly &&
            (!pairing.preferLan || (ws is LanTrial && ws.closed))) {
          ws.close();
          _open(relayOnly: true);
          return;
        }
        _attach(ws, direct: direct);
      },
      onError: (Object e) {
        if (!identical(_attempt, attempt)) return;
        if (direct && !pairing.lanOnly && !_stopped) {
          _open(relayOnly: true);
          return;
        }
        _lost(null, 0, _brief(e), switch (e) {
          TimeoutException() when direct => LinkFailure.lanTimeout,
          _ when direct => LinkFailure.lanUnavailable,
          TimeoutException() => LinkFailure.relayTimeout,
          TlsException() => LinkFailure.relayTls,
          WebSocketException() => LinkFailure.relayUpgrade,
          _ => LinkFailure.relayUnavailable,
        });
      },
    );
  }

  Object? _attempt;

  void _attach(RelaySocket ws, {required bool direct}) {
    _ws = ws;
    _direct = direct;
    health._setRoute(
      direct
          ? LinkRoute.lan
          : switch (ws) {
              RoutedRelaySocket(tier: RouteTier.cdn) => LinkRoute.cdn,
              RoutedRelaySocket(tier: RouteTier.direct) => LinkRoute.direct,
              RoutedRelaySocket(tier: RouteTier.ip) => LinkRoute.ip,
              RoutedRelaySocket() when !isOfficialHost(pairing.relayUrl.host) =>
                pairing.node != null ? LinkRoute.node : LinkRoute.custom,
              _ => LinkRoute.unknown,
            },
    );
    _delay = timings.firstDelay;
    // 老版本云端不发心跳：没收到过就不判断。后台被挂起回来时也靠它发现连接早断了
    DateTime? lastSeen;
    _watchdog = Timer.periodic(timings.deadAfter ~/ 4, (_) {
      if (!identical(_ws, ws)) return;
      final seen = lastSeen;
      if (seen != null && clock.now().difference(seen) > timings.deadAfter) {
        _lost(
          ws,
          0,
          '${timings.deadAfter.inSeconds} 秒没收到心跳',
          direct ? LinkFailure.lanTimeout : LinkFailure.heartbeat,
        );
      }
    });
    ws.listen(
      (message) {
        if (!identical(_ws, ws)) return;
        if (lastSeen != null) lastSeen = clock.now();
        if (message is String) {
          if (message == '{"type":"tick"}') {
            lastSeen = clock.now();
          } else if (!direct) {
            _onNotice(message);
          }
        } else if (message is Uint8List) {
          _onFrame(message);
        }
      },
      onDone: (code, reason) => _lost(
        ws,
        direct ? 0 : code ?? 0,
        direct ? null : reason,
        direct ? LinkFailure.lanClosed : _disconnect(code, reason),
      ),
    );
    if (ws is LanTrial) {
      _set(LinkState.handshaking);
      _finish(ws.keys);
    } else if (direct) {
      _onNotice('{"type":"desktop_online"}');
    }
  }

  /// 连接断了（或心跳超时当作断了；死连接上关闭可能很久才回调，不等它）
  void _lost(RelaySocket? ws, int code, String? reason, LinkFailure failure) {
    if (ws != null && !identical(_ws, ws)) return;
    final fallback = _direct && !pairing.lanOnly && !_stopped;
    _attempt = null;
    _drop();
    _unguard();
    _reset();
    if (fallback) {
      _open(relayOnly: true);
      return;
    }
    if (code == closeUnauthorized) return _removed();
    if (_stopped) return;
    if (code == closeReplaced) {
      // 不自动重连：两台设备会来回互顶
      _stopped = true;
      _set(LinkState.replaced);
      return;
    }
    final wait = _delay * (0.8 + _random.nextDouble() * 0.4);
    retries++;
    _lastClose = code;
    _lastReason = reason;
    health._failed(failure, code == 0 ? null : code);
    retryAt = clock.now().add(wait);
    _set(LinkState.offline);
    _timer?.cancel();
    _timer = Timer(wait, _open);
    final doubled = _delay * 2;
    _delay = doubled > timings.maxDelay ? timings.maxDelay : doubled;
  }

  void _removed() {
    _stopped = true;
    _timer?.cancel();
    _unguard();
    _reset();
    _drop();
    pairing = pairing.copyWith(status: PairingStatus.removed);
    _hooks.onPairing(pairing);
    _set(LinkState.removed);
  }

  void _send(FrameType type, List<int> body) =>
      _ws?.send(encodeFrame(type, body));

  void _onNotice(String text) {
    Object? type;
    try {
      final v = jsonDecode(text);
      if (v is Map) type = v['type'];
    } on FormatException {
      return;
    }
    if (type == 'desktop_offline') {
      // 排着的重试握手、握手超时也作废：不然电脑不在线时还会去握手，状态来回闪
      _unguard();
      _reset();
      _set(LinkState.desktopOffline);
    } else if (type == 'desktop_online') {
      // 电脑（重新）上线：它那边的加密会话没了，重新握手；还没确认的再发一次配对请求
      if (pairing.status == PairingStatus.pending) {
        _sendPair();
      } else {
        _handshake();
      }
    }
  }

  void _sendPair() {
    final request = pairing.request;
    if (request == null) return;
    _send(FrameType.pair, encodeJson(request.toJson()));
    _set(LinkState.waitingConfirm);
  }

  void _handshake() {
    _reset();
    final initiator = Initiator(
      local: keypairFrom(fromBase64Url(pairing.phoneKey)),
      remote: fromBase64Url(pairing.desktopKey),
      prologue: prologue,
    );
    _initiator = initiator;
    _send(FrameType.handshake1, initiator.writeMessage1());
    _set(LinkState.handshaking);
    // 电脑没回（丢帧、电脑卡住）：不停在「正在建立加密连接」，断开按退避重连
    _unguard();
    final ws = _ws;
    _guard = Timer(timings.handshakeTimeout, () {
      _guard = null;
      if (identical(_ws, ws) && state != LinkState.ready) {
        appLog.warn('连接', '${pairing.desktopName} 握手超时，断开重连');
        _lost(ws, 0, '握手超时', LinkFailure.handshakeTimeout);
      }
    });
  }

  void _onFrame(Uint8List frame) {
    final ({FrameType type, Uint8List body}) f;
    try {
      f = decodeFrame(frame);
    } on LinkException {
      return;
    }
    switch (f.type) {
      case FrameType.pairResult:
        _onPairResult(f.body);
      case FrameType.handshake2:
        final initiator = _initiator;
        if (initiator == null) return;
        try {
          _finish(initiator.readMessage2(f.body).result);
        } catch (e) {
          appLog.error('连接', '${pairing.desktopName} 握手失败：$e');
          _lost(_ws, 0, '握手失败', LinkFailure.handshake);
        }
      case FrameType.data:
        _channel?.receive(f.body);
      case FrameType.handshake1 || FrameType.pair:
        break;
    }
  }

  /// 结果帧不加密、经云端：已配好的电脑不因它被删，只更新提示、决定何时重试；真被移除时云端以 4001 关连接
  void _onPairResult(Uint8List body) {
    final Object? raw;
    try {
      raw = decodeJson(body);
    } on LinkException {
      return;
    }
    if (raw is! Map) return;
    final status = raw['status'];
    if (pairing.status == PairingStatus.pending) {
      // 还在等确认：rejected 就是电脑上点了「拒绝」
      if (status == 'pending') {
        _set(LinkState.waitingConfirm);
      } else if (status == 'rejected' || status == 'expired') {
        _removed();
      } else if (status == 'accepted') {
        pairing = pairing.copyWith(
          status: PairingStatus.paired,
          clearRequest: true,
        );
        _hooks.onPairing(pairing);
        _handshake();
      }
    } else if (status == 'unknown') {
      _reset();
      if (pairing.lanOnly) {
        // 离线时可能被移除，也可能是原地址分给了别的电脑。未认证的提示不能清掉配对。
        // 主动断开，避免桌面 10 秒握手超时触发快速重连。
        _unguard();
        _drop();
        retries++;
        _timer?.cancel();
        retryAt = ++_unknownLanRetries <= 3
            ? clock.now().add(timings.retryLater)
            : null;
        if (retryAt != null) _timer = Timer(timings.retryLater, _open);
        _set(LinkState.unrecognized);
        return;
      }
      _set(LinkState.unrecognized);
      _retryHandshake(timings.retryLater);
    } else if (status == 'handshake_failed' &&
        raw['v'] != null &&
        raw['v'] != linkVersion) {
      _reset();
      _unguard();
      _set(LinkState.incompatible);
    } else if (status == 'unavailable' || status == 'handshake_failed') {
      health._failed(LinkFailure.handshake);
      appLog.warn('连接', '${pairing.desktopName} 电脑回：$status，稍后重新握手');
      _retryHandshake(timings.retrySoon);
    }
  }

  void _finish(HandshakeResult keys) {
    _initiator = null;
    final ws = _ws;
    late final SecureChannel channel;
    final rpc = RpcCore((m) {
      channel.send(m).catchError((Object _) {});
    });
    channel = SecureChannel(
      keys,
      output: (frame) {
        if (identical(_ws, ws)) ws?.send(frame);
      },
      onMessage: rpc.receive,
      // 解不开：这条加密会话作废，重新握手
      onError: (_) {
        if (identical(_rpc, rpc)) {
          health._failed(LinkFailure.handshake);
          _handshake();
        }
      },
      codec: deflateRawCodec,
    );
    rpc.onEvent = (name, data) {
      if (!identical(_rpc, rpc)) return;
      if (name == 'pairingRevoked' &&
          pairing.lanOnly &&
          data == pairing.deviceId) {
        _removed();
        return;
      }
      health._contact();
      for (final event in unbatch(data)) {
        _hooks.onEvent(name, event);
      }
    };
    _rpc = rpc;
    _channel = channel;
    rpc
        .call('hello', [_hello], timings.helloTimeout)
        .then(
          (raw) {
            if (!identical(_rpc, rpc)) return;
            _unguard();
            if (_acceptHello(raw)) _set(LinkState.ready);
          },
          // 这条加密会话已经换掉了（重新握手时 reset 关掉旧的 rpc 也会走到这里）：别把正在新握手的连接关掉
          onError: (Object _) {
            if (identical(_rpc, rpc)) {
              _lost(_ws, 0, '握手后取电脑信息失败', LinkFailure.probe);
            }
          },
        );
  }
}
