// Git（docs/mobile-app.md §8.4，照网页版 features/tools/GitScreen.tsx）：大标题是项目名，下面一行分支 · 上游 · ↑↓；
// 改动按冲突 / 已暂存 / 没暂存 / 未跟踪分组，每行状态角标 + 路径 +「+N −N」，点开看改动；底部提交卡片（说明、提交后推送、全部暂存、提交）
// 和推送按钮，提交、推送前确认。放弃改动、强推、删分支、改写历史都不在手机上做（电脑网关也不放行）。
import 'dart:convert';
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';

import '../../app/scope.dart';
import '../../data/tasks.dart' show Tone;
import '../../data/tools.dart';
import '../../i18n/i18n.dart';
import '../../protocol/json.dart';
import '../../ui/theme/theme.dart';
import '../../ui/theme/tokens.dart';
import '../../ui/theme/type.dart';
import '../../ui/image_viewer.dart';
import '../../ui/widgets.dart';
import '../session/approval_card.dart' show confirm;
import '../session/items.dart' show DiffView;
import 'common.dart';

class GitScreen extends StatefulWidget {
  const GitScreen(this.tool, {super.key});
  final ToolContext tool;
  @override
  State<GitScreen> createState() => _GitScreenState();
}

/// 暂存 / 提交 / 推送：一次只做一件，结果里带着最新状态
mixin _GitAction<T extends StatefulWidget> on State<T> {
  ToolContext get tool;
  ToolData get source;
  // 确认和执行之间，连接或目录变化就作废这次操作。
  Object get _target =>
      (source, AppScope.read(context).connections.link(tool.deviceId)?.hello);
  String? busy;
  String? actionError;
  String? done;

  Future<bool> run(
    String label,
    String method,
    Object? arg, {
    String? success,
    void Function(GitStatus)? onStatus,
  }) async {
    if (busy != null || !source.canWriteGit) return false;
    final target = _target;
    setState(() {
      busy = label;
      actionError = null;
      done = null;
    });
    try {
      if (source.outsideList) {
        await source.reload();
        if (!mounted || target != _target || !source.canWriteGit) return false;
      }
      final r = obj(
        await callTool(
          AppScope.read(context).connections,
          tool.deviceId,
          method,
          [
            {'projectId': tool.project.id},
            arg,
          ],
        ),
      );
      // 等结果时离开了这一页：不再碰已经释放的状态
      if (!mounted || target != _target || !source.canWriteGit) return false;
      final status = objOrNull(r['status']);
      if (status != null) onStatus?.call(GitStatus(status));
      if (r['ok'] == true) {
        if (success != null) done = success;
        return true;
      }
      actionError = gitFailureText(obj(r['failure']));
    } catch (e) {
      actionError = toolError(e);
    } finally {
      if (mounted) setState(() => busy = null);
    }
    return false;
  }
}

class _GitScreenState extends State<GitScreen> with _GitAction {
  @override
  ToolContext get tool => widget.tool;
  late ToolData _status = tool.readWorkspace(context, 'projectTools:gitStatus');
  @override
  ToolData get source => _status;
  final _message = TextEditingController();
  bool _pushAfter = false;

  void _switch(String? copyId) {
    if (busy != null) return;
    final workspace = _status.workspace!.select(copyId);
    _status.dispose();
    setState(() {
      actionError = done = null;
      _status = tool.readWorkspace(
        context,
        'projectTools:gitStatus',
        workspace: workspace,
      );
    });
  }

  @override
  void dispose() {
    _status.dispose();
    _message.dispose();
    super.dispose();
  }

  GitStatus? get _s {
    final d = objOrNull(_status.data);
    return d == null ? null : GitStatus(d);
  }

  void _onStatus(GitStatus next) => _status.set(gitKeepCounts(next, _s));

  Future<void> _stage(bool staged, Object paths) => run(
    'stage',
    staged ? 'projectTools:gitUnstage' : 'projectTools:gitStage',
    paths,
    onStatus: _onStatus,
  );

  Future<void> _commit(GitStatus s) async {
    final target = _target;
    final files = gitCommitFiles(s);
    final staged = s.files(GitArea.staged).isNotEmpty;
    final remote = gitRemote(s);
    final text = [
      _message.text.trim(),
      '',
      staged
          ? L(
              '提交已暂存的 ${files.length} 个文件：',
              'Commit ${files.length} staged ${files.length == 1 ? 'file' : 'files'}:',
            )
          : L(
              '暂存并提交全部 ${files.length} 个文件：',
              'Stage and commit all ${files.length} ${files.length == 1 ? 'file' : 'files'}:',
            ),
      for (final f in files.take(20))
        '${f.code == '?' ? 'A' : f.code} ${f.path}',
      if (files.length > 20)
        L('…等 ${files.length} 个', '…${files.length} in total'),
      if (_pushAfter && remote != null)
        L('提交后推送到 $remote。', 'Then push to $remote.'),
    ].join('\n');
    final ok = await confirm(
      context,
      '${L('提交到 ${s.branch ?? '当前分支'}', 'Commit to ${s.branch ?? 'current branch'}')}\n\n$text',
      ok: _pushAfter ? L('提交并推送', 'Commit and push') : L('提交', 'Commit'),
    );
    if (!ok || !mounted || target != _target) return;
    final done = await run(
      'commit',
      'projectTools:gitCommit',
      {'message': _message.text.trim(), 'all': !staged, 'push': _pushAfter},
      success: _pushAfter
          ? L('已提交并推送', 'Committed and pushed')
          : L('已提交', 'Committed'),
      onStatus: _onStatus,
    );
    if (done) {
      _message.clear();
      // 提交完收起键盘（不然焦点还在说明框里，键盘又弹出来）
      if (mounted) FocusScope.of(context).unfocus();
    }
  }

  Future<void> _push(GitStatus s) async {
    final target = _target;
    final remote = gitRemote(s);
    final ok = await confirm(
      context,
      s.upstream != null
          ? L(
              '把 ${s.branch} 的 ${s.ahead} 个提交推送到 ${s.upstream}。',
              'Push ${s.ahead} ${s.ahead == 1 ? 'commit' : 'commits'} on ${s.branch} to ${s.upstream}.',
            )
          : L(
              '把 ${s.branch} 发布到 $remote，并设为上游分支。',
              'Publish ${s.branch} to $remote and set it as the upstream branch.',
            ),
      ok: L('推送', 'Push'),
    );
    if (!ok || !mounted || target != _target) return;
    await run(
      'push',
      'projectTools:gitPush',
      {'publish': s.upstream == null},
      success: L('已推送', 'Pushed'),
      onStatus: _onStatus,
    );
  }

  @override
  Widget build(BuildContext context) {
    final services = AppScope.of(context);
    return ListenableBuilder(
      listenable: Listenable.merge([_status, services.connections]),
      builder: (context, _) {
        final s = _s;
        final canAct = _status.canWriteGit;
        final disabled = !canAct || busy != null;
        return ToolFrame(
          title: 'Git',
          heading: tool.project.name,
          crumb: s != null && s.repo ? _Branch(s) : null,
          loading: _status.loading,
          onRefresh: _status.expired ? null : _status.reload,
          footer: s != null && s.repo && canAct ? _footer(s, disabled) : null,
          children: [
            WorkspaceBar(
              tool,
              _status,
              onSwitch: busy == null ? _switch : null,
            ),
            if (s == null)
              ToolLoading(error: _status.error)
            else if (s.missing)
              EmptyState(
                icon: Icons.account_tree_outlined,
                title: L('电脑上没有找到 Git', 'Git not found on the computer'),
                body: L('安装 Git 后再试。', 'Install Git and try again.'),
              )
            else if (!s.repo)
              EmptyState(
                icon: Icons.account_tree_outlined,
                title: L('不是 Git 仓库', 'Not a Git repository'),
                body: L(
                  '这个项目还没有用 Git 管理。',
                  "This project isn't managed with Git yet.",
                ),
              )
            else
              ..._body(s, canAct, disabled),
          ],
        );
      },
    );
  }

  List<Widget> _body(GitStatus s, bool canAct, bool disabled) {
    final count = gitChangeCount(s);
    return [
      if (_status.error != null) ToolBanner(_status.error!, tone: Tone.danger),
      if (actionError != null) ToolBanner(actionError!, tone: Tone.danger),
      if (done != null) ToolBanner(done!),
      if (s.operation != null)
        ToolBanner(
          L(
            '正在进行 ${s.operation}，请到电脑上完成或中止。',
            'A ${s.operation} is in progress. Finish or abort it on your computer.',
          ),
          tone: Tone.warn,
        ),
      if (s.busySessions > 0)
        ToolBanner(
          L(
            'AI 正在这个工作区运行，它可能还在改文件。',
            'AI is running in this workspace and may still be editing files.',
          ),
          tone: Tone.warn,
        ),
      if (s.behind > 0)
        ToolBanner(
          L(
            '远端有 ${s.behind} 个新提交，拉取请到电脑上做。',
            'The remote has ${s.behind} new ${s.behind == 1 ? 'commit' : 'commits'}. Pull on your computer.',
          ),
        ),
      if (count == 0)
        EmptyState(
          icon: Icons.check_circle_outline,
          title: L('没有改动', 'No changes'),
          body: L('工作区是干净的。', 'The working tree is clean.'),
        ),
      for (final area in GitArea.values)
        if (s.files(area) case final files when files.isNotEmpty) ...[
          GroupTitle(
            gitAreaTitle(area),
            count: files.length,
            action: canAct && area != GitArea.conflicted
                ? TextButton(
                    onPressed: disabled
                        ? null
                        : () => _stage(
                            area == GitArea.staged,
                            area == GitArea.staged
                                ? 'all'
                                : [for (final f in files) f.path],
                          ),
                    child: Text(
                      area == GitArea.staged
                          ? L('全部取消暂存', 'Unstage all')
                          : L('全部暂存', 'Stage all'),
                      style: const TextStyle(fontSize: Fs.meta),
                    ),
                  )
                : null,
          ),
          Group(
            children: [
              for (final f in files)
                _FileRow(
                  file: f,
                  area: area,
                  canAct: canAct && area != GitArea.conflicted,
                  busy: disabled,
                  onOpen: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => _DiffPage(
                        tool: tool,
                        area: area,
                        file: f,
                        workspace: _status.workspace!,
                      ),
                    ),
                  ),
                  onStage: () => _stage(area == GitArea.staged, [f.path]),
                ),
            ],
          ),
        ],
      if (s.truncated)
        ToolNote(
          L(
            '改动太多，只列出了前 5000 项。',
            'Too many changes. Only the first 5000 are listed.',
          ),
        ),
    ];
  }

  Widget? _footer(GitStatus s, bool disabled) {
    final c = context.colors;
    final count = gitChangeCount(s);
    final canPush = gitCanPush(s);
    if (count == 0 && !canPush) return null;
    final stagedCount = s.files(GitArea.staged).length;
    final unstaged = [
      for (final f in [
        ...s.files(GitArea.unstaged),
        ...s.files(GitArea.untracked),
      ])
        f.path,
    ];
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 10),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (count > 0)
            Container(
              padding: const EdgeInsets.fromLTRB(12, 6, 12, 10),
              decoration: BoxDecoration(
                color: c.bgSurface,
                borderRadius: BorderRadius.circular(Radii.card),
                border: Border.all(color: c.borderComposer),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  TextField(
                    controller: _message,
                    minLines: 1,
                    maxLines: 4,
                    onChanged: (_) => setState(() {}),
                    style: TextStyle(fontSize: Fs.prose, color: c.text),
                    decoration: InputDecoration(
                      isDense: true,
                      border: InputBorder.none,
                      hintText: L('提交说明', 'Commit message'),
                      hintStyle: TextStyle(color: c.textFaint),
                    ),
                  ),
                  Row(
                    children: [
                      Checkbox(
                        value: _pushAfter,
                        visualDensity: VisualDensity.compact,
                        onChanged: s.remotes.isEmpty || s.detached
                            ? null
                            : (v) => setState(() => _pushAfter = v == true),
                      ),
                      Text(
                        L('提交后推送', 'Push after commit'),
                        style: TextStyle(
                          fontSize: Fs.meta,
                          color: c.textSecondary,
                        ),
                      ),
                    ],
                  ),
                  Row(
                    children: [
                      if (unstaged.isNotEmpty) ...[
                        OutlinedButton(
                          onPressed: disabled
                              ? null
                              : () => _stage(false, unstaged),
                          style: OutlinedButton.styleFrom(
                            shape: const StadiumBorder(),
                            side: BorderSide(color: c.borderCard),
                            foregroundColor: c.text,
                          ),
                          child: Text(L('全部暂存', 'Stage all')),
                        ),
                        const SizedBox(width: 8),
                      ],
                      Expanded(
                        child: FilledButton(
                          style: FilledButton.styleFrom(
                            backgroundColor: c.btnPrimaryBg,
                            foregroundColor: c.btnPrimaryText,
                            shape: const StadiumBorder(),
                          ),
                          onPressed:
                              disabled ||
                                  _message.text.trim().isEmpty ||
                                  s.files(GitArea.conflicted).isNotEmpty
                              ? null
                              : () => _commit(s),
                          child: Text(
                            busy == 'commit'
                                ? L('正在提交…', 'Committing…')
                                : stagedCount > 0
                                ? L(
                                    '提交 $stagedCount 个文件',
                                    'Commit $stagedCount ${stagedCount == 1 ? 'file' : 'files'}',
                                  )
                                : L(
                                    '提交全部改动（$count）',
                                    'Commit all changes ($count)',
                                  ),
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          if (canPush) ...[
            if (count > 0) const SizedBox(height: 8),
            SecondaryButton(
              icon: Icons.upload,
              label: s.upstream != null
                  ? L(
                      '推送 ${s.ahead} 个提交',
                      'Push ${s.ahead} ${s.ahead == 1 ? 'commit' : 'commits'}',
                    )
                  : L(
                      '发布分支到 ${gitRemote(s)}',
                      'Publish branch to ${gitRemote(s)}',
                    ),
              onPressed: disabled ? null : () => _push(s),
            ),
          ],
        ],
      ),
    );
  }
}

class _Branch extends StatelessWidget {
  const _Branch(this.s);
  final GitStatus s;
  @override
  Widget build(BuildContext context) {
    final branch = s.detached
        ? L('分离 HEAD', 'Detached HEAD')
        : (s.branch ?? L('（没有分支）', '(no branch)'));
    final rest = [
      if (s.upstream != null) ' → ${s.upstream}',
      if (s.ahead > 0) ' · ↑${s.ahead}',
      if (s.behind > 0) ' ↓${s.behind}',
      if (s.initial)
        ' · ${L('还没有提交', 'No commits yet')}'
      else if (s.upstream == null)
        ' · ${L('没有上游分支', 'No upstream branch')}',
    ].join();
    return Row(
      children: [
        const Icon(Icons.account_tree_outlined, size: 14),
        const SizedBox(width: 6),
        Flexible(
          child: Text.rich(
            TextSpan(
              children: [
                TextSpan(
                  text: branch,
                  style: const TextStyle(fontFamily: 'monospace'),
                ),
                TextSpan(text: rest),
              ],
            ),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ),
      ],
    );
  }
}

/// 状态角标：低透明度底色 + 同色字（改 = 暖色，新增 = 绿，删除 / 冲突 = 红，其余 = 灰）
class GitBadge extends StatelessWidget {
  const GitBadge(this.code, {super.key});
  final String code;
  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final color = switch (code) {
      'D' || 'U' => c.danger,
      'A' || '?' => c.success,
      'M' => c.warn,
      _ => c.textMuted,
    };
    return Tooltip(
      message: gitCodeText(code),
      child: Container(
        width: 24,
        height: 24,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.15),
          borderRadius: BorderRadius.circular(6),
        ),
        child: Text(
          code == '?' ? 'U' : code,
          style: TextStyle(
            fontSize: Fs.label,
            fontWeight: FontWeight.w600,
            fontFamily: 'monospace',
            color: color,
          ),
        ),
      ),
    );
  }
}

String _dirOf(String path) {
  final i = path.lastIndexOf('/');
  return i < 0 ? '' : path.substring(0, i + 1);
}

class _FileRow extends StatelessWidget {
  const _FileRow({
    required this.file,
    required this.area,
    required this.canAct,
    required this.busy,
    required this.onOpen,
    required this.onStage,
  });
  final GitFileChange file;
  final GitArea area;
  final bool canAct;
  final bool busy;
  final VoidCallback onOpen;
  final VoidCallback onStage;
  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final staged = area == GitArea.staged;
    return Row(
      children: [
        Expanded(
          child: InkWell(
            onTap: file.submodule ? null : onOpen,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 9, 8, 9),
              child: Row(
                children: [
                  GitBadge(file.code),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          baseName(file.path),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: Fs.meta,
                            fontFamily: 'monospace',
                            color: c.text,
                          ),
                        ),
                        // 第二行：增删行数 + 所在目录（长路径截掉的是目录，文件名总能看到）
                        Row(
                          children: [
                            if (file.insertions != null) ...[
                              LineStat(file.insertions!, file.deletions),
                              const SizedBox(width: 8),
                            ],
                            Expanded(
                              child: Text(
                                [
                                  _dirOf(file.path),
                                  if (file.origPath != null)
                                    '← ${file.origPath}',
                                ].where((x) => x.isNotEmpty).join('  '),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: Fs.label,
                                  fontFamily: 'monospace',
                                  color: c.textFaint,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
        if (canAct)
          IconButton(
            tooltip: staged
                ? L('取消暂存 ${file.path}', 'Unstage ${file.path}')
                : L('暂存 ${file.path}', 'Stage ${file.path}'),
            onPressed: busy ? null : onStage,
            icon: Icon(
              staged ? Icons.remove : Icons.add,
              size: 20,
              color: c.textMuted,
            ),
          ),
      ],
    );
  }
}

class _DiffPage extends StatefulWidget {
  const _DiffPage({
    required this.tool,
    required this.area,
    required this.file,
    required this.workspace,
  });
  final ToolContext tool;
  final GitArea area;
  final GitFileChange file;
  final ToolWorkspace workspace;
  @override
  State<_DiffPage> createState() => _DiffPageState();
}

class _DiffPageState extends State<_DiffPage> with _GitAction {
  @override
  ToolContext get tool => widget.tool;
  @override
  ToolData get source => _diff;
  late final ToolData _diff = tool.readWorkspace(
    context,
    'projectTools:gitDiff',
    workspace: widget.workspace,
    arg: {
      'path': widget.file.path,
      'area': widget.area.name,
      'origPath': ?widget.file.origPath,
    },
  );

  @override
  void dispose() {
    _diff.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final staged = widget.area == GitArea.staged;
    return ListenableBuilder(
      listenable: _diff,
      builder: (context, _) {
        final d = objOrNull(_diff.data);
        final canAct = _diff.canWriteGit && widget.area != GitArea.conflicted;
        return ToolFrame(
          title: baseName(widget.file.path),
          subtitle: '${gitAreaTitle(widget.area)} · ${widget.file.path}',
          loading: _diff.loading,
          onRefresh: _diff.expired ? null : _diff.reload,
          footer: canAct
              ? Padding(
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, 10),
                  child: SecondaryButton(
                    icon: staged ? Icons.remove : Icons.add,
                    label: staged
                        ? L('取消暂存这个文件', 'Unstage this file')
                        : L('暂存这个文件', 'Stage this file'),
                    onPressed: busy != null
                        ? null
                        : () async {
                            final ok = await run(
                              'stage',
                              staged
                                  ? 'projectTools:gitUnstage'
                                  : 'projectTools:gitStage',
                              [widget.file.path],
                            );
                            if (ok && context.mounted) {
                              Navigator.of(context).pop();
                            }
                          },
                  ),
                )
              : null,
          children: [
            WorkspaceBar(tool, _diff),
            if (actionError != null)
              ToolBanner(actionError!, tone: Tone.danger),
            if (d == null)
              ToolLoading(error: _diff.error)
            // 图片：改前 / 改后两张（§15.17，旧电脑不带 images，照旧写二进制文件）
            else if (d['images'] is Map)
              ImageCompare(obj(d['images']), path: widget.file.path)
            else if (d['tooLarge'] == true && d['image'] == true)
              EmptyState(
                icon: Icons.image_outlined,
                title: L('图片太大', 'Image too large'),
                body: L(
                  '超过 8 MB，请到电脑上看。',
                  'Over 8 MB. View it on your computer.',
                ),
              )
            else if (d['binary'] == true)
              EmptyState(
                icon: Icons.insert_drive_file_outlined,
                title: L('二进制文件', 'Binary file'),
                body: L('不能按行比较。', "Can't compare line by line."),
              )
            else if (d['tooLarge'] == true)
              EmptyState(
                icon: Icons.insert_drive_file_outlined,
                title: L('文件太大', 'File too large'),
                body: L(
                  '超过 2 MB，请到电脑上看。',
                  'Over 2 MB. View it on your computer.',
                ),
              )
            else ...[
              Padding(
                padding: const EdgeInsets.fromLTRB(4, 0, 4, 8),
                child: LineStat(
                  (d['added'] as num?)?.toInt() ?? 0,
                  (d['removed'] as num?)?.toInt() ?? 0,
                ),
              ),
              Container(
                clipBehavior: Clip.antiAlias,
                decoration: BoxDecoration(
                  color: c.bgSurface,
                  border: Border.all(color: c.borderSubtle),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: DiffView(str(d['diff']) ?? ''),
              ),
              if (d['cut'] == true)
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: ToolNote(
                    L(
                      '改动太多，只显示了前面一部分，完整的请到电脑上看。',
                      'Too many changes. Only the first part is shown; view the full diff on your computer.',
                    ),
                  ),
                ),
            ],
          ],
        );
      },
    );
  }
}

/// Git 改动里的图片（§15.17）：改前、改后上下两张（手机窄，不并排），点开全屏；
/// 一端没有（新增 / 删除）、是 Git LFS、不是图片、太大时写原因
class ImageCompare extends StatelessWidget {
  const ImageCompare(this.images, {super.key, required this.path});
  final Json images;
  final String path;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      _side(context, L('改前', 'Before'), images['original'], added: true),
      const SizedBox(height: 16),
      _side(context, L('改后', 'After'), images['modified'], added: false),
    ],
  );

  Widget _side(
    BuildContext context,
    String label,
    Object? side, {
    required bool added,
  }) {
    final c = context.colors;
    final data = side is Map ? str(side['dataUrl']) : null;
    final comma = data?.indexOf(',') ?? -1;
    Uint8List? bytes;
    if (data != null && comma > 0) {
      try {
        bytes = base64Decode(data.substring(comma + 1));
      } on FormatException {
        bytes = null;
      }
    }
    final reason = switch (side is Map ? side['unavailable'] : null) {
      _ when bytes != null => null,
      'lfs' => L(
        'Git LFS 文件，手机上看不了',
        'Git LFS file — not viewable on the phone',
      ),
      'notImage' => L('不是能显示的图片', 'Not a displayable image'),
      'tooLarge' => L('太大，请到电脑上看', 'Too large — view it on the computer'),
      _ when side == null =>
        added
            ? L('没有（新文件）', 'None (new file)')
            : L('没有（已删除）', 'None (deleted)'),
      _ => L('打不开这张图', "Can't open this image"),
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          label,
          style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
        ),
        const SizedBox(height: 6),
        if (bytes == null)
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: c.bgSubtle,
              borderRadius: BorderRadius.circular(Radii.code),
            ),
            child: Text(
              reason ?? '',
              style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
            ),
          )
        else
          GestureDetector(
            onTap: () => Navigator.of(context).push(
              MaterialPageRoute<void>(
                builder: (_) => ImageViewer(
                  title: '$label · ${path.split('/').last}',
                  load: () async => bytes!,
                ),
              ),
            ),
            child: Container(
              constraints: const BoxConstraints(maxHeight: 260),
              decoration: BoxDecoration(
                color: c.bgSubtle,
                borderRadius: BorderRadius.circular(Radii.code),
                border: Border.all(color: c.borderSubtle),
              ),
              clipBehavior: Clip.antiAlias,
              child: Image.memory(
                bytes,
                fit: BoxFit.contain,
                errorBuilder: (_, _, _) => Padding(
                  padding: const EdgeInsets.all(16),
                  child: Text(
                    L('打不开这张图', "Can't open this image"),
                    style: TextStyle(fontSize: Fs.meta, color: c.textMuted),
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }
}
