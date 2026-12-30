// 连接详情（docs/mobile-app.md §30）：固定到打开时选的电脑，只读本次启动以来的实测记录。
import 'package:material_ui/material_ui.dart';

import '../../app/log.dart';
import '../../app/scope.dart';
import '../../connection/desktop_link.dart';
import '../../i18n/i18n.dart';
import '../../ui/theme/tokens.dart';
import '../../ui/widgets.dart';
import '../pairing/texts.dart';
import '../session/approval_card.dart' show confirm;

void openConnectionDetails(BuildContext context, String deviceId) =>
    Navigator.of(context).push(
      MaterialPageRoute<void>(builder: (_) => _ConnectionDetails(deviceId)),
    );

String connectionRouteText(LinkRoute? route) => switch (route) {
  null => L('未连接中转', 'Not connected to a relay'),
  LinkRoute.cdn => 'CDN',
  LinkRoute.direct => L('直连', 'Direct'),
  LinkRoute.ip => L('IP 直连', 'Direct IP'),
  LinkRoute.node => L('配对指定的中转节点', 'Paired relay node'),
  LinkRoute.custom => L('自定义中转地址', 'Custom relay address'),
  LinkRoute.unknown => L('无法确认', 'Unknown'),
};

String _reason(LinkFailure reason) => switch (reason) {
  LinkFailure.relayUnavailable => L('连不上中转', 'Could not reach the relay'),
  LinkFailure.relayTimeout => L('连接中转超时', 'Relay connection timed out'),
  LinkFailure.relayTls => L('中转的 TLS 握手失败', 'Relay TLS handshake failed'),
  LinkFailure.relayUpgrade => L('未能建立实时连接', 'WebSocket connection failed'),
  LinkFailure.relayClosed => L('中转连接已断开', 'Relay connection closed'),
  LinkFailure.duplicate => L(
    '这部手机建立了另一条连接',
    'This phone opened another connection',
  ),
  LinkFailure.rateLimited => L('发送过快，中转已限速', 'Relay rate limit reached'),
  LinkFailure.slowConsumer => L(
    '接收过慢，中转队列已满',
    'Relay queue full because the receiver was too slow',
  ),
  LinkFailure.reset => L('对方重置了连接', 'Connection reset by peer'),
  LinkFailure.heartbeat => L('中转心跳超时', 'Relay heartbeat timed out'),
  LinkFailure.desktopOffline => L('电脑不在线', 'Computer offline'),
  LinkFailure.handshake => L('建立加密连接失败', 'Encrypted connection failed'),
  LinkFailure.handshakeTimeout => L(
    '建立加密连接超时',
    'Encryption handshake timed out',
  ),
  LinkFailure.probe => L(
    '未能确认电脑连接',
    'Could not verify the computer connection',
  ),
  LinkFailure.unrecognized => L('电脑找不到配对记录', 'Pairing not recognized'),
  LinkFailure.incompatible => L('电脑与手机版本不兼容', 'Incompatible app versions'),
  LinkFailure.removed => L('配对被移除或拒绝', 'Pairing removed or rejected'),
  LinkFailure.replaced => L('另一台设备已接管连接', 'Another device took over'),
  LinkFailure.requestTimeout => L('等待电脑回应超时', 'Computer response timed out'),
  LinkFailure.forbidden => L('当前权限不允许此操作', 'Permission denied'),
  LinkFailure.request => L('电脑请求失败', 'Request to computer failed'),
};

class _ConnectionDetails extends StatefulWidget {
  const _ConnectionDetails(this.deviceId);
  final String deviceId;

  @override
  State<_ConnectionDetails> createState() => _ConnectionDetailsState();
}

class _ConnectionDetailsState extends State<_ConnectionDetails> {
  bool _syncing = false;

  Future<void> _sync(DesktopLink link) async {
    final s = AppScope.read(context);
    final id = widget.deviceId;
    if (_syncing ||
        link.state != LinkState.ready ||
        s.connections.link(id) != link) {
      return;
    }
    setState(() => _syncing = true);
    final hello = link.hello;
    var ok = false;
    try {
      ok = await s.lists.verifySessions(id) != null;
    } catch (_) {
      // 错误原文可能含项目路径，详情页只显示连接层归类后的原因。
    }
    if (!mounted) return;
    setState(() => _syncing = false);
    if (link.state != LinkState.ready ||
        link.hello != hello ||
        s.connections.link(id) != link) {
      return;
    }
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text(
            ok
                ? L('会话列表已同步', 'Conversation list synced')
                : L('未能确认最新列表，请重试', 'Could not verify the list. Try again.'),
          ),
        ),
      );
  }

  Future<void> _reconnect(DesktopLink link) async {
    final ok = await confirm(
      context,
      L(
        '重新连接可能会断开另一台设备。仍要连接「${link.pairing.desktopName}」吗？',
        'Reconnecting may disconnect another device. Reconnect to “${link.pairing.desktopName}”?',
      ),
      ok: L('重新连接', 'Reconnect'),
    );
    if (!ok || !mounted || link.state != LinkState.replaced) return;
    final connections = AppScope.read(context).connections;
    if (connections.link(widget.deviceId) == link) {
      connections.reconnect(widget.deviceId);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    final id = widget.deviceId;
    final link = s.connections.link(id);
    return AppScreen(
      title: L('连接详情', 'Connection details'),
      leading: RoundIconButton(
        icon: Icons.arrow_back,
        tooltip: L('返回', 'Back'),
        onPressed: () => Navigator.of(context).pop(),
      ),
      body: link == null
          ? EmptyState(
              icon: Icons.computer,
              title: L('找不到这台电脑', 'Computer not found'),
            )
          : ListenableBuilder(
              listenable: Listenable.merge([s.lists, link.health]),
              builder: (context, _) {
                final c = context.colors;
                final state = link.state;
                final last = link.health.lastContact;
                final synced = s.lists.lastSyncOf(id);
                final failure = link.health.failure;
                final access = link.hello?.access == 'act'
                    ? L('可操作', 'Can control')
                    : L('只看', 'View only');
                return ListView(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
                  children: [
                    Section(
                      children: [
                        ListRow(
                          title: link.pairing.desktopName,
                          leading: Icon(Icons.computer, color: c.textMuted),
                          subtitle:
                              linkStateText(state) ??
                              L('已连接 · $access', 'Connected · $access'),
                        ),
                        ListRow(
                          title: L('当前线路', 'Current route'),
                          leading: Icon(
                            Icons.route_outlined,
                            color: c.textMuted,
                          ),
                          subtitle: connectionRouteText(link.health.route),
                        ),
                        if (state == LinkState.offline && link.retryAt != null)
                          ListRow(
                            title: L('下次自动重试', 'Next automatic retry'),
                            subtitle: L(
                              '${logTime(link.retryAt!)} · 第 ${link.retries} 次',
                              '${logTime(link.retryAt!)} · Attempt ${link.retries}',
                            ),
                          ),
                      ],
                    ),
                    Section(
                      title: L('本次启动以来', 'Since app launch'),
                      children: [
                        ListRow(
                          title: L('最近成功通信', 'Last successful contact'),
                          subtitle: last == null
                              ? L('暂无记录', 'No record')
                              : logTime(last),
                        ),
                        ListRow(
                          title: L('最近同步会话列表', 'Last conversation list sync'),
                          subtitle: synced == null
                              ? L('尚未同步', 'Not yet synced')
                              : s.lists.isCurrent(id)
                              ? logTime(synced)
                              : L(
                                  '${logTime(synced)} · 上次连接',
                                  '${logTime(synced)} · Previous connection',
                                ),
                        ),
                        ListRow(
                          title: L('最近断线或失败', 'Last disconnect or failure'),
                          subtitle: failure == null
                              ? L('暂无记录', 'No record')
                              : '${logTime(failure.at)} · ${_reason(failure.reason)}'
                                    '${failure.code == null ? '' : ' (${failure.code})'}',
                        ),
                      ],
                    ),
                    const SizedBox(height: 16),
                    if (state == LinkState.ready)
                      PrimaryButton(
                        label: L('同步列表', 'Sync list'),
                        onPressed: () => _sync(link),
                        busy: _syncing,
                      )
                    else if (state == LinkState.replaced)
                      PrimaryButton(
                        label: L('重新连接', 'Reconnect'),
                        onPressed: () => _reconnect(link),
                      )
                    else if (state == LinkState.offline ||
                        state == LinkState.desktopOffline ||
                        state == LinkState.unrecognized)
                      PrimaryButton(
                        label: L('立即重试', 'Retry now'),
                        onPressed: link.retryNow,
                      ),
                  ],
                );
              },
            ),
    );
  }
}
