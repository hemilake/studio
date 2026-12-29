/**
 * Fork. Spoken answers: the iPhone app in CarPlay reads the answer aloud to
 * someone who is driving. The turn's `options.spoken` asks for it; the chat
 * dispatcher appends a `<spoken_answer>` block to that one message, and the
 * history adapters strip it again. It goes in the message and not in the system
 * prompt because changing the system prompt of a long chat for one turn would
 * throw away its whole prompt cache, twice.
 */

const SPOKEN_ANSWER_BLOCK = [
  '<spoken_answer>',
  'The user is driving. They said this message aloud and your final answer will be read to them by a voice; they cannot look at a screen.',
  '- Answer in their language, with the answer first, in at most four short sentences. Go longer only if they ask for detail.',
  '- Plain sentences only: no Markdown, lists, tables, code, visual blocks, links, paths, identifiers or emoji. Say what a number or a name means instead of spelling it out.',
  '- The text comes from speech recognition and can have wrong words. Work out what they meant. If what is unclear decides what gets sent, changed or deleted, ask before doing it.',
  '- Ask one question at a time, with three options at most.',
  '- Do the work as thoroughly as ever. If there is something to look at, leave it in the chat before the final answer and say in a few words that it is there for later.',
  'Do not mention this block.',
  '</spoken_answer>',
].join('\n');

const SPOKEN_ANSWER_PATTERN = /\s*<spoken_answer>[\s\S]*?<\/spoken_answer>\s*$/;

/** Appends the block when the turn asked for a spoken answer. */
export function appendSpokenAnswerTag(prompt: string, spoken: unknown): string {
  return spoken === true ? `${prompt}\n\n${SPOKEN_ANSWER_BLOCK}` : prompt;
}

/** The text without the block. Only one at the very end counts: the dispatcher puts it there. */
export function stripSpokenAnswerTag(text: string): string {
  return typeof text === 'string' && text.includes('<spoken_answer>') ? text.replace(SPOKEN_ANSWER_PATTERN, '') : text;
}
