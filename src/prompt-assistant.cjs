const { app, clipboard, ipcMain, safeStorage } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { reasoningParameters, readAssistantReply } = require('./assistant-reasoning.cjs');

function completionUrl(value) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error('请输入完整的 API 地址。'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('远程 API 请使用 HTTPS。本机服务可以使用 HTTP。');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('请填写 API 基础地址或 Chat Completions 地址，密钥单独填写。');
  }
  const base = url.pathname.replace(/\/+$/, '');
  url.pathname = base.endsWith('/chat/completions') ? base : (base || '/v1') + '/chat/completions';
  return url.href;
}

function connectionDraft(draft) {
  if (typeof draft?.endpoint !== 'string' || draft.endpoint.length > 1024 ||
      typeof draft.apiKey !== 'string' || draft.apiKey.length > 4096 ||
      !/^[!-~]*$/.test(draft.apiKey.trim())) throw new Error('请检查 API 地址和密钥。');
  return { endpoint: completionUrl(draft.endpoint), newKey: draft.apiKey.trim() };
}

async function requestApi(url, apiKey, { body, timeout, notFound, stream, reasoning }) {
  const headers = { Accept: stream ? 'text/event-stream, application/json' : 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  const signal = AbortSignal.timeout(timeout);
  let response;
  try {
    response = await fetch(url, {
      method: body ? 'POST' : 'GET', headers, redirect: 'error', signal,
      body: body ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new Error(signal.aborted ? '等待 API 响应超时，请重试。' : '无法连接 API，请检查地址和网络。');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const hints = {
      400: reasoning ? '所选模型可能不支持当前推理强度。请调整强度或关闭推理后重试。' : '请检查模型 ID 和接口参数。',
      401: '请检查 API 密钥。', 403: '请检查密钥及模型的访问权限。',
      404: notFound, 429: '请检查服务额度或稍后重试。'
    };
    throw new Error('API 请求失败（HTTP ' + response.status + '）。' + (hints[response.status] || '请稍后重试。'));
  }
  return { response, signal };
}

async function parseJson(response, signal, maxBytes) {
  try {
    let length = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > maxBytes) throw new Error('API 响应过大。');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks, length).toString('utf8'));
  } catch {
    throw new Error(signal.aborted ? '等待 API 响应超时，请重试。' : '无法读取 API 响应，请检查接口是否兼容。');
  }
}

async function requestJson(url, apiKey, options) {
  const { response, signal } = await requestApi(url, apiKey, options);
  return parseJson(response, signal, options.maxBytes);
}

async function complete(config, messages, options = {}) {
  const data = await requestJson(config.endpoint, config.apiKey, {
    body: { model: config.model, messages, ...options }, timeout: 90_000, maxBytes: 512 * 1024,
    notFound: '请检查 API 地址和所选模型。'
  });
  const choice = data?.choices?.[0];
  if (choice?.finish_reason === 'length') throw new Error('模型的回复被截断了，请重试或更换模型。');
  const content = choice?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('API 没有返回文本，请检查模型是否支持聊天。');
  return content.trim();
}

function parseCaption(content) {
  const json = content.replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, '').trim();
  try { return { fields: JSON.parse(json), recovered: false }; }
  catch {
    const fields = {};
    // Accept complete caption strings from the start of a JSON object whose ending was lost.
    if (json.startsWith('{')) {
      const entry = /\s*"(english|preview)"\s*:\s*("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*")\s*/y;
      entry.lastIndex = 1;
      let match;
      while ((match = entry.exec(json)) !== null) {
        fields[match[1]] = JSON.parse(match[2]);
        if (json[entry.lastIndex] !== ',') break;
        entry.lastIndex++;
      }
    }
    return { fields, recovered: true };
  }
}

// Caption order and writing rules come from RD Flow 64's PROMPTING.md.
function captionWritingRules(maxPromptChars) {
  return [
    'Write complete present-tense English sentences. Aim for 120–200 words when useful, with a hard limit of ' + maxPromptChars + ' characters including spaces.',
    'Describe the main subject, its parts from top to bottom, pose or action and facing direction, viewpoint and framing, any visible surroundings, then outlines, shading, light direction and colors.',
    'Keep the requested subject, action and viewpoint. Use concrete shapes, sizes, color names and positions. Add visible details without introducing unrelated objects. Omit generation settings.',
    'Avoid medium labels, resolution, keyword lists, hedging and negative prompts. Express corrections through what should appear without naming unwanted objects.'
  ];
}

function captionInstructions(context, previewLanguage, maxPromptChars) {
  const output = previewLanguage
    ? 'Return exactly {"english":"<complete English caption>","preview":"<complete translation in the requested language>"}. Both fields are required. Translate the same caption into ' + JSON.stringify(previewLanguage) + '.'
    : 'Return exactly {"english":"<complete English caption>"}.';
  return [
    'Write an RD Flow 64 caption from the latest visual brief. Use earlier drafts as reference, and apply the latest changes.',
    ...captionWritingRules(maxPromptChars),
    !context.silhouette && context.transparent && 'For an isolated subject, describe clear margins unless the brief requests a close-up or crop.',
    context.palette.length && 'Describe only these colors by name: ' + context.palette.map(color => '#' + color).join(', ') + '.',
    context.size < 64 && 'Keep shapes simple and readable without mentioning the dimensions.',
    output
  ].filter(Boolean).join('\n');
}

async function translatePreview({ endpoint, model }, apiKey, english, language, sendDelta) {
  const messages = [
    { role: 'system', content: 'Translate the caption into the requested language. Return only the translation as plain text, preserving all visual details.' },
    { role: 'user', content: JSON.stringify({ language, caption: english }) }
  ];
  const { response, signal } = await requestApi(endpoint, apiKey, {
    body: { model, messages, ...reasoningParameters(endpoint, model, 'off'), stream: true },
    stream: true, timeout: 45_000, notFound: '无法使用当前模型补译预览。'
  });
  const result = await readAssistantReply(response, signal, {
    useResponses: false, includeReasoning: false, parseJson,
    sendDelta: (type, text) => { if (type === 'content') sendDelta('preview', text); }
  });
  return !result.interruption && result.content.length <= 6000 ? result.content : '';
}

function externalCaptionInstructions(maxPromptChars) {
  return [
    'Rewrite the idea above as a prompt for the RD Flow 64 image model. The idea may be written in any language.',
    ...captionWritingRules(maxPromptChars),
    'Return only the English prompt as a single plain-text paragraph, with no heading, explanation, quotation marks, or Markdown.'
  ].join('\n');
}

function registerPromptAssistant(checkSender, maxPromptChars) {
  ipcMain.handle('rd:copy-caption-instructions', event => {
    checkSender(event);
    clipboard.writeText(externalCaptionInstructions(maxPromptChars));
  });

  const configFile = () => path.join(app.getPath('userData'), 'prompt-assistant.json');
  let savedConfig;
  let changing = false;

  async function readConfig() {
    if (savedConfig) return savedConfig;
    try {
      savedConfig = JSON.parse(await fs.readFile(configFile(), 'utf8')) || {};
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('无法读取提示词助手的连接设置。');
      savedConfig = {};
    }
    return savedConfig;
  }

  function summary(config) {
    return { endpoint: config.endpoint || '', model: config.model || '',
      hasKey: Boolean(config.encryptedKey), connected: Boolean(config.endpoint && config.model) };
  }

  async function decrypt(config) {
    if (!config.encryptedKey) return '';
    try {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error();
      return (await safeStorage.decryptStringAsync(Buffer.from(config.encryptedKey, 'base64'))).result;
    } catch {
      throw new Error('无法读取已保存的 API 密钥，请在设置中重新填写并验证。');
    }
  }

  ipcMain.handle('rd:assistant-config', async event => {
    checkSender(event);
    return summary(await readConfig());
  });
  ipcMain.handle('rd:assistant-models', async (event, draft) => {
    checkSender(event);
    const { endpoint, newKey } = connectionDraft(draft);
    const previous = await readConfig();
    const apiKey = newKey || (previous.endpoint === endpoint ? await decrypt(previous) : '');
    const url = new URL(endpoint);
    url.pathname = url.pathname.replace(/\/chat\/completions$/, '/models');
    const data = await requestJson(url.href, apiKey, {
      timeout: 20_000, maxBytes: 8 * 1024 * 1024,
      notFound: '请检查 API 地址，以及服务是否提供 /models 接口。'
    });
    if (!Array.isArray(data?.data)) throw new Error('服务返回了无法识别的模型列表。');
    const ids = data.data.map(entry => entry?.id).filter(id =>
      typeof id === 'string' && id.length <= 256 && id.trim() === id && id.length > 0);
    return [...new Set(ids)].sort((first, second) => first.localeCompare(second, 'en', { numeric: true }));
  });
  ipcMain.handle('rd:assistant-connect', async (event, draft) => {
    checkSender(event);
    if (changing) throw new Error('连接设置正在更新。');
    const { endpoint, newKey } = connectionDraft(draft);
    if (typeof draft.model !== 'string' || !draft.model.trim() || draft.model.length > 256) {
      throw new Error('请从列表中选择一个模型。');
    }
    const model = draft.model.trim();
    changing = true;
    try {
      const previous = await readConfig();
      const reuseKey = !newKey && previous.endpoint === endpoint && previous.encryptedKey;
      const apiKey = reuseKey ? await decrypt(previous) : newKey;
      let encryptedKey = reuseKey || '';
      if (newKey) {
        try {
          if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error();
          encryptedKey = (await safeStorage.encryptStringAsync(newKey)).toString('base64');
        } catch {
          throw new Error('系统密钥存储不可用，无法保存 API 密钥。');
        }
      }
      await complete({ endpoint, model, apiKey }, [{ role: 'user', content: 'Reply only with OK.' }]);
      const next = { endpoint, model, encryptedKey };
      const file = configFile();
      const temp = file + '.tmp';
      try {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(temp, JSON.stringify(next));
        await fs.rename(temp, file);
      } catch {
        throw new Error('连接已验证，但保存设置失败。');
      } finally {
        await fs.rm(temp, { force: true }).catch(() => {});
      }
      savedConfig = next;
      return summary(next);
    } finally {
      changing = false;
    }
  });
  ipcMain.handle('rd:assistant-disconnect', async event => {
    checkSender(event);
    if (changing) throw new Error('连接设置正在更新。');
    changing = true;
    try {
      await fs.rm(configFile(), { force: true });
      savedConfig = {};
      return summary(savedConfig);
    } finally {
      changing = false;
    }
  });
  ipcMain.handle('rd:assistant-prompt', async (event, input) => {
    checkSender(event);
    const { request, history, previewLanguage, context, reasoningEffort = 'off', requestId } = input ?? {};
    if (typeof request !== 'string' || !request.trim() || request.length > 2000 ||
        !Array.isArray(history) || history.length > 6 ||
        history.some(turn => typeof turn?.request !== 'string' || turn.request.length > 2000 ||
          typeof turn.english !== 'string' || turn.english.length > 2 * maxPromptChars) ||
        typeof previewLanguage !== 'string' || previewLanguage.length > 48 ||
        !['off', 'low', 'medium', 'high'].includes(reasoningEffort) ||
        !Number.isSafeInteger(requestId) || requestId < 1 ||
        typeof context?.transparent !== 'boolean' || typeof context.silhouette !== 'boolean' ||
        ![16, 32, 64].includes(context.size) || !Array.isArray(context.palette) || context.palette.length > 256 ||
        context.palette.some(color => typeof color !== 'string' || !/^[\da-f]{6}$/i.test(color))) {
      throw new Error('提示词助手收到的参数无效。');
    }
    const config = await readConfig();
    if (!summary(config).connected || changing) throw new Error('请先在设置中验证 API 连接。');
    const language = previewLanguage.trim();
    const messages = [
      { role: 'system', content: captionInstructions(context, language, maxPromptChars) },
      { role: 'user', content: JSON.stringify({ previousDrafts: history, latestBrief: request.trim() }) }
    ];
    const apiKey = await decrypt(config);
    const params = reasoningParameters(config.endpoint, config.model, reasoningEffort);
    const includeReasoning = reasoningEffort !== 'off';
    const useResponses = includeReasoning && new URL(config.endpoint).hostname === 'api.openai.com';
    const url = useResponses ? new URL('/v1/responses', config.endpoint).href : config.endpoint;
    const body = useResponses
      ? { model: config.model, input: messages, reasoning: { effort: reasoningEffort, summary: 'auto' }, store: false, stream: true }
      : { model: config.model, messages, ...params, stream: true };
    const { response, signal } = await requestApi(url, apiKey, {
      body, stream: true, reasoning: includeReasoning, timeout: 180_000,
      notFound: '请检查所选模型和 API 地址是否匹配。'
    });
    function sendDelta(type, text) {
      if (!event.sender.isDestroyed()) event.sender.send('rd:assistant-stream', { requestId, type, text });
    }
    const { content, reasoning, interruption } = await readAssistantReply(response, signal, {
      useResponses, includeReasoning, sendDelta, parseJson
    });
    const { fields, recovered } = parseCaption(content);
    const english = typeof fields?.english === 'string' ? fields.english.trim() : '';
    const previewText = language && typeof fields?.preview === 'string' ? fields.preview.trim() : '';
    let preview = previewText.length <= 6000 ? previewText : '';
    if (!/[a-z]{2}/i.test(english)) {
      throw new Error(interruption || '本次没有收到可插入的英文提示词，请重试。');
    }
    if (Array.from(english).length > maxPromptChars) {
      throw new Error('英文提示词超过 ' + maxPromptChars + ' 字，请重试或要求助手精简描述。');
    }
    if (language && !preview) {
      sendDelta('preview-start', '');
      try { preview = await translatePreview(config, apiKey, english, language, sendDelta); }
      catch { /* The completed English caption is still usable if the translation request fails. */ }
    }
    const notices = [];
    if (interruption || recovered) notices.push('回复未完整结束，已保留完整的英文提示词。');
    if (language && !preview) notices.push('本次未收到完整的母语预览。');
    return { english, preview, reasoning, reasoningSummary: useResponses, notice: notices.join('') };
  });
}

module.exports = { registerPromptAssistant };
