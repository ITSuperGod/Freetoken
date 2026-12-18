/**
 * Anthropic Messages API ↔ OpenAI Chat Completions 翻译。
 * 仅覆盖 Claude Code / Anthropic SDK 常用字段：system、text、image、tool_use、tool_result、tools、tool_choice、stream。
 */

export interface AnthropicContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: string | AnthropicContentBlock[];
  source?: { type?: string; media_type?: string; data?: string; url?: string };
  [key: string]: unknown;
}

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicContentBlock[];
}

export interface AnthropicTool {
  name: string;
  description?: string;
  input_schema?: Record<string, unknown>;
}

export interface AnthropicRequest {
  model?: string;
  max_tokens?: number;
  system?: string | Array<{ type: string; text?: string }>;
  messages?: AnthropicMessage[];
  tools?: AnthropicTool[];
  tool_choice?: { type?: string; name?: string };
  temperature?: number;
  top_p?: number;
  stop_sequences?: string[];
  stream?: boolean;
  metadata?: { user_id?: string };
  [key: string]: unknown;
}

export interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | Array<Record<string, unknown>> | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

function textOf(content: string | AnthropicContentBlock[] | undefined): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n');
}

function systemText(system: AnthropicRequest['system']): string {
  if (typeof system === 'string') return system;
  if (Array.isArray(system)) {
    return system
      .filter((b) => b && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('\n\n');
  }
  return '';
}

/** 把 Anthropic 请求转换为 OpenAI chat/completions 请求体（不含 model，由网关填入上游模型）。 */
export function anthropicToOpenAI(req: AnthropicRequest): Record<string, unknown> {
  const messages: OpenAIMessage[] = [];

  const system = systemText(req.system);
  if (system) messages.push({ role: 'system', content: system });

  for (const msg of req.messages ?? []) {
    if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
    const blocks = typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : Array.isArray(msg.content) ? msg.content : [];

    if (msg.role === 'user') {
      const toolResults = blocks.filter((b) => b && b.type === 'tool_result');
      const others = blocks.filter((b) => b && b.type !== 'tool_result');

      for (const tr of toolResults) {
        const resultText = textOf(tr.content as string | AnthropicContentBlock[] | undefined);
        const isError = tr.is_error === true;
        messages.push({
          role: 'tool',
          tool_call_id: String(tr.tool_use_id ?? ''),
          content: isError ? `Error: ${resultText}` : resultText,
        });
      }

      const images = others.filter((b) => b && b.type === 'image');
      const textParts = others.filter((b) => b && b.type === 'text' && typeof b.text === 'string');
      if (images.length > 0) {
        const parts: Array<Record<string, unknown>> = [];
        for (const t of textParts) parts.push({ type: 'text', text: t.text });
        for (const img of images) {
          const src = img.source ?? {};
          if (src.type === 'base64' && src.data) {
            parts.push({
              type: 'image_url',
              image_url: { url: `data:${src.media_type ?? 'image/png'};base64,${src.data}` },
            });
          } else if (src.type === 'url' && src.url) {
            parts.push({ type: 'image_url', image_url: { url: src.url } });
          }
        }
        messages.push({ role: 'user', content: parts });
      } else {
        const text = textParts.map((b) => b.text as string).join('\n');
        if (text !== '' || toolResults.length === 0) {
          messages.push({ role: 'user', content: text });
        }
      }
    } else {
      const text = textOf(blocks);
      const toolUses = blocks.filter((b) => b && b.type === 'tool_use');
      if (toolUses.length > 0) {
        messages.push({
          role: 'assistant',
          content: text !== '' ? text : null,
          tool_calls: toolUses.map((tu, i) => ({
            id: String(tu.id ?? `toolu_${i}`),
            type: 'function' as const,
            function: {
              name: String(tu.name ?? ''),
              arguments: JSON.stringify(tu.input ?? {}),
            },
          })),
        });
      } else {
        messages.push({ role: 'assistant', content: text });
      }
    }
  }

  const body: Record<string, unknown> = {
    messages,
    max_tokens: req.max_tokens,
    stream: req.stream === true,
  };
  if (typeof req.temperature === 'number') body.temperature = req.temperature;
  if (typeof req.top_p === 'number') body.top_p = req.top_p;
  if (Array.isArray(req.stop_sequences) && req.stop_sequences.length > 0) body.stop = req.stop_sequences;
  if (req.metadata?.user_id) body.user = req.metadata.user_id;

  if (Array.isArray(req.tools) && req.tools.length > 0) {
    body.tools = req.tools
      .filter((t) => t && t.name)
      .map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description ?? '',
          parameters: t.input_schema ?? { type: 'object', properties: {} },
        },
      }));
  }

  const tc = req.tool_choice;
  if (tc && typeof tc === 'object') {
    if (tc.type === 'auto') body.tool_choice = 'auto';
    else if (tc.type === 'any') body.tool_choice = 'required';
    else if (tc.type === 'none') body.tool_choice = 'none';
    else if (tc.type === 'tool' && tc.name) body.tool_choice = { type: 'function', function: { name: tc.name } };
  }

  // OpenAI 对 max_tokens 的新名字是 max_completion_tokens，但多数兼容供应商仍使用 max_tokens
  if (body.max_tokens === undefined) delete body.max_tokens;

  return body;
}

export function mapFinishReasonToStopReason(finishReason: unknown): string {
  switch (finishReason) {
    case 'length':
      return 'max_tokens';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'stop':
    case 'content_filter':
    case null:
    case undefined:
    default:
      return 'end_turn';
  }
}

export function mapStopReasonToFinishReason(stopReason: unknown): string {
  switch (stopReason) {
    case 'max_tokens':
      return 'length';
    case 'tool_use':
      return 'tool_calls';
    case 'end_turn':
    case 'stop_sequence':
    default:
      return 'stop';
  }
}

function safeParseArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || raw.trim() === '') return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export interface AnthropicUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number;
}

export interface AnthropicResponse {
  id: string;
  type: 'message';
  role: 'assistant';
  model: string;
  content: Array<Record<string, unknown>>;
  stop_reason: string;
  stop_sequence: null;
  usage: AnthropicUsage;
}

/** 把 OpenAI chat/completions 的非流式响应转换为 Anthropic Messages 响应。 */
export function openAIToAnthropicResponse(
  openai: Record<string, unknown>,
  requestedModel: string,
  options: { id?: string } = {},
): { response: AnthropicResponse; usage: { promptTokens: number; completionTokens: number; totalTokens: number; cachedTokens: number }; finishReason: string } {
  const choices = Array.isArray(openai.choices) ? (openai.choices as Array<Record<string, unknown>>) : [];
  const choice = choices[0] ?? {};
  const message = (choice.message ?? {}) as Record<string, unknown>;
  const content: Array<Record<string, unknown>> = [];

  const text = typeof message.content === 'string' ? message.content : '';
  if (text !== '') content.push({ type: 'text', text });

  const toolCalls = Array.isArray(message.tool_calls) ? (message.tool_calls as Array<Record<string, unknown>>) : [];
  toolCalls.forEach((call, index) => {
    const fn = (call.function ?? {}) as Record<string, unknown>;
    content.push({
      type: 'tool_use',
      id: String(call.id ?? `toolu_${Date.now().toString(36)}_${index}`),
      name: String(fn.name ?? 'tool'),
      input: safeParseArguments(fn.arguments),
    });
  });
  if (content.length === 0) content.push({ type: 'text', text: '' });

  const usageRaw = (openai.usage ?? {}) as Record<string, unknown>;
  const promptTokens = Number(usageRaw.prompt_tokens ?? 0) || 0;
  const completionTokens = Number(usageRaw.completion_tokens ?? 0) || 0;
  const totalTokens = Number(usageRaw.total_tokens ?? promptTokens + completionTokens) || promptTokens + completionTokens;
  const details = (usageRaw.prompt_tokens_details ?? {}) as Record<string, unknown>;
  const cachedTokens = Math.min(Number(details.cached_tokens ?? usageRaw.cached_tokens ?? 0) || 0, promptTokens);

  const finishReason = String(choice.finish_reason ?? 'stop');
  const usage: AnthropicUsage = {
    input_tokens: Math.max(0, promptTokens - cachedTokens),
    output_tokens: completionTokens,
  };
  if (cachedTokens > 0) usage.cache_read_input_tokens = cachedTokens;

  const response: AnthropicResponse = {
    id: options.id ?? `msg_${String(openai.id ?? Date.now().toString(36))}`,
    type: 'message',
    role: 'assistant',
    model: requestedModel,
    content,
    stop_reason: mapFinishReasonToStopReason(choice.finish_reason),
    stop_sequence: null,
    usage,
  };

  return {
    response,
    usage: { promptTokens, completionTokens, totalTokens, cachedTokens },
    finishReason,
  };
}
