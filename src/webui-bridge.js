// Electron uses its isolated preload bridge. Browser and WebView2 builds use
// this same-origin, loopback-only adapter to reach the authenticated service.
if (!window.rdFlow) {
  const token = new URLSearchParams(location.search).get('token') || '';
  const events = new EventSource('/api/events?token=' + encodeURIComponent(token));
  const listeners = new Map();
  for (const channel of ['rd:progress', 'rd:weights-progress', 'rd:assistant-stream', 'rd:update-status-changed']) {
    events.addEventListener(channel, event => {
      let payload;
      try { payload = JSON.parse(event.data); } catch { return; }
      for (const callback of listeners.get(channel) || []) callback(payload);
    });
  }
  const subscribe = channel => callback => {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(callback);
  };
  const post = async (path, body) => {
    const response = await fetch(path, { method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-RD-Flow-Token': token
    }, body: JSON.stringify(body) });
    let result;
    try { result = await response.json(); } catch { throw new Error('本机服务没有返回有效响应。'); }
    if (!response.ok) throw new Error(result.error || '本机服务请求失败。');
    return result;
  };
  const invoke = async (channel, ...args) => (await post('/api/invoke', { channel, args })).result;
  const send = (channel, value) => { void post('/api/send', { channel, value }).catch(() => {}); };
  window.rdFlow = {
    setTheme: mode => send('rd:theme', mode),
    setLanguage: locale => send('rd:language', locale),
    updates: {
      status: () => invoke('rd:update-status'), check: () => invoke('rd:update-check'),
      download: () => invoke('rd:update-download'), install: () => invoke('rd:update-install'),
      preferences: checked => invoke('rd:update-preferences', checked),
      releases: () => invoke('rd:update-releases'), onStatus: subscribe('rd:update-status-changed')
    },
    runtimeInfo: () => invoke('rd:runtime-info'), probeRuntimes: () => invoke('rd:probe-runtimes'),
    weightsStatus: () => invoke('rd:weights-status'), downloadWeights: () => invoke('rd:download-weights'),
    cancelWeightsDownload: () => invoke('rd:cancel-weights-download'),
    onWeightsProgress: subscribe('rd:weights-progress'),
    generate: options => invoke('rd:generate', options), cancel: () => invoke('rd:cancel'),
    onProgress: subscribe('rd:progress'), recent: () => invoke('rd:recent'),
    inspectPng: name => invoke('rd:inspect-png', name),
    historyAction: (action, names, confirm = false) => invoke('rd:history-action', action && { action, names, confirm }),
    openOutput: favorites => invoke('rd:open-output', favorites),
    copyCaptionInstructions: () => invoke('rd:copy-caption-instructions'),
    assistantConfig: () => invoke('rd:assistant-config'), assistantModels: draft => invoke('rd:assistant-models', draft),
    assistantConnect: draft => invoke('rd:assistant-connect', draft),
    assistantDisconnect: () => invoke('rd:assistant-disconnect'),
    assistantPrompt: input => invoke('rd:assistant-prompt', input),
    onAssistantStream: subscribe('rd:assistant-stream'),
    savePng: async (name, png, originalPng) => {
      const saved = await invoke('rd:save', name, png, originalPng);
      const bytes = Uint8Array.from(atob(saved.data), character => character.charCodeAt(0));
      const blob = new Blob([bytes], {type:'image/png'});
      if (window.showSaveFilePicker) {
        try {
          const handle = await window.showSaveFilePicker({suggestedName:saved.name,
            types:[{description:'PNG 图像',accept:{'image/png':['.png']}}]});
          const stream = await handle.createWritable();
          await stream.write(blob);
          await stream.close();
          return handle.name;
        } catch (error) {
          if (error?.name === 'AbortError') return null;
        }
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = saved.name;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return '浏览器下载';
    }
  };
  window.rdFlow.copyCaptionInstructions = async () => {
    const rules = [
      'Rewrite the idea above as a prompt for the RD Flow 64 image model. The idea may be written in any language.',
      'Write complete present-tense English sentences. Aim for 120–200 words when useful, with a hard limit of 1500 characters including spaces.',
      'Describe the main subject, its parts from top to bottom, pose or action and facing direction, viewpoint and framing, any visible surroundings, then outlines, shading, light direction and colors.',
      'Keep the requested subject, action and viewpoint. Use concrete shapes, sizes, color names and positions. Add visible details without introducing unrelated objects. Omit generation settings.',
      'Avoid medium labels, resolution, keyword lists, hedging and negative prompts. Express corrections through what should appear without naming unwanted objects.',
      'Return only the English prompt as a single plain-text paragraph, with no heading, explanation, quotation marks, or Markdown.'
    ];
    await navigator.clipboard.writeText(rules.join('\n'));
  };
  document.addEventListener('DOMContentLoaded', () => {
    void fetch('/api/client-ready?token=' + encodeURIComponent(token), { method: 'POST' }).catch(() => {});
  }, { once: true });
}
