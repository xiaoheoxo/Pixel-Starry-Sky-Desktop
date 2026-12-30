import 'dart:async';
import 'dart:typed_data';

import '../link/link.dart';
import 'pairing.dart';
import 'socket.dart';

/// 用现有配对密钥核对电脑。握手完成前，已有中转连接继续处理请求。
class LanTrial implements RelaySocket {
  LanTrial._(this._socket);
  final RelaySocket _socket;
  late final HandshakeResult keys;
  void Function(Object)? _message;
  void Function(int?, String?)? _done;
  bool closed = false;

  static Future<LanTrial> open(Pairing pairing, SocketFactory connect) async {
    final socket = await connect(pairing.directUrl!, const []);
    final trial = LanTrial._(socket);
    final ready = Completer<HandshakeResult>();
    try {
      final handshake = Initiator(
        local: keypairFrom(fromBase64Url(pairing.phoneKey)),
        remote: fromBase64Url(pairing.desktopKey),
        prologue: prologue,
      );
      final first = handshake.writeMessage1();
      socket.listen(
        (data) {
          if (ready.isCompleted) {
            trial._message?.call(data);
            return;
          }
          if (data is! Uint8List) return;
          try {
            final frame = decodeFrame(data);
            if (frame.type != FrameType.handshake2) {
              throw const LinkException('LAN_HANDSHAKE');
            }
            ready.complete(handshake.readMessage2(frame.body).result);
          } catch (e) {
            ready.completeError(e);
          }
        },
        onDone: (code, reason) {
          trial.closed = true;
          if (!ready.isCompleted) {
            ready.completeError(const LinkException('LAN_CLOSED'));
          }
          trial._done?.call(code, reason);
        },
      );
      socket.send(encodeFrame(FrameType.handshake1, first));
      trial.keys = await ready.future.timeout(
        const Duration(milliseconds: 1800),
      );
      return trial;
    } catch (_) {
      trial.close();
      rethrow;
    }
  }

  @override
  void listen(
    void Function(Object) onMessage, {
    required void Function(int?, String?) onDone,
  }) {
    _message = onMessage;
    _done = onDone;
  }

  @override
  void send(Object data) => _socket.send(data);
  @override
  void close() {
    closed = true;
    _socket.close();
  }
}
