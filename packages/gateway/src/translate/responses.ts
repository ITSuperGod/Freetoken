import { normalizeOpenAIUsage, toInt, type TokenUsage } from '@freetoken/core';
import { sseEvent } from './anthropicStream';

export interface ResponsesRequest {
  model?: string;
  input?: string | Array<Record<string, unknown>>;
  instructions?: string;
  tools?: Array<Record<string, unknown>>;
  tool_choice?: unknown;
  max_output_tokens?: number;
  temperature?: number;
  top_p?: number;
  stream?: boolean;
  metadata?: Record<string, unknown>;
  user?: string;
  [key: string]: unknown;
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (!part || typeof part !== 'object') return '';
      const p = part as Record<string, unknown>;
      if (typeof p.text === 'string') return p.text;
      if (typeof p.content === 'string') return p.content;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

/** 把 OpenAI Responses API 请求转换为 OpenAI chat/completions 请求体（model 保留为客户端请求值）。 */
export function responsesRequestToOpenAI(req: ResponsesRequest): Record<string, unknown> {
  const messages: Array<Record<string, unknown>> = [];
  if (typeof req.instructions === 'string' && req.instructions.trim() !== '') {
    messages.push({ role: 'system', content: req.instructions });
  }

  const input = req.input;
  if (typeof input === 'string') {
    messages.push({ role: 'user', content: input });
  } else if (Array.isArray(input)) {
    for (const rawItem of input) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const item = rawItem as Record<string, unknown>;
      const type = typeof item.type === 'string' ? item.type : 'message';
      if (type === 'message' || (item.role && item.content !== undefined)) {
        const role = item.role === 'assistant' || item.role === 'system' || item.role === 'developer' ? item.role : 'user';
        const text = contentToText(item.content);
        messages.push({ role: role === 'developer' ? 'system' : role, content: text });
      } else if (type === 'function_call') {
        const callId = String(item.call_id ?? item.id ?? `call_${messages.length}`);
        const name = String(item.name ?? 'tool');
        const args = typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {});
        const last = messages[messages.length - 1];
        if (last && last.role === 'assistant' && Array.isArray(last.tool_calls)) {
          (last.tool_calls as Array<Record<string, unknown>>).push({
            id: callId,
            type: 'function',
            function: { name, arguments: args },
          });
        } else {
          messages.push({
            role: 'assistant',
            content: null,
            tool_calls: [{ id: callId, type: 'function', function: { name, arguments: args } }],
          });
        }
      } else if (type === 'function_call_output') {
        messages.push({
          role: 'tool',
          tool_call_id: String(item.call_id ?? ''),
          content: contentToText(item.output) || (typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? '')),
        });
      }
      // reasoning 等其它 item 忽略
    }
  } else if (input !== undefined) {
    messages.push({ role: 'user', content: contentToText(input) });
  }

  const body: Record<string, unknown> = {
    model: req.model,
    messages,
    stream: req.stream === true,
  };
  if (typeof req.max_output_tokens === 'number') body.max_tokens = req.max_output_tokens;
  if (typeof req.temperature === 'number') body.temperature = req.temperature;
  if (typeof req.top_p === 'number') body.top_p = req.top_p;
  if (typeof req.user === 'string') body.user = req.user;

  if (Array.isArray(req.tools) && req.tools.length > 0) {
    const tools: Array<Record<string, unknown>> = [];
    for (const t of req.tools) {
      if (!t || typeof t !== 'object') continue;
      // Responses 工具可能是 {type:'function', name, description, parameters} 或嵌套 {type:'function', function:{...}}
      const fn = (t.function ?? t) as Record<string, unknown>;
      const name = typeof fn.name === 'string' ? fn.name : '';
      if (!name) continue;
      tools.push({
        type: 'function',
        function: {
          name,
          description: typeof fn.description === 'string' ? fn.description : '',
          parameters: fn.parameters ?? { type: 'object', properties: {} },
        },
      });
    }
    if (tools.length > 0) body.tools = tools;
  }

  const tc = req.tool_choice;
  if (typeof tc === 'string') body.tool_choice = tc;
  else if (tc && typeof tc === 'object') {
    const t = tc as Record<string, unknown>;
    if (t.type === 'function' && typeof t.name === 'string') {
      body.tool_choice = { type: 'function', function: { name: t.name } };
    } else if (typeof t.type === 'string') {
      body.tool_choice = t.type === 'required' ? 'required' : t.type === 'none' ? 'none' : 'auto';
    }
  }
  return body;
}

export interface ResponsesUsage {
  input_tokens: number;
  input_tokens_details: { cached_tokens: number };
  output_tokens: number;
  output_tokens_details: { reasoning_tokens: number };
  total_tokens: number;
}

export interface ResponsesOutputItem {
  id: string;
  type: 'message' | 'function_call';
  status: 'completed';
  role?: 'assistant';
  content?: Array<Record<string, unknown>>;
  call_id?: string;
  name?: string;
  arguments?: string;
}

export interface ResponsesObject {
  id: string;
  object: 'response';
  created_at: number;
  status: 'completed' | 'in_progress';
  model: string;
  output: ResponsesOutputItem[];
  usage: ResponsesUsage | null;
  error: null;
  incomplete_details: null;
  instructions?: string | null;
  parallel_tool_calls?: boolean;
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function toResponsesUsage(usage: TokenUsage): ResponsesUsage {
  return {
    input_tokens: usage.promptTokens,
    input_tokens_details: { cached_tokens: usage.cachedTokens },
    output_tokens: usage.completionTokens,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: usage.totalTokens,
  };
}

/** 从 OpenAI 响应计算 usage（若上游未返回则基于 messages/content 估算）。 */
export function usageFromOpenAI(openai: Record<string, unknown>, messages: unknown): { usage: TokenUsage; estimated: boolean } {
  const parsed = normalizeOpenAIUsage(openai.usage);
  if (parsed) return { usage: parsed, estimated: false };
  const choices = Array.isArray(openai.choices) ? (openai.choices as Array<Record<string, unknown>>) : [];
  const msg = (choices[0]?.message ?? {}) as Record<string, unknown>;
  const content = typeof msg.content === 'string' ? msg.content : '';
  // 延迟 require 避免循环依赖问题
  const prompt = JSON.stringify(messages ?? '');
  const promptTokens = Math.max(1, Math.ceil(prompt.length / 4));
  const completionTokens = Math.max(1, Math.ceil(content.length / 4));
  return {
    usage: {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      cachedTokens: 0,
    },
    estimated: true,
  };
}

export function openAIToResponsesResponse(
  openai: Record<string, unknown>,
  model: string,
): { response: ResponsesObject; usage: TokenUsage; finishReason: string } {
  const choices = Array.isArray(openai.choices) ? (openai.choices as Array<Record<string, unknown>>) : [];
  const choice = choices[0] ?? {};
  const message = (choice.message ?? {}) as Record<string, unknown>;
  const output: ResponsesOutputItem[] = [];
  const text = typeof message.content === 'string' ? message.content : '';
  if (text !== '') {
    output.push({
      id: newId('msg'),
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text, annotations: [] }],
    });
  }
  const toolCalls = Array.isArray(message.tool_calls) ? (message.tool_calls as Array<Record<string, unknown>>) : [];
  for (const call of toolCalls) {
    const fn = (call.function ?? {}) as Record<string, unknown>;
    output.push({
      id: newId('fc'),
      type: 'function_call',
      status: 'completed',
      call_id: String(call.id ?? newId('call')),
      name: String(fn.name ?? 'tool'),
      arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
    });
  }
  if (output.length === 0) {
    output.push({
      id: newId('msg'),
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text: '', annotations: [] }],
    });
  }
  const usage = normalizeOpenAIUsage(openai.usage) ?? {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
  };
  const response: ResponsesObject = {
    id: newId('resp'),
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    status: 'completed',
    model,
    output,
    usage: toResponsesUsage(usage),
    error: null,
    incomplete_details: null,
  };
  return { response, usage, finishReason: String(choice.finish_reason ?? 'stop') };
}

export interface ResponsesStreamTranslator {
  push(chunk: Record<string, unknown>): string[];
  finish(usage: TokenUsage, finishReason: string | null): string[];
}

/** 将 OpenAI chat.completion.chunk 流转换为 Responses API SSE 事件流（response.* 事件）。 */
export function createResponsesStreamTranslator(model: string): ResponsesStreamTranslator {
  const responseId = newId('resp');
  const createdAt = Math.floor(Date.now() / 1000);
  let seq = 0;
  let started = false;
  let nextOutputIndex = 0;
  let finished = false;

  interface TextItem {
    itemId: string;
    outputIndex: number;
    text: string;
  }
  interface ToolItem {
    itemId: string;
    outputIndex: number;
    callId: string;
    name: string;
    args: string;
  }
  let textItem: TextItem | null = null;
  const toolItems = new Map<number, ToolItem>();
  const completedOutputIndexes: number[] = [];

  const out: string[] = [];
  const emit = (type: string, fields: Record<string, unknown>): void => {
    out.push(sseEvent(type, { type, sequence_number: seq++, ...fields }));
  };
  const baseResponse = (status: 'in_progress' | 'completed'): ResponsesObject => ({
    id: responseId,
    object: 'response',
    created_at: createdAt,
    status,
    model,
    output: [],
    usage: null,
    error: null,
    incomplete_details: null,
  });

  function start(): void {
    if (started) return;
    started = true;
    emit('response.created', { response: baseResponse('in_progress') });
    emit('response.in_progress', { response: baseResponse('in_progress') });
  }

  return {
    push(chunk: Record<string, unknown>): string[] {
      out.length = 0;
      start();
      const choices = Array.isArray(chunk.choices) ? (chunk.choices as Array<Record<string, unknown>>) : [];
      const choice = choices[0];
      if (!choice) return out;
      const delta = (choice.delta ?? {}) as Record<string, unknown>;
      const content = typeof delta.content === 'string' ? delta.content : '';
      if (content !== '') {
        if (!textItem) {
          textItem = { itemId: newId('msg'), outputIndex: nextOutputIndex++, text: '' };
          emit('response.output_item.added', {
            output_index: textItem.outputIndex,
            item: {
              id: textItem.itemId,
              type: 'message',
              status: 'in_progress',
              role: 'assistant',
              content: [],
            },
          });
          emit('response.content_part.added', {
            item_id: textItem.itemId,
            output_index: textItem.outputIndex,
            content_index: 0,
            part: { type: 'output_text', text: '', annotations: [] },
          });
        }
        textItem.text += content;
        emit('response.output_text.delta', {
          item_id: textItem.itemId,
          output_index: textItem.outputIndex,
          content_index: 0,
          delta: content,
        });
      }

      const toolCalls = Array.isArray(delta.tool_calls) ? (delta.tool_calls as Array<Record<string, unknown>>) : [];
      for (const tc of toolCalls) {
        const idx = typeof tc.index === 'number' ? tc.index : 0;
        const fn = (tc.function ?? {}) as Record<string, unknown>;
        let tool = toolItems.get(idx);
        if (!tool) {
          tool = {
            itemId: newId('fc'),
            outputIndex: nextOutputIndex++,
            callId: typeof tc.id === 'string' && tc.id ? tc.id : newId('call'),
            name: typeof fn.name === 'string' ? fn.name : '',
            args: '',
          };
          toolItems.set(idx, tool);
          emit('response.output_item.added', {
            output_index: tool.outputIndex,
            item: {
              id: tool.itemId,
              type: 'function_call',
              status: 'in_progress',
              call_id: tool.callId,
              name: tool.name,
              arguments: '',
            },
          });
        }
        const argsDelta = typeof fn.arguments === 'string' ? fn.arguments : '';
        if (argsDelta !== '') {
          tool.args += argsDelta;
          emit('response.function_call_arguments.delta', {
            item_id: tool.itemId,
            output_index: tool.outputIndex,
            delta: argsDelta,
          });
        }
      }

      return out;
    },

    finish(usage: TokenUsage, _finalFinishReason: string | null): string[] {
      out.length = 0;
      if (finished) return out;
      finished = true;
      start();
      if (!textItem && toolItems.size === 0) {
        textItem = { itemId: newId('msg'), outputIndex: nextOutputIndex++, text: '' };
        emit('response.output_item.added', {
          output_index: textItem.outputIndex,
          item: { id: textItem.itemId, type: 'message', status: 'in_progress', role: 'assistant', content: [] },
        });
        emit('response.content_part.added', {
          item_id: textItem.itemId,
          output_index: textItem.outputIndex,
          content_index: 0,
          part: { type: 'output_text', text: '', annotations: [] },
        });
      }

      const output: ResponsesOutputItem[] = [];
      const emitText = (item: TextItem): void => {
        emit('response.output_text.done', {
          item_id: item.itemId,
          output_index: item.outputIndex,
          content_index: 0,
          text: item.text,
        });
        emit('response.content_part.done', {
          item_id: item.itemId,
          output_index: item.outputIndex,
          content_index: 0,
          part: { type: 'output_text', text: item.text, annotations: [] },
        });
        const finalItem: ResponsesOutputItem = {
          id: item.itemId,
          type: 'message',
          status: 'completed',
          role: 'assistant',
          content: [{ type: 'output_text', text: item.text, annotations: [] }],
        };
        output.push(finalItem);
        completedOutputIndexes.push(item.outputIndex);
        emit('response.output_item.done', { output_index: item.outputIndex, item: finalItem });
      };
      if (textItem) emitText(textItem);
      for (const tool of toolItems.values()) {
        emit('response.function_call_arguments.done', {
          item_id: tool.itemId,
          output_index: tool.outputIndex,
          name: tool.name,
          arguments: tool.args,
        });
        const finalItem: ResponsesOutputItem = {
          id: tool.itemId,
          type: 'function_call',
          status: 'completed',
          call_id: tool.callId,
          name: tool.name,
          arguments: tool.args,
        };
        output.push(finalItem);
        completedOutputIndexes.push(tool.outputIndex);
        emit('response.output_item.done', { output_index: tool.outputIndex, item: finalItem });
      }

      const response: ResponsesObject = {
        id: responseId,
        object: 'response',
        created_at: createdAt,
        status: 'completed',
        model,
        output,
        usage: toResponsesUsage(usage),
        error: null,
        incomplete_details: null,
      };
      emit('response.completed', { response });
      return out;
    },
  };
}

export { sseEvent, toInt };
