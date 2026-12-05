// 手机看频道（第三批 C5，docs/mobile-app.md §15.6）：频道列表 → 时间线（成员头像、任务卡状态、图片点开看），
// 任务卡里的会话点了跳到会话页。第四批（§16.2）：团队频道按团队分组、团队收件箱、同意 / 拒绝队友派的活。
// 本机频道能操作（docs/ui/im-channel-ease.md §2 C）：底部输入框（@ 弹成员）、提案卡开工 / 回答 / 放弃、
// 流程卡暂停 / 继续 / 停止 / 合并回主目录、草稿里换执行人和审核人（可以几个）、交付通过 / 打回、步骤在问你时回答、
// 任务卡允许 / 拒绝 / 停止 / 重试；改标题、加删步骤到电脑上。
import 'dart:convert';

import 'package:material_ui/material_ui.dart';

import '../../app/scope.dart';
import '../../data/actions.dart';
import '../../data/channels.dart';
import '../../data/tasks.dart';
import '../../data/team_inbox.dart';
import '../../i18n/i18n.dart';
import '../../protocol/json.dart';
import '../../ui/markdown.dart';
import '../../ui/theme/tokens.dart';
import '../../ui/theme/type.dart';
import '../../ui/widgets.dart';
import '../session/session_screen.dart';
import 'inbox_screen.dart';
import '../settings/log_screen.dart' show showErrorSnack;

/// inbox：直接打开团队收件箱（点了团队提醒，§16.2）；channel：列表取到后直接打开这个频道（点了频道提醒）
void openChannels(
  BuildContext context,
  String deviceId, {
  bool inbox = false,
  String? channel,
}) {
  Navigator.of(context).push(
    MaterialPageRoute<void>(
      builder: (_) => ChannelsScreen(
        deviceId: deviceId,
        openInbox: inbox,
        openChannel: channel,
      ),
    ),
  );
}

/// 头像底色：成员自己设的，没有时按引擎（同电脑的引擎色）、再没有用灰
Color memberColor(AppColors c, ChannelMember? m) {
  final hex = m?.color;
  if (hex != null && RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(hex)) {
    return Color(int.parse('FF${hex.substring(1)}', radix: 16));
  }
  return switch (m?.engine) {
    'claude' => c.engineClaude,
    null => c.textSecondary,
    _ => c.accent,
  };
}

class MemberAvatar extends StatelessWidget {
  const MemberAvatar(this.member, {super.key, this.size = 32, this.fallback});
  final ChannelMember? member;
  final double size;

  /// 没有成员时头像上的字（频道名的第一个字）
  final String? fallback;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final text = member?.initial ?? fallback ?? '?';
    return Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: memberColor(c, member),
        borderRadius: BorderRadius.circular(size * 0.3),
      ),
      child: Text(
        text,
        style: TextStyle(
          color: Colors.white,
          fontSize: size * 0.42,
          fontWeight: FontWeight.w600,
        ),
      ),
    );
  }
}

class ChannelsScreen extends StatefulWidget {
  const ChannelsScreen({
    super.key,
    required this.deviceId,
    this.openInbox = false,
    this.openChannel,
  });
  final String deviceId;
  final bool openInbox;
  final String? openChannel;

  @override
  State<ChannelsScreen> createState() => _ChannelsScreenState();
}

class _ChannelsScreenState extends State<ChannelsScreen> {
  ChannelList? _list;
  TeamInbox? _inbox;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final connections = AppScope.read(context).connections;
    if (_list == null) {
      _list = ChannelList(connections, widget.deviceId);
      if (widget.openChannel != null) _list!.addListener(_openPending);
    }
    if (_inbox == null) {
      _inbox = TeamInbox(connections, widget.deviceId);
      if (widget.openInbox) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _openInbox();
        });
      }
    }
  }

  @override
  void dispose() {
    _list?.removeListener(_openPending);
    _list?.dispose();
    _inbox?.dispose();
    super.dispose();
  }

  /// 点了频道提醒：列表第一次取到后打开那个频道（找不到就停在列表）
  void _openPending() {
    final list = _list!;
    if (!list.loaded) return;
    list.removeListener(_openPending);
    final hit = list.channels.where((c) => c.id == widget.openChannel);
    if (hit.isEmpty || !mounted) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => ChannelScreen(
            deviceId: widget.deviceId,
            channel: hit.first,
            members: list.members,
          ),
        ),
      );
    });
  }

  void _openInbox() => Navigator.of(context).push(
    MaterialPageRoute<void>(
      builder: (_) => InboxScreen(
        deviceId: widget.deviceId,
        inbox: _inbox!,
        channels: _list!,
      ),
    ),
  );

  Widget _row(ChannelSummary ch) {
    final list = _list!;
    return _ChannelRow(
      channel: ch,
      author: list.members[ch.lastAuthor],
      onTap: () => Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => ChannelScreen(
            deviceId: widget.deviceId,
            channel: ch,
            members: list.members,
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final list = _list!;
    final pairing = AppScope.of(context).connections.pairings
        .where((p) => p.deviceId == widget.deviceId);
    final inbox = _inbox!;
    return ListenableBuilder(
      listenable: Listenable.merge([list, inbox]),
      builder: (context, _) => AppScreen(
        title: L('频道', 'Channels'),
        subtitle: pairing.isEmpty ? null : pairing.first.desktopName,
        leading: RoundIconButton(
          icon: Icons.arrow_back,
          tooltip: L('返回', 'Back'),
          onPressed: () => Navigator.of(context).pop(),
        ),
        body: !list.loaded
            ? const Center(child: CircularProgressIndicator(strokeWidth: 2))
            : list.error != null
            ? EmptyState(
                icon: Icons.forum_outlined,
                title: L('看不了频道', "Can't load channels"),
                body: actionError(list.error!),
              )
            : list.channels.isEmpty && !inbox.supported
            ? EmptyState(
                icon: Icons.forum_outlined,
                title: L('还没有频道', 'No channels yet'),
                body: L(
                  '在电脑上建一个频道，让几个 AI 一起干活，这里就能看到。',
                  'Create a channel on your computer and it shows up here.',
                ),
              )
            : RefreshIndicator(
                onRefresh: list.load,
                child: ListView(
                  padding: const EdgeInsets.fromLTRB(8, 4, 8, 32),
                  children: [
                    // 团队收件箱（§16.2）：电脑登录了、云端开了团队才有
                    if (inbox.supported)
                      ListRow(
                        title: L('通知', 'Inbox'),
                        subtitle: L(
                          '@ 你、等你同意、你要的活',
                          'Mentions, approvals, your requests',
                        ),
                        leading: Icon(
                          Icons.inbox_outlined,
                          color: c.textSecondary,
                        ),
                        trailing: inbox.unread > 0
                            ? _Count(inbox.unread)
                            : null,
                        onTap: _openInbox,
                      ),
                    for (final g in channelGroups(
                      list.channels,
                      list.teams,
                    )) ...[
                      // 只有本机频道时不写组名（和以前一样）
                      if (list.teams.isNotEmpty || g.teamId != null)
                        Padding(
                          padding: const EdgeInsets.fromLTRB(12, 16, 12, 4),
                          child: Text(
                            g.title,
                            style: TextStyle(
                              fontSize: Fs.meta,
                              fontWeight: FontWeight.w600,
                              color: c.textMuted,
                            ),
                          ),
                        ),
                      for (final ch in g.channels) _row(ch),
                    ],
                    if (list.channels.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.all(16),
                        child: Text(
                          L(
                            '本机频道能在这里发言、处理提案和任务 · 团队频道发消息请在电脑上',
                            'Post and handle work in local channels here — post to team channels on the computer',
                          ),
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            fontSize: Fs.meta,
                            color: c.textMuted,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
      ),
    );
  }
}

class _ChannelRow extends StatelessWidget {
  const _ChannelRow({
    required this.channel,
    required this.author,
    required this.onTap,
  });
  final ChannelSummary channel;
  final ChannelMember? author;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final last = channel.lastText;
    final who = author == null
        ? ''
        : author!.you
        ? L('我：', 'Me: ')
        : '${author!.name}：';
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(12),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 10),
        child: Row(
          children: [
            Opacity(
              opacity: channel.archived ? 0.5 : 1,
              child: MemberAvatar(
                null,
                size: 40,
                fallback: channel.name.isEmpty
                    ? '#'
                    : String.fromCharCode(channel.name.runes.first),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    channel.archived
                        ? L(
                            '${channel.name}（已归档）',
                            '${channel.name} (archived)',
                          )
                        : channel.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: Fs.prose,
                      fontWeight: FontWeight.w600,
                      color: c.text,
                    ),
                  ),
                  if (last != null)
                    Text(
                      '$who$last',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
                    ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Text(
                  ago(channel.lastAt),
                  style: TextStyle(fontSize: Fs.meta, color: c.textFaint),
                ),
                if (channel.unread > 0)
                  Container(
                    margin: const EdgeInsets.only(top: 4),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 6,
                      vertical: 1,
                    ),
                    decoration: BoxDecoration(
                      color: channel.mentioned ? c.danger : c.accent,
                      borderRadius: BorderRadius.circular(99),
                    ),
                    child: Text(
                      channel.unread > 99 ? '99+' : '${channel.unread}',
                      style: TextStyle(fontSize: Fs.meta, color: c.accentOn),
                    ),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class ChannelScreen extends StatefulWidget {
  const ChannelScreen({
    super.key,
    required this.deviceId,
    required this.channel,
    required this.members,
  });
  final String deviceId;
  final ChannelSummary channel;
  final Map<String, ChannelMember> members;

  @override
  State<ChannelScreen> createState() => _ChannelScreenState();
}

class _ChannelScreenState extends State<ChannelScreen> {
  ChannelTimeline? _timeline;
  final _scroll = ScrollController();

  @override
  void initState() {
    super.initState();
    // 倒着排：滑到「最后」是最早的，到了取更早的
    _scroll.addListener(() {
      final p = _scroll.position;
      if (p.pixels > p.maxScrollExtent - 400) _timeline?.loadOlder();
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _timeline ??= ChannelTimeline(
      AppScope.read(context).connections,
      widget.deviceId,
      widget.channel.id,
    );
  }

  @override
  void dispose() {
    _timeline?.dispose();
    _scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final t = _timeline!;
    return ListenableBuilder(
      listenable: t,
      builder: (context, _) => AppScreen(
        title: widget.channel.name,
        subtitle: L(
          '${widget.channel.memberIds.length} 个成员',
          '${widget.channel.memberIds.length} members',
        ),
        leading: RoundIconButton(
          icon: Icons.arrow_back,
          tooltip: L('返回', 'Back'),
          onPressed: () => Navigator.of(context).pop(),
        ),
        body: !t.loaded
            ? const Center(child: CircularProgressIndicator(strokeWidth: 2))
            : t.error != null
            ? EmptyState(
                icon: Icons.forum_outlined,
                title: L('看不了这个频道', "Can't load this channel"),
                body: actionError(t.error!),
              )
            : ListView(
                controller: _scroll,
                reverse: true,
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
                children: [
                  for (final e in t.entries.reversed)
                    _Entry(
                      entry: e,
                      members: widget.members,
                      onImage: (i) => _openImage(t, e, i),
                      onSession: (id) =>
                          openSession(context, widget.deviceId, id),
                      onApprove: (yes) => _approve(t, e, yes),
                      // 本机频道、能操作时卡片上才有按钮
                      act: _local && t.canAct ? _run : null,
                      timeline: t,
                    ),
                  if (t.loadingOlder)
                    const Padding(
                      padding: EdgeInsets.all(16),
                      child: Center(
                        child: CircularProgressIndicator(strokeWidth: 2),
                      ),
                    ),
                ],
              ),
        bottom: _local
            ? _ChannelComposer(
                timeline: t,
                memberIds: widget.channel.memberIds,
                members: widget.members,
                channelName: widget.channel.name,
              )
            : Container(
                width: double.infinity,
                padding: const EdgeInsets.symmetric(
                  vertical: 10,
                  horizontal: 16,
                ),
                color: c.bgSubtle,
                child: Text(
                  widget.channel.archived
                      ? L('频道已归档', 'This channel is archived')
                      : L(
                          '团队频道发消息请在电脑上',
                          'Post to team channels on the computer',
                        ),
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
                ),
              ),
      ),
    );
  }

  /// 本机、没归档的频道能在手机上操作
  bool get _local => !widget.channel.team && !widget.channel.archived;

  /// 点了卡片上的按钮：出错时提示（电脑上已经处理过、状态变了之类）
  Future<void> _run(Future<void> Function() action) async {
    try {
      await action();
    } catch (err) {
      if (mounted) showErrorSnack(context, actionError(err));
    }
  }

  Future<void> _approve(ChannelTimeline t, ChannelEntry e, bool yes) async {
    try {
      await t.approve(e.id, yes);
    } catch (err) {
      if (mounted) {
        showErrorSnack(context, actionError(err));
      }
    }
  }

  void _openImage(ChannelTimeline t, ChannelEntry e, int index) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => _ImagePage(load: () => t.image(e.id, index)),
      ),
    );
  }
}

/// 任务卡的状态：字和颜色
({String text, Color color}) taskStatus(AppColors c, String status) =>
    switch (status) {
      'done' => (text: L('完成', 'Done'), color: c.success),
      'failed' => (text: L('失败', 'Failed'), color: c.danger),
      'running' => (text: L('进行中', 'Running'), color: c.accent),
      'waiting' => (text: L('等你确认', 'Needs you'), color: c.warn),
      'approval' => (text: L('等主人同意', 'Awaiting owner'), color: c.warn),
      'stopped' => (text: L('已停止', 'Stopped'), color: c.textMuted),
      _ => (text: L('排队中', 'Queued'), color: c.textMuted),
    };

/// 事件那一行的字
String eventText(ChannelEntry e, Map<String, ChannelMember> members) {
  String name(String? id) => members[id]?.name ?? L('有人', 'Someone');
  final actor = name(e.actorId), target = name(e.targetId);
  return switch (e.event) {
    'joined' => L('$actor 加入了频道', '$actor joined'),
    'left' => L('$actor 离开了频道', '$actor left'),
    'added' || 'agentAdded' => L('$actor 添加了 $target', '$actor added $target'),
    'removed' ||
    'agentRemoved' => L('$actor 移除了 $target', '$actor removed $target'),
    'renamed' => L(
      '$actor 把频道改名为「${e.value ?? ''}」',
      '$actor renamed the channel to “${e.value ?? ''}”',
    ),
    'topic' => L('$actor 改了频道主题', '$actor changed the topic'),
    'archived' => L('$actor 归档了频道', '$actor archived the channel'),
    'restored' => L('$actor 恢复了频道', '$actor restored the channel'),
    _ => '',
  };
}

class _Entry extends StatelessWidget {
  const _Entry({
    required this.entry,
    required this.members,
    required this.onImage,
    required this.onSession,
    required this.onApprove,
    required this.act,
    required this.timeline,
  });
  final ChannelEntry entry;
  final Map<String, ChannelMember> members;
  final void Function(int index) onImage;
  final void Function(String sessionId) onSession;
  final Future<void> Function(bool yes) onApprove;

  /// 能操作时：跑一个操作（出错提示）；不能操作（团队频道、只看、没连上）时 null，卡片上不给按钮
  final Future<void> Function(Future<void> Function() action)? act;
  final ChannelTimeline timeline;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final e = entry;
    if (e.kind == 'event') {
      final text = eventText(e, members);
      if (text.isEmpty) return const SizedBox.shrink();
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Text(
          text,
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: Fs.meta, color: c.textFaint),
        ),
      );
    }
    final author = members[e.kind == 'task' ? e.assigneeId : e.authorId];
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          MemberAvatar(author),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text.rich(
                  TextSpan(
                    children: [
                      TextSpan(
                        text: author == null
                            ? L('成员', 'Member')
                            : author.you
                            ? L('我', 'Me')
                            : author.name,
                        style: TextStyle(
                          fontWeight: FontWeight.w600,
                          color: c.text,
                        ),
                      ),
                      TextSpan(
                        text: '  ${ago(e.at)}',
                        style: TextStyle(fontSize: Fs.meta, color: c.textFaint),
                      ),
                    ],
                  ),
                  style: const TextStyle(fontSize: Fs.ui),
                ),
                const SizedBox(height: 2),
                if (e.kind == 'task')
                  _TaskCard(
                    e,
                    onSession: onSession,
                    onApprove: onApprove,
                    act: act,
                    timeline: timeline,
                  )
                else if (e.kind == 'flow')
                  _FlowCard(e, members: members, act: act, timeline: timeline)
                else ...[
                  if (e.text.isNotEmpty)
                    e.markdown
                        ? ReplyMarkdown(e.text)
                        : Text(
                            e.text,
                            style: TextStyle(
                              fontSize: Fs.prose,
                              color: c.textBody,
                            ),
                          ),
                  if (e.images > 0)
                    Wrap(
                      spacing: 6,
                      children: [
                        for (var i = 0; i < e.images; i++)
                          ActionChip(
                            avatar: const Icon(Icons.image_outlined, size: 16),
                            label: Text(L('图 ${i + 1}', 'Image ${i + 1}')),
                            onPressed: () => onImage(i),
                          ),
                      ],
                    ),
                  for (final f in e.files)
                    Row(
                      children: [
                        Icon(Icons.attach_file, size: 14, color: c.textMuted),
                        const SizedBox(width: 4),
                        Flexible(
                          child: Text(
                            f,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: Fs.meta,
                              color: c.textMuted,
                            ),
                          ),
                        ),
                      ],
                    ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _TaskCard extends StatelessWidget {
  const _TaskCard(
    this.task, {
    required this.onSession,
    required this.onApprove,
    required this.act,
    required this.timeline,
  });
  final ChannelEntry task;
  final void Function(String sessionId) onSession;
  final Future<void> Function(bool yes) onApprove;
  final Future<void> Function(Future<void> Function() action)? act;
  final ChannelTimeline timeline;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final s = taskStatus(c, task.status);
    final diff = task.diff;
    final reason = reasonText(task.reason);
    final error = task.error;
    final note =
        // 失败：先写原因（团队卡，§16.2），认不出的留错误原文
        (reason != null && error != null ? '$reason · $error' : reason) ??
        error ??
        task.summary ??
        (diff == null
            ? null
            : L(
                '改了代码 +${diff.added} −${diff.removed}',
                'Changed code +${diff.added} −${diff.removed}',
              ));
    final session = task.sessionId;
    return Container(
      margin: const EdgeInsets.only(top: 4),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: c.bgSurface,
        border: Border.all(color: c.borderCard),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  L('任务 · ${task.title}', 'Task · ${task.title}'),
                  style: TextStyle(
                    fontSize: Fs.ui,
                    fontWeight: FontWeight.w600,
                    color: c.text,
                  ),
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                decoration: BoxDecoration(
                  color: s.color.withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(99),
                ),
                child: Text(
                  s.text,
                  style: TextStyle(fontSize: Fs.meta, color: s.color),
                ),
              ),
            ],
          ),
          if (note != null) ...[
            const SizedBox(height: 4),
            Text(
              note,
              maxLines: 3,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
            ),
          ],
          if (task.runs > 1)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                L('跑过 ${task.runs} 次', 'Ran ${task.runs} times'),
                style: TextStyle(fontSize: Fs.meta, color: c.textFaint),
              ),
            ),
          // 队友派来、等我同意的（§16.2）：直接点
          if (task.canApprove)
            ApproveButtons(onAnswer: onApprove)
          // 本机卡等你确认的一项（im-channel-ease §2 C）：命令、改文件、工具直接允许 / 拒绝；问答、计划到会话里
          else if (act != null &&
              task.status == 'waiting' &&
              task.request != null &&
              session != null)
            _RequestBlock(
              task.request!,
              more: task.waitingCount - 1,
              onAnswer: (allow) => act!(
                () => timeline.answerRequest(
                  session,
                  str(task.request!['requestId']) ?? '',
                  allow,
                ),
              ),
              onSession: () => onSession(session),
            )
          else if (task.status == 'waiting' || task.status == 'approval')
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                task.status == 'approval'
                    ? L('等 AI 成员的主人同意', "Waiting for the AI member's owner")
                    : L('在电脑上处理', 'Handle it on the computer'),
                style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
              ),
            ),
          Row(
            children: [
              if (act != null)
                for (final b in taskButtons(task))
                  Padding(
                    padding: const EdgeInsets.only(right: 6),
                    child: _SmallButton(
                      label: switch (b) {
                        'stop' => L('停止', 'Stop'),
                        'cancel' => L('取消', 'Cancel'),
                        'continue' => L('继续', 'Continue'),
                        _ => L('重试', 'Retry'),
                      },
                      primary: b == 'continue' || b == 'retry',
                      onPressed: () => act!(() => timeline.task(task.id, b)),
                    ),
                  ),
              const Spacer(),
              if (session != null)
                TextButton(
                  style: TextButton.styleFrom(
                    padding: EdgeInsets.zero,
                    minimumSize: const Size(0, 32),
                  ),
                  onPressed: () => onSession(session),
                  child: Text(L('打开会话 ›', 'Open conversation ›')),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

/// 任务卡上等你确认的那一项：做什么（命令 / 文件），允许 / 拒绝；问答、计划、要填表的到会话里处理
class _RequestBlock extends StatelessWidget {
  const _RequestBlock(
    this.request, {
    required this.more,
    required this.onAnswer,
    required this.onSession,
  });
  final Json request;
  final int more;
  final Future<void> Function(bool allow) onAnswer;
  final VoidCallback onSession;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final kind = str(request['kind']) ?? 'tool';
    final simple = kind == 'command' || kind == 'file_change' || kind == 'tool';
    final command = str(request['command']);
    final files = [
      for (final f in (request['files'] as List? ?? const []))
        if (f is String) f,
    ];
    final detail = command ?? (files.isEmpty ? null : files.join('\n'));
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              color: c.bgSubtle,
              borderRadius: BorderRadius.circular(8),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  str(request['title']) ?? '',
                  style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
                ),
                if (detail != null)
                  Text(
                    detail,
                    maxLines: 4,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: Fs.meta,
                      fontFamily: 'monospace',
                      color: c.text,
                    ),
                  ),
              ],
            ),
          ),
          if (more > 0)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                L('还有 $more 项等你确认，答完这项再显示', '$more more after this one'),
                style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
              ),
            ),
          if (simple)
            ApproveButtons(
              onAnswer: onAnswer,
              no: L('拒绝', 'Deny'),
              yes: L('允许', 'Allow'),
            )
          else
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton(
                style: TextButton.styleFrom(
                  padding: EdgeInsets.zero,
                  minimumSize: const Size(0, 32),
                ),
                onPressed: onSession,
                child: Text(
                  kind == 'plan'
                      ? L('到会话里看计划 ›', 'Review the plan ›')
                      : L('到会话里回答 ›', 'Answer in the conversation ›'),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// 卡片上的小按钮
class _SmallButton extends StatefulWidget {
  const _SmallButton({
    required this.label,
    required this.onPressed,
    this.primary = false,
  });
  final String label;
  final Future<void> Function() onPressed;
  final bool primary;

  @override
  State<_SmallButton> createState() => _SmallButtonState();
}

class _SmallButtonState extends State<_SmallButton> {
  bool _busy = false;

  Future<void> _tap() async {
    setState(() => _busy = true);
    try {
      await widget.onPressed();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final child = _busy
        ? const SizedBox.square(
            dimension: 14,
            child: CircularProgressIndicator(strokeWidth: 1.5),
          )
        : Text(widget.label);
    const pad = EdgeInsets.symmetric(horizontal: 12);
    const size = Size(0, 32);
    return widget.primary
        ? FilledButton(
            style: FilledButton.styleFrom(padding: pad, minimumSize: size),
            onPressed: _busy ? null : _tap,
            child: child,
          )
        : OutlinedButton(
            style: OutlinedButton.styleFrom(padding: pad, minimumSize: size),
            onPressed: _busy ? null : _tap,
            child: child,
          );
  }
}

/// 提案 / 流程卡（im-channel-ease §2 C）：步骤和状态；开工 / 回答 / 放弃、继续 / 停止、交付通过 / 打回、步骤在问你时回答
class _FlowCard extends StatelessWidget {
  const _FlowCard(
    this.flow, {
    required this.members,
    required this.act,
    required this.timeline,
  });
  final ChannelEntry flow;
  final Map<String, ChannelMember> members;
  final Future<void> Function(Future<void> Function() action)? act;
  final ChannelTimeline timeline;

  Future<void> _do(Json action) =>
      timeline.flow({...action, 'messageId': flow.id});

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final f = flow;
    final draft = f.status == 'draft' || f.status == 'planning';
    final statusColor = switch (f.status) {
      'done' => c.success,
      'paused' => c.danger,
      'running' => c.accent,
      'draft' => c.warn,
      _ => c.textMuted,
    };
    final questions = f.questions;
    final unanswered = [
      for (final q in questions)
        if (q.answer == null) q,
    ];
    String who(String id) => members[id]?.name ?? L('成员', 'Member');
    final act = this.act;
    // 草稿里能在步骤上换执行人、定审核人（审查步挂在被审的那步下面，不单独一行）
    final editable = act != null && f.status == 'draft' && f.planFailed == null;
    // 审查不单独一行时按剩下的步骤编号（同电脑的计划画布）
    final numbered = [
      for (final s in f.steps)
        if (!(editable && s.kind == 'review')) s.id,
    ];
    return Container(
      margin: const EdgeInsets.only(top: 4),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: c.bgSurface,
        border: Border.all(color: c.borderCard),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  draft
                      ? L('提案 · ${f.title}', 'Proposal · ${f.title}')
                      : L('流程 · ${f.title}', 'Flow · ${f.title}'),
                  style: TextStyle(
                    fontSize: Fs.ui,
                    fontWeight: FontWeight.w600,
                    color: c.text,
                  ),
                ),
              ),
              _Pill(flowStatusText(f.status), statusColor),
            ],
          ),
          if (f.status == 'paused')
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                flowPauseText(f.pauseReason, f.pauseLimit),
                style: TextStyle(fontSize: Fs.meta, color: c.danger),
              ),
            ),
          if (f.planFailed != null)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                f.planFailed!.isEmpty
                    ? L('拟计划没做完', 'Planning did not finish')
                    : L(
                        '拟计划没做完：${f.planFailed}',
                        'Planning did not finish: ${f.planFailed}',
                      ),
                style: TextStyle(fontSize: Fs.meta, color: c.danger),
              ),
            ),
          if (f.status == 'planning' && f.plannerId != null)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                L(
                  '${who(f.plannerId!)} 在拟计划…',
                  '${who(f.plannerId!)} is planning…',
                ),
                style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
              ),
            ),
          for (final s in f.steps)
            if (!(editable && s.kind == 'review')) ...[
              const SizedBox(height: 4),
              Text(
                '${numbered.indexOf(s.id) + 1}  ${who(s.memberId)}：${s.title}',
                style: TextStyle(fontSize: Fs.meta, color: c.textBody),
              ),
              if (editable)
                _StepPeople(
                  step: s,
                  reviews: [
                    for (final r in f.steps)
                      if (r.kind == 'review' && r.target == s.id) r,
                  ],
                  members: members,
                  onMember: (id) => act(
                    () => _do({
                      'type': 'setMember',
                      'stepId': s.id,
                      'memberId': id,
                    }),
                  ),
                  onReviewers: (ids) => act(
                    () => _do({
                      'type': 'setReviewers',
                      'stepId': s.id,
                      'memberIds': ids,
                    }),
                  ),
                ),
              if (!draft && s.status != 'pending')
                Text(
                  switch (s.status) {
                    'running' => L('    在做', '    Working'),
                    'asking' => L('    在等回答', '    Waiting for an answer'),
                    'gated' => L('    交付了，等你确认', '    Delivered — needs you'),
                    'delivered' => L('    交付了', '    Delivered'),
                    'failed' => L('    失败', '    Failed'),
                    _ => L('    已停止', '    Stopped'),
                  },
                  style: TextStyle(
                    fontSize: Fs.meta,
                    color: s.status == 'gated' || s.status == 'failed'
                        ? c.warn
                        : c.textFaint,
                  ),
                ),
              // 交付了等你确认（人工关卡）：说明 + 通过 / 打回
              if (s.status == 'gated') ...[
                if (s.summary != null)
                  Padding(
                    padding: const EdgeInsets.only(left: 16, top: 2),
                    child: Text(
                      s.summary!,
                      maxLines: 4,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
                    ),
                  ),
                if (act != null)
                  Padding(
                    padding: const EdgeInsets.only(left: 16, top: 4),
                    child: Row(
                      children: [
                        _SmallButton(
                          label: L('通过', 'Approve'),
                          primary: true,
                          onPressed: () => act(
                            () => _do({
                              'type': 'gate',
                              'stepId': s.id,
                              'decision': 'approve',
                            }),
                          ),
                        ),
                        const SizedBox(width: 6),
                        _SmallButton(
                          label: L('打回…', 'Send back…'),
                          onPressed: () async {
                            final note = await askText(
                              context,
                              title: L(
                                '打回给 ${who(s.memberId)}',
                                'Send back to ${who(s.memberId)}',
                              ),
                              hint: L(
                                '写一句要改什么，它接着做',
                                'Say what to change; it will keep going',
                              ),
                              confirm: L('打回', 'Send back'),
                            );
                            if (note == null) return;
                            await act(
                              () => _do({
                                'type': 'gate',
                                'stepId': s.id,
                                'decision': 'reject',
                                'note': note,
                              }),
                            );
                          },
                        ),
                      ],
                    ),
                  ),
              ],
              // 这一步在问你
              if (s.question != null) ...[
                Padding(
                  padding: const EdgeInsets.only(left: 16, top: 2),
                  child: Text(
                    L('问你：${s.question}', 'Asks you: ${s.question}'),
                    style: TextStyle(fontSize: Fs.meta, color: c.warn),
                  ),
                ),
                if (act != null)
                  Padding(
                    padding: const EdgeInsets.only(left: 16, top: 4),
                    child: _SmallButton(
                      label: L('回答', 'Answer'),
                      primary: true,
                      onPressed: () async {
                        final text = await askText(
                          context,
                          title: L(
                            '回答 ${who(s.memberId)}',
                            'Answer ${who(s.memberId)}',
                          ),
                          hint: s.question!,
                          confirm: L('回答', 'Answer'),
                        );
                        if (text == null) return;
                        await act(
                          () => _do({
                            'type': 'answer',
                            'stepId': s.id,
                            'text': text,
                          }),
                        );
                      },
                    ),
                  ),
              ],
            ],
          if (unanswered.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(
              L(
                '有 ${unanswered.length} 个问题要你答：${unanswered.first.q}',
                '${unanswered.length} question(s) for you: ${unanswered.first.q}',
              ),
              style: TextStyle(fontSize: Fs.meta, color: c.warn),
            ),
          ],
          if (f.landStatus != null && f.status == 'done')
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(
                switch (f.landStatus) {
                  'merged' => L(
                    '改动已合并回主目录（${f.landBranch}）',
                    'Merged back (${f.landBranch})',
                  ),
                  'conflict' => L(
                    '和主目录有冲突：${f.landFiles.join(', ')}',
                    'Conflicts with the main folder: ${f.landFiles.join(', ')}',
                  ),
                  'failed' => L(
                    '没合并成：${f.landError ?? ''}',
                    'Merge failed: ${f.landError ?? ''}',
                  ),
                  _ => L(
                    '改动在副本分支 ${f.landBranch} 里，还没合并回主目录',
                    'Changes are on branch ${f.landBranch}, not merged yet',
                  ),
                },
                style: TextStyle(
                  fontSize: Fs.meta,
                  color: f.landStatus == 'merged' ? c.success : c.warn,
                ),
              ),
            ),
          if (act != null && flowButtons(f).isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final b in flowButtons(f))
                    _SmallButton(
                      label: switch (b) {
                        FlowButton.answers => L('回答问题', 'Answer'),
                        FlowButton.start => L('开工', 'Start'),
                        FlowButton.discard => L('放弃', 'Drop'),
                        FlowButton.resume => L('继续', 'Continue'),
                        FlowButton.pause => L('暂停', 'Pause'),
                        FlowButton.stop => L('停止', 'Stop'),
                        FlowButton.land => L('合并回主目录', 'Merge back'),
                      },
                      primary:
                          b == FlowButton.start ||
                          b == FlowButton.resume ||
                          b == FlowButton.answers ||
                          b == FlowButton.land,
                      onPressed: () async {
                        if (b == FlowButton.answers) {
                          final answers = await _askAnswers(context, questions);
                          if (answers == null) return;
                          await act(
                            () => _do({'type': 'answers', 'answers': answers}),
                          );
                          return;
                        }
                        await act(() => _do({'type': b.name}));
                      },
                    ),
                ],
              ),
            ),
          if (editable && f.steps.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                L(
                  '改标题、加删步骤、依赖、上限到电脑上',
                  'Edit titles, steps, dependencies and limits on the computer',
                ),
                style: TextStyle(fontSize: Fs.meta, color: c.textFaint),
              ),
            ),
        ],
      ),
    );
  }
}

/// 草稿里一步的「执行 / 审核」：点执行人换人；审核可以几个，点任一个或「＋」多选（docs/ui/mobile-channel-cards-mockup.html）
class _StepPeople extends StatelessWidget {
  const _StepPeople({
    required this.step,
    required this.reviews,
    required this.members,
    required this.onMember,
    required this.onReviewers,
  });
  final FlowStepEntry step;
  final List<FlowStepEntry> reviews;
  final Map<String, ChannelMember> members;
  final Future<void> Function(String memberId) onMember;
  final Future<void> Function(List<String> memberIds) onReviewers;

  List<ChannelMember> get _agents => [
    for (final m in members.values)
      if (m.agent) m,
  ];

  Future<void> _pickExec(BuildContext context) async {
    final ids = await _pickMembers(
      context,
      title: L('换执行人', 'Change who does it'),
      agents: _agents,
      selected: [step.memberId],
      multi: false,
    );
    if (ids != null && ids.isNotEmpty && ids.first != step.memberId) {
      await onMember(ids.first);
    }
  }

  Future<void> _pickReviewers(BuildContext context) async {
    final now = [for (final r in reviews) r.memberId];
    final ids = await _pickMembers(
      context,
      title: L('审核人（可以多选）', 'Reviewers (pick any)'),
      agents: _agents,
      selected: now,
      multi: true,
      self: step.memberId,
    );
    if (ids != null && ids.join(',') != now.join(',')) await onReviewers(ids);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    Widget label(String t) => Text(
      t,
      style: TextStyle(fontSize: Fs.meta, color: c.textFaint),
    );
    Widget chip(String id, VoidCallback onTap) => InkWell(
      borderRadius: BorderRadius.circular(11),
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.fromLTRB(3, 2, 8, 2),
        decoration: BoxDecoration(
          color: c.bgSurface,
          border: Border.all(color: c.borderCard),
          borderRadius: BorderRadius.circular(11),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            MemberAvatar(members[id], size: 16),
            const SizedBox(width: 4),
            Text(
              members[id]?.name ?? L('成员', 'Member'),
              style: TextStyle(fontSize: Fs.meta, color: c.text),
            ),
          ],
        ),
      ),
    );
    return Padding(
      padding: const EdgeInsets.only(left: 16, top: 4),
      child: Wrap(
        spacing: 4,
        runSpacing: 4,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          label(L('执行', 'By')),
          chip(step.memberId, () => _pickExec(context)),
          const SizedBox(width: 6),
          label(L('审核', 'Review')),
          for (final r in reviews)
            chip(r.memberId, () => _pickReviewers(context)),
          InkWell(
            borderRadius: BorderRadius.circular(11),
            onTap: () => _pickReviewers(context),
            child: Container(
              width: 28,
              height: 22,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                border: Border.all(color: c.textFaint),
                borderRadius: BorderRadius.circular(11),
              ),
              child: Icon(Icons.add, size: 14, color: c.textMuted),
            ),
          ),
        ],
      ),
    );
  }
}

/// 选成员：单选点一下就定；多选勾完点「好」。self 是做这一步的人，标「自己」（只是提示）
Future<List<String>?> _pickMembers(
  BuildContext context, {
  required String title,
  required List<ChannelMember> agents,
  required List<String> selected,
  required bool multi,
  String? self,
}) => showPanel<List<String>>(
  context,
  (context) => _MemberPickPanel(
    title: title,
    agents: agents,
    selected: selected,
    multi: multi,
    self: self,
  ),
);

class _MemberPickPanel extends StatefulWidget {
  const _MemberPickPanel({
    required this.title,
    required this.agents,
    required this.selected,
    required this.multi,
    this.self,
  });
  final String title;
  final List<ChannelMember> agents;
  final List<String> selected;
  final bool multi;
  final String? self;

  @override
  State<_MemberPickPanel> createState() => _MemberPickPanelState();
}

class _MemberPickPanelState extends State<_MemberPickPanel> {
  late final _picked = [...widget.selected];

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(4, 0, 4, 12),
              child: Text(
                widget.title,
                style: TextStyle(
                  fontSize: Fs.section,
                  fontWeight: FontWeight.w600,
                  color: c.text,
                ),
              ),
            ),
            Flexible(
              child: SingleChildScrollView(
                child: Section(
                  children: [
                    for (final m in widget.agents)
                      ListRow(
                        leading: MemberAvatar(m, size: 24),
                        title: m.name,
                        subtitle: m.id == widget.self
                            ? L('自己（做这一步的人）', 'Self (does this step)')
                            : null,
                        trailing: _picked.contains(m.id)
                            ? Icon(Icons.check, color: c.accentText)
                            : const SizedBox(),
                        onTap: () {
                          if (!widget.multi) {
                            Navigator.pop(context, [m.id]);
                            return;
                          }
                          setState(
                            () => _picked.contains(m.id)
                                ? _picked.remove(m.id)
                                : _picked.add(m.id),
                          );
                        },
                      ),
                  ],
                ),
              ),
            ),
            if (widget.multi)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: FilledButton(
                  onPressed: () => Navigator.pop(context, _picked),
                  child: Text(
                    _picked.isEmpty
                        ? L('不审核', 'No review')
                        : L(
                            '好（${_picked.length} 人）',
                            'Done (${_picked.length})',
                          ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _Pill extends StatelessWidget {
  const _Pill(this.text, this.color);
  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
    decoration: BoxDecoration(
      color: color.withValues(alpha: 0.14),
      borderRadius: BorderRadius.circular(99),
    ),
    child: Text(
      text,
      style: TextStyle(fontSize: Fs.meta, color: color),
    ),
  );
}

/// 写一句话（打回原因、回答）：底部弹出，空的不能提交；取消返回 null
Future<String?> askText(
  BuildContext context, {
  required String title,
  required String hint,
  required String confirm,
}) => showPanel<String>(
  context,
  (context) => _TextPanel(title: title, hint: hint, confirm: confirm),
);

class _TextPanel extends StatefulWidget {
  const _TextPanel({
    required this.title,
    required this.hint,
    required this.confirm,
  });
  final String title;
  final String hint;
  final String confirm;

  @override
  State<_TextPanel> createState() => _TextPanelState();
}

class _TextPanelState extends State<_TextPanel> {
  final _input = TextEditingController();

  @override
  void dispose() {
    _input.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            widget.title,
            style: const TextStyle(
              fontSize: Fs.prose,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _input,
            autofocus: true,
            minLines: 2,
            maxLines: 6,
            decoration: InputDecoration(
              hintText: widget.hint,
              border: const OutlineInputBorder(),
            ),
            onChanged: (_) => setState(() {}),
          ),
          const SizedBox(height: 12),
          ListenableBuilder(
            listenable: _input,
            builder: (context, _) => PrimaryButton(
              label: widget.confirm,
              onPressed: _input.text.trim().isEmpty
                  ? null
                  : () => Navigator.of(context).pop(_input.text.trim()),
            ),
          ),
        ],
      ),
    );
  }
}

/// 回答拟计划的成员一次问完的问题：每个都要答，有选项的点一下填进去
Future<List<String>?> _askAnswers(
  BuildContext context,
  List<FlowQuestion> questions,
) => showPanel<List<String>>(
  context,
  (context) => _AnswersPanel(questions: questions),
);

class _AnswersPanel extends StatefulWidget {
  const _AnswersPanel({required this.questions});
  final List<FlowQuestion> questions;

  @override
  State<_AnswersPanel> createState() => _AnswersPanelState();
}

class _AnswersPanelState extends State<_AnswersPanel> {
  late final _inputs = [
    for (final q in widget.questions)
      TextEditingController(text: q.answer ?? ''),
  ];

  @override
  void dispose() {
    for (final i in _inputs) {
      i.dispose();
    }
    super.dispose();
  }

  bool get _ready => _inputs.every((i) => i.text.trim().isNotEmpty);

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            L('回答问题', 'Answer the questions'),
            style: const TextStyle(
              fontSize: Fs.prose,
              fontWeight: FontWeight.w600,
            ),
          ),
          for (final (i, q) in widget.questions.indexed) ...[
            const SizedBox(height: 12),
            Text(
              '${i + 1}. ${q.q}',
              style: TextStyle(fontSize: Fs.ui, color: c.text),
            ),
            if (q.options.isNotEmpty)
              Wrap(
                spacing: 6,
                children: [
                  for (final o in q.options)
                    ChoiceChip(
                      label: Text(o),
                      selected: _inputs[i].text == o,
                      onSelected: (_) => setState(() => _inputs[i].text = o),
                    ),
                ],
              ),
            const SizedBox(height: 4),
            TextField(
              controller: _inputs[i],
              minLines: 1,
              maxLines: 4,
              decoration: InputDecoration(
                isDense: true,
                hintText: L('你的回答', 'Your answer'),
                border: const OutlineInputBorder(),
              ),
              onChanged: (_) => setState(() {}),
            ),
          ],
          const SizedBox(height: 14),
          PrimaryButton(
            label: L('提交回答', 'Submit'),
            onPressed: _ready
                ? () =>
                      Navigator.of(context)
                          .pop([for (final i in _inputs) i.text.trim()])
                : null,
          ),
        ],
      ),
    );
  }
}

/// 本机频道底部的输入框：打 @ 弹这个频道的 AI 成员，发出去等于你在电脑上发言
class _ChannelComposer extends StatefulWidget {
  const _ChannelComposer({
    required this.timeline,
    required this.memberIds,
    required this.members,
    required this.channelName,
  });
  final ChannelTimeline timeline;
  final List<String> memberIds;
  final Map<String, ChannelMember> members;
  final String channelName;

  @override
  State<_ChannelComposer> createState() => _ChannelComposerState();
}

class _ChannelComposerState extends State<_ChannelComposer> {
  final _input = TextEditingController();
  bool _sending = false;

  @override
  void initState() {
    super.initState();
    _input.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _input.dispose();
    super.dispose();
  }

  ({int at, String query})? get _mention {
    final sel = _input.selection;
    if (!sel.isValid || !sel.isCollapsed) return null;
    return mentionQuery(_input.text, sel.baseOffset);
  }

  void _pick(ChannelMember m, ({int at, String query}) q) {
    final r = insertMention(
      _input.text,
      q.at,
      _input.selection.baseOffset,
      m.name,
    );
    _input.value = TextEditingValue(
      text: r.text,
      selection: TextSelection.collapsed(offset: r.cursor),
    );
  }

  Future<void> _send() async {
    final text = _input.text.trim();
    if (text.isEmpty || _sending) return;
    setState(() => _sending = true);
    try {
      await widget.timeline.post(text);
      _input.clear();
    } catch (err) {
      if (mounted) showErrorSnack(context, actionError(err));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final canAct = widget.timeline.canAct;
    final q = _mention;
    final picks = q == null
        ? const <ChannelMember>[]
        : mentionCandidates(widget.memberIds, widget.members, q.query);
    return Container(
      color: c.bgApp,
      padding: const EdgeInsets.fromLTRB(10, 6, 10, 10),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (picks.isNotEmpty)
            Container(
              margin: const EdgeInsets.only(bottom: 6),
              padding: const EdgeInsets.all(6),
              decoration: BoxDecoration(
                color: c.bgSurface,
                border: Border.all(color: c.borderCard),
                borderRadius: BorderRadius.circular(12),
              ),
              child: Column(
                children: [
                  for (final m in picks.take(6))
                    InkWell(
                      borderRadius: BorderRadius.circular(8),
                      onTap: () => _pick(m, q!),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 6,
                          vertical: 6,
                        ),
                        child: Row(
                          children: [
                            MemberAvatar(m, size: 24),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                m.name,
                                style: TextStyle(
                                  fontSize: Fs.ui,
                                  color: c.text,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                ],
              ),
            ),
          Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _input,
                  minLines: 1,
                  maxLines: 5,
                  enabled: canAct,
                  decoration: InputDecoration(
                    hintText: canAct
                        ? L(
                            '在 # ${widget.channelName} 说点什么，@ 选成员',
                            'Message #${widget.channelName}, @ to pick a member',
                          )
                        : L(
                            '没连上电脑，或这部手机是「只看」',
                            'Not connected, or this phone is “View only”',
                          ),
                    isDense: true,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(20),
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              IconButton.filled(
                tooltip: L('发送', 'Send'),
                onPressed: canAct && !_sending && _input.text.trim().isNotEmpty
                    ? _send
                    : null,
                icon: _sending
                    ? const SizedBox.square(
                        dimension: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.arrow_upward_rounded),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// 点开看一张图：电脑上取（放不进一帧时电脑缩小了），能双指放大
class _ImagePage extends StatefulWidget {
  const _ImagePage({required this.load});
  final Future<Json> Function() load;

  @override
  State<_ImagePage> createState() => _ImagePageState();
}

class _ImagePageState extends State<_ImagePage> {
  late final Future<Json> _image = widget.load();

  @override
  Widget build(BuildContext context) {
    return AppScreen(
      title: L('图片', 'Image'),
      leading: RoundIconButton(
        icon: Icons.arrow_back,
        tooltip: L('返回', 'Back'),
        onPressed: () => Navigator.of(context).pop(),
      ),
      body: FutureBuilder<Json>(
        future: _image,
        builder: (context, snap) {
          if (snap.hasError) {
            return EmptyState(
              icon: Icons.broken_image_outlined,
              title: L('打不开这张图', "Can't open this image"),
              body: actionError(snap.error!),
            );
          }
          final data = str(snap.data?['dataBase64']);
          if (data == null) {
            return const Center(
              child: CircularProgressIndicator(strokeWidth: 2),
            );
          }
          return InteractiveViewer(
            child: Center(
              child: Image.memory(
                base64Decode(data),
                errorBuilder: (_, _, _) => EmptyState(
                  icon: Icons.broken_image_outlined,
                  title: L('打不开这张图', "Can't open this image"),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

/// 未读数的小圆标
class _Count extends StatelessWidget {
  const _Count(this.n);
  final int n;
  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1),
      decoration: BoxDecoration(
        color: c.accent,
        borderRadius: BorderRadius.circular(99),
      ),
      child: Text(
        n > 99 ? '99+' : '$n',
        style: TextStyle(fontSize: Fs.meta, color: c.accentOn),
      ),
    );
  }
}

/// 「拒绝 / 同意」两个按钮：点了以后转圈，答完（或出错）恢复；电脑和云端再核对一次还在不在等
class ApproveButtons extends StatefulWidget {
  const ApproveButtons({super.key, required this.onAnswer, this.no, this.yes});
  final Future<void> Function(bool yes) onAnswer;

  /// 按钮上的字；不给时是「拒绝 / 同意」
  final String? no;
  final String? yes;
  @override
  State<ApproveButtons> createState() => _ApproveButtonsState();
}

class _ApproveButtonsState extends State<ApproveButtons> {
  bool? _busy;

  Future<void> _answer(bool yes) async {
    setState(() => _busy = yes);
    try {
      await widget.onAnswer(yes);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    Widget label(bool yes, String text) => _busy == yes
        ? const SizedBox.square(
            dimension: 14,
            child: CircularProgressIndicator(strokeWidth: 1.5),
          )
        : Text(text);
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Row(
        children: [
          OutlinedButton(
            onPressed: _busy == null ? () => _answer(false) : null,
            child: label(false, widget.no ?? L('拒绝', 'Decline')),
          ),
          const SizedBox(width: 8),
          FilledButton(
            onPressed: _busy == null ? () => _answer(true) : null,
            child: label(true, widget.yes ?? L('同意', 'Approve')),
          ),
        ],
      ),
    );
  }
}
