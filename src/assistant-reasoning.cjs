const maxStreamBytes = 8 * 1024 * 1024;
const maxVisibleReasoning = 32_000;

function reasoningParameters(endpoint, model, effort) {
  const host = new URL(endpoint).hostname;
  const enabled = effort !== 'off';
  if (host === 'openrouter.ai') {
    return { reasoning: enabled ? { effort } : { enabled: false, exclude: true } };
  }
  if (host === 'api.deepseek.com') {
    return {
      thinking: { type: enabled ? 'enabled' : 'disabled' },
      ...(enabled && { reasoning_effort: { low: 'low', medium: 'high', high: 'max' }[effort] })
    };
  }
  const siliconFlow = ['api.siliconflow.cn', 'api.siliconflow.com'].includes(host);
  if (siliconFlow || /^dashscope[^.]*\.aliyuncs\.com$/.test(host)) {
    const budget = { low: 1024, medium: 4096, high: 8192 }[effort];
    const siliconEffort = siliconFlow && /DeepSeek-V4|GLM-5\.2/i.test(model);
    return {
      enable_thinking: enabled,
      ...(enabled && (siliconEffort
        ? { reasoning_effort: { low: 'low', medium: 'medium', high: 'max' }[effort] }
        : { thinking_budget: budget }))
    };
  }
  return enabled ? { reasoning_effort: effort } : {};
}

async function* serverEvents(body) {
  const decoder = new TextDecoder();
  let pending = '';
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.length;
    if (bytes > maxStreamBytes) throw new Error('API 响应过大。');
    pending += decoder.decode(chunk, { stream: true });
    const frames = pending.split(/\r?\n\r?\n/);
    pending = frames.pop();
    for (const frame of frames) {
      const data = eventData(frame);
      if (data) yield data;
    }
  }
  const data = eventData(pending + decoder.decode());
  if (data) yield data;
}

function eventData(frame) {
  return frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).replace(/^ /, '')).join('\n');
}

function chatReasoning(message) {
  if (typeof message?.reasoning_content === 'string' && message.reasoning_content) return message.reasoning_content;
  if (typeof message?.reasoning === 'string' && message.reasoning) return message.reasoning;
  if (!Array.isArray(message?.reasoning_details)) return '';
  return message.reasoning_details.map(part => {
    if (part?.type === 'reasoning.text' && typeof part.text === 'string') return part.text;
    if (part?.type === 'reasoning.summary' && typeof part.summary === 'string') return part.summary;
    return '';
  }).join('');
}

function responseText(data, type) {
  const field = type === 'reasoning' ? 'summary' : 'content';
  const partType = type === 'reasoning' ? 'summary_text' : 'output_text';
  if (!Array.isArray(data?.output)) return '';
  return data.output.filter(item => item?.type === type && Array.isArray(item[field])).flatMap(item => item[field])
    .filter(part => part?.type === partType && typeof part.text === 'string').map(part => part.text).join('\n');
}

async function readAssistantReply(response, signal, { useResponses, includeReasoning, sendDelta, parseJson }) {
  let content = '';
  let reasoning = '';
  const sent = { content: 0, reasoning: 0 };
  const lastSent = { content: -Infinity, reasoning: -Infinity };
  let flushTimer;
  function flush() {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    publish('reasoning', reasoning, true);
    publish('content', content, true);
  }
  function publish(type, text, force = false) {
    if (sent[type] >= text.length) return;
    const delay = 70 - (performance.now() - lastSent[type]);
    if (!force && delay > 0) {
      flushTimer ??= setTimeout(flush, delay);
      return;
    }
    sendDelta(type, text.slice(sent[type]));
    sent[type] = text.length;
    lastSent[type] = performance.now();
  }
  function appendContent(text) {
    if (typeof text !== 'string' || !text) return;
    content += text;
    publish('content', content);
  }
  function appendReasoning(text) {
    if (!includeReasoning || typeof text !== 'string' || !text || reasoning.length > maxVisibleReasoning) return;
    const remaining = maxVisibleReasoning - reasoning.length;
    reasoning += text.length <= remaining ? text : text.slice(0, remaining) + '\n…（显示已截断）';
    publish('reasoning', reasoning);
  }

  let finish;
  let interruption = '';
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    let completed = false;
    try {
      for await (const frame of serverEvents(response.body)) {
        if (frame.trim() === '[DONE]') {
          completed = true;
          break;
        }
        const event = JSON.parse(frame);
        if (event.error || event.type === 'error' || event.type === 'response.failed') {
          throw new Error('API 生成失败。');
        }
        if (useResponses) {
          if (event.type === 'response.reasoning_summary_text.delta') appendReasoning(event.delta);
          if (event.type === 'response.output_text.delta') appendContent(event.delta);
          if (event.type === 'response.incomplete') finish = event.response?.incomplete_details?.reason === 'content_filter'
            ? 'content_filter' : 'length';
          if (event.type === 'response.completed') {
            if (!reasoning) appendReasoning(responseText(event.response, 'reasoning'));
            content = responseText(event.response, 'message') || content;
            completed = true;
            break;
          }
        } else {
          const choice = event.choices?.[0];
          appendReasoning(chatReasoning(choice?.delta));
          appendContent(choice?.delta?.content);
          if (choice?.finish_reason) finish = choice.finish_reason;
        }
      }
    } catch {
      interruption = signal.aborted ? '等待 API 响应超时，请重试。' : 'API 的流式回复中断，请重试。';
    } finally {
      flush();
    }
    if (!completed && !finish && !interruption) interruption = 'API 在发送完成标记之前结束了回复。';
  } else {
    const data = await parseJson(response, signal, maxStreamBytes);
    if (useResponses) {
      if (data?.status === 'incomplete') {
        finish = data.incomplete_details?.reason === 'content_filter' ? 'content_filter' : 'length';
      }
      appendReasoning(responseText(data, 'reasoning'));
      content = responseText(data, 'message');
    } else {
      const choice = data?.choices?.[0];
      finish = choice?.finish_reason;
      appendReasoning(chatReasoning(choice?.message));
      content = choice?.message?.content;
    }
  }
  if (finish === 'content_filter') throw new Error('API 停止了回复，未返回完整的提示词。');
  if (finish === 'length' && !interruption) {
    interruption = includeReasoning ? '模型的回复被截断了，请降低推理强度后重试。' : '模型的回复被截断了，请缩短需求后重试。';
  }
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error(interruption || 'API 没有返回可插入的提示词。');
  }
  return { content: content.trim(), reasoning, interruption };
}

module.exports = { reasoningParameters, readAssistantReply };
