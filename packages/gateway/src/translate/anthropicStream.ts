import { mapFinishReasonToStopReason, type AnthropicUsage } from './anthropic';

interface BlockState {
  index: number;
  kind: 'text' | 'tool';
  closed: boolean;
}

export interface AnthropicTranslatorUsage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
}

export interface AnthropicStreamTranslator {
  push(chunk: Record<string, unknown>): string[];
  finish(usage: AnthropicTranslatorUsage, finishReason: string | null): string[];
  readonly messageId: string;
}

export function sseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * 将 OpenAI chat.completion.chunk 流转换为 Anthropic Messages SSE 事件流。
 * 覆盖文本增量、工具调用增量、结束原因与 usage。
 */
export function createAnthropicStreamTranslator(model: string): AnthropicStreamTranslator {
  const messageId = `msg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  let started = false;
  let nextIndex = 0;
  const blocks: BlockState[] = [];
  let currentText: BlockState | null = null;
  const toolBlocks = new Map<number, BlockState & { id: string; name: string }>();
  let finishReason: string | null = null;
  let finished = false;

  const out: string[] = [];

  function start(): void {
    if (started) return;
    started = true;
    out.push(
      sseEvent('message_start', {
        type: 'message_start',
        message: {
          id: messageId,
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      }),
    );
  }

  function closeBlock(block: BlockState): void {
    if (block.closed) return;
    block.closed = true;
    out.push(sseEvent('content_block_stop', { type: 'content_block_stop', index: block.index }));
  }

  function closeAll(): void {
    for (const b of [...blocks].sort((a, c) => a.index - c.index)) closeBlock(b);
    currentText = null;
  }

  return {
    messageId,
    push(chunk: Record<string, unknown>): string[] {
      out.length = 0;
      start();
      const choices = Array.isArray(chunk.choices) ? (chunk.choices as Array<Record<string, unknown>>) : [];
      const choice = choices[0];
      if (!choice) return out;

      const delta = (choice.delta ?? {}) as Record<string, unknown>;

      const content = typeof delta.content === 'string' ? delta.content : '';
      if (content !== '') {
        if (!currentText || currentText.closed) {
          const block: BlockState = { index: nextIndex++, kind: 'text', closed: false };
          blocks.push(block);
          currentText = block;
          out.push(
            sseEvent('content_block_start', {
              type: 'content_block_start',
              index: block.index,
              content_block: { type: 'text', text: '' },
            }),
          );
        }
        out.push(
          sseEvent('content_block_delta', {
            type: 'content_block_delta',
            index: currentText.index,
            delta: { type: 'text_delta', text: content },
          }),
        );
      }

      const toolCalls = Array.isArray(delta.tool_calls) ? (delta.tool_calls as Array<Record<string, unknown>>) : [];
      for (const tc of toolCalls) {
        const tcIndex = typeof tc.index === 'number' ? tc.index : 0;
        const fn = (tc.function ?? {}) as Record<string, unknown>;
        let block = toolBlocks.get(tcIndex);
        if (!block) {
          if (currentText && !currentText.closed) closeBlock(currentText);
          currentText = null;
          const base: BlockState = { index: nextIndex++, kind: 'tool', closed: false };
          block = {
            ...base,
            id: typeof tc.id === 'string' && tc.id ? tc.id : `toolu_${messageId}_${tcIndex}`,
            name: typeof fn.name === 'string' ? fn.name : '',
          };
          blocks.push(base);
          toolBlocks.set(tcIndex, block);
          out.push(
            sseEvent('content_block_start', {
              type: 'content_block_start',
              index: block.index,
              content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
            }),
          );
        } else {
          if (!block.name && typeof fn.name === 'string' && fn.name) block.name = fn.name;
        }
        const args = typeof fn.arguments === 'string' ? fn.arguments : '';
        if (args !== '') {
          out.push(
            sseEvent('content_block_delta', {
              type: 'content_block_delta',
              index: block.index,
              delta: { type: 'input_json_delta', partial_json: args },
            }),
          );
        }
      }

      if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
        finishReason = choice.finish_reason;
      }
      return out;
    },

    finish(usage: AnthropicTranslatorUsage, finalFinishReason: string | null): string[] {
      out.length = 0;
      if (finished) return out;
      finished = true;
      start();
      if (!currentText && toolBlocks.size === 0) {
        // 没有任何内容块时补一个空文本块，保持 Anthropic 流结构完整
        const block: BlockState = { index: nextIndex++, kind: 'text', closed: false };
        blocks.push(block);
        out.push(
          sseEvent('content_block_start', {
            type: 'content_block_start',
            index: block.index,
            content_block: { type: 'text', text: '' },
          }),
        );
      }
      closeAll();

      const anthropicUsage: AnthropicUsage = {
        input_tokens: Math.max(0, usage.promptTokens - usage.cachedTokens),
        output_tokens: usage.completionTokens,
      };
      if (usage.cachedTokens > 0) anthropicUsage.cache_read_input_tokens = usage.cachedTokens;

      out.push(
        sseEvent('message_delta', {
          type: 'message_delta',
          delta: { stop_reason: mapFinishReasonToStopReason(finalFinishReason ?? finishReason), stop_sequence: null },
          usage: anthropicUsage,
        }),
      );
      out.push(sseEvent('message_stop', { type: 'message_stop' }));
      return out;
    },
  };
}

/** 流式中的 Anthropic error 事件 */
export function anthropicErrorEvent(type: string, message: string): string {
  return sseEvent('error', { type: 'error', error: { type, message } });
}
