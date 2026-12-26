import type { NormalizedMessage } from '@/shared/types.js';

/** A phone shows a preview of a tool's output and asks for the rest on demand. */
const TOOL_RESULT_PREVIEW_CHARS = 1500;
const TOOL_INPUT_STRING_CHARS = 6000;
const SUBAGENT_STRING_CHARS = 400;
const MAX_SUBAGENT_STEPS = 60;
/** Ceiling for one message read in full, so a runaway log cannot fill the phone. */
const FULL_CONTENT_CHARS = 200_000;

type TranscriptLimits = { result: number; input: number };

const DATA_URL_PATTERN = /^data:([^;,]+);base64,/;

/**
 * Provider metadata nobody shows on a phone. Everything else passes through, so
 * the app reads history and live events with one decoder.
 */
const DROPPED_FIELDS = new Set([
  'sessionId', 'toolUseResult', 'rowid', 'sequence', 'images', 'toolInput', 'toolResult', 'subagentTools', 'content',
]);

function clip(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

function clipStrings(value: unknown, limit: number, depth = 0): unknown {
  if (typeof value === 'string') {
    return clip(value, limit);
  }
  if (!value || typeof value !== 'object' || depth > 6) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => clipStrings(entry, limit, depth + 1));
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, clipStrings(entry, limit, depth + 1)]),
  );
}

/**
 * Tool output that is a list of content blocks arrives as its JSON text.
 * Images become a mark: their base64 would be cut mid-string and show as noise.
 */
function readToolText(content: string): string {
  if (!content.startsWith('[{')) {
    return content;
  }
  try {
    const blocks: unknown = JSON.parse(content);
    if (!Array.isArray(blocks)) {
      return content;
    }
    const parts = blocks.map((block) => {
      const record = (block ?? {}) as Record<string, unknown>;
      if (record.type === 'text' && typeof record.text === 'string') {
        return record.text;
      }
      return record.type === 'image' ? '[image]' : null;
    });
    return parts.includes(null) ? content : parts.join('\n');
  } catch {
    return content;
  }
}

/** The transcript carries photos as base64; the phone fetches each one by its index instead. */
function describeImages(images: unknown): unknown[] | undefined {
  if (!Array.isArray(images) || images.length === 0) {
    return undefined;
  }
  return images.map((image, index) => {
    const record = (image && typeof image === 'object' ? image : { path: image }) as Record<string, unknown>;
    const inline = typeof record.data === 'string' ? DATA_URL_PATTERN.exec(record.data) : null;
    return inline
      ? { index, mimeType: inline[1], inline: true }
      : { index, path: record.path, name: record.name, mimeType: record.mimeType };
  });
}

/** What the user answered, so an answered question can be drawn as one. */
function readAnswers(message: NormalizedMessage): unknown {
  const details = message.toolResult?.toolUseResult;
  return message.toolName === 'AskUserQuestion' && details && typeof details === 'object'
    ? (details as Record<string, unknown>).answers
    : undefined;
}

function toMobileMessageWithin(message: NormalizedMessage, limits: TranscriptLimits): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(message)) {
    if (value !== undefined && value !== null && !DROPPED_FIELDS.has(key)) {
      slim[key] = value;
    }
  }

  if (typeof message.content === 'string') {
    // Only tool output is cut: a reply or a question is what the user came to read.
    const text = message.kind === 'tool_result' ? readToolText(message.content) : message.content;
    slim.content = message.kind === 'tool_result' ? clip(text, limits.result) : text;
  }
  if (message.toolInput !== undefined) {
    slim.toolInput = clipStrings(message.toolInput, limits.input);
  }
  if (message.toolResult) {
    const text = readToolText(message.toolResult.content ?? '');
    slim.toolResult = {
      content: clip(text, limits.result),
      isError: Boolean(message.toolResult.isError),
      timestamp: message.toolResult.timestamp,
      truncated: text.length > limits.result,
      contentLength: text.length,
      answers: readAnswers(message),
    };
  }
  const images = describeImages(message.images);
  if (images) {
    slim.images = images;
  }
  if (Array.isArray(message.subagentTools)) {
    slim.subagentTools = message.subagentTools.slice(-MAX_SUBAGENT_STEPS).map((step) => ({
      kind: step.kind,
      timestamp: step.timestamp,
      toolId: step.toolId,
      toolName: step.toolName,
      toolInput: clipStrings(step.toolInput, SUBAGENT_STRING_CHARS),
      content: step.content === undefined ? undefined : clip(step.content, TOOL_RESULT_PREVIEW_CHARS),
      isError: step.toolResult ? Boolean(step.toolResult.isError) : undefined,
      isDone: step.kind === 'tool' ? Boolean(step.toolResult) : undefined,
    }));
  }
  return slim;
}

/** One transcript row, light enough to load a page of them over a phone connection. */
export function toMobileMessage(message: NormalizedMessage): Record<string, unknown> {
  return toMobileMessageWithin(message, { result: TOOL_RESULT_PREVIEW_CHARS, input: TOOL_INPUT_STRING_CHARS });
}

/** The same row with its tool input and output in full. */
export function toFullMobileMessage(message: NormalizedMessage): Record<string, unknown> {
  return toMobileMessageWithin(message, { result: FULL_CONTENT_CHARS, input: FULL_CONTENT_CHARS });
}

/** Decodes the photo a transcript row carries inline. */
export function readInlineImage(
  message: NormalizedMessage,
  index: number,
): { mimeType: string; body: Buffer } | null {
  const image = Array.isArray(message.images) ? message.images[index] as Record<string, unknown> | undefined : undefined;
  const data = typeof image?.data === 'string' ? image.data : '';
  const header = DATA_URL_PATTERN.exec(data);
  return header ? { mimeType: header[1], body: Buffer.from(data.slice(header[0].length), 'base64') } : null;
}

/** Whether a row belongs to the main conversation rather than to a subagent's. */
function isMainThread(message: NormalizedMessage): boolean {
  return !message.parentToolUseId;
}

/** The last thing the assistant said, which is what a notification or a shortcut shows. */
export function findLastReply(messages: readonly NormalizedMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.kind === 'text' && isMainThread(message)) {
      if (message.role === 'user') {
        return null;
      }
      const content = message.content?.trim();
      if (content && !message.isCompactSummary && !message.isLocalCommandStdout) {
        return content;
      }
    }
  }
  return null;
}
