import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:pixelsky_app/data/reply_prompt.dart';
import 'package:pixelsky_app/protocol/json.dart';
import 'package:pixelsky_app/protocol/reduce.dart';

const _question = {
  'kind': 'assistant',
  'id': 'q',
  'status': 'running',
  'text': '需要你选择',
  'questions': [
    {
      'question': '用哪个？',
      'options': [
        {'label': '甲'},
        {'label': '乙'},
      ],
    },
    {'question': '补充说明'},
  ],
};
const _user = {'kind': 'user', 'id': 'u', 'text': '继续'};
const _wrap = {
  'recap': '检查完成',
  'ask': '继续吗？',
  'actions': ['继续', '结束'],
};

Json _step([Json value = _wrap]) => {
  'kind': 'tool',
  'id': 'w',
  'name': 'mcp__pixelsky_turn__wrap_up',
  'status': 'completed',
  'output': jsonEncode({
    'text':
        '[pixelsky:wrap_up:${base64.encode(utf8.encode(jsonEncode(value)))}]',
  }),
};

ReplyPrompt? _find(
  List<Json> items, {
  Json snapshot = const {},
  Set<String> skip = const {},
}) => findReplyPrompt(itemsOf(items), {'state': 'idle', ...snapshot}, skip);

void main() {
  test('运行中和结束后都可答，审批先处理，跳过异步问题才轮到下一步', () {
    var s = emptySnapshot({}, [_user]);
    for (final event in [
      {'type': 'turn_started', 'turnId': 't'},
      {'type': 'item_started', 'item': _question},
      {'type': 'item_delta', 'itemId': 'q', 'field': 'text', 'delta': '。'},
      {'type': 'item_completed', 'item': _step()},
    ]) {
      s = reduce(s, event);
    }
    final items = itemsOf(s['items']);
    final prompt = findReplyPrompt(items, s, {}) as AsyncQuestions;
    expect(prompt.questions.first.options.last.label, '乙');
    expect(prompt.reply({'用哪个？': '甲', '补充说明': ' 无 '}), '用哪个？\n甲\n\n补充说明\n无');
    expect(findReplyPrompt(items, s, {'q'}), isNull);
    s = reduce(s, {
      'type': 'approval_request',
      'request': {'requestId': 'r'},
    });
    expect(findReplyPrompt(items, s, {}), isNull);
    s = reduce(s, {'type': 'turn_completed', 'outcome': 'completed'});
    expect(findReplyPrompt(itemsOf(s['items']), s, {}), isA<AsyncQuestions>());
    final step = findReplyPrompt(itemsOf(s['items']), s, {'q'}) as NextStep;
    expect(step.actions, _wrap['actions']);
    expect(step.ask, '继续吗？');
  });

  test('单题只发答案，模型的选项不能当作命令', () {
    final q = _find([
      {
        ..._question,
        'questions': [
          {'question': '选项'},
        ],
      },
    ]) as AsyncQuestions;
    expect(q.reply({'选项': '乙'}), '乙');
    expect(q.reply({'选项': ' /help'}), isNot(startsWith('/')));
    expect(q.reply({'选项': '!echo'}), isNot(startsWith('!')));
  });

  test('收起条件区分用户回复、断线重连、失败和暂存消息', () {
    for (final item in [_question, _step()]) {
      expect(_find([item, _user]), isNull);
      expect(_find([item], skip: {item['id'] as String}), isNull);
      expect(
        _find([
          item,
          {..._user, 'reconnect': {}},
          {..._user, 'dismissed': true},
        ]),
        isNotNull,
      );
      for (final status in ['queued', 'dispatching', 'delivering']) {
        expect(
          _find(
            [item],
            snapshot: {
              'queue': [
                {'status': status},
              ],
            },
          ),
          isNull,
        );
      }
      expect(
        _find(
          [item],
          snapshot: {
            'queue': [
              {'status': 'queued', 'held': true},
              {'status': 'queued', 'reconnect': {}},
              {'status': 'running'},
              {'status': 'failed'},
            ],
          },
        ),
        isNotNull,
      );
      expect(
        _find([
          {...item, 'status': 'interrupted'},
        ]),
        isNull,
      );
      expect(
        _find([
          {...item, 'subagent': 'other'},
        ]),
        isNull,
      );
    }
  });

  test('只认本轮主智能体最后一次完成的 wrap_up，旧问题不再出现', () {
    final step = _step();
    expect(_find([step], snapshot: {'state': 'running'}), isNull);
    expect(
      _find([
        step,
        {...step, 'id': 'w2', 'output': '已记下'},
      ]),
      isNull,
    );
    expect(
      _find(
        [
          step,
          {...step, 'id': 'w2'},
        ],
        skip: {'w2'},
      ),
      isNull,
    );
    expect(
      _find([
        step,
        {...step, 'id': 'w2', 'subagent': 'child'},
      ])?.itemId,
      'w',
    );
    expect(
      _find([
        {...step, 'name': 'other / wrap_up'},
      ]),
      isNull,
    );
    expect(
      _find([
        {...step, 'name': 'pixelsky_turn / wrap_up'},
      ]),
      isA<NextStep>(),
    );
  });

  test('不把损坏的标记、命令、重复或过长的文字做成快捷按钮', () {
    for (final output in [
      '[pixelsky:wrap_up:?]',
      '[pixelsky:wrap_up:a]',
      '[pixelsky:wrap_up:eA==]',
    ]) {
      expect(
        _find([
          {..._step(), 'output': output},
        ]),
        isNull,
      );
    }
    for (final actions in [
      [],
      ['a', 'b', 'c'],
      ['/help'],
      [' !x'],
      ['a', ' a '],
      ['字' * 25],
      [1],
    ]) {
      expect(
        _find([
          _step({..._wrap, 'actions': actions}),
        ]),
        isNull,
      );
    }
    expect(
      _find([
        _step({..._wrap, 'ask': ''}),
      ]),
      isNull,
    );
    expect(
      _find([
        {
          ..._question,
          'questions': [
            {'question': '密码', 'secret': true},
          ],
        },
      ]),
      isNull,
    );
  });
}
