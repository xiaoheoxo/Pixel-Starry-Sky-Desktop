// 配对过的一台电脑（同网页版 apps/mobile/src/connection/storage.ts 的 Pairing）。
// App 里整份存在系统钥匙串 / Keystore（storage.dart），手机长期私钥也在里面。
import '../link/link.dart';

/// 扫码、存储和加密 hello 共用同一条规则，只允许电脑端的私网 IPv4 监听地址。
Uri? lanEndpoint(Object? value) {
  if (value is! String) return null;
  final match = RegExp(r'^ws://((?:[0-9]{1,3}\.){3}[0-9]{1,3}):47836/lan$')
      .firstMatch(value);
  if (match == null) return null;
  final ip = match[1]!.split('.').map(int.parse).toList();
  if (ip.any((n) => n > 255) || ip.join('.') != match[1]) return null;
  if (ip[0] != 10 &&
      !(ip[0] == 192 && ip[1] == 168) &&
      !(ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31)) {
    return null;
  }
  return Uri.parse(value);
}

enum PairingStatus {
  /// 等电脑上确认
  pending,

  /// 已配对
  paired,

  /// 被电脑移除（或令牌作废）：停止重连，提示重新配对
  removed;

  static PairingStatus parse(Object? v) => switch (v) {
    'paired' => paired,
    'removed' => removed,
    _ => pending,
  };
}

class Pairing {
  const Pairing({
    required this.deviceId,
    required this.token,
    required this.desktopId,
    required this.desktopName,
    required this.origin,
    this.relay,
    this.node,
    this.lanOnly = false,
    this.preferLan = false,
    this.lan,
    required this.desktopKey,
    required this.fingerprint,
    required this.phoneKey,
    required this.pairedAt,
    required this.status,
    this.request,
  });

  /// 云端分配的设备 ID（中转上的手机 ID）
  final String deviceId;

  /// 设备令牌（只能用于中转）
  final String token;
  final bool lanOnly;
  final bool preferLan;
  final String? lan;

  Uri? get directUrl {
    final endpoint = lanEndpoint(lan);
    if (endpoint == null ||
        !RegExp(r'^[a-zA-Z0-9_-]{1,64}$').hasMatch(deviceId)) {
      return null;
    }
    return endpoint.replace(path: '/lan/$deviceId');
  }

  final String desktopId;
  final String desktopName;

  /// 主站（https://…）：兑换配对码、列中转节点都在这里；没跟随节点时实时连接也连它
  final String origin;

  /// 二维码里的中转地址（只记下来，连哪里看 [node] 和 [origin]）
  final String? relay;

  /// 跟随的中转节点（主站 /v1/bridge/nodes 列出的、二维码里给的）
  final String? node;

  /// 电脑长期公钥（base64url）和指纹
  final String desktopKey;
  final String fingerprint;

  /// 手机长期私钥（base64url）
  final String phoneKey;
  final int pairedAt;
  final PairingStatus status;

  /// 等确认时要发给电脑的配对请求（电脑每次上线都再发一次）；确认后清掉
  final PairRequest? request;

  /// 实时连接的地址（同网页版 link.ts 的 relayUrl）
  Uri get relayUrl {
    if (lanOnly) return directUrl!;
    final node = this.node;
    final base = node != null ? Uri.parse(node) : originRelay(origin);
    return base.replace(queryParameters: {'role': 'phone'});
  }

  Pairing copyWith({
    PairingStatus? status,
    bool clearRequest = false,
    bool? preferLan,
    String? lan,
    bool clearLan = false,
  }) => Pairing(
    lanOnly: lanOnly,
    preferLan: preferLan ?? this.preferLan,
    lan: clearLan ? null : lan ?? this.lan,
    deviceId: deviceId,
    token: token,
    desktopId: desktopId,
    desktopName: desktopName,
    origin: origin,
    relay: relay,
    node: node,
    desktopKey: desktopKey,
    fingerprint: fingerprint,
    phoneKey: phoneKey,
    pairedAt: pairedAt,
    status: status ?? this.status,
    request: clearRequest ? null : request,
  );

  Map<String, Object?> toJson() => {
    'deviceId': deviceId,
    'token': token,
    if (lanOnly) 'lanOnly': true,
    if (preferLan) 'preferLan': true,
    if (lan != null) 'lan': lan,
    'desktopId': desktopId,
    'desktopName': desktopName,
    'origin': origin,
    if (relay != null) 'relay': relay,
    if (node != null) 'node': node,
    'desktopKey': desktopKey,
    'fingerprint': fingerprint,
    'phoneKey': phoneKey,
    'pairedAt': pairedAt,
    'status': status.name,
    if (request != null) 'request': request!.toJson(),
  };

  /// 存储里读出来的；缺关键字段返回 null（丢掉这条）
  static Pairing? fromJson(Object? raw) {
    if (raw is! Map) return null;
    String? s(String k) => raw[k] is String ? raw[k] as String : null;
    final deviceId = s('deviceId'), token = s('token');
    final desktopId = s('desktopId'), origin = s('origin');
    final desktopKey = s('desktopKey'), phoneKey = s('phoneKey');
    if (deviceId == null ||
        token == null ||
        desktopId == null ||
        origin == null ||
        desktopKey == null ||
        phoneKey == null) {
      return null;
    }
    final lan = lanEndpoint(s('lan'))?.toString();
    final lanOnly = raw['lanOnly'] == true;
    if (lanOnly &&
        (lan == null || !RegExp(r'^lan-[A-F0-9]{16}$').hasMatch(deviceId))) {
      return null;
    }
    final req = raw['request'];
    return Pairing(
      lanOnly: lanOnly,
      preferLan: raw['preferLan'] == true,
      lan: lan,
      deviceId: deviceId,
      token: token,
      desktopId: desktopId,
      desktopName: s('desktopName') ?? '',
      origin: origin,
      relay: s('relay'),
      node: s('node'),
      desktopKey: desktopKey,
      fingerprint: s('fingerprint') ?? '',
      phoneKey: phoneKey,
      pairedAt: raw['pairedAt'] is num ? (raw['pairedAt'] as num).toInt() : 0,
      status: PairingStatus.parse(raw['status']),
      request:
          req is Map &&
              req['key'] is String &&
              req['name'] is String &&
              req['mac'] is String
          ? PairRequest(
              key: req['key'] as String,
              name: req['name'] as String,
              mac: req['mac'] as String,
            )
          : null,
    );
  }
}

/// 主站地址（https://host）对应的中转地址：wss://host/v1/bridge/ws（正式站走哪个域名由 route.dart 按线路定，§20）
Uri originRelay(String origin) {
  final o = Uri.parse(origin);
  return o.replace(
    scheme: o.scheme == 'https' ? 'wss' : 'ws',
    path: '/v1/bridge/ws',
  );
}
