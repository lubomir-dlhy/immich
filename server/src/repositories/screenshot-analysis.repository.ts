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

export type ScreenshotAnalysisErrorCategory =
  'http_status' | 'timeout' | 'network' | 'invalid_json' | 'schema_mismatch';

export class ScreenshotAnalysisError extends Error {
  constructor(
    public readonly category: ScreenshotAnalysisErrorCategory,
    public readonly status?: number,
  ) {
    super(`Chat completion failed: ${category}${status === undefined ? '' : ` (status ${status})`}`);
  }
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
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

const isTimeout = (error: unknown) =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

@Injectable()
export class ScreenshotAnalysisRepository {
  async complete({ url, apiKey, model, messages, timeoutMs }: ChatCompletionRequest): Promise<ChatCompletionResult> {
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${url.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
        },
        body: JSON.stringify({ model, messages }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await response.text();
    } catch (error) {
      throw new ScreenshotAnalysisError(isTimeout(error) ? 'timeout' : 'network');
    }

    if (!response.ok) {
      throw new ScreenshotAnalysisError('http_status', response.status);
    }

    const body = parseJson(text) as ChatCompletionBody | undefined;
    if (!body || typeof body !== 'object') {
      throw new ScreenshotAnalysisError('invalid_json', response.status);
    }

    const content = getContent(body.choices?.[0]?.message?.content);
    if (content === undefined) {
      throw new ScreenshotAnalysisError('schema_mismatch', response.status);
    }

    return { content, model: typeof body.model === 'string' ? body.model : null };
  }
}
