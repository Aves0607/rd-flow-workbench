function initPromptAssistant({ getContext, insertPrompt }) {
  const { t, text, attr, error: localizeError } = window.rdI18n;
  const api = window.rdFlow;
  const panel = document.querySelector('#rd-assistant-panel');
  const config = document.querySelector('.rd-assistant-config');
  const { endpoint, apiKey, model } = config.elements;
  const savedKeyRow = config.querySelector('[data-assistant-key-saved]');
  const keyEditor = config.querySelector('[data-assistant-key-edit]');
  const replaceKey = config.querySelector('[data-assistant-key-replace]');
  const cancelKey = config.querySelector('[data-assistant-key-cancel]');
  const fetchModels = config.querySelector('[data-assistant-models]');
  const modelStatus = config.querySelector('[data-assistant-model-status]');
  const verify = config.querySelector('[type=submit]');
  const remove = config.querySelector('[data-assistant-disconnect]');
  const connectionStatus = config.querySelector('[data-assistant-connection]');
  const launcher = document.querySelector('[data-assistant-open]');
  const chat = document.querySelector('#rd-assistant-chat');
  const log = chat.querySelector('.rd-assistant-log');
  const empty = log.querySelector('.rd-assistant-empty');
  const compose = chat.querySelector('.rd-assistant-compose');
  const requestField = compose.querySelector('textarea');
  const send = compose.querySelector('[type=submit]');
  const chatStatus = compose.querySelector('[data-assistant-message]');
  const preview = document.querySelector('[data-assistant-preview]');
  const language = document.querySelector('[data-assistant-language]');
  const languageField = document.querySelector('[data-assistant-language-field]');
  const thinking = document.querySelector('[data-assistant-thinking]');
  const effort = document.querySelector('[data-assistant-effort]');
  const effortField = document.querySelector('[data-assistant-effort-field]');
  const preferenceKey = 'rd-flow-assistant-preview';
  const thinkingKey = 'rd-flow-assistant-reasoning';
  const history = [];
  let requestId = 0;
  let activeReply = null;
  let connection = {};
  let keyReplacement = null;
  let checking = true;
  let waiting = false;
  let loadingModels = false;
  let catalogLoaded = false;
  let catalogRequest = 0;
  let modelIds = [];
  let scrollOnOpen = false;

  function showStatus(element, source, error = false, values) {
    text(element, source, values);
    element.classList.toggle('rd-error', error);
    element.hidden = !source;
  }

  function showError(element, error) {
    localizeError(element, error);
    element.classList.add('rd-error');
    element.hidden = false;
  }

  function hasSavedKeyForEndpoint() {
    return connection.hasKey && endpoint.value.trim() === connection.endpoint;
  }

  function syncControls() {
    const showSavedKey = hasSavedKeyForEndpoint() && !keyReplacement;
    const needsNewKey = Boolean(keyReplacement) && !apiKey.value.trim();
    savedKeyRow.hidden = !showSavedKey;
    keyEditor.hidden = apiKey.disabled = showSavedKey;
    apiKey.required = Boolean(keyReplacement);
    attr(apiKey, 'placeholder', keyReplacement ? '输入新密钥' : '输入 API 密钥');
    replaceKey.disabled = cancelKey.disabled = checking || waiting;
    cancelKey.hidden = !keyReplacement;
    remove.disabled = checking || waiting;
    fetchModels.disabled = checking || loadingModels || needsNewKey || !endpoint.validity.valid;
    text(fetchModels, loadingModels ? '获取中…' : catalogLoaded ? '刷新模型' : '获取模型');
    model.disabled = checking || loadingModels || !modelIds.length;
    verify.disabled = checking || waiting || loadingModels || needsNewKey || !model.value;
    for (const field of config.querySelectorAll('input')) field.readOnly = checking;
    requestField.readOnly = waiting;
    send.disabled = checking || waiting || !connection.connected || !requestField.value.trim();
  }

  function showModels(ids, selected = '') {
    modelIds = ids;
    const placeholder = new Option('', '');
    text(placeholder, ids.length ? '请选择模型' : '请先获取模型');
    placeholder.disabled = true;
    const options = document.createDocumentFragment();
    options.append(placeholder);
    for (const id of ids) options.append(new Option(id, id));
    model.replaceChildren(options);
    model.value = ids.includes(selected) ? selected : ids.length === 1 ? ids[0] : '';
  }

  function showConnection(next) {
    if (connection.endpoint !== next.endpoint || connection.model !== next.model) history.length = 0;
    connection = next;
    launcher.hidden = remove.hidden = !next.connected;
    endpoint.value = next.endpoint;
    apiKey.value = '';
    keyReplacement = null;
    if (next.connected && modelIds.includes(next.model)) model.value = next.model;
    else {
      catalogLoaded = false;
      showModels(next.connected ? [next.model] : [], next.model);
      showStatus(modelStatus, '');
    }
    if (!next.connected && chat.matches(':popover-open')) chat.hidePopover();
    showStatus(connectionStatus, next.connected ? '已验证 · {model}' : '', false, {model:next.model});
  }

  async function loadModels() {
    if (fetchModels.disabled) return;
    const ticket = ++catalogRequest;
    const selected = model.value;
    loadingModels = true;
    syncControls();
    showStatus(modelStatus, '正在从 API 获取模型…');
    try {
      const ids = await api.assistantModels({ endpoint: endpoint.value.trim(), apiKey: apiKey.value });
      if (ticket !== catalogRequest) return;
      catalogLoaded = true;
      showModels(ids, selected);
      showStatus(modelStatus, ids.length ? '已获取 {n} 个模型。' : 'API 没有返回可选模型。', !ids.length, {n:ids.length});
    } catch (error) {
      if (ticket === catalogRequest) showError(modelStatus, error);
    } finally {
      if (ticket === catalogRequest) {
        loadingModels = false;
        syncControls();
      }
    }
  }

  function invalidateModelRequest() {
    ++catalogRequest;
    loadingModels = catalogLoaded = false;
    showStatus(modelStatus, '');
    showStatus(connectionStatus, '');
  }

  endpoint.oninput = () => {
    keyReplacement = null;
    apiKey.value = '';
    invalidateModelRequest();
    const savedModel = endpoint.value.trim() === connection.endpoint ? connection.model : '';
    showModels(savedModel ? [savedModel] : [], savedModel);
    syncControls();
  };
  apiKey.oninput = () => {
    invalidateModelRequest();
    if (keyReplacement) showModels(keyReplacement.ids, keyReplacement.selected);
    else showModels([]);
    syncControls();
  };
  replaceKey.onclick = () => {
    keyReplacement = { ids: modelIds, selected: model.value, loaded: catalogLoaded };
    syncControls();
    apiKey.focus();
  };
  function cancelKeyReplacement() {
    const previous = keyReplacement;
    if (!previous) return;
    keyReplacement = null;
    apiKey.value = '';
    invalidateModelRequest();
    catalogLoaded = previous.loaded;
    showModels(previous.ids, previous.selected);
    showStatus(connectionStatus, '已验证 · {model}', false, {model:connection.model});
    syncControls();
  }
  cancelKey.onclick = () => {
    cancelKeyReplacement();
    replaceKey.focus();
  };
  config.closest('dialog').addEventListener('close', () => {
    if (checking) return;
    if (keyReplacement) cancelKeyReplacement();
    else if (apiKey.value) {
      apiKey.value = '';
      apiKey.oninput();
    }
  });
  model.onchange = syncControls;
  fetchModels.onclick = loadModels;
  function loadSavedModels() {
    if (!panel.hidden && connection.connected && !catalogLoaded && !keyReplacement &&
        endpoint.value === connection.endpoint && !apiKey.value) void loadModels();
  }
  new MutationObserver(loadSavedModels).observe(panel, { attributeFilter: ['hidden'] });

  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey));
    preview.checked = saved?.enabled === true;
    language.value = typeof saved?.language === 'string' ? saved.language.slice(0, 48) : language.defaultValue;
  } catch {}
  languageField.hidden = !preview.checked;
  function savePreview() {
    languageField.hidden = !preview.checked;
    try {
      localStorage.setItem(preferenceKey, JSON.stringify({ enabled: preview.checked, language: language.value }));
    } catch {}
  }
  preview.onchange = savePreview;
  language.oninput = savePreview;
  try {
    const saved = JSON.parse(localStorage.getItem(thinkingKey));
    thinking.checked = saved?.enabled === true;
    if (['low', 'medium', 'high'].includes(saved?.effort)) effort.value = saved.effort;
  } catch {}
  effortField.hidden = !thinking.checked;
  function saveThinking() {
    effortField.hidden = !thinking.checked;
    try { localStorage.setItem(thinkingKey, JSON.stringify({ enabled: thinking.checked, effort: effort.value })); }
    catch {}
  }
  thinking.onchange = effort.onchange = saveThinking;

  config.onsubmit = async event => {
    event.preventDefault();
    if (verify.disabled) return;
    checking = true;
    syncControls();
    showStatus(connectionStatus, '正在验证模型能否回复…');
    try {
      showConnection(await api.assistantConnect({
        endpoint: endpoint.value.trim(), model: model.value, apiKey: apiKey.value
      }));
    } catch (error) {
      showError(connectionStatus, error);
    } finally {
      checking = false;
      syncControls();
    }
  };
  remove.onclick = async () => {
    if (checking || waiting) return;
    ++catalogRequest;
    loadingModels = false;
    checking = true;
    syncControls();
    try { showConnection(await api.assistantDisconnect()); }
    catch (error) { showError(connectionStatus, error); }
    finally {
      checking = false;
      syncControls();
    }
  };

  function scrollToLatest() {
    if (chat.matches(':popover-open')) log.scrollTop = log.scrollHeight;
    else scrollOnOpen = true;
  }
  function positionChat() {
    const anchor = launcher.getBoundingClientRect();
    const style = getComputedStyle(chat);
    const edge = parseFloat(style.getPropertyValue('--chat-edge'));
    const maxHeight = parseFloat(style.getPropertyValue('--chat-max-height'));
    const width = Math.min(parseFloat(style.getPropertyValue('--chat-max-width')), innerWidth - 2 * edge);
    const gap = 10;
    const minHeight = 260;
    let height = Math.min(maxHeight, innerHeight - 2 * edge);
    let left = anchor.right + gap;
    let top = anchor.top + (anchor.height - height) / 2;
    if (left + width > innerWidth - edge) {
      left = anchor.right - width;
      const above = anchor.top - gap - edge;
      const below = innerHeight - edge - anchor.bottom - gap;
      if (above >= minHeight || above >= below) {
        height = Math.min(height, Math.max(minHeight, above));
        top = anchor.top - gap - height;
      } else {
        height = Math.min(height, below);
        top = anchor.bottom + gap;
      }
    }
    left = Math.max(edge, Math.min(left, innerWidth - width - edge));
    top = Math.max(edge, Math.min(top, innerHeight - height - edge));
    chat.style.setProperty('--chat-left', left + 'px');
    chat.style.setProperty('--chat-top', top + 'px');
    chat.style.setProperty('--chat-height', height + 'px');
  }
  chat.addEventListener('beforetoggle', event => {
    if (event.newState === 'open') positionChat();
  });
  function repositionOpenChat() {
    if (chat.matches(':popover-open')) positionChat();
  }
  window.addEventListener('resize', repositionOpenChat);
  window.addEventListener('scroll', repositionOpenChat, { passive: true });
  launcher.closest('.rd-controls').addEventListener('scroll', repositionOpenChat, { passive: true });
  chat.addEventListener('toggle', event => {
    if (event.newState === 'open' && scrollOnOpen) {
      scrollOnOpen = false;
      scrollToLatest();
    }
  });

  function appendCaptionField(card, label, {lang, values} = {}) {
    const section = document.createElement('section');
    const heading = document.createElement('h3');
    const caption = document.createElement('p');
    text(heading, label, values);
    if (lang) caption.lang = lang;
    section.append(heading, caption);
    section.hidden = true;
    card.append(section);
    return { section, caption };
  }

  function startReply(id, previewLanguage, reasoningEnabled) {
    const reasoning = reasoningEnabled ? startReasoning() : null;
    const card = document.createElement('article');
    card.className = 'rd-assistant-reply';
    card.hidden = true;
    const fields = {
      preview: previewLanguage ? appendCaptionField(card, '{language}预览', {values:{language:previewLanguage}}) : null,
      english: appendCaptionField(card, '英文提示词', {lang:'en'})
    };
    log.append(card);
    return { id, reasoning, card, fields, draft: '', translation: '' };
  }

  function setCaption(reply, field, text) {
    const caption = reply.fields[field];
    if (!caption || !text) return;
    if (caption.caption.textContent !== text) caption.caption.textContent = text;
    caption.section.hidden = reply.card.hidden = false;
  }

  function streamCaptions(reply, text) {
    if (reply.draft.length >= 64_000) return;
    reply.draft = (reply.draft + text).slice(0, 64_000);
    // Show only the decoded values of caption fields. An incomplete escape is held until the next chunk.
    const fields = /"(english|preview)"\s*:\s*"((?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*)/g;
    for (const match of reply.draft.matchAll(fields)) {
      const draft = JSON.parse('"' + match[2] + '"');
      setCaption(reply, match[1], draft);
    }
    if (!reply.card.hidden && chatStatus.textContent !== t('正在输出提示词…')) {
      showStatus(chatStatus, '正在输出提示词…');
    }
  }

  function showReplyNotice(reply, message) {
    const notice = document.createElement('small');
    localizeError(notice, message);
    reply.card.append(notice);
  }

  function finishReply(reply, result) {
    setCaption(reply, 'preview', result.preview);
    setCaption(reply, 'english', result.english);
    if (result.notice) showReplyNotice(reply, result.notice);
    const insert = document.createElement('button');
    insert.type = 'button';
    text(insert, '插入到工作台');
    insert.onclick = () => {
      chat.hidePopover();
      insertPrompt(result.english);
    };
    reply.card.append(insert);
  }

  function startReasoning() {
    const details = document.createElement('details');
    details.className = 'rd-assistant-reasoning';
    details.hidden = true;
    details.open = true;
    const summary = document.createElement('summary');
    text(summary, '推理中…');
    const content = document.createElement('p');
    content.setAttribute('aria-live', 'off');
    details.append(summary, content);
    log.append(details);
    return { details, summary, content };
  }

  api.onAssistantStream(({ requestId: id, type, text }) => {
    if (activeReply?.id !== id || typeof text !== 'string') return;
    const keepAtEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 32;
    if (type === 'reasoning' && activeReply.reasoning) {
      activeReply.reasoning.details.hidden = false;
      activeReply.reasoning.content.append(text.replace('…（显示已截断）', t('…（显示已截断）')));
    } else if (type === 'content') {
      streamCaptions(activeReply, text);
    } else if (type === 'preview-start') {
      showStatus(chatStatus, '正在补译母语预览…');
    } else if (type === 'preview' && activeReply.translation.length < 6000) {
      activeReply.translation = (activeReply.translation + text).slice(0, 6000);
      setCaption(activeReply, 'preview', activeReply.translation);
    }
    if (keepAtEnd) scrollToLatest();
  });

  requestField.oninput = syncControls;
  requestField.onkeydown = event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!send.disabled) compose.requestSubmit();
  };
  compose.onsubmit = async event => {
    event.preventDefault();
    if (send.disabled) return;
    const request = requestField.value.trim();
    const previewLanguage = preview.checked ? language.value.trim() || language.defaultValue : '';
    const reasoningEffort = thinking.checked ? effort.value : 'off';
    const id = ++requestId;
    const message = document.createElement('p');
    message.className = 'rd-assistant-user';
    message.textContent = request;
    empty.hidden = true;
    log.append(message);
    const current = startReply(id, previewLanguage, reasoningEffort !== 'off');
    activeReply = current;
    scrollToLatest();
    waiting = true;
    syncControls();
    showStatus(chatStatus, current.reasoning ? '正在推理并撰写提示词…' : '正在撰写提示词…');
    try {
      const reply = await api.assistantPrompt({
        request, history, previewLanguage, context: getContext(), requestId: id, reasoningEffort
      });
      if (current.reasoning) {
        const { details, summary, content } = current.reasoning;
        details.hidden = false;
        text(summary, reply.reasoningSummary ? '推理摘要' : '推理过程');
        text(content, reply.reasoning ? '{reasoning}' : '该模型没有返回可显示的推理内容。',
          () => ({reasoning:reply.reasoning?.replace('…（显示已截断）', t('…（显示已截断）'))}));
      }
      history.push({ request, english: reply.english });
      if (history.length > 6) history.shift();
      finishReply(current, reply);
      requestField.value = '';
      showStatus(chatStatus, '');
      scrollToLatest();
    } catch (error) {
      const receivedCaption = !current.card.hidden;
      const receivedReasoning = current.reasoning && !current.reasoning.details.hidden;
      if (receivedCaption) showReplyNotice(current, '已保留收到的内容。');
      else current.card.remove();
      if (receivedReasoning) text(current.reasoning.summary, '推理已收到');
      else current.reasoning?.details.remove();
      if (!receivedCaption && !receivedReasoning) message.remove();
      empty.hidden = log.children.length > 1;
      showError(chatStatus, error);
    } finally {
      activeReply = null;
      waiting = false;
      syncControls();
    }
  };

  syncControls();
  api.assistantConfig().then(showConnection)
    .catch(error => showError(connectionStatus, error))
    .finally(() => {
      checking = false;
      syncControls();
      loadSavedModels();
    });
}
