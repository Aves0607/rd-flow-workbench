(() => {
  const html = document.documentElement;
  const themes = ['system', 'light', 'dark'];
  const accents = ['blue', 'violet', 'amber', 'graphite'];
  const key = 'rd-flow-appearance';
  function readSettings(name) {
    try { return JSON.parse(localStorage.getItem(name)) || {}; }
    catch { return {}; }
  }
  const saved = readSettings(key);
  html.dataset.theme = themes.includes(saved.theme) ? saved.theme : 'system';
  html.dataset.accent = accents.includes(saved.accent) ? saved.accent : 'blue';

  document.addEventListener('DOMContentLoaded', () => {
    const { t, text, error: localizeError, errorMessage, locale, setLocale } = window.rdI18n;
    const dialog = document.querySelector('.rd-settings');
    const language = dialog.querySelector('#rd-interface-language');
    language.value = locale();
    language.onchange = () => setLocale(language.value);
    const opener = document.querySelector('[data-settings]');
    const syncWindow = () => window.rdFlow?.setTheme?.(html.dataset.theme);
    syncWindow();
    const tabs = [...dialog.querySelectorAll('[role=tab]')];
    opener.onclick = () => {
      dialog.showModal();
      const active = tabs.find(tab => tab.getAttribute('aria-selected') === 'true');
      active.focus();
      if (active.id === 'rd-model-tab') void refreshWeightsStatus();
    };
    dialog.querySelector('[data-close-settings]').onclick = () => dialog.close();
    function selectTab(active) {
      for (const tab of tabs) {
        const selected = tab === active;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
        document.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
      }
      if (active.id === 'rd-model-tab') void refreshWeightsStatus();
    }
    for (const tab of tabs) {
      tab.onclick = () => selectTab(tab);
      tab.onkeydown = event => {
        const index = tabs.indexOf(tab);
        const next = { ArrowUp:(index+tabs.length-1)%tabs.length, ArrowDown:(index+1)%tabs.length,
          Home:0, End:tabs.length-1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        selectTab(tabs[next]);
        tabs[next].focus();
      };
    }
    dialog.querySelectorAll('.rd-appearance input').forEach(input => {
      const prop = input.name === 'appearance' ? 'theme' : 'accent';
      input.checked = input.value === html.dataset[prop];
      input.onchange = () => {
        html.dataset[prop] = input.value;
        try { localStorage.setItem(key, JSON.stringify({theme:html.dataset.theme, accent:html.dataset.accent})); } catch {}
        if (prop === 'theme') {
          syncWindow();
          document.dispatchEvent(new Event('rd-theme-change'));
        }
      };
    });

    const modelKey = 'rd-flow-model-config';
    const modelSaved = readSettings(modelKey);
    const fields = [...dialog.querySelectorAll('#rd-model-panel select')];
    const runtime = dialog.querySelector('[name=runtime]');
    const textDevice = dialog.querySelector('[name=textDevice]');
    const note = dialog.querySelector('#rd-runtime-note');
    const probe = dialog.querySelector('[data-probe-runtimes]');
    const probeResult = dialog.querySelector('[data-probe-result]');
    const runtimeLabels = { cpu: 'CPU', cuda: 'NVIDIA CUDA', xpu: 'Intel XPU', rocm: 'AMD ROCm' };
    function updateRuntimeNote() {
      textDevice.disabled = runtime.value === 'cpu';
      if (runtime.value === 'cpu') text(note, '提示词编码和绘图均使用 CPU。');
      else if (textDevice.value === 'auto') text(note, '符合条件时使用 GPU 编码，首次加载可能较慢。');
      else if (runtime.value === 'auto') text(note, '提示词使用 CPU 编码。绘图优先使用可用的 GPU。');
      else text(note, '提示词使用 CPU 编码，绘图使用 {device}。', {device:runtimeLabels[runtime.value.split('-')[0]]});
    }
    function applyRuntimeAvailability(isAvailable) {
      for (const option of runtime.options) {
        if (option.value !== 'auto') option.disabled = !isAvailable(option.value);
      }
      if (runtime.selectedOptions[0]?.disabled) runtime.value = 'auto';
      updateRuntimeNote();
    }
    for (const field of fields) {
      const value = modelSaved[field.name];
      if ([...field.options].some(option => option.value === value)) field.value = value;
      field.onchange = () => {
        const config = Object.fromEntries(fields.map(field => [field.name, field.value]));
        try { localStorage.setItem(modelKey, JSON.stringify(config)); } catch {}
        updateRuntimeNote();
      };
    }
    updateRuntimeNote();
    window.rdFlow?.runtimeInfo?.().then(installed => {
      if (probeResult.hidden) applyRuntimeAvailability(value => installed[value.split('-')[0]]);
    }).catch(() => {});
    probe.onclick = async () => {
      probe.disabled = true;
      probeResult.hidden = false;
      text(probeResult, '正在检测…');
      try {
        const reports = await window.rdFlow.probeRuntimes();
        applyRuntimeAvailability(value => {
          const [family, precision = 'fp32'] = value.split('-');
          return reports[family]?.devices.some(device => device[precision]);
        });
        text(probeResult, '{details}', () => ({details:Object.entries(runtimeLabels).map(([family, label]) => {
          const report = reports[family];
          if (!report?.devices.length) return label + ' · ' + errorMessage(report?.error || '不可用。');
          if (family === 'cpu') return t('CPU · 可用');
          return report.devices.map(device => label + ' · ' + device.name +
            (device.bf16 ? ' · FP32 / BF16' : ' · FP32')).join('\n');
        }).join('\n')}));
      } catch(error) { localizeError(probeResult, error); }
      finally { probe.disabled = false; }
    };

    const download = dialog.querySelector('[data-download-weights]');
    const cancelDownload = dialog.querySelector('[data-cancel-weights]');
    const downloadProgress = dialog.querySelector('[data-weights-progress]');
    const downloadStatus = dialog.querySelector('#rd-weights-status');
    let checkingWeights = false;
    let downloadRunning = false;
    let weightsReady = false;
    function showWeightsReady(message) {
      weightsReady = true;
      download.parentElement.hidden = true;
      text(downloadStatus, message);
    }
    async function refreshWeightsStatus() {
      if (checkingWeights || downloadRunning || !window.rdFlow?.weightsStatus) return;
      checkingWeights = true;
      download.disabled = true;
      downloadStatus.classList.remove('rd-error');
      if (!weightsReady) text(downloadStatus, '正在检查本地模型文件…');
      try {
        weightsReady = await window.rdFlow.weightsStatus();
        if (weightsReady) showWeightsReady('本地模型和文本编码器已就绪。');
        else {
          download.parentElement.hidden = false;
          download.disabled = false;
          text(downloadStatus, '从官方 Hugging Face 下载模型和文本编码器，首次约 6.8 GB。');
        }
      } catch (error) {
        weightsReady = false;
        downloadStatus.classList.add('rd-error');
        localizeError(downloadStatus, error);
      } finally {
        checkingWeights = false;
      }
    }
    window.rdFlow?.onWeightsProgress?.(phase => {
      if (!downloadRunning || cancelDownload.disabled) return;
      text(downloadStatus, phase === 'model' ? '正在下载或检查绘图模型…' : '正在下载或检查文本编码器…');
    });
    download.onclick = async () => {
      if (checkingWeights || downloadRunning || weightsReady) return;
      downloadRunning = true;
      download.disabled = true;
      cancelDownload.hidden = false;
      cancelDownload.disabled = false;
      downloadProgress.hidden = false;
      downloadStatus.classList.remove('rd-error');
      text(downloadStatus, '正在检查本地模型文件…');
      try {
        const result = await window.rdFlow.downloadWeights();
        if (result.cancelled) text(downloadStatus, '下载已取消，可以再次下载。');
        else showWeightsReady(result.reused ? '本地模型和文本编码器已就绪。' : '模型文件已就绪，可以生成图像。');
      } catch (error) {
        downloadStatus.classList.add('rd-error');
        localizeError(downloadStatus, error);
      } finally {
        downloadRunning = false;
        download.disabled = weightsReady;
        cancelDownload.hidden = true;
        downloadProgress.hidden = true;
      }
    };
    cancelDownload.onclick = async () => {
      cancelDownload.disabled = true;
      text(downloadStatus, '正在取消下载…');
      try { await window.rdFlow.cancelWeightsDownload(); }
      catch (error) {
        if (!downloadRunning) return;
        cancelDownload.disabled = false;
        localizeError(downloadStatus, error);
      }
    };

    const tip = document.querySelector('#rd-tip');
    const pickerIsOpen = () => document.querySelector('select:open') !== null;
    let anchor, timer;
    function hide() {
      clearTimeout(timer);
      tip.hidePopover();
      anchor = null;
    }
    function schedule(element) {
      if (anchor === element) return;
      hide();
      if (!element || pickerIsOpen()) return;
      anchor = element;
      timer = setTimeout(() => {
        if (pickerIsOpen() || !anchor.isConnected || !anchor.checkVisibility()) return hide();
        tip.textContent = anchor.dataset.tooltip;
        tip.showPopover();
        const box = anchor.getBoundingClientRect();
        const left = Math.min(innerWidth-tip.offsetWidth-8, Math.max(8,box.left+(box.width-tip.offsetWidth)/2));
        const above = box.top-tip.offsetHeight-7;
        tip.style.left = left+'px';
        const top = above >= 8 ? above : box.bottom+7;
        tip.style.top = Math.max(8,Math.min(top,innerHeight-tip.offsetHeight-8))+'px';
      }, 300);
    }
    document.addEventListener('pointerover', e => schedule(e.target.closest('[data-tooltip]')));
    document.addEventListener('pointerout', e => {
      if (anchor && !anchor.contains(e.relatedTarget)) hide();
    });
    document.addEventListener('focusin', e => schedule(e.target.matches(':focus-visible') ? e.target.closest('[data-tooltip]') : null));
    document.addEventListener('focusout', hide);
    document.addEventListener('rd-language-change', hide);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('scroll', hide, true);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' || e.target.matches('select')) hide();
    });
    window.addEventListener('resize', hide);
    window.addEventListener('blur', hide);

    for (const modal of document.querySelectorAll('dialog')) {
      modal.addEventListener('click', event => {
        if (event.target !== modal) return;
        const r = modal.getBoundingClientRect();
        if (event.clientX<r.left || event.clientX>r.right || event.clientY<r.top || event.clientY>r.bottom) modal.close();
      });
    }
  });
})();
