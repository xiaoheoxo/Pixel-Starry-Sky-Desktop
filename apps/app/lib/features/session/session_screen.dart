// 会话页（布局参考 DSH Go，docs/mobile-app.md §8.1；规则照网页版 SessionScreen.tsx）：
// 顶栏 ☰ ·「标题 · 状态」胶囊（点开会话菜单）·「模型 · 强度」胶囊（点开改模式）· ✎ 新建对话；
// 对话按 foldTurns 折好的条目显示，倒着排（新的在底部、自动贴底），滑到顶加载更早的，不在底部时右下角「回到最新」；
// 排队的消息在对话末尾；底部是运行小条 + 输入框，有待审批 / 提问时输入框换成审批卡。
import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../../app/scope.dart';
import '../../connection/desktop_link.dart';
import '../../data/background_agents.dart';
import '../../data/actions.dart';
import '../../data/images.dart';
import '../../data/share.dart';
import '../../data/mode.dart';
import '../../data/notify.dart';
import '../../data/queue.dart';
import '../../data/reply_prompt.dart';
import '../../data/session_controller.dart';
import '../../data/session_drafts.dart';
import '../../data/tasks.dart';
import '../../i18n/i18n.dart';
import '../../protocol/json.dart';
import '../../protocol/turn_fold.dart';
import '../../ui/theme/theme.dart';
import '../../ui/theme/tokens.dart';
import '../../ui/theme/type.dart';
import '../../ui/layout.dart';
import '../../ui/widgets.dart';
import '../drawer/app_drawer.dart';
import '../home/home_screen.dart';
import '../new_session/new_session_screen.dart';
import '../settings/connection_details.dart';
import 'approval_card.dart';
import 'side_chat.dart';
import '../../data/prs.dart';
import '../../data/message_images.dart';
import '../../data/reviews.dart';
import 'review_card.dart';
import '../pr/pr_screen.dart';
import '../../protocol/constants.dart' show engines;
import 'composer.dart';
import 'image_gen_sheet.dart';
import 'items.dart';
import 'message_images.dart';
import '../../ui/markdown_image.dart';
import 'mode_sheet.dart';
import 'background_strip.dart';
import 'context_ring.dart';
import 'queue_view.dart';
import 'reply_card.dart';
import 'send_status.dart';
import 'reading_position.dart';
import 'session_menu.dart';
import 'triage.dart';
import 'user_menu.dart';
import '../tools/common.dart';
import '../tools/tools.dart';
import '../settings/log_screen.dart' show showErrorSnack;

/// 打开会话页；replace 为 true 时换掉当前页（抽屉里从一个会话切到另一个）
void openSession(
  BuildContext context,
  String deviceId,
  String sessionId, {
  bool replace = false,
  Triage? triage,
  bool notified = false,
  SharedContent? shared,
  String? focusItem,
  String? noticeRequest,
}) {
  final route = MaterialPageRoute<void>(
    builder: (_) => SessionScreen(
      deviceId: deviceId,
      sessionId: sessionId,
      triage: triage,
      notified: notified,
      shared: shared,
      focusItem: focusItem,
      noticeRequest: noticeRequest,
    ),
  );
  final nav = Navigator.of(context);
  replace ? nav.pushReplacement(route) : nav.push(route);
}

class SessionScreen extends StatefulWidget {
  const SessionScreen({
    super.key,
    required this.deviceId,
    required this.sessionId,
    this.triage,
    this.notified = false,
    this.shared,
    this.focusItem,
    this.noticeRequest,
  });
  final String deviceId;
  final String sessionId;

  /// 逐个处理等你的会话（点「有 N 个任务等你处理」的通知进来的）
  final Triage? triage;

  /// 点「等你处理」的通知进来的：审批已经在电脑上处理掉时说一声
  final bool notified;

  /// 从别的 App 分享进来的（D2）：放进输入框和待发图片，不自动发
  final SharedContent? shared;
  final String? focusItem;
  final String? noticeRequest;

  @override
  State<SessionScreen> createState() => _SessionScreenState();
}

class _SessionScreenState extends State<SessionScreen>
    with WidgetsBindingObserver {
  SessionController? _session;
  late SessionActions _actions;

  /// 旁聊记录：关掉面板还在，离开会话页才清（docs/mobile-app.md §15.3）
  final _side = SideChat();

  /// 这个对话的 PR（C3）：顶栏下面的 PR 条
  SessionPrs? _prs;

  /// 电脑上审过的轮次（C4）：改动卡片下面的审查卡
  SessionReviews? _reviews;
  MessageImages? _messageImages;
  late DesktopActions _desktop;
  final _scroll = ScrollController(keepScrollOffset: false);
  final _promptKey = GlobalKey();
  late final SessionDrafts _drafts;
  late final SessionDraft _draft;
  late final ReadingPosition _reading;
  PendingImages get _images => _draft.images;
  bool _atBottom = true;
  bool _canDraft = false;
  bool _retrying = false;
  String? _retryError;

  /// 编辑重发后还能撤销：放回之前输入框里的字、放回之后的字和放进来的图片（撤销时输入框没改过就换回之前的）；
  /// null 是没有可撤销的回退
  ({String before, String text, List<String> images})? _rewound;
  bool _undoing = false;

  /// 宽屏时右边栏里开着的工具（栏里有自己的导航，换一个工具就换一个导航）
  Widget? _tool;
  String? _toolDevice;
  GlobalKey<NavigatorState>? _toolNav;

  void _showTool(Widget page) {
    if (!mounted) return;
    setState(() {
      _tool = page;
      _toolDevice = AppScope.read(context).connections.active?.deviceId;
      _toolNav = GlobalKey<NavigatorState>();
    });
  }

  void _closeTool() {
    if (mounted) setState(() => _tool = null);
  }

  /// 这次打开后见过待审批；见过之后又没了 = 答完了（逐个处理时去下一个）
  bool _seenPending = false;
  bool _advancing = false;
  Timer? _next;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_session == null) {
      final services = AppScope.read(context);
      final connections = services.connections;
      _drafts = services.lists.drafts;
      _draft = _drafts.open(widget.deviceId, widget.sessionId);
      _session = SessionController(
        connections,
        widget.deviceId,
        widget.sessionId,
      );
      final lifecycle = WidgetsBinding.instance.lifecycleState;
      if (lifecycle != null) didChangeAppLifecycleState(lifecycle);
      _reading = ReadingPosition(
        _scroll,
        _draft,
        _session!,
        focusItem: widget.focusItem,
      );
      _actions = SessionActions(
        connections,
        widget.deviceId,
        widget.sessionId,
        synchronized: () =>
            mounted && !_draft.removed && _session!.synchronized,
        snapshot: () => _session!.view.snapshot,
      );
      final shared = widget.shared;
      if (shared != null && !shared.isEmpty) {
        WidgetsBinding.instance.addPostFrameCallback(
          (_) => _appendShare(shared),
        );
      }
      _desktop = DesktopActions(connections, widget.deviceId);
      _prs = SessionPrs(connections, widget.deviceId, widget.sessionId);
      _reviews = SessionReviews(connections, widget.deviceId, widget.sessionId);
      _messageImages = MessageImages(
        connections,
        widget.deviceId,
        widget.sessionId,
      );
    }
  }

  Future<void> _appendShare(SharedContent shared) async {
    if (!mounted || _draft.removed) return;
    if (_draft.hasContent &&
        !await confirm(
          context,
          L(
            '这个会话有未发送的草稿，要把分享内容追加到草稿吗？',
            'Append the shared content to your unsent draft?',
          ),
          ok: L('追加', 'Append'),
        )) {
      return;
    }
    if (!mounted || _draft.removed) return;
    if (shared.text.isNotEmpty) _recall(shared.text);
    await _images.addPaths(shared.imagePaths);
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    // 倒着排的列表：滑到「最后」就是最早的条目，到了就加载更早的
    _scroll.addListener(() {
      final p = _scroll.position;
      if (_session!.synchronized &&
          _reading.autoPaging &&
          p.pixels > p.maxScrollExtent - 400) {
        _session?.loadOlder();
      }
      final bottom = p.pixels < 80;
      if (bottom != _atBottom) setState(() => _atBottom = bottom);
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.hidden ||
        state == AppLifecycleState.paused) {
      _session?.setVisible(false);
    } else if (state == AppLifecycleState.resumed) {
      _session?.setVisible(true);
    }
  }

  /// 同步期间的空快照不代表待办消失。正在看的会话有新请求时，留在这里。
  void _trackPending(bool pending, bool synchronized) {
    if (synchronized && pending) _seenPending = true;
    if (widget.triage == null || _advancing) return;
    if (!synchronized ||
        pending ||
        !_seenPending ||
        ModalRoute.of(context)?.isCurrent != true) {
      _next?.cancel();
      _next = null;
      return;
    }
    _next ??= Timer(const Duration(milliseconds: 700), () {
      _next = null;
      _goNext(automatic: true);
    });
  }

  void _goNext({bool automatic = false}) {
    final triage = widget.triage;
    if (triage == null ||
        !mounted ||
        _advancing ||
        !_session!.synchronized ||
        _draft.removed ||
        ModalRoute.of(context)?.isCurrent != true) {
      return;
    }
    final pending = objList(_session!.view.snapshot?['pending']).isNotEmpty;
    if (automatic && pending) return;
    if (pending) triage.deferred.add(widget.sessionId);
    _next?.cancel();
    _advancing = true;
    final lists = AppScope.read(context).lists.get(widget.deviceId);
    final next = triage.next(widget.sessionId, lists.sessions);
    if (next != null) {
      openSession(
        context,
        widget.deviceId,
        next,
        replace: true,
        triage: triage,
      );
    } else {
      openTriage(context, widget.deviceId, finished: triage);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _next?.cancel();
    _session?.dispose();
    _reading.dispose();
    _scroll.dispose();
    _drafts.close(_draft);
    _side.dispose();
    _prs?.dispose();
    _reviews?.dispose();
    super.dispose();
  }

  Future<void> _toBottom() async {
    _reading.cancel();
    _draft.reading = null;
    if (_scroll.hasClients) {
      await _scroll.animateTo(
        0,
        duration: const Duration(milliseconds: 250),
        curve: Curves.easeOut,
      );
    }
  }

  Future<void> _toPrompt(ReplyPrompt prompt) async {
    await _toBottom();
    if (!mounted || !_scroll.hasClients || _scroll.offset > 1) return;
    final session = _session!;
    final child = _promptKey.currentContext?.findRenderObject();
    if (child == null ||
        !child.attached ||
        !session.synchronized ||
        findReplyPrompt(
              session.view.items,
              session.view.snapshot!,
              _draft.replies.dismissed,
            )?.identity !=
            prompt.identity) {
      return;
    }
    // 倒序列表中长卡片的题干在远端，直接滚到 0 只能看到提交按钮。
    await _scroll.position.ensureVisible(child, alignment: 1);
  }

  Future<void> _send(
    String text,
    List<Attachment> images, {
    bool fromDraft = true,
  }) async {
    final state = await _actions.send(
      text,
      images,
      fromDraft ? _draft.attempts : _draft.replies.attempts,
    );
    _draft.showReceipt(state.message);
    if (!mounted || _draft.removed) return;
    // 发了新消息，电脑上的回退不能再撤销。
    if (_rewound != null) setState(() => _rewound = null);
    _toBottom();
  }

  Future<void> _reply(ReplyPrompt prompt, int generation, String text) async {
    final session = _session!;
    final memory = _draft.replies;
    final snapshot = session.view.snapshot;
    if (!_actions.canAct ||
        generation != session.generation ||
        snapshot == null ||
        memory.sending ||
        findReplyPrompt(
              session.view.items,
              snapshot,
              memory.dismissed,
            )?.identity !=
            prompt.identity) {
      throw const LinkNotReady();
    }
    memory.begin(prompt);
    var received = false;
    try {
      await _send(text, const [], fromDraft: false);
      received = true;
    } finally {
      if (!_draft.removed) memory.finish(received: received);
    }
  }

  Future<void> _retry(String noticeId) async {
    if (_retrying) return;
    setState(() {
      _retrying = true;
      _retryError = null;
    });
    try {
      await _actions.retry(noticeId);
    } catch (e) {
      if (mounted) setState(() => _retryError = actionError(e));
    } finally {
      if (mounted) setState(() => _retrying = false);
    }
  }

  void _withdraw(String queueId, String text) {
    if (!mounted || _draft.removed) return;
    final original = _draft.attempts.matches(queueId);
    if (original) _draft.attempts.clear();
    if (_draft.replies.attempts.matches(queueId)) {
      _draft.replies.attempts.clear();
    }
    // 回执丢失时原文仍在输入框里，不重复追加。
    if (text.isNotEmpty && !(original && _draft.text.trim() == text)) {
      _recall(text);
    }
    setState(() {});
  }

  /// 撤回的文字放回输入框：输入框里已经有字就接在后面
  void _recall(String text) {
    if (!mounted || _draft.removed) return;
    final now = _draft.text;
    _draft.text = now.trim().isEmpty ? text : '$now\n$text';
    _draft.selection = TextSelection.collapsed(offset: _draft.text.length);
  }

  void _toast(String text) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  /// 长按自己的消息
  Future<void> _userMenu(Item item, String? blocked) async {
    final pick = await showUserMessageMenu(
      context,
      item: item,
      blocked: blocked,
    );
    if (pick == 'copy') {
      await copyMessage(item);
      _toast(L('已复制', 'Copied'));
    } else if (pick == 'edit') {
      await _edit(item);
    }
  }

  /// 编辑重发：回退到这条（只回退对话），文字和图片放回输入框
  Future<void> _edit(Item item) async {
    try {
      final r = await _actions.rewind(item.id);
      if (!mounted || _draft.removed) return;
      // 回退后再发相同内容也是新的一轮，旧回执不能影响这次编辑或撤销。
      _draft.attempts.clear();
      _draft.replies.attempts.clear();
      final before = _draft.text;
      _recall(r.text);
      final images = _images.restore(r.attachments);
      setState(
        () => _rewound = r.undoable
            ? (before: before, text: _draft.text, images: images)
            : null,
      );
      if (r.dropped > 0) {
        _toast(
          L(
            '有 ${r.dropped} 个附件没带回来，要的话重新添加',
            "${r.dropped} attachment(s) didn't come back. Add them again if needed.",
          ),
        );
      }
    } catch (e) {
      if (mounted) showErrorSnack(context, actionError(e));
    }
  }

  /// 撤销回退：对话还原；输入框里还是放回去的那些就拿掉
  Future<void> _undoRewind() async {
    final rewound = _rewound;
    if (rewound == null || _undoing) return;
    setState(() => _undoing = true);
    try {
      await _actions.undoRewind();
      if (!mounted || _draft.removed) return;
      if (_draft.text == rewound.text) {
        _draft.text = rewound.before;
        _draft.selection = TextSelection.collapsed(offset: _draft.text.length);
      }
      _images.discard(rewound.images);
    } catch (e) {
      if (mounted) showErrorSnack(context, actionError(e));
    } finally {
      if (mounted) {
        setState(() {
          _undoing = false;
          _rewound = null;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final services = AppScope.of(context);
    final session = _session!;
    // 宽 ≥ 1280：工具放右边栏（窄下来时不显示，再打开的工具整页推进去）
    final wide = sidePanelFits(context);
    // 侧栏销毁后不能用默认的项目目录重建原本只读的会话副本。
    if (_tool != null &&
        (!wide || _toolDevice != services.connections.active?.deviceId)) {
      _tool = null;
      _toolNav = null;
    }
    final tool = _tool;
    final screen = ListenableBuilder(
      listenable: Listenable.merge([
        session,
        services.lists,
        _reading,
        _draft.replies,
      ]),
      builder: (context, _) {
        final state = services.connections.state(widget.deviceId);
        if (_draft.removed) {
          return AppScreen(
            leading: RoundIconButton(
              icon: Icons.arrow_back,
              tooltip: L('返回', 'Back'),
              onPressed: () => Navigator.maybePop(context),
            ),
            body: Center(
              child: Text(L('会话或配对已移除', 'Conversation or pairing removed')),
            ),
          );
        }
        final snapshot = session.synchronized ? session.view.snapshot : null;
        final narrow = MediaQuery.sizeOf(context).width < 380;
        if (state == LinkState.ready) {
          _canDraft = _actions.link?.hello?.access == 'act';
        } else if (!session.previewing) {
          _canDraft = false;
        }
        final generation = session.generation;
        final record = obj(snapshot?['record']);
        final lists = services.lists.get(widget.deviceId);
        // 这个会话的项目（工具作用于它；对话类会话不是项目，没有工具）
        Project? toolProject;
        for (final p in lists.projects) {
          if (p.id == str(record['projectId'])) toolProject = p;
        }
        final project = toolProject;
        SessionSummary? summary;
        for (final s in lists.sessions) {
          if (s.id == widget.sessionId) summary = s;
        }
        // 有快照看有没有在跑的一轮；没快照时认列表里的 running / starting
        final running = snapshot != null
            ? truthy(snapshot['turnId'])
            : summary?.state == 'running' || summary?.state == 'starting';
        // 一轮说完、后台子智能体还在跑（§17）：输入框上面一条，不算「做完了」
        final items = session.visibleItems;
        final agents = agentTasks(snapshot, items);
        final bgCount = snapshot != null
            ? (snapshot['background'] as num?)?.toInt() ?? 0
            : summary?.background ?? 0;
        final pendingList = objList(snapshot?['pending']);
        final pending = pendingList.isEmpty
            ? null
            : Approval(pendingList.first);
        final canAct = _actions.canAct;
        final notifiedPending = widget.noticeRequest == null
            ? pending != null
            : pendingList.any((p) => p['requestId'] == widget.noticeRequest);
        _trackPending(
          widget.triage == null ? notifiedPending : pending != null,
          session.synchronized,
        );
        final position = widget.triage?.position(widget.sessionId);
        // 点通知进来，但快照到了也没见过待审批：已经在电脑上处理了
        final handledElsewhere =
            (widget.notified || widget.triage != null) &&
            session.synchronized &&
            !notifiedPending &&
            !_seenPending;
        final parallel =
            session.synchronized && (agents.isNotEmpty || bgCount > 0)
            ? BackgroundStrip(
                session: session,
                agents: agents,
                count: bgCount,
                compact: running || pending != null,
                onLocate: _reading.locate,
              )
            : null;
        final prompt = snapshot == null
            ? null
            : findReplyPrompt(items, snapshot, _draft.replies.dismissed);
        if (session.synchronized) _reading.promptChanged(prompt?.identity);
        _reading.sync();
        // 内容不满一屏时列表滑不动，滑动触发不了「加载更早的」：自己接着取，直到填满或没有更早的
        if (session.synchronized &&
            _reading.autoPaging &&
            session.view.before != null &&
            !session.loadingOlder &&
            !session.olderFailed) {
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (!mounted ||
                !_scroll.hasClients ||
                !_reading.autoPaging ||
                generation != session.generation) {
              return;
            }
            final p = _scroll.position;
            if (p.pixels > p.maxScrollExtent - 400) session.loadOlder();
          });
        }
        // 子智能体的活不算主对话的步骤（同电脑端）：不然它夹在回复后面，回复会被当成过渡话收起
        final entries = foldTurns(items, running, const FoldOptions(box: true));
        final queued = snapshot == null ? 0 : queueOf(snapshot).length;
        final retryId = canAct && snapshot != null
            ? retryNoticeId(items, running, queued)
            : null;
        final engine = str(record['engine']) ?? summary?.engine ?? 'claude';
        final turn = TurnContext.of(items)
            .withRetry(retryId, _retrying, () => _retry(retryId!))
            .withUserMenu(
              (item) => _userMenu(
                item,
                editBlocked(
                  item,
                  engine: engine,
                  canAct: canAct,
                  running: running,
                ),
              ),
            )
            .withReview(
              (key) =>
                  ReviewCard(reviews: _reviews!, turnKey: key, canAct: canAct),
            );
        final title = jsTrim(str(record['title']) ?? '').isEmpty
            ? L('未命名会话', 'Untitled conversation')
            : jsTrim(str(record['title'])!);
        final status = pending != null
            ? (L('等你处理', 'Needs you'), c.notify)
            : running
            ? (L('正在回复', 'Replying'), c.statusOnline)
            : record['lastOutcome'] == 'failed'
            ? (L('出错了', 'Error'), c.warn)
            : null;
        final projectName = projectNameOf(
          lists.projects,
          str(record['projectId']),
        );
        final subtitle = [
          ?status?.$1,
          engineName(engine),
          if (projectName.isNotEmpty) projectName,
        ].join(' · ');

        return AppScreen(
          drawer: AppDrawer(
            currentSessionId: widget.sessionId,
            currentDeviceId: widget.deviceId,
          ),
          title: snapshot == null ? summary?.title : null,
          side: tool == null
              ? null
              : Navigator(
                  key: _toolNav,
                  onGenerateInitialRoutes: (_, _) => [
                    MaterialPageRoute<void>(builder: (_) => tool),
                  ],
                ),
          leading: Builder(
            builder: (context) => RoundIconButton(
              icon: Icons.menu,
              tooltip: L('会话列表', 'Sessions'),
              onPressed: () => Scaffold.of(context).openDrawer(),
            ),
          ),
          center: snapshot == null
              ? null
              : Row(
                  children: [
                    const SizedBox(width: 4),
                    Expanded(
                      child: _Capsule(
                        onTap: () => showSessionMenu(
                          context,
                          record: record,
                          actions: _actions,
                          running: running,
                          onNew: (projectId) => openNewSession(
                            context,
                            widget.deviceId,
                            projectId: projectId,
                          ),
                          onArchived: () => Navigator.of(context).maybePop(),
                          onSideChat: () => showSideChat(
                            context,
                            chat: _side,
                            actions: _actions,
                          ),
                          sideChatOff: engines[engine]?.sideChat == false
                              ? L(
                                  '这个引擎还不支持旁聊',
                                  "This engine doesn't support side chat yet",
                                )
                              : null,
                          onTool: project == null
                              ? null
                              : (id) => openTool(
                                  context,
                                  widget.deviceId,
                                  project,
                                  id,
                                  sessionId: widget.sessionId,
                                  showSide: wide ? _showTool : null,
                                ),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              title,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: Fs.ui,
                                height: 1.25,
                                fontWeight: FontWeight.w600,
                                color: c.text,
                              ),
                            ),
                            Row(
                              children: [
                                if (status != null) ...[
                                  Container(
                                    width: 6,
                                    height: 6,
                                    decoration: BoxDecoration(
                                      color: status.$2,
                                      shape: BoxShape.circle,
                                    ),
                                  ),
                                  const SizedBox(width: 4),
                                ],
                                Flexible(
                                  child: Text(
                                    subtitle,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: Fs.label,
                                      height: 1.2,
                                      color: c.textMuted,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(width: 6),
                    ConstrainedBox(
                      constraints: BoxConstraints(maxWidth: narrow ? 114 : 150),
                      child: _Capsule(
                        fill: false,
                        onTap: () => showPanel<void>(
                          context,
                          (_) => SessionModeSheet(
                            session: session,
                            actions: _actions,
                            desktop: _desktop,
                          ),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(
                              Icons.auto_awesome,
                              size: 14,
                              color: c.accentText,
                            ),
                            const SizedBox(width: 4),
                            ..._modelChip(record, c, narrow: narrow),
                            if (record['fast'] == true)
                              Icon(Icons.bolt, size: 15, color: c.warn),
                            Icon(
                              Icons.expand_more,
                              size: 16,
                              color: c.textFaint,
                            ),
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(width: 4),
                  ],
                ),
          trailing: [
            RoundIconButton(
              icon: Icons.edit_square,
              tooltip: L('新对话', 'New conversation'),
              onPressed: () => openNewSession(
                context,
                widget.deviceId,
                projectId: str(record['projectId']),
              ),
            ),
          ],
          body: MessageImageScope(
            images: _messageImages!,
            child: MarkdownImages(
              load: _messageImages!.file,
              describe: imageError,
              child: Column(
                children: [
                  if (!session.synchronized)
                    _SyncStatus(session: session, state: state),
                  if (pending == null)
                    SendStatusBar(
                      draft: _draft,
                      actions: _actions,
                      session: session,
                      onConfirmed: () {
                        if (_rewound != null) setState(() => _rewound = null);
                      },
                    ),
                  if (session.synchronized && _reading.status != null)
                    _LocateBar(position: _reading),
                  if (session.synchronized)
                    PrBar(
                      prs: _prs!,
                      onOpen: (pr) => openPr(
                        context,
                        prs: _prs!,
                        actions: _actions,
                        url: pr.url,
                        running: running,
                      ),
                    ),
                  Expanded(
                    child: Stack(
                      children: [
                        Positioned.fill(
                          child: NotificationListener<ScrollNotification>(
                            onNotification: _reading.onScroll,
                            child: SelectionArea(
                              child: CustomScrollView(
                                controller: _scroll,
                                reverse: true,
                                slivers: [
                                  SliverPadding(
                                    padding: const EdgeInsets.fromLTRB(
                                      16,
                                      12,
                                      16,
                                      16,
                                    ),
                                    sliver: SliverList.list(
                                      key: _reading.listKey,
                                      children: [
                                        if (snapshot != null)
                                          QueuedMessages(
                                            snapshot: snapshot,
                                            actions: _actions,
                                            canAct: canAct,
                                            onRecall: _withdraw,
                                          ),
                                        if (prompt != null)
                                          KeyedSubtree(
                                            key: _promptKey,
                                            child: ReplyCard(
                                              key: ValueKey(prompt.identity),
                                              prompt: prompt,
                                              memory: _draft.replies,
                                              canAct: canAct,
                                              running: running,
                                              onSkip: () => _draft.replies
                                                  .dismiss(prompt),
                                              onSend: (text) => _reply(
                                                prompt,
                                                generation,
                                                text,
                                              ),
                                            ),
                                          ),
                                        if (running &&
                                            pending == null &&
                                            items.isNotEmpty &&
                                            items.last.kind == 'user')
                                          const _Thinking(),
                                        for (final e in entries.reversed)
                                          // 按条目 id 认：新消息插在前面时，缩略图、展开状态不跑到别的条目上
                                          EntryView(
                                            e,
                                            key: ValueKey(entryKey(e)),
                                            context: turn,
                                            session: session,
                                            highlightId: _reading.highlightId,
                                            highlightKey:
                                                _reading.highlightId != null &&
                                                    entryContains(
                                                      e,
                                                      _reading.highlightId!,
                                                    )
                                                ? _reading.highlightKey
                                                : null,
                                          ),
                                        if (session.loadingOlder)
                                          const Padding(
                                            padding: EdgeInsets.all(16),
                                            child: Center(
                                              child: CircularProgressIndicator(
                                                strokeWidth: 2,
                                              ),
                                            ),
                                          ),
                                        if ((session.olderFailed ||
                                                _reading.manualPaging) &&
                                            _reading.status == null &&
                                            session.view.before != null &&
                                            !session.loadingOlder)
                                          Center(
                                            child: TextButton(
                                              onPressed: _reading.loadEarlier,
                                              child: Text(
                                                L('加载更早的', 'Load earlier'),
                                              ),
                                            ),
                                          ),
                                        if (session.synchronized &&
                                            session.error != null)
                                          _Banner(session.error!),
                                        if (_retryError != null)
                                          _Banner(_retryError!),
                                      ],
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                        Positioned(
                          top: 8,
                          left: 16,
                          right: 16,
                          child: SendFeedback(draft: _draft),
                        ),
                        Positioned(
                          right: 16,
                          bottom: 12,
                          child: AnimatedOpacity(
                            opacity: _atBottom ? 0 : 1,
                            duration: const Duration(milliseconds: 150),
                            child: IgnorePointer(
                              ignoring: _atBottom,
                              child: prompt == null
                                  ? RoundIconButton(
                                      icon: Icons.arrow_downward,
                                      tooltip: L('回到最新', 'Jump to latest'),
                                      onPressed: _toBottom,
                                    )
                                  : FilledButton.icon(
                                      icon: const Icon(
                                        Icons.arrow_downward,
                                        size: 18,
                                      ),
                                      onPressed: () => _toPrompt(prompt),
                                      label: Text(
                                        prompt is NextStep
                                            ? L('查看下一步', 'View next step')
                                            : L('查看提问', 'View questions'),
                                      ),
                                    ),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
          bottom: snapshot == null && !_canDraft
              ? null
              : Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (handledElsewhere)
                      _Note(
                        L(
                          '这个请求已经在电脑上处理了',
                          'This request was already handled on the computer',
                        ),
                      ),
                    if (position != null && session.synchronized)
                      _TriageBar(
                        index: position.index,
                        total: position.total,
                        pending: pending != null,
                        onNext: _goNext,
                      ),
                    if (pending != null && parallel != null)
                      Align(alignment: Alignment.centerRight, child: parallel),
                    if (pending != null)
                      ApprovalCard(
                        key: ValueKey((generation, pending.requestId)),
                        request: pending,
                        canAct: canAct,
                        more: pendingList.length - 1,
                        onAnswer: (d) async {
                          if (generation != session.generation ||
                              !_actions.canAct ||
                              !objList(session.view.snapshot?['pending']).any(
                                (p) => p['requestId'] == pending.requestId,
                              )) {
                            throw const LinkNotReady();
                          }
                          final batch = widget.triage;
                          await _actions.answer(pending.requestId, d);
                          batch?.answered.add(session.sessionId);
                        },
                        onStop: running ? () => _actions.interrupt() : null,
                        planNote: pending.kind == 'plan'
                            ? planAfterText(record)
                            : null,
                      )
                    else ...[
                      if (_rewound != null && !running && canAct)
                        RewindBar(onUndo: _undoRewind, busy: _undoing),
                      Composer(
                        trailing: snapshot == null
                            ? null
                            : ContextRing(
                                info: objOrNull(snapshot['context']),
                                canCompact: canAct && !running,
                                onCompact: _actions.compact,
                              ),
                        top: !session.synchronized
                            ? null
                            : running
                            ? RunningStrip(items: items, trailing: parallel)
                            : parallel,
                        draft: _draft,
                        canEdit: _canDraft,
                        placeholder: session.synchronized && !canAct
                            ? L('这部手机只能查看', 'View only on this phone')
                            : null,
                        canAct: canAct,
                        running: running,
                        engineName: engineName(engine),
                        images: _images,
                        onSend: _send,
                        onStop: session.synchronized
                            ? _actions.interrupt
                            : null,
                        // 输入框里已经写的字拿去当描述，开始生成了就清掉
                        onGenerate: () async {
                          final revision = _draft.revision;
                          if (await showImageGen(context, _desktop, (
                                input,
                              ) async {
                                if (generation != session.generation) {
                                  throw Exception(
                                    L(
                                      '连接已更新，请重新打开生成图片面板。',
                                      'Reopen the image panel after reconnecting.',
                                    ),
                                  );
                                }
                                await _actions.generateImage(input);
                              }, _draft.text) &&
                              mounted &&
                              _draft.revision == revision) {
                            _draft.clear();
                          }
                        },
                      ),
                    ],
                  ],
                ),
        );
      },
    );
    // 右边栏开着时，返回先在栏里退一页，退到头关掉栏（窄屏也套着，转屏时页面不重建）
    return ToolHost(
      show: wide ? _showTool : null,
      close: _closeTool,
      child: PopScope(
        canPop: tool == null,
        onPopInvokedWithResult: (didPop, _) {
          if (didPop) return;
          final nav = _toolNav?.currentState;
          if (nav != null && nav.canPop()) {
            nav.pop();
          } else {
            _closeTool();
          }
        },
        child: screen,
      ),
    );
  }
}

/// 模型胶囊里的字：「模型 · 强度」，窄时模型名截断
List<Widget> _modelChip(Json record, AppColors c, {required bool narrow}) {
  final chip = modeChip(record);
  final style = TextStyle(
    fontSize: Fs.meta,
    fontWeight: FontWeight.w500,
    color: c.text,
  );
  // 计划中：最前面一个清单图标（先出计划开着，docs/mobile-app.md §15.2）
  final plan = [
    if (inPlan(record)) ...[
      Icon(Icons.checklist, size: 14, color: c.accentText),
      const SizedBox(width: 4),
    ] else if (isWide(str(record['permissionMode']))) ...[
      // 完全放行 / 自动审核开着：橙色提醒
      Icon(
        Icons.warning_amber_rounded,
        size: 14,
        color: c.warn,
        semanticLabel: modeChip(record).permission,
      ),
      const SizedBox(width: 4),
    ],
  ];
  if (narrow || chip.model == null || chip.effort == null) {
    return [
      ...plan,
      Flexible(
        child: Text(
          modelChipText(record),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: style,
        ),
      ),
    ];
  }
  return [
    ...plan,
    Flexible(
      child: Text(
        chip.model!,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: style,
      ),
    ),
    Flexible(
      child: Text(
        ' · ${chip.effort}',
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: style,
      ),
    ),
  ];
}

/// 顶栏的胶囊：白底细边圆角，点开面板
class _Capsule extends StatelessWidget {
  const _Capsule({required this.child, required this.onTap, this.fill = true});
  final Widget child;
  final VoidCallback onTap;

  /// 撑满给的宽度（标题胶囊）；false 时跟着内容宽（模型胶囊）
  final bool fill;
  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    return Material(
      color: c.bgSurface,
      shape: StadiumBorder(side: BorderSide(color: c.borderCard)),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Container(
          height: 44,
          padding: const EdgeInsets.symmetric(horizontal: 12),
          alignment: fill ? Alignment.centerLeft : null,
          child: child,
        ),
      ),
    );
  }
}

class _Banner extends StatelessWidget {
  const _Banner(this.text);
  final String text;
  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 8),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: c.danger.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(Radii.card),
      ),
      child: Text(
        text,
        style: TextStyle(fontSize: Fs.list, color: c.danger),
      ),
    );
  }
}

class _LocateBar extends StatelessWidget {
  const _LocateBar({required this.position});
  final ReadingPosition position;
  @override
  Widget build(BuildContext context) {
    final status = position.status!;
    final message = switch (status) {
      LocateStatus.looking => L('正在定位原消息…', 'Finding message…'),
      LocateStatus.paused => L('已向前查找 5 页', 'Checked 5 earlier pages'),
      LocateStatus.failed => L('定位未完成', 'Could not locate message'),
      LocateStatus.missing => L('原消息已不可用', 'Original message is unavailable'),
      LocateStatus.found => L('已定位原消息', 'Message located'),
    };
    return ColoredBox(
      color: context.colors.accentSoft,
      child: Padding(
        padding: const EdgeInsets.only(left: 16),
        child: Row(
          children: [
            Expanded(
              child: Text(
                message,
                style: TextStyle(
                  fontSize: Fs.ui,
                  color: context.colors.accentText,
                ),
              ),
            ),
            if (status == LocateStatus.paused || status == LocateStatus.failed)
              TextButton(
                onPressed: position.resume,
                child: Text(
                  status == LocateStatus.failed
                      ? L('重试', 'Retry')
                      : L('继续查找', 'Continue'),
                ),
              ),
            IconButton(
              tooltip: status == LocateStatus.looking
                  ? L('取消定位', 'Cancel search')
                  : L('关闭定位', 'Dismiss'),
              icon: const Icon(Icons.close, size: 18),
              onPressed: position.cancel,
            ),
          ],
        ),
      ),
    );
  }
}

/// 状态放在视口顶部，回看较早内容时也能看见。只有新快照可以恢复操作。
class _SyncStatus extends StatelessWidget {
  const _SyncStatus({required this.session, required this.state});
  final SessionController session;
  final LinkState? state;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final stamp = session.lastSync;
    final time = stamp == null
        ? ''
        : TimeOfDay.fromDateTime(stamp).format(context);
    final previous = session.previewing
        ? L(' · 上次同步 $time，正文只读', ' · Read-only since $time')
        : '';
    final failed = session.syncFailed;
    if (state != LinkState.ready) {
      return StateBanner(
        deviceId: session.deviceId,
        state: state,
        suffix: previous,
        onDetails: () => openConnectionDetails(context, session.deviceId),
      );
    }
    return Container(
      color: c.bgSubtle,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      child: Row(
        children: [
          if (!failed) ...[
            const SizedBox.square(
              dimension: 14,
              child: CircularProgressIndicator(strokeWidth: 2),
            ),
            const SizedBox(width: 10),
          ],
          Expanded(
            child: Text(
              failed
                  ? L('同步失败，请重试', 'Sync failed. Try again.')
                  : L('正在同步会话…', 'Syncing conversation…') + previous,
              style: TextStyle(
                color: failed ? c.danger : c.textSecondary,
                fontSize: Fs.meta,
              ),
            ),
          ),
          if (failed)
            TextButton(onPressed: session.retry, child: Text(L('重试', 'Retry'))),
          IconButton(
            tooltip: L('连接详情', 'Connection details'),
            onPressed: () => openConnectionDetails(context, session.deviceId),
            icon: const Icon(Icons.info_outline, size: 19),
          ),
        ],
      ),
    );
  }
}

/// 进度表示浏览到第几个，不将跳过的任务标为完成。
class _TriageBar extends StatelessWidget {
  const _TriageBar({
    required this.index,
    required this.total,
    required this.pending,
    required this.onNext,
  });
  final int index;
  final int total;
  final bool pending;
  final VoidCallback onNext;
  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 4, 16, 0),
      padding: const EdgeInsets.only(left: 14, right: 4),
      decoration: BoxDecoration(
        color: c.notify.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(16),
      ),
      child: Row(
        children: [
          Flexible(
            child: Text(
              L('等你处理', 'Needs you'),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: Fs.meta, color: c.textSecondary),
            ),
          ),
          const SizedBox(width: 8),
          Text(
            '$index / $total',
            style: TextStyle(fontSize: Fs.meta, color: c.textSecondary),
          ),
          const Spacer(),
          TextButton(
            onPressed: onNext,
            child: Text(
              index < total
                  ? L('下一个', 'Next')
                  : pending
                  ? L('稍后处理', 'Later')
                  : L('核对待办', 'Check tasks'),
            ),
          ),
        ],
      ),
    );
  }
}

class _Note extends StatelessWidget {
  const _Note(this.text);
  final String text;
  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.fromLTRB(16, 4, 16, 0),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: c.bgSubtle,
        borderRadius: BorderRadius.circular(16),
      ),
      child: Text(
        text,
        style: TextStyle(fontSize: Fs.meta, color: c.textSecondary),
      ),
    );
  }
}

/// 刚发出、还没有任何输出时的一行「正在思考」
class _Thinking extends StatelessWidget {
  const _Thinking();
  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Row(
        children: [
          SizedBox.square(
            dimension: 14,
            child: CircularProgressIndicator(strokeWidth: 1.5, color: c.accent),
          ),
          const SizedBox(width: 10),
          Text(
            L('正在思考…', 'Thinking…'),
            style: TextStyle(fontSize: Fs.list, color: c.textMuted),
          ),
        ],
      ),
    );
  }
}

/// 输入框上方的运行小条：正在跑的那一步（命令、工具、改文件）和计时；没在跑步骤时写「正在思考」「正在请求模型」。
/// 计时从这一步出现在手机上时开始数（不用电脑的时间，避免两边时钟差）
class RunningStrip extends StatefulWidget {
  const RunningStrip({super.key, required this.items, this.trailing});
  final List<Item> items;
  final Widget? trailing;
  @override
  State<RunningStrip> createState() => _RunningStripState();
}

class _RunningStripState extends State<RunningStrip> {
  String? _key;
  DateTime _since = DateTime.now();
  late final Timer _timer = Timer.periodic(
    const Duration(seconds: 1),
    (_) => setState(() {}),
  );

  @override
  void initState() {
    super.initState();
    _timer;
  }

  @override
  void dispose() {
    _timer.cancel();
    super.dispose();
  }

  ({String key, String text, IconData icon, bool mono}) _current() {
    for (final i in widget.items.reversed) {
      if (i.isToolLike && i.status == 'running') {
        final mono =
            i.kind == 'command' && (str(i['description']) ?? '').isEmpty;
        return (
          key: i.id,
          text: '${stepVerb(i)} · ${stepTitle(i)}',
          icon: stepIcon(i),
          mono: mono,
        );
      }
      if (i.kind == 'user') break;
    }
    final last = widget.items.isEmpty ? null : widget.items.last;
    if (last != null && last.kind == 'reasoning' && last.status == 'running') {
      return (
        key: last.id,
        text: L('正在思考', 'Thinking'),
        icon: Icons.psychology_outlined,
        mono: false,
      );
    }
    if (last != null && last.kind == 'assistant' && last.status == 'running') {
      return (
        key: last.id,
        text: L('正在回复', 'Writing'),
        icon: Icons.edit_outlined,
        mono: false,
      );
    }
    return (
      key: 'wait:${last?.id}',
      text: L('正在请求模型', 'Waiting for the model'),
      icon: Icons.hourglass_empty,
      mono: false,
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final now = _current();
    if (now.key != _key) {
      _key = now.key;
      _since = DateTime.now();
    }
    final s = DateTime.now().difference(_since).inSeconds;
    final time = '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';
    // 放在输入框卡片的第一行（Composer.top），下面一条细线隔开
    return Container(
      padding: const EdgeInsets.fromLTRB(10, 4, 10, 8),
      margin: const EdgeInsets.only(bottom: 2),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: c.borderSubtle)),
      ),
      child: Row(
        children: [
          SizedBox.square(
            dimension: 12,
            child: CircularProgressIndicator(strokeWidth: 1.5, color: c.accent),
          ),
          const SizedBox(width: 8),
          Icon(now.icon, size: 15, color: c.textMuted),
          const SizedBox(width: 6),
          Expanded(
            child: Text(
              now.text,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: Fs.meta,
                color: c.textSecondary,
                fontFamily: now.mono ? 'monospace' : null,
              ),
            ),
          ),
          Text(
            time,
            style: TextStyle(fontSize: Fs.meta, color: c.textFaint),
          ),
          ?widget.trailing,
        ],
      ),
    );
  }
}
