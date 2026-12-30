import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pixelsky_app/connection/connections.dart';
import 'package:pixelsky_app/connection/desktop_link.dart';
import 'package:pixelsky_app/connection/offer.dart';
import 'package:pixelsky_app/connection/pair.dart';
import 'package:pixelsky_app/connection/pairing.dart';
import 'package:pixelsky_app/connection/socket.dart';
import 'package:pixelsky_app/connection/storage.dart';
import 'package:pixelsky_app/data/desktop_lists.dart';
import 'package:pixelsky_app/link/link.dart';

import 'desktop_link_test.dart' show pendingPairing;
import 'fake_desktop.dart';

class _NoCloud implements BridgeApi {
  @override
  Future<Object?> getJson(Uri url) => throw StateError('unexpected GET');
  @override
  Future<({int status, Object? body})> postJson(Uri url, Object body) =>
      throw StateError('unexpected POST');
}

const endpoint = 'ws://192.168.1.15:47836/lan';

Pairing _local(FakeDesktop d, {bool pending = false}) {
  final p = pendingPairing(d);
  final key = fromBase64Url(p.request!.key);
  return Pairing(
    deviceId: 'lan-${fingerprint(key).replaceAll('·', '')}',
    token: '',
    desktopId: p.desktopId,
    desktopName: p.desktopName,
    origin: '',
    lanOnly: true,
    lan: endpoint,
    desktopKey: p.desktopKey,
    fingerprint: p.fingerprint,
    phoneKey: p.phoneKey,
    pairedAt: 0,
    status: pending ? PairingStatus.pending : PairingStatus.paired,
    request: pending ? p.request : null,
  );
}

void main() {
  test('重新扫码失败或取消不清除旧配对和未发送草稿，加密 hello 成功才替换', () {
    fakeAsync((time) {
      final d = FakeDesktop(secret: newPairingSecret());
      final original = pendingPairing(d);
      d.known.add(original.request!.key);
      final cloud = original.copyWith(
        status: PairingStatus.paired,
        clearRequest: true,
      );
      final store = MemoryPairingStore([cloud]);
      var offline = true;
      final c = Connections(
        store: store,
        connect: (url, protocols) async {
          if (protocols.isEmpty && offline) {
            throw const SocketException('offline');
          }
          return d.accept(url, protocols);
        },
      );
      c.load();
      time.elapse(const Duration(seconds: 1));
      final lists = DesktopLists(c);
      time.flushMicrotasks();
      final draft = lists.drafts.open(cloud.deviceId, 's1')..text = '未发草稿';
      void checkOld() {
        expect(c.active?.deviceId, cloud.deviceId);
        expect(c.state(cloud.deviceId), LinkState.ready);
        expect(draft.removed, isFalse);
        expect(draft.text, '未发草稿');
        late List<Pairing> saved;
        store.load().then((v) => saved = v);
        time.flushMicrotasks();
        expect(saved.single.deviceId, cloud.deviceId);
      }

      final failed = _local(d, pending: true);
      c.add(failed);
      time.elapse(const Duration(milliseconds: 100));
      expect(c.state(failed.deviceId), LinkState.offline);
      expect(
        c.link(failed.deviceId)!.health.failure?.reason,
        LinkFailure.lanUnavailable,
      );
      checkOld();
      c.cancelReplacement(failed);
      expect(c.link(failed.deviceId), isNull);
      offline = false;
      d.reject = true;
      final denied = _local(d, pending: true);
      c.add(denied);
      time.elapse(const Duration(milliseconds: 100));
      expect(c.state(denied.deviceId), LinkState.removed);
      checkOld();
      d.reject = false;
      d.silentHandshake = true;
      final next = _local(d, pending: true);
      c.add(next);
      time.elapse(const Duration(milliseconds: 100));
      expect(c.state(next.deviceId), LinkState.handshaking);
      checkOld();
      d.silentHandshake = false;
      d.socket!.drop(1006);
      time.elapse(const Duration(seconds: 2));
      expect(c.state(next.deviceId), LinkState.ready);
      expect(c.active?.deviceId, next.deviceId);
      expect(c.link(cloud.deviceId), isNull);
      expect(c.pairings.single.status, PairingStatus.paired);
      c.cancelReplacement(next);
      expect(c.state(next.deviceId), LinkState.ready);
      lists.drafts.close(draft);
      lists.dispose();
      c.dispose();
    });
  });

  test('仅局域网未知配对不会删除或快速重连，三次重试后可手动恢复', () {
    fakeAsync((time) {
      final d = FakeDesktop(secret: newPairingSecret());
      final p = _local(d);
      final c = Connections(store: MemoryPairingStore([p]), connect: d.accept);
      c.load();
      time.elapse(const Duration(seconds: 59));
      final link = c.link(p.deviceId)!;
      expect(link.state, LinkState.unrecognized);
      expect(d.sockets.length, 1);
      expect(d.socket!.closed, isTrue);
      time.elapse(const Duration(minutes: 8));
      expect(d.sockets.length, 4);
      expect(c.active!.status, PairingStatus.paired);
      expect(link.retryAt, isNull);
      d.known.add(
        toBase64Url(keypairFrom(fromBase64Url(p.phoneKey)).publicKey),
      );
      link.retryNow();
      time.flushMicrotasks();
      expect(link.state, LinkState.ready);
      d.socket!.drop(closeUnauthorized);
      time.flushMicrotasks();
      expect(link.health.failure?.reason, LinkFailure.lanClosed);
      expect(c.active!.status, PairingStatus.paired);
      c.dispose();
    });
  });

  test('仅局域网连接超时单独记录', () {
    fakeAsync((time) {
      final p = _local(FakeDesktop(secret: newPairingSecret()));
      final c = Connections(
        store: MemoryPairingStore([p]),
        connect: (_, _) async => throw TimeoutException('LAN'),
      );
      c.load();
      time.flushMicrotasks();
      expect(
        c.link(p.deviceId)!.health.failure?.reason,
        LinkFailure.lanTimeout,
      );
      c.dispose();
    });
  });
  test('仅接受固定路径和端口的私网 IPv4 地址', () {
    for (final host in [
      '192.168.0.3',
      '10.1.0.1',
      '172.16.0.2',
      '172.31.5.254',
    ]) {
      expect(lanEndpoint('ws://$host:47836/lan'), isNotNull);
    }
    for (final value in [
      'ws://127.0.0.1:47836/lan',
      'ws://8.8.8.8:47836/lan',
      'ws://172.32.0.1:47836/lan',
      'ws://192.168.0.999:47836/lan',
      'ws://192.168.0.1:80/lan',
      '$endpoint?token=x',
      '$endpoint/other',
    ]) {
      expect(lanEndpoint(value), isNull);
    }
  });

  test('电脑后开直连时从前台心跳获取地址，保留同一配对和权限', () {
    fakeAsync((time) {
      final d = FakeDesktop(secret: newPairingSecret());
      final pending = pendingPairing(d);
      d.known.add(pending.request!.key);
      final p = pending.copyWith(
        status: PairingStatus.paired,
        clearRequest: true,
      );
      final routes = <String>[];
      final link = DesktopLink(
        p,
        LinkHooks(onState: (_) {}, onPairing: (_) {}, onEvent: (_, _) {}),
        connect: (url, protocols) async {
          routes.add(url.host);
          return d.accept(url, protocols);
        },
      );
      link.start();
      time.elapse(const Duration(seconds: 1));
      link.setPreferLan(true);
      time.elapse(const Duration(seconds: 1));
      expect(link.pairing.lan, isNull);
      d.replies['away'] = () => {'lanEndpoint': endpoint};
      link.away(false);
      time.elapse(const Duration(seconds: 1));
      expect(link.pairing.lan, endpoint);
      expect(routes.length, 1);
      time.elapse(const Duration(seconds: 4));
      expect(routes.last, '192.168.1.15');
      expect(link.state, LinkState.ready);
      expect(link.health.route, LinkRoute.lan);
      final saved = Pairing.fromJson(link.pairing.toJson())!;
      expect(saved.preferLan, isTrue);
      expect(saved.deviceId, p.deviceId);
      expect(saved.token, p.token);
      link.setPreferLan(false);
      time.elapse(const Duration(seconds: 4));
      expect(routes.last, routes.first);
      link.stop();
    });
  });
  test('已有云配对只向中转发送令牌，局域网失败回退，空闲后自动切回', () {
    fakeAsync((time) {
      final desktop = FakeDesktop(secret: newPairingSecret());
      final pending = pendingPairing(desktop);
      desktop.known.add(pending.request!.key);
      final p = pending.copyWith(
        status: PairingStatus.paired,
        clearRequest: true,
        preferLan: true,
        lan: endpoint,
      );
      final routes = <bool>[];
      var reachable = false;
      final link = DesktopLink(
        p,
        LinkHooks(onState: (_) {}, onPairing: (_) {}, onEvent: (_, _) {}),
        connect: (url, protocols) async {
          final direct = url.host == '192.168.1.15';
          routes.add(direct);
          expect(protocols, direct ? isEmpty : bridgeProtocols('t'));
          if (direct && !reachable) throw const SocketException('offline');
          return desktop.accept(url, protocols);
        },
      );
      link.start();
      time.elapse(const Duration(seconds: 1));
      expect(link.state, LinkState.ready);
      expect(routes, [true, false]);
      reachable = true;
      time.elapse(const Duration(seconds: 46));
      expect(link.health.route, LinkRoute.lan);
      expect(link.state, LinkState.ready);
      desktop.socket!.drop(closeUnauthorized);
      time.elapse(const Duration(seconds: 1));
      expect(link.state, LinkState.ready);
      expect(routes, [true, false, true, false]);
      link.setPreferLan(false);
      time.elapse(const Duration(minutes: 1));
      expect(routes.length, 4);
      link.stop();
    });
  });

  test('局域网地址换成别的电脑时保留已认证的中转连接', () {
    fakeAsync((time) {
      final desktop = FakeDesktop(secret: newPairingSecret());
      final other = FakeDesktop(secret: newPairingSecret());
      final pending = pendingPairing(desktop);
      desktop.known.add(pending.request!.key);
      other.known.add(pending.request!.key);
      final link = DesktopLink(
        pending.copyWith(
          status: PairingStatus.paired,
          clearRequest: true,
          lan: endpoint,
        ),
        LinkHooks(onState: (_) {}, onPairing: (_) {}, onEvent: (_, _) {}),
        connect: (url, protocols) =>
            (url.host == '192.168.1.15' ? other : desktop).accept(
              url,
              protocols,
            ),
      );
      link.start();
      time.elapse(const Duration(seconds: 1));
      final relay = desktop.socket!;
      link.setPreferLan(true);
      time.elapse(const Duration(seconds: 6));
      expect(other.handshakes, 1);
      expect(other.socket!.closed, isTrue);
      expect(other.calls, isEmpty);
      expect(relay.closed, isFalse);
      expect(link.state, LinkState.ready);
      expect(link.health.route, isNot(LinkRoute.lan));
      link.stop();
    });
  });

  test('无云端真实 WebSocket 等待确认时断线恢复、保存重连、加密撤销', () async {
    final process = await Process.start('node', [
      '../../scripts/app-interop/run.mjs',
      '--lan',
      '--interrupt-pairing',
    ]);
    final errors = process.stderr.transform(utf8.decoder).join();
    addTearDown(() async {
      await process.stdin.close();
      final code = await process.exitCode.timeout(
        const Duration(seconds: 10),
        onTimeout: () {
          process.kill();
          return -1;
        },
      );
      expect(code, 0, reason: await errors);
    });
    final line = await process.stdout
        .transform(utf8.decoder)
        .transform(const LineSplitter())
        .first
        .timeout(const Duration(seconds: 12));
    final data = jsonDecode(line) as Map;
    final local = Uri.parse(data['endpoint'] as String);
    expect(local.host, '127.0.0.1');
    final offer = parseOffer(data['offer'] as String);
    var pairing = await pairWithOffer(offer, 'LAN phone', _NoCloud());
    expect(pairing.lanOnly, isTrue);
    expect(pairing.token, isEmpty);
    for (var i = 0; i < 2; i++) {
      final ready = Completer<void>();
      final removed = Completer<void>();
      final states = <LinkState>[];
      final link = DesktopLink(
        pairing,
        LinkHooks(
          onPairing: (p) => pairing = p,
          onState: (state) {
            states.add(state);
            if (state == LinkState.removed && !removed.isCompleted) {
              removed.complete();
            }
            if (state == LinkState.ready && !ready.isCompleted) {
              ready.complete();
            }
          },
          onEvent: (_, _) {},
        ),
        connect: (url, protocols) {
          expect(protocols, isEmpty);
          expect(url.host, '192.168.1.15');
          return connectRouted(
            url.replace(host: local.host, port: local.port),
            protocols,
          );
        },
      );
      try {
        link.start();
        await ready.future.timeout(
          const Duration(seconds: 6),
          onTimeout: () => fail('state ${link.state} / ${link.health.failure}'),
        );
        expect(link.health.route, LinkRoute.lan);
        expect(link.hello?.access, 'act');
        expect(await link.call('engine:sessions', []), isNotEmpty);
        pairing = Pairing.fromJson(pairing.toJson())!;
        expect(pairing.status, PairingStatus.paired);
        if (i == 0) {
          expect(
            states,
            containsAllInOrder([
              LinkState.waitingConfirm,
              LinkState.offline,
              LinkState.ready,
            ]),
          );
        } else {
          process.stdin.writeln('revoke');
          await removed.future.timeout(const Duration(seconds: 3));
          expect(pairing.status, PairingStatus.removed);
          expect(link.retryAt, isNull);
        }
      } finally {
        link.stop();
      }
    }
  });
}
