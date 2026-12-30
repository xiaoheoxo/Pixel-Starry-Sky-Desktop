import 'dart:async';
import 'dart:io';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pixelsky_app/connection/desktop_link.dart';
import 'package:pixelsky_app/connection/pairing.dart';
import 'package:pixelsky_app/connection/route.dart';
import 'package:pixelsky_app/connection/socket.dart';
import 'package:pixelsky_app/link/link.dart';

import 'desktop_link_test.dart' show Harness, pendingPairing;
import 'fake_desktop.dart';

class _Socket extends FakeSocket implements RoutedRelaySocket {
  _Socket(super.desktop, this.tier);
  @override
  final RouteTier? tier;
}

DesktopLink _connect(Pairing p, SocketFactory connect) => DesktopLink(
  p,
  LinkHooks(onState: (_) {}, onEvent: (_, _) {}, onPairing: (_) {}),
  connect: connect,
);

void main() {
  test('本机 WebSocket 握手先失败再成功，socket 保留直连档位，不跟随全局偏好', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final clients = List.generate(2, (_) {
      final client = HttpClient();
      client.findProxy = (_) => 'DIRECT';
      client.connectionFactory = (_, _, _) =>
          Socket.startConnect(server.address, server.port);
      return client;
    });
    final route = RouteState();
    final hosts = <String>[];
    final peers = <WebSocket>[];
    server.listen((req) async {
      hosts.add(req.headers.host!);
      if (hosts.length == 1) {
        req.response.statusCode = HttpStatus.upgradeRequired;
        await req.response.close();
        return;
      }
      peers.add(await WebSocketTransformer.upgrade(req));
    });
    try {
      final ws = await HttpOverrides.runZoned(
        () => connectRouted(
          Uri.parse('ws://$cdnHost/v1/bridge/ws'),
          [],
          route: route,
        ),
        createHttpClient: (_) => clients.removeAt(0),
      );
      expect(hosts, [cdnHost, directHost]);
      route.succeeded(RouteTier.ip, realtime: false);
      expect(route.current, RouteTier.ip);
      expect((ws as RoutedRelaySocket).tier, RouteTier.direct);
      ws.close();
    } finally {
      route.dispose();
      for (final peer in peers) {
        unawaited(peer.close());
      }
      for (final client in clients) {
        client.close(force: true);
      }
      await server.close(force: true);
    }
  });

  test('区分实测档位、配对节点、自定义中转和未知线路，断线后无当前线路', () {
    fakeAsync((async) {
      final d = FakeDesktop(secret: newPairingSecret());
      for (final (tier, node, expected) in [
        (RouteTier.cdn, null, LinkRoute.cdn),
        (RouteTier.direct, null, LinkRoute.direct),
        (RouteTier.ip, null, LinkRoute.ip),
        (null, 'wss://node.example/ws', LinkRoute.node),
        (null, null, LinkRoute.custom),
        (null, null, LinkRoute.unknown),
      ]) {
        final p = Pairing.fromJson({
          ...pendingPairing(d).toJson(),
          'node': node,
        })!;
        final socket = expected == LinkRoute.unknown
            ? FakeSocket(d)
            : _Socket(d, tier);
        final link = _connect(p, (_, _) async => socket)..start();
        async.elapse(Duration.zero);
        expect(link.health.route, expected);
        expect(link.health.lastContact, isNull);
        socket.drop(1006, 'wss://host/?token=private');
        async.elapse(Duration.zero);
        expect(link.health.route, isNull);
        expect(link.health.failure?.code, 1006);
        expect(link.health.failure?.reason, LinkFailure.relayClosed);
        link.stop();
      }
    });
  });

  test('按中转关闭码和已知连接错误分类，不把同一手机重复连接当作其他设备接管', () {
    fakeAsync((async) {
      final d = FakeDesktop(secret: newPairingSecret());
      final link = Harness(d, pendingPairing(d)).link..start();
      async.elapse(Duration.zero);
      for (final (code, reason, failure) in [
        (4000, 'replaced', LinkFailure.duplicate),
        (4008, 'rate limited', LinkFailure.rateLimited),
        (4009, 'slow consumer', LinkFailure.slowConsumer),
        (1001, 'ping timeout', LinkFailure.heartbeat),
        (0, 'Connection reset by peer', LinkFailure.reset),
      ]) {
        d.socket!.drop(code, reason);
        async.elapse(Duration.zero);
        expect(link.state, LinkState.offline);
        expect(link.health.failure?.reason, failure);
        async.elapse(const Duration(seconds: 2));
        expect(link.state, LinkState.ready);
      }
      link.stop();
    });
  });

  test('只更新电脑成功通信时间，排除中转心跳、出错调用和断线取消的请求', () {
    fakeAsync((async) {
      final desktop = FakeDesktop(secret: newPairingSecret());
      final link = Harness(desktop, pendingPairing(desktop)).link..start();
      async.elapse(Duration.zero);
      final first = link.health.lastContact!;
      async.elapse(const Duration(seconds: 1));
      desktop.tick();
      desktop.replies['denied'] = () =>
          throw const LinkException('MOBILE_FORBIDDEN');
      link.call('denied').catchError((Object _) => null);
      async.elapse(Duration.zero);
      expect(link.health.lastContact, first);
      expect(link.health.failure?.reason, LinkFailure.forbidden);
      desktop.event('engine:event', {'kind': 'projects', 'projects': []});
      async.elapse(Duration.zero);
      expect(link.health.lastContact, first.add(const Duration(seconds: 1)));
      async.elapse(const Duration(seconds: 2));
      link.call('engine:sessions');
      async.elapse(Duration.zero);
      final last = first.add(const Duration(seconds: 3));
      expect(link.health.lastContact, last);
      link.call('slow').catchError((Object _) => null);
      async.elapse(const Duration(seconds: 1));
      desktop.goOffline();
      async.elapse(Duration.zero);
      expect(link.health.lastContact, last);
      expect(link.health.failure?.reason, LinkFailure.desktopOffline);
      desktop.online = true;
      link.retryNow();
      async.elapse(Duration.zero);
      expect(link.state, LinkState.ready);
      expect(link.health.lastContact!.isAfter(last), isTrue);
      expect(link.health.failure?.reason, LinkFailure.desktopOffline);
      link.stop();
    });
  });

  test('首连失败后继续退避，立即重试成功后取消原定时器，顶替后前台探测和普通重试都不抢占', () {
    fakeAsync((async) {
      final d = FakeDesktop(secret: newPairingSecret());
      var calls = 0;
      final p = Pairing.fromJson({
        ...pendingPairing(d).toJson(),
        'origin': 'https://$cdnHost',
      })!;
      final link = _connect(p, (url, protocols) async {
        if (++calls <= 2) throw TimeoutException('sensitive text');
        return d.accept(url, protocols);
      })..start();
      async.elapse(Duration.zero);
      expect(link.health.failure?.reason, LinkFailure.relayTimeout);
      expect(link.health.lastContact, isNull);
      async.elapse(const Duration(milliseconds: 1250));
      expect(link.retries, 2);
      expect(link.retryAt, isNotNull);
      link.retryNow();
      async.elapse(const Duration(seconds: 5));
      expect(link.state, LinkState.ready);
      expect(calls, 3);
      link.call('engine:sessions');
      async.elapse(Duration.zero);
      link.rerouteWhenIdle();
      d.socket!.drop(closeReplaced);
      async.elapse(Duration.zero);
      link.retryNow();
      link.wake();
      link.rerouteWhenIdle();
      async.elapse(const Duration(minutes: 3));
      expect(link.state, LinkState.replaced);
      expect(link.health.failure?.reason, LinkFailure.replaced);
      expect(link.retryAt, isNull);
      expect(calls, 3);
      link.stop();
    });
  });
}
