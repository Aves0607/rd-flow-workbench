(() => {
  const catalog = window.rdMessages;
  const key = 'rd-flow-interface-language';
  const bindings = new WeakMap();
  let locale = 'zh-CN';
  try {
    const saved = localStorage.getItem(key);
    if (catalog.supported.includes(saved)) locale = saved;
  } catch {}

  function t(source, values) {
    return catalog.translate(locale, source, typeof values === 'function' ? values() : values);
  }

  function errorMessage(error) {
    const source = String(error?.message ?? error)
      .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
    if (catalog.has(source)) return t(source);
    const http = /^API 请求失败（HTTP (\d+)）。(.*)$/.exec(source);
    if (http) return t('API 请求失败（HTTP {code}）。', { code: http[1] }) + (http[2] ? ' ' + errorMessage(http[2]) : '');
    const limit = /^英文提示词超过 (\d+) 字，请重试或要求助手精简描述。$/.exec(source);
    if (limit) return t('英文提示词超过 {limit} 字，请重试或要求助手精简描述。', { limit: limit[1] });
    const file = /^文件操作失败（([^）]+)）。$/.exec(source);
    if (file) return t('文件操作失败（{code}）。', { code: file[1] });
    return source.split(/(?<=[。！？])/).map(part => {
      const trimmed = part.trim();
      const runtime = /^(CPU|NVIDIA CUDA|Intel XPU|AMD ROCm) 不可用。$/.exec(trimmed);
      if (runtime) return t('{device} 不可用。', { device: runtime[1] });
      return trimmed && catalog.has(trimmed) ? part.replace(trimmed, t(trimmed)) : part;
    }).join(locale === 'en' ? ' ' : '');
  }

  function write(node, slot, binding) {
    const value = binding.error ? errorMessage(binding.source) : t(binding.source, binding.values);
    if (slot === 'data') node.data = binding.leading + value + binding.trailing;
    else if (slot === 'textContent') node.textContent = value;
    else node.setAttribute(slot, value);
    binding.written = slot === 'textContent' || slot === 'data' ? node[slot] : node.getAttribute(slot);
  }

  function bind(node, slot, source, values, options) {
    let slots = bindings.get(node);
    if (!slots) {
      slots = new Map();
      bindings.set(node, slots);
    }
    const binding = { source, values, ...options };
    slots.set(slot, binding);
    write(node, slot, binding);
  }

  function walk() {
    const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let node = walker.currentNode; node; node = walker.nextNode()) nodes.push(node);
    return nodes;
  }

  function initialize() {
    for (const node of walk()) {
      if (node.nodeType === Node.TEXT_NODE) {
        const source = node.data.trim();
        if (catalog.has(source)) bind(node, 'data', source, null, {
          leading: node.data.match(/^\s*/)[0], trailing: node.data.match(/\s*$/)[0]
        });
      } else {
        for (const name of ['aria-label', 'alt', 'placeholder', 'data-tooltip', 'label']) {
          const source = node.getAttribute(name);
          if (catalog.has(source)) bind(node, name, source);
        }
      }
    }
    syncLocale();
  }

  function syncLocale() {
    document.documentElement.lang = locale;
    document.getElementById('rd-desk').lang = locale;
    window.rdFlow?.setLanguage?.(locale);
  }

  function setLocale(value) {
    if (!catalog.supported.includes(value) || value === locale) return;
    locale = value;
    try { localStorage.setItem(key, locale); } catch {}
    syncLocale();
    for (const node of walk()) {
      const slots = bindings.get(node);
      if (!slots) continue;
      for (const [slot, binding] of slots) {
        const value = slot === 'data' || slot === 'textContent' ? node[slot] : node.getAttribute(slot);
        if (value === binding.written) write(node, slot, binding);
      }
    }
    document.dispatchEvent(new Event('rd-language-change'));
  }

  window.rdI18n = {
    initialize, setLocale, t, errorMessage, locale: () => locale,
    text: (node, source, values) => bind(node, 'textContent', source, values),
    attr: (node, name, source, values) => bind(node, name, source, values),
    error: (node, error) => bind(node, 'textContent', error?.message ?? error, null, { error: true })
  };
})();
