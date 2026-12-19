import { Injectable } from '@nestjs/common';

type ChatContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export type ChatMessage = { role: 'system' | 'user'; content: string | ChatContentPart[] };

export type ChatCompletionRequest = {
  url: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  timeoutMs: number;
};

export type ChatCompletionResult = { content: string; model: string | null };

type ChatCompletionBody = {
  model?: unknown;
  choices?: Array<{ message?: { content?: unknown } }>;
};

const MAX_ERROR_LENGTH = 500;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const truncate = (text: string) => text.trim().slice(0, MAX_ERROR_LENGTH);

const getErrorMessage = (text: string) => {
  const parsed = parseJson(text) as
    { error?: string | { message?: unknown }; message?: unknown; detail?: unknown } | undefined;
  const error = parsed?.error;
  const message = [typeof error === 'string' ? error : error?.message, parsed?.message, parsed?.detail].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  );

  return truncate(message ?? text) || 'empty response';
};

const getContent = (content: unknown): string | undefined => {
  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String(part.text) : ''))
      .join('');
  }
};

@Injectable()
export class ScreenshotAnalysisRepository {
  async complete({ url, apiKey, model, messages, timeoutMs }: ChatCompletionRequest): Promise<ChatCompletionResult> {
    const response = await fetch(`${url.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
      },
      body: JSON.stringify({ model, messages }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Chat completion request failed with status ${response.status}: ${getErrorMessage(text)}`);
    }

    const body = parseJson(text) as ChatCompletionBody | undefined;
    if (!body || typeof body !== 'object') {
      throw new Error(`Chat completion response is not JSON: ${truncate(text)}`);
    }

    const content = getContent(body.choices?.[0]?.message?.content);
    if (content === undefined) {
      throw new Error('Chat completion response has no message content');
    }

    return { content, model: typeof body.model === 'string' ? body.model : null };
  }
}
