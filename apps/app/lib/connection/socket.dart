// 到中转的 WebSocket：抽成接口，测试里换成内存里的假中转（test/connection/fake_relay.dart）。
import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'route.dart';

abstract interface class RelaySocket {
  /// 收到文本（String）或二进制（Uint8List）；断开时 onDone 带关闭码（没有时 null）和原因（中转给的或系统报的错，没有时 null）
  void listen(
    void Function(Object message) onMessage, {
    required void Function(int? code, String? reason) onDone,
  });
  void send(Object data);
  void close();
}

/// 实际握手成功的档位随 socket 保留。未经过自动选线时 tier 为空。
/// 演示等不提供线路的连接不实现这个接口。
abstract interface class RoutedRelaySocket implements RelaySocket {
  RouteTier? get tier;
}

typedef SocketFactory = Future<RelaySocket> Function(
  Uri url,
  List<String> protocols,
);

/// dart:io 的实现：令牌放在子协议里，不带 Origin；帧都是密文，不协商 permessage-deflate
Future<RelaySocket> connectRelay(
  Uri url,
  List<String> protocols, {
  HttpClient? client,
  RouteTier? tier,
  Duration timeout = const Duration(seconds: 20),
}) async {
  final ws = await WebSocket.connect(
    url.toString(),
    protocols: protocols.isEmpty ? null : protocols,
    compression: CompressionOptions.compressionOff,
    customClient: client,
  ).timeout(timeout);
  // 中转每 20 秒发一条文本心跳；底层 ping 让系统更早发现断线
  ws.pingInterval = const Duration(seconds: 25);
  return _IoSocket(ws, tier);
}

class _IoSocket implements RoutedRelaySocket {
  _IoSocket(this._ws, this.tier);
  final WebSocket _ws;
  @override
  final RouteTier? tier;
  StreamSubscription<dynamic>? _sub;

  @override
  void listen(
    void Function(Object message) onMessage, {
    required void Function(int? code, String? reason) onDone,
  }) {
    _sub = _ws.listen(
      (data) {
        if (data is String) {
          onMessage(data);
        } else if (data is List<int>) {
          onMessage(data is Uint8List ? data : Uint8List.fromList(data));
        }
      },
      onDone: () => onDone(_ws.closeCode, _ws.closeReason),
      // dart:io 底层连接一出错就把关闭码记成 1002（不是中转发的）：不传它，传系统报的错
      onError: (Object e) => onDone(null, socketError(e)),
      cancelOnError: true,
    );
  }

  @override
  void send(Object data) {
    if (_ws.readyState == WebSocket.open) _ws.add(data);
  }

  @override
  void close() {
    _ws.close().catchError((Object _) {});
    // 死连接上关闭握手可能很久才完成：不等它，立刻不再收消息
    _sub?.cancel();
  }
}

/// 连接出错时日志里写的原因：系统的错误文字（如「Connection reset by peer」），只留第一行
String socketError(Object e) {
  final text = switch (e) {
    SocketException(:final osError?) when osError.message.isNotEmpty =>
      osError.message,
    SocketException(:final message) => message,
    WebSocketException(:final message) => message,
    _ => '$e',
  };
  final line = text.trim().split('\n').first;
  return line.isEmpty ? '${e.runtimeType}' : line;
}

// 直连绕过系统代理，超时时关闭尚未升级的连接。
Future<RelaySocket> _connectLan(Uri url) async {
  const limit = Duration(milliseconds: 1600);
  final client = HttpClient()..connectionTimeout = limit;
  client.findProxy = (_) => 'DIRECT';
  var opened = false;
  client.connectionFactory = (uri, _, _) async {
    if (opened ||
        uri.host != url.host ||
        uri.port != url.port ||
        uri.scheme != 'http') {
      throw const HttpException('Unexpected LAN redirect');
    }
    opened = true;
    return Socket.startConnect(InternetAddress(url.host), url.port);
  };
  try {
    return await connectRelay(url, const [], client: client, timeout: limit);
  } finally {
    client.close(force: true);
  }
}

/// 按线路连中转（docs/mobile-app.md §20）：正式站按 CDN → 直连 → IP 依次试，每档最多等 8 秒；别的地址直接连
Future<RelaySocket> connectRouted(
  Uri url,
  List<String> protocols, {
  RouteState? route,
}) {
  if (protocols.isEmpty && url.path.startsWith('/lan/')) {
    return _connectLan(url);
  }
  if (!isOfficialHost(url.host)) return connectRelay(url, protocols);
  return (route ?? appRoute).run((tier) async {
    final client = clientFor(tier)..connectionTimeout = tierTimeout;
    try {
      return await connectRelay(
        tierUrl(url, tier),
        protocols,
        client: client,
        tier: tier,
        timeout: tierTimeout,
      );
    } finally {
      // 升级后的连接已经从 HttpClient 拿出来了，关掉 HttpClient 不影响它
      client.close();
    }
  }, realtime: true);
}
