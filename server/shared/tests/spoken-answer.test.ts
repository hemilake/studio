import assert from 'node:assert/strict';
import test from 'node:test';

import { appendAdversarialReviewTag, parseAdversarialReviewTag } from '@/shared/adversarial-review.js';
import { appendFilesInputTag, parseFilesInputTag } from '@/shared/image-attachments.js';
import { appendSpokenAnswerTag, stripSpokenAnswerTag } from '@/shared/spoken-answer.js';

test('only a turn that asks for it gets the block', () => {
  for (const spoken of [undefined, false, 'true', 1]) {
    assert.equal(appendSpokenAnswerTag('hola', spoken), 'hola');
  }
  assert.match(appendSpokenAnswerTag('hola', true), /^hola\n\n<spoken_answer>\n[\s\S]+<\/spoken_answer>$/);
});

test('the history gives back what was said, with a review and files around it', () => {
  assert.equal(stripSpokenAnswerTag(appendSpokenAnswerTag('¿Qué tal va?\nDime', true)), '¿Qué tal va?\nDime');
  const reviewed = appendAdversarialReviewTag('Mira esto', ['codex'], '/p');
  const sent = appendFilesInputTag(appendSpokenAnswerTag(reviewed, true), [{ path: '/tmp/a.pdf', name: 'a.pdf' }]);
  const parsed = parseAdversarialReviewTag(stripSpokenAnswerTag(parseFilesInputTag(sent).text));
  assert.equal(parsed.text, 'Mira esto');
  assert.deepEqual(parsed.adversaries, ['codex']);
});

test('text the user typed about the tag stays', () => {
  const typed = 'What does <spoken_answer>x</spoken_answer> do in the code?';
  assert.equal(stripSpokenAnswerTag(typed), typed);
});
