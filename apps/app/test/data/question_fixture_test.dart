import 'package:flutter_test/flutter_test.dart';
import 'package:pixelsky_app/data/questions.dart';

import '../link/fixtures.dart';

void main() {
  test('同桌面和网页版的逐题作答、推荐项', () {
    for (final row in cases(fixture('protocol_questions.json'), 'cases')) {
      final q = Question(row['question'] as Map<String, dynamic>);
      final data = row['draft'] as Map<String, dynamic>;
      final draft = QuestionDraft(
        picks: (data['picks'] as List).cast<String>(),
        other: data['other'] as bool,
        text: data['text'] as String,
      );
      expect(draftAnswer(q, draft), row['answer']);
      expect(recommendedAnswers([q]), row['recommended']);
    }
  });
}
