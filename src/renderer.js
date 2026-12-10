
(() => {
  const { initialize, t, text, attr, error: localizeError, errorMessage } = window.rdI18n;
  const root = document.getElementById("rd-desk");
  const get = selector => root.querySelector(selector);
  const paletteDockContent = get("#rd-palette-dock-content");
  for (const dock of root.querySelectorAll(".rd-image-palette")) {
    dock.append(paletteDockContent.content.cloneNode(true));
  }
  get(".rd-temporary-palette").append(paletteDockContent.content.querySelector("button").cloneNode(true));
  initialize();
  const viewArrows = {ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16]};
  function bindWheelZoom(view, zoomBy) {
    view.addEventListener("wheel", event => {
      if (!event.deltaY) return;
      event.preventDefault();
      const rect = view.getBoundingClientRect();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
      const factor = Math.exp(-Math.max(-160, Math.min(160, delta)) * .0025);
      zoomBy(factor, event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
    }, {passive:false});
  }
  const form = get("form");
  const guide = get(".rd-guide");
  const copyGuideStatus = guide.querySelector("[data-guide-copy-status]");
  get("[data-guide]").onclick = () => {
    copyGuideStatus.textContent = "";
    copyGuideStatus.classList.remove("rd-error");
    guide.showModal();
  };
  get("[data-close-guide]").onclick = () => guide.close();
  guide.querySelector("[data-copy-guide]").onclick = async () => {
    try {
      await window.rdFlow.copyCaptionInstructions();
      copyGuideStatus.classList.remove("rd-error");
      text(copyGuideStatus, "已复制到剪贴板。");
    } catch {
      copyGuideStatus.classList.add("rd-error");
      text(copyGuideStatus, "复制失败，请重试。");
    }
  };

  lucide.createIcons({attrs:{width:16,height:16}});
  const library = get('dialog[aria-labelledby="rd-library-title"]');
  const status = get(".rd-status");
  const generateButton = get(".rd-generate");
  const generateLabel = generateButton.querySelector("span");
  const stopButton = get("[data-stop]");
  const error = library.querySelector(".rd-error");
  const presets = [
    ["PICO-8", "000000 1d2b53 7e2553 008751 ab5236 5f574f c2c3c7 fff1e8 ff004d ffa300 ffec27 00e436 29adff 83769c ff77a8 ffccaa"],
    ["Kirokaze GB", "332c50 46878f 94e344 e2f3e4"],
    ["Sweetie 16", "1a1c2c 5d275d b13e53 ef7d57 ffcd75 a7f070 38b764 257179 29366f 3b5dc9 41a6f6 73eff7 f4f4f4 94b0c2 566c86 333c57"],
    ["Endesga 32", "be4a2f d77643 ead4aa e4a672 b86f50 733e39 3e2731 a22633 e43b44 f77622 feae34 fee761 63c74d 3e8948 265c42 193c3e 124e89 0099db 2ce8f5 ffffff c0cbdc 8b9bb4 5a6988 3a4466 262b44 181425 ff0044 68386c b55088 f6757a e8b796 c28569"],
    ["暮色港口", "181d38 343968 615580 967696 cf9a92 ebc49f f8e9cf"],
    ["薄荷珐琅", "182f35 25545b 3b817b 72b5a2 bddcc4 f2f5d9"],
    ["褐墨印刷", "2a211d 60473a a47c5c d2ae85 f4e3c1"],
    ["蓝晒", "102540 23436a 446e96 7da3b6 bfced2 f2f3df"],
    ["黑白", "151515 f3eee6"]
  ].map(([name, list]) => ({name, colors:list.split(" ")}));
  const paletteStoreKey = "rd-flow-palette-library";
  const maxPaletteColors = 256;
  let paletteStore;
  try { paletteStore = JSON.parse(localStorage.getItem(paletteStoreKey)); }
  catch {}
  const custom = Array.isArray(paletteStore?.custom) ? paletteStore.custom.filter(palette =>
    typeof palette?.name === "string" && Array.isArray(palette.colors) &&
    palette.colors.length > 0 && palette.colors.length <= maxPaletteColors &&
    palette.colors.every(color => typeof color === "string" && /^[\da-f]{6}$/.test(color))) : [];
  let recentPaletteKeys = Array.isArray(paletteStore?.recent)
    ? [...new Set(paletteStore.recent.filter(key => typeof key === "string"))].slice(0, 4) : [];
  const recentPaletteGrid = get(".rd-recent-palettes");
  const sampledPalettes = new WeakMap();
  const imagePaletteDock = bindPaletteDock(get("[data-canvas-palette]"), status);
  const historyPaletteStatus = get("[data-history-palette-status]");
  const historyImagePaletteDock = bindPaletteDock(get("[data-history-image-palette]"), historyPaletteStatus);
  const temporaryPaletteDock = bindPaletteDock(get(".rd-temporary-palette"), status, palette => choose(palette));
  const historyGeneratedPalette = get(".rd-history-generated-palette");
  const historyGeneratedSwatches = historyGeneratedPalette.querySelector(".rd-image-swatches");
  bindPaletteScroll(historyGeneratedSwatches);
  let selected = null;
  const canvas = get("canvas");
  const previewContext = canvas.getContext("2d");
  const artwork = document.createElement("canvas");
  artwork.width = artwork.height = 64;
  const ctx = artwork.getContext("2d", {willReadFrequently:true});
  // Composite one checker cell per native pixel before scaling the whole preview.
  let checker;
  function paintChecker() {
    const size = canvas.width;
    checker = previewContext.createImageData(size, size);
    const styles = getComputedStyle(document.documentElement);
    const colors = ['--checker-a','--checker-b'].map(key => [...styles.getPropertyValue(key).trim().split(/\s+/).map(Number),255]);
    for(let i=0;i<size*size;i++) checker.data.set(colors[(i + Math.floor(i/size)) % 2],i*4);
  }
  paintChecker();
  const updateCanvasTheme = () => {paintChecker();recolor();};
  document.addEventListener('rd-theme-change', updateCanvasTheme);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change',updateCanvasTheme);
  let shapeMode = false;
  const jobs = {text:null, shape:null};
  const convertSilhouette = get("[data-convert-silhouette]");
  const reuseSeed = get("[data-reuse]");
  const promptField = get("#rd-prompt");
  const promptCounter = get(".rd-prompt-count");
  const maxPromptChars = 1500;
  function countPrompt() {
    const length = Array.from(promptField.value).length;
    text(promptCounter, "{n} / {limit} 字", {n:length, limit:maxPromptChars});
    promptCounter.classList.toggle("rd-over-limit", length > maxPromptChars);
    return length;
  }
  promptField.addEventListener("input", () => { countPrompt(); syncTools(); });
  promptField.addEventListener("compositionend", countPrompt);
  countPrompt();
  const prompts = {text:promptField.value, shape:""};
  const mode = () => shapeMode ? "shape" : "text";
  let reviewed = null;
  const reviewedByMode = {text:null, shape:null};
  let browsing = 0;
  const activeJob = () => reviewed || jobs[mode()];
  function setReviewed(value, targetMode=mode()) {
    reviewedByMode[targetMode] = value;
    if(targetMode === mode()) reviewed = value;
  }
  let busy = false;
  let importing = false;
  let layer = "mask";
  let tool = "ink";
  let symmetryMode = null;
  const shape = new Uint8Array(64 * 64);
  const past = [];
  const future = [];
  const brush = get("[data-brush]");
  function syncBrush(){
    const percent = (brush.valueAsNumber - Number(brush.min)) / (Number(brush.max) - Number(brush.min)) * 100;
    brush.style.setProperty("--brush-fill", percent + "%");
    attr(brush, "aria-valuetext", "{n} 像素", {n:brush.value});
    get("[data-brush-value]").textContent = brush.value + " px";
  }
  brush.oninput = syncBrush;
  syncBrush();

  function recordEdit(previous){
    if(!shape.some((pixel,index)=>pixel !== previous[index])) return;
    if(past.length >= 32) past.shift();
    past.push(previous);
    future.length = 0;
  }

  function showSilhouette(){
    setReviewed(null);
    if(layer === "color") text(status, "编辑轮廓后，可重新生成。");
    layer = "mask";
    syncTools();
    updateRailSelection();
    recolor();
  }

  function restoreEdit(from,to){
    if(!from.length) return;
    to.push(shape.slice());
    shape.set(from.pop());
    showSilhouette();
  }
  function pressed(selector, key, active){
    for (const btn of root.querySelectorAll(selector)) btn.setAttribute("aria-pressed", String(btn.dataset[key] === active));
  }
  function syncTools(){
    const editing = shapeMode && layer === "mask";
    pressed("[data-mode]","mode",shapeMode?"shape":"text");
    pressed("[data-tool]","tool",editing ? tool : null);
    get(".rd-shape-quick-tools").hidden = !shapeMode;
    get(".rd-edit-tools").hidden = !shapeMode;
    const job = activeJob();
    get(".rd-meta").hidden = editing || !job;
    get(".rd-switch").hidden = shapeMode;
    get("[data-canvas-size]").hidden = shapeMode;
    const symmetryButton = get("[data-symmetry-toggle]");
    const symmetryLabels = {
      horizontal: "横向镜像（左右）",
      "diagonal-left": "左斜镜像（/）",
      vertical: "纵向镜像（上下）",
      "diagonal-right": "右斜镜像（{axis}）"
    };
    const symmetryAngles = {horizontal:0,"diagonal-left":45,vertical:90,"diagonal-right":-45};
    symmetryButton.disabled = !editing;
    symmetryButton.setAttribute("aria-pressed",String(Boolean(symmetryMode)));
    const label = symmetryMode ? "{mode} · 点击切换" : "启用镜像尺";
    const mirrorValues = symmetryMode ? () => ({mode:t(symmetryLabels[symmetryMode], {axis:"\\"})}) : undefined;
    attr(symmetryButton, "aria-label", label, mirrorValues);
    attr(symmetryButton, "data-tooltip", label, mirrorValues);
    symmetryButton.style.setProperty("--symmetry-angle",(symmetryAngles[symmetryMode] ?? 0)+"deg");
    get(".rd-symmetry-guide").toggleAttribute("hidden",!editing || !symmetryMode);
    const guideAxis = symmetryMode === "horizontal" ? "vertical" :
      symmetryMode === "vertical" ? "horizontal" : symmetryMode;
    for(const axis of get(".rd-symmetry-guide").querySelectorAll("[data-guide-axis]")) {
      axis.toggleAttribute("hidden",axis.dataset.guideAxis !== guideAxis);
    }
    convertSilhouette.hidden = shapeMode;
    convertSilhouette.disabled = !job;

    get(".rd-stage").classList.toggle("drawing",editing);
    brush.disabled = !editing || tool === "fill";
    text(get(".rd-viewbar h2"), shapeMode ? (editing ? "剪影画布" : "剪影上色结果") : "预览画布");
    attr(canvas, "aria-label", editing ? "64 像素剪影编辑区" : "{label}",
      () => ({label:get("[data-result-title]").textContent || t("空白预览画布")}));
    if(!busy) text(generateLabel, shapeMode ? "生成剪影上色" : "生成图像");
    generateButton.disabled = busy || importing || !promptField.value.trim() ||
      Array.from(promptField.value).length > maxPromptChars || (shapeMode && !shape.includes(1));
    stopButton.hidden = !busy;
    text(get(".rd-name"), editing ? "输入剪影" : job ? "{palette}" : "",
      () => ({palette:job?.paletteSelection ? paletteName(job.paletteSelection.name) : t("模型自动配色")}));
    get("[data-undo]").disabled = !past.length;
    get("[data-redo]").disabled = !future.length;
    text(get(".rd-export-dialog h2"), editing ? "导出剪影" : "导出图像");
  }
  function activateMode(next){
    ++browsing;
    prompts[mode()] = promptField.value;
    reviewedByMode[mode()] = reviewed;
    shapeMode=next==="shape";
    reviewed = reviewedByMode[mode()];
    if(shapeMode && reviewed) layer="color";
    promptField.value = prompts[mode()];
    countPrompt();
    renderRail();
    displayJob();
    const job = activeJob();
    text(status, job?.folder ? "已保存至 {folder}" : shapeMode
      ? "画出或导入剪影，用提示词描述轮廓内的内容。" : "就绪 · 使用本地模型生成。", {folder:job?.folder});
  }
  for (const button of root.querySelectorAll("[data-mode]")) button.onclick=()=>activateMode(button.dataset.mode);
  for (const button of root.querySelectorAll("[data-tool]")) button.onclick=()=>{
    tool=button.dataset.tool;
    showSilhouette();
  };
  get("[data-symmetry-toggle]").onclick=()=>{
    const cycle = [null,"horizontal","diagonal-left","vertical","diagonal-right"];
    symmetryMode = cycle[(cycle.indexOf(symmetryMode)+1)%cycle.length];
    syncTools();
  };
  get("[data-undo]").onclick = () => restoreEdit(past,future);
  get("[data-redo]").onclick = () => restoreEdit(future,past);
  get("[data-clear]").onclick = () => {
    const previous = shape.slice();
    shape.fill(0);
    recordEdit(previous);
    showSilhouette();
  };
  const maskFile=get("[data-mask-file]");
  get("[data-import-mask]").onclick = () => maskFile.click();
  maskFile.onchange=async()=>{
    const file=maskFile.files[0];if(!file)return;
    importing=true; syncTools();
    try{
      const bitmap=await createImageBitmap(file);
      const temp=document.createElement("canvas");temp.width=temp.height=64;
      const g=temp.getContext("2d");g.imageSmoothingEnabled=false;
      const scale=64/Math.max(bitmap.width,bitmap.height);
      const w=Math.max(1,Math.round(scale*bitmap.width)),h=Math.max(1,Math.round(scale*bitmap.height));
      g.drawImage(bitmap,Math.floor((64-w)/2),Math.floor((64-h)/2),w,h);bitmap.close();
      const data=g.getImageData(0,0,64,64).data;
      const mask=Uint8Array.from(shape,(_,i)=>Number(data[4*i+3]>=128));
      if(!mask.some(Boolean)) throw Error("图片完全透明，请选择带有主体的 PNG。");
      if(mask.reduce((sum,pixel)=>sum+pixel,0) === w*h) throw Error("图片没有透明轮廓，请选择带透明背景的 PNG。");
      const previous = shape.slice();
      shape.set(mask);
      recordEdit(previous);
      showSilhouette();
      text(status, "已按 PNG 透明通道导入剪影。");
    }catch(err){localizeError(status, err.message || "无法读取 PNG。");}finally{maskFile.value="";importing=false;syncTools();}
  };
  syncTools();
  recolor();
  function recolor() {
    const job = activeJob();
    const editing = shapeMode && layer === "mask";
    const size = editing ? 64 : (job?.size ?? 64);
    if (canvas.width !== size) {
      canvas.width = canvas.height = artwork.width = artwork.height = size;
      paintChecker();
      get(".rd-viewbar span").textContent = size+" × "+size+" px";
      text(get('.rd-size option[value="original"]'), "{size} × {size}（原图）", {size});
      reset();
    }
    if(editing){
      const pixels = ctx.createImageData(64,64);
      for(let i=0;i<shape.length;i++) {
        if(shape[i]) pixels.data.set([40,46,57,255],i*4);
      }
      ctx.putImageData(pixels,0,0);
    } else if(job){
      ctx.clearRect(0,0,size,size);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(job.images[job.index].bitmap,0,0,size,size);
    } else ctx.clearRect(0,0,size,size);
    previewContext.putImageData(checker,0,0);
    previewContext.drawImage(artwork,0,0);
    const item = editing ? null : job?.images[job.index];
    imagePaletteDock.render(item ? sampleImagePalette(item.bitmap) : null, item?.seed);
    const count=shape.reduce((sum,v)=>sum+v,0);
    get("[data-export]").disabled=editing ? !count : !job;
    get(".rd-size").disabled=get("[data-export]").disabled;
    get("[data-clear]").disabled=!count;
  }
  const exportDialog = get(".rd-export-dialog");
  const exportInfo = get(".rd-export-info");

  get("[data-export]").onclick = () => {
    if (get("[data-export]").disabled) return;
    const selection = get(".rd-size").value;
    const size = selection === "original" ? artwork.width : Number(selection);
    const sourceSize = artwork.width;
    const job = activeJob();
    const generated = shapeMode && layer === "mask" ? null : job?.images[job.index];
    const nativePng = generated?.bitmap.naturalWidth === size && generated.bitmap.naturalHeight === size
      ? generated.png
      : undefined;
    const preview = artwork.toDataURL("image/png");
    exportDialog.querySelector("img").src = preview;
    const payload = size === sourceSize
      ? nativePng ?? preview
      : { size, sourceSize, pixels: new Uint8Array(ctx.getImageData(0, 0, sourceSize, sourceSize).data) };
    const stem = shapeMode && layer === "mask" ? "rd-flow-mask" :
      (shapeMode ? "rd-flow-shape-" : "rd-flow-")+get("[data-result-seed]").textContent;
    const name = stem+"-"+size+"x"+size+".png";
    const save = get(".rd-save");
    const info = shapeMode || (job?.transparent ?? true) ? "{size} × {size} px · 透明 PNG" : "{size} × {size} px · 不透明 PNG";
    text(exportInfo, info, {size});
    save.disabled = false;
    async function saveExport() {
      save.disabled = true;
      text(exportInfo, "正在准备 PNG…");
      try {
        const file = await window.rdFlow.savePng(name, payload, nativePng ? undefined : generated?.png);
        if (save.onclick !== saveExport) return;
        if(file) { exportDialog.close(); text(status, "已保存至 {folder}", {folder:file}); }
        else text(exportInfo, info, {size});
      } catch(err) {
        if (save.onclick === saveExport) localizeError(exportInfo, err);
      } finally {
        if (save.onclick === saveExport) save.disabled = false;
      }
    }
    save.onclick = saveExport;
    exportDialog.showModal();
  };
  get("[data-close-export]").onclick = () => exportDialog.close();

  function paletteKey(colors) {
    return [...new Set(colors.map(color => color.toLowerCase()))].sort().join(" ");
  }

  function paletteName(name) {
    const image = /^图片色板 · (.+)$/.exec(name);
    return image ? t("图片色板 · {seed}", {seed:image[1]}) : t(name);
  }

  function findPalette(key) {
    return [...custom,...presets].find(palette => paletteKey(palette.colors) === key);
  }

  function savePaletteStore() {
    localStorage.setItem(paletteStoreKey, JSON.stringify({ custom, recent: recentPaletteKeys }));
  }

  function addLibraryPalette(name, colors) {
    colors = [...new Set(colors.map(color => color.toLowerCase()))];
    if (!colors.length || colors.length > maxPaletteColors) throw Error("请选择含 1–256 个不同颜色的色板。");
    const existing = findPalette(paletteKey(colors));
    if (existing) return existing;
    const usedNames = new Set([...custom,...presets].map(palette => palette.name));
    let uniqueName = name;
    for (let number = 2; usedNames.has(uniqueName); number++) uniqueName = name + " (" + number + ")";
    const palette = { name: uniqueName, colors };
    custom.unshift(palette);
    try { savePaletteStore(); }
    catch {
      custom.shift();
      throw Error("无法保存色板，请检查本地存储空间。");
    }
    return palette;
  }

  function swatch(hex) {
    const element = document.createElement("i");
    element.style.backgroundColor = "#" + hex;
    return element;
  }

  function sampleImagePalette(image) {
    const source = image.currentSrc || image.src;
    const cached = sampledPalettes.get(image);
    if (cached?.source === source) return cached.colors;
    const sample = document.createElement("canvas");
    const scale = Math.min(1, 256 / Math.max(image.naturalWidth, image.naturalHeight));
    sample.width = Math.max(1, Math.round(image.naturalWidth * scale));
    sample.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const sampleContext = sample.getContext("2d");
    sampleContext.imageSmoothingEnabled = false;
    sampleContext.drawImage(image, 0, 0, sample.width, sample.height);
    const rgba = sampleContext.getImageData(0, 0, sample.width, sample.height).data;
    const occurrences = new Map();
    for (let offset = 0; offset < rgba.length; offset += 4) {
      if (!rgba[offset + 3]) continue;
      const rgb = (rgba[offset] << 16) | (rgba[offset + 1] << 8) | rgba[offset + 2];
      occurrences.set(rgb, (occurrences.get(rgb) || 0) + 1);
    }
    const colors = [...occurrences].sort(([rgbA, countA], [rgbB, countB]) => countB - countA || rgbA - rgbB)
      .slice(0, maxPaletteColors).map(([rgb]) => rgb.toString(16).padStart(6, "0"));
    sampledPalettes.set(image, {source, colors});
    return colors;
  }

  function recordedPalette(parameters) {
    return [...new Set((parameters?.palette ?? []).map(color => color.toLowerCase()))];
  }

  function historyPaletteFor(parameters, image) {
    const recorded = recordedPalette(parameters);
    const colors = recorded.length ? recorded : image ? sampleImagePalette(image) : [];
    if (!colors.length) return null;
    return {
      name: recorded.length ? "原图色板" : "图片色板",
      colors,
      seed: parameters?.seed,
      temporary: true
    };
  }

  function renderPaletteStrip(container, colors) {
    const strip = document.createDocumentFragment();
    for (const hex of colors) {
      const color = swatch(hex);
      color.dataset.tooltip = "#" + hex.toUpperCase();
      strip.append(color);
    }
    container.replaceChildren(strip);
    container.scrollLeft = 0;
  }

  function bindPaletteScroll(swatches) {
    swatches.addEventListener("wheel", event => {
      if (event.ctrlKey || swatches.scrollWidth <= swatches.clientWidth) return;
      event.preventDefault();
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      swatches.scrollLeft += delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? swatches.clientWidth : 1);
    }, {passive:false});
  }

  function bindPaletteDock(dock, feedback, onSave) {
    const swatches = dock.querySelector(".rd-image-swatches,.rd-strip");
    const save = dock.querySelector("[data-image-palette-save]");
    let colors, seed;
    function syncSave() {
      const saved = Boolean(colors?.length && findPalette(paletteKey(colors)));
      save.disabled = !colors?.length || saved;
      save.toggleAttribute("data-saved", saved);
      const label = saved ? "已在色板库" : "保存到色板库";
      attr(save, "data-tooltip", label);
      attr(save, "aria-label", label);
      save.querySelector("[data-palette-save-icon]").hidden = saved;
      save.querySelector("[data-palette-saved-icon]").hidden = !saved;
    }
    save.onclick = () => {
      if (save.disabled) return;
      try {
        const palette = addLibraryPalette(seed == null ? "图片色板" : "图片色板 · " + seed, colors);
        onSave?.(palette);
        syncPaletteSaves();
        feedback.classList.remove("rd-error");
        text(feedback, "已保存到色板库：{name}。", () => ({name:paletteName(palette.name)}));
      } catch (error) {
        feedback.classList.toggle("rd-error", feedback !== status);
        localizeError(feedback, error);
      }
    };
    if (swatches.classList.contains("rd-image-swatches")) bindPaletteScroll(swatches);
    return {
      syncSave,
      render(next, nextSeed) {
        if (next === colors && nextSeed === seed) return;
        colors = next;
        seed = nextSeed;
        dock.hidden = !colors?.length;
        if (dock.hidden) return;
        renderPaletteStrip(swatches, colors);
        text(dock.querySelector("[data-image-color-count]"), "{n} 色", {n:colors.length});
        syncSave();
      }
    };
  }

  function syncPaletteSaves() {
    for (const dock of [imagePaletteDock, historyImagePaletteDock, temporaryPaletteDock]) dock.syncSave();
  }

  function showRecentPalettes() {
    const recent = recentPaletteKeys.map(findPalette).filter(Boolean);
    const old = new Map([...recentPaletteGrid.children].map(button => [button.dataset.palette, button]));
    let cursor = recentPaletteGrid.firstElementChild;
    for (const palette of recent) {
      const key = paletteKey(palette.colors);
      const button = old.get(key) || paletteButton(palette);
      old.delete(key);
      if (button !== cursor) recentPaletteGrid.insertBefore(button, cursor);
      cursor = button.nextElementSibling;
    }
    for (const button of old.values()) button.remove();
    recentPaletteGrid.parentElement.hidden = !recent.length && !selected?.temporary;
    text(get(".rd-selection"), recent.length || selected?.temporary ? "" : "最近使用的色板会显示在这里。");
  }

  function choose(palette) {
    selected = palette;
    const key = palette && paletteKey(palette.colors);
    if (palette && !palette.temporary) {
      try {
        selected = addLibraryPalette(palette.name, palette.colors);
        recentPaletteKeys = [key, ...recentPaletteKeys.filter(item => item !== key)].slice(0, 4);
        savePaletteStore();
      } catch {}
    }
    temporaryPaletteDock.render(selected?.temporary ? selected.colors : null, selected?.seed);
    showRecentPalettes();
    syncPaletteSaves();
    for (const button of root.querySelectorAll("[data-palette]")) {
      button.setAttribute("aria-pressed",String(button.dataset.palette === key));
    }
    get("[data-auto]").setAttribute("aria-pressed",String(!palette));
    syncTools();recolor();
    if(library.open) library.close();
  }
  function paletteButton(p) {
    const button=document.createElement("button");
    button.type="button";
    button.className="rd-card";
    button.dataset.palette=paletteKey(p.colors);
    button.setAttribute("aria-pressed",String(Boolean(selected) && button.dataset.palette === paletteKey(selected.colors)));
    const strip=document.createElement("span");
    strip.className="rd-strip";
    for(const hex of p.colors) strip.append(swatch(hex));
    const label=document.createElement("span");label.className="rd-cardlabel";
    const name=document.createElement("span");text(name, "{name}", () => ({name:paletteName(p.name)}));
    const size=document.createElement("small");text(size, "{n} 色", {n:p.colors.length});
    label.append(name,size);button.append(strip,label);
    button.onclick=()=>choose(p);
    return button;
  }
  const search=get("input[type=search]");
  function showList(){
    const list=get(".rd-library-grid");
    const query = search.value.trim().toLowerCase();
    const matches=[...custom,...presets].filter(p=>p.name.toLowerCase().includes(query) || paletteName(p.name).toLowerCase().includes(query));
    list.replaceChildren(...matches.map(paletteButton));
    if (!matches.length) text(list, "未找到匹配的色板。");
  }
  showRecentPalettes();
  get("[data-auto]").onclick=()=>choose(null);
  get("[data-library]").onclick=()=>{search.value="";error.textContent="";showList();library.showModal();search.focus();};
  get("[data-close]").onclick=()=>library.close();
  search.oninput=showList;
  function hexColors(text){
    return text.split(/[\s,，;]+/).filter(Boolean).map(token=>{
      let h=token.replace(/^#/,"").toLowerCase();
      if(/^[\da-f]{3}$/.test(h))h=h.split("").map(x=>x+x).join("");
      if(/^[\da-f]{8}$/.test(h))h=token.trim().toUpperCase().startsWith("FF")?h.slice(2):h.slice(0,6);
      if(!/^[\da-f]{6}$/.test(h))throw Error("请使用有效的 HEX 色值，例如 #ef7d57。");
      return h;
    });
  }
  function fileColors(text){
    const lines=text.trim().split(/\r?\n/).map(s=>s.trim());
    const jasc=lines[0]==="JASC-PAL";
    if(!jasc && lines[0]!=="GIMP Palette")return hexColors(lines.filter(s=>!s.startsWith(";")).join(" "));
    return lines.slice(jasc?3:1).filter(s=>s && !/^(?:#|Name:|Columns:)/i.test(s)).map(line=>{
      const rgb=line.split(/\s+/).slice(0,3);
      if(rgb.length!==3 || rgb.some(x=>!/^\d+$/.test(x)||Number(x)>255))throw Error("RGB 分量必须是 0–255 的整数。");
      return rgb.map(x=>Number(x).toString(16).padStart(2,"0")).join("");
    });
  }
  function addCustom(name, colors){
    choose(addLibraryPalette(name, colors));
  }
  get("[data-apply]").onclick=()=>{try{addCustom("自定义",hexColors(get(".rd-hex").value));}catch(e){localizeError(error, e);}};
  library.querySelector("input[type=file]").onchange=async e=>{
    const file=e.target.files[0];if(!file)return;
    try{
      if(file.size>1024*1024)throw Error("请选择小于 1 MB 的文本色板。");
      addCustom(file.name,fileColors(await file.text()));
    }catch(err){localizeError(error, err);}finally{e.target.value="";}
  };
  const seedRange = 2 ** 31;
  function seedCount(batch) {
    return seedRange-batch+1;
  }
  function randomSeed(batch) {
    return crypto.getRandomValues(new Uint32Array(1))[0] % seedCount(batch);
  }
  const seedInput = form.elements.seed;
  const seedMode = form.elements.seedMode;
  seedMode.value = "random";
  seedInput.value = randomSeed(Number(form.elements.batch.value));
  reuseSeed.onclick = () => {
    seedInput.value = get("[data-result-seed]").textContent;
    seedMode.value = "fixed";
    reuseSeed.classList.add("is-applied");
    text(status, "已固定种子 {seed}。", {seed:seedInput.value});
  };
  function selectResult(index) {
    activeJob().index=index;
    if(shapeMode) layer="color";
    displayJob();
  }
  function displayJob() {
    const job=activeJob();
    const timing = job?.timing;
    reuseSeed.classList.remove("is-applied");
    text(get("[data-result-title]"), reviewed ? "历史图片" : job
      ? (shapeMode ? "剪影上色 {index} / {total}" : "生成结果 {index} / {total}") : "",
      {index:(job?.index ?? 0)+1,total:job?.images.length});
    get("[data-result-seed]").textContent=job?.images[job.index].seed ?? "";
    text(get("[data-time]"), reviewed || !timing ? "" : "{seconds} 秒",
      {seconds:timing && (timing.prompt_s+timing.draw_s).toFixed(2)});
    const deviceLabels = { CPU:"CPU", CUDA:"NVIDIA CUDA", XPU:"Intel XPU", ROCM:"AMD ROCm" };
    const device = timing ? (deviceLabels[timing.device] || timing.device)
      + (timing.precision ? " " + timing.precision : "") : "";
    text(get("[data-device]"), reviewed || !timing ? "" : "{device} 推理 · {n} 张", {device,n:job?.images.length});
    const time=get(".rd-time");
    if(timing){
      attr(time, "data-tooltip", "{details}", () => {
        const loading = timing.model_reused ? t("复用已加载模型") : t("加载 {seconds} 秒", {seconds:timing.load_s});
        const details = t("提示词 {prompt} 秒 · 绘制 {draw} 秒 · {loading} · 总计 {total} 秒",
          {prompt:timing.prompt_s,draw:timing.draw_s,loading,total:timing.elapsed_s});
        const encoder = deviceLabels[timing.text_device?.toUpperCase()];
        return {details:[details, encoder && t("编码设备 {device}", {device:encoder}),
          timing.text_fallback && t("GPU 编码不可用，已改用 CPU"), timing.device_name].filter(Boolean).join(" · ")};
      });
      time.tabIndex=0;
    } else {delete time.dataset.tooltip;time.removeAttribute("tabindex");}
    updateRailSelection();
    syncTools();recolor();
  }
  function maskFromImage(image, canvasSize) {
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    const limit = width === height && canvasSize ? canvasSize : 64;
    const scale = Math.min(1, limit / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const scratch = document.createElement("canvas");
    scratch.width = w;
    scratch.height = h;
    const sampler = scratch.getContext("2d");
    sampler.imageSmoothingEnabled = false;
    sampler.drawImage(image, 0, 0, w, h);
    const pixels = sampler.getImageData(0, 0, w, h).data;
    const mask=new Uint8Array(shape.length);
    const left = Math.floor((64 - w) / 2);
    const top = Math.floor((64 - h) / 2);
    let count=0;
    for(let row=0;row<h;row++){
      for(let column=0;column<w;column++){
        if(pixels[(row*w+column)*4+3]<128) continue;
        mask[(row+top)*64+column+left]=1;
        count++;
      }
    }
    if(!count) throw Error("这张图没有可提取的前景。");
    if(count === w*h) throw Error("这张图没有透明背景，无法提取剪影。");
    return mask;
  }

  function applySilhouette(mask) {
    const previous = shape.slice();
    shape.set(mask);
    recordEdit(previous);
    showSilhouette();
  }

  convertSilhouette.onclick=()=>{
    const job=activeJob();
    if(!job || shapeMode || importing) return;
    const item = job.images[job.index];
    let mask;
    try {
      mask = maskFromImage(item.bitmap, job.size);
    } catch(err) {
      localizeError(status, err);
      return;
    }
    prompts.shape=job.prompt;
    form.elements.batch.value=String(job.batch);
    seedInput.value=String(item.seed);
    activateMode("shape");
    applySilhouette(mask);
    choose(job.paletteSelection);
    text(status, "已转为剪影。可编辑轮廓和生成设置，再点击生成。");
  };
  const history = get(".rd-history");
  const historyScroll = get(".rd-history-scroll");
  const historyList = get(".rd-history-list");
  const gallerySize = get("[data-gallery-size]");
  const gallerySizeKey = "rd-flow-gallery-preview-size";
  try {
    const savedSize = localStorage.getItem(gallerySizeKey);
    if ([...gallerySize.options].some(option => option.value === savedSize)) gallerySize.value = savedSize;
  } catch {}
  historyList.dataset.previewSize = gallerySize.value;
  gallerySize.onchange = () => {
    historyList.dataset.previewSize = gallerySize.value;
    try { localStorage.setItem(gallerySizeKey, gallerySize.value); } catch {}
  };
  const historyStage = get(".rd-history-stage");
  const historyImage = historyStage.querySelector("img");
  const historyReset = get("[data-history-reset]");
  const historyCopy = get(".rd-history-copy");
  const historyView = {zoom:1, x:0, y:0, fit:true};
  let historyPan;
  const historyFit = () => Math.min(historyStage.clientWidth / historyImage.naturalWidth,
    historyStage.clientHeight / historyImage.naturalHeight);
  function drawHistoryPreview() {
    if (historyImage.hidden || !historyStage.clientWidth || !historyStage.clientHeight) return;
    if (historyView.fit) historyView.zoom = historyFit();
    const width = historyImage.naturalWidth * historyView.zoom;
    const height = historyImage.naturalHeight * historyView.zoom;
    const boundX = Math.max(0, (historyStage.clientWidth + width) / 2 - 24);
    const boundY = Math.max(0, (historyStage.clientHeight + height) / 2 - 24);
    historyView.x = Math.min(boundX, Math.max(-boundX, historyView.x));
    historyView.y = Math.min(boundY, Math.max(-boundY, historyView.y));
    historyImage.style.width = width + "px";
    historyImage.style.height = height + "px";
    historyImage.style.transform = "translate(-50%, -50%) translate(" + historyView.x + "px, " + historyView.y + "px)";
    historyImage.style.setProperty("--checker-size", historyView.zoom * 2 + "px");
  }
  function resetHistoryPreview() {
    historyView.fit = true;
    historyView.x = historyView.y = 0;
    drawHistoryPreview();
  }
  bindWheelZoom(historyStage, (factor, px, py) => {
    if (historyImage.hidden) return;
    const fit = historyFit();
    const zoom = Math.max(Math.min(fit, 1), Math.min(Math.max(32, fit * 2), historyView.zoom * factor));
    const ratio = zoom / historyView.zoom;
    historyView.fit = false;
    historyView.x = px - (px - historyView.x) * ratio;
    historyView.y = py - (py - historyView.y) * ratio;
    historyView.zoom = zoom;
    drawHistoryPreview();
  });
  historyStage.oncontextmenu = event => event.preventDefault();
  historyStage.onpointerdown = event => {
    if (historyImage.hidden || historyPan || !event.isPrimary || event.button !== 2) return;
    event.preventDefault();
    historyStage.setPointerCapture(event.pointerId);
    historyPan = {id:event.pointerId, x:event.clientX - historyView.x, y:event.clientY - historyView.y};
    historyStage.classList.add("panning");
  };
  historyStage.onpointermove = event => {
    if (historyPan?.id !== event.pointerId) return;
    if (!(event.buttons & 2)) {
      historyStage.releasePointerCapture(event.pointerId);
      return;
    }
    const x = event.clientX - historyPan.x;
    const y = event.clientY - historyPan.y;
    if (x === historyView.x && y === historyView.y) return;
    historyView.fit = false;
    historyView.x = x;
    historyView.y = y;
    drawHistoryPreview();
  };
  historyStage.onlostpointercapture = event => {
    if (historyPan?.id !== event.pointerId) return;
    historyPan = null;
    historyStage.classList.remove("panning");
  };
  historyStage.onkeydown = event => {
    const move = viewArrows[event.key];
    if (!move || historyImage.hidden) return;
    event.preventDefault();
    historyView.fit = false;
    historyView.x += move[0];
    historyView.y += move[1];
    drawHistoryPreview();
  };
  historyStage.ondblclick = historyReset.onclick = resetHistoryPreview;
  new ResizeObserver(drawHistoryPreview).observe(historyStage);
  const historyInfo = get("[data-history-info]");
  const historyPrompt = get("[data-history-prompt]");
  const historyActionError = get("[data-history-action-error]");
  const applyPng = get("[data-apply-png]");
  const useSilhouette = get("[data-use-silhouette]");
  const deleteHistory = get("[data-delete-history]");
  const favoriteHistory = get("[data-favorite-history]");
  const galleryStatus = get("[data-gallery-status]");
  const galleryEmpty = get("[data-gallery-empty]");
  const galleryViews = [...history.querySelectorAll("[data-gallery-view]")];
  const bulkToggle = get("[data-bulk-toggle]");
  const bulkBar = get(".rd-history-bulk");
  const bulkAll = get("[data-bulk-all]");
  const bulkCount = get("[data-bulk-count]");
  const bulkDelete = get("[data-bulk-delete]");
  const bulkSave = get("[data-bulk-save]");
  const bulkMove = get("[data-bulk-move]");
  const contextMenu = get(".rd-context-menu");
  const contextLoad = get("[data-context-load]");
  const contextSilhouette = get("[data-context-silhouette]");
  const contextFavorite = get("[data-context-favorite]");
  const contextDelete = get("[data-context-delete]");
  const openOutput = get("[data-open-output]");
  const rail = get(".rd-results");
  let recentNames = [];
  let favorites = new Set();
  const galleryPicked = new Set();
  let galleryView = "all";
  let bulkMode = false;
  let historyBusy = false;
  let historyRefresh = 0;
  let inspectedName = null;
  let contextName = null;
  let contextTrigger = null;
  const records = new Map();
  function record(name) {
    if(!records.has(name)) records.set(name, window.rdFlow.inspectPng(name).catch(err => {
      records.delete(name); throw err;
    }));
    return records.get(name);
  }
  function hideContextMenu() {
    if (contextMenu.matches(":popover-open")) contextMenu.hidePopover();
    if (contextTrigger?.hasAttribute("data-rail-more")) contextTrigger.setAttribute("aria-expanded", "false");
    contextName = null;
    contextTrigger = null;
  }
  function openContextMenu(trigger, x, y) {
    if (historyBusy) return;
    hideContextMenu();
    contextTrigger = trigger;
    contextName = trigger.dataset.name;
    if (trigger.hasAttribute("data-rail-more")) trigger.setAttribute("aria-expanded", "true");
    const favorite = favorites.has(contextName);
    text(contextFavorite, favorite ? "取消收藏" : "收藏");
    contextDelete.disabled = favorite;
    text(contextDelete, favorite ? "已收藏，无法删除" : "删除图片");
    (history.open ? history : root).append(contextMenu);
    contextMenu.showPopover();
    if (x === undefined) {
      const anchor = trigger.getBoundingClientRect();
      x = anchor.right - contextMenu.offsetWidth;
      y = anchor.bottom + 5;
      if (y + contextMenu.offsetHeight > innerHeight - 8) y = anchor.top - contextMenu.offsetHeight - 5;
    }
    contextMenu.style.left = Math.max(8, Math.min(x, innerWidth - contextMenu.offsetWidth - 8)) + "px";
    contextMenu.style.top = Math.max(8, Math.min(y, innerHeight - contextMenu.offsetHeight - 8)) + "px";
    contextLoad.focus();
  }
  document.addEventListener("pointerdown", event => {
    if(contextName && !contextMenu.contains(event.target) &&
      !(contextTrigger?.hasAttribute("data-rail-more") && contextTrigger.contains(event.target))) hideContextMenu();
  });
  document.addEventListener("keydown", event => {
    if (!contextName) return;
    if (event.key === "Escape") {
      event.preventDefault();
      const trigger = contextTrigger;
      hideContextMenu();
      trigger?.focus();
    } else if (["ArrowUp","ArrowDown","Home","End"].includes(event.key)) {
      event.preventDefault();
      const buttons = [...contextMenu.querySelectorAll("button:enabled")];
      const index = buttons.indexOf(document.activeElement);
      const next = { ArrowUp:(index+buttons.length-1)%buttons.length,
        ArrowDown:(index+1)%buttons.length, Home:0, End:buttons.length-1 }[event.key];
      buttons[next].focus();
    }
  });
  const visible = new IntersectionObserver(entries => {
    for(const entry of entries) if(entry.isIntersecting) {
      const element = entry.target;
      visible.unobserve(element);
      record(element.dataset.name).then(item => {
        if(!element.isConnected) return;
        const img = element.querySelector("img");
        img.src = item.png;
        if(element.classList.contains("rd-gallery-tile")) {
          img.decode().then(() => fitSubject(img)).catch(() => {});
        }
      }).catch(()=>{attr(element.querySelector("img"), "alt", "无法读取");});
    }
  });
  function fitSubject(img) {
    if(!img.isConnected) return;
    const w=img.naturalWidth, h=img.naturalHeight;
    if(!w || !h || w*h>65536) return;
    const scratch=document.createElement("canvas");
    scratch.width=w;scratch.height=h;
    const ctx=scratch.getContext("2d");
    ctx.drawImage(img,0,0);
    const pixels=ctx.getImageData(0,0,w,h).data;
    let left=w,top=h,right=-1,bottom=-1;
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      if(!pixels[(y*w+x)*4+3]) continue;
      left=Math.min(left,x);right=Math.max(right,x);
      top=Math.min(top,y);bottom=Math.max(bottom,y);
    }
    if(right<left || (left===0 && top===0 && right===w-1 && bottom===h-1)) return;
    const crop=ctx.getImageData(left,top,right-left+1,bottom-top+1);
    scratch.width=crop.width;scratch.height=crop.height;
    ctx.putImageData(crop,0,0);
    img.src=scratch.toDataURL();
  }
  function observeThumb(element,name) {
    element.dataset.name=name;
    visible.observe(element);
  }
  const savedName=item=>item.file?.split(/[\\/]/).pop();
  let railEntries = new Map();
  function updateRailSelection() {
    const live=jobs[mode()];
    for(const button of rail.querySelectorAll("button[data-rail-key]")) {
      const entry=railEntries.get(button.dataset.railKey);
      const selected=reviewed
        ? reviewed.name===entry?.name
        : !!entry?.item && entry.index===live?.index && !(shapeMode && layer==="mask");
      button.setAttribute("aria-pressed",String(selected));
    }
  }
  function renderRail() {
    const live=jobs[mode()];
    const liveNames=new Map((live?.images || []).map((item,index)=>[savedName(item),index]));
    const entries=[];
    const known=new Set(recentNames);
    for(let i=(live?.images.length||0)-1;i>=0;i--) {
      const item=live.images[i], name=savedName(item);
      if(!known.has(name)) entries.push({key:name ? "file:"+name : "live:"+mode()+":"+i,name,index:i,item});
    }
    for(const name of recentNames) {
      const index=liveNames.get(name);
      entries.push({key:"file:"+name,name,index,item:index===undefined ? null : live.images[index]});
    }
    const previous = new Map(Array.from(rail.children,tile=>[tile.firstElementChild.dataset.railKey,tile]));
    const nextEntries = new Map();
    let cursor=rail.firstElementChild;
    for(const entry of entries) {
      let tile=previous.get(entry.key);
      if(tile) previous.delete(entry.key);
      else {
        tile=document.createElement("div");
        tile.className="rd-rail-item";
        const button=document.createElement("button");
        button.type="button";
        button.dataset.railKey=entry.key;
        const img=new Image();img.alt="";button.append(img);
        const more=document.createElement("button");
        more.type="button";
        more.className="rd-rail-menu";
        more.setAttribute("data-rail-more","");
        more.setAttribute("aria-haspopup","menu");
        more.setAttribute("aria-controls","rd-history-context");
        more.setAttribute("aria-expanded","false");
        attr(more,"aria-label","历史图片操作");
        more.textContent="⋯";
        more.onclick=()=>{
          if(contextTrigger===more) hideContextMenu();
          else openContextMenu(more);
        };
        tile.append(button,more);
        button.onclick=async()=>{
          const current=railEntries.get(button.dataset.railKey);
          if(!current) return;
          const {name,index,item}=current;
          const ticket=++browsing;
          if(item){setReviewed(null);selectResult(index);return;}
          try {
            const result=await record(name), p=result.parameters;
            if(!p) throw Error("无法读取这张图的生成参数。");
            const bitmap=new Image();bitmap.src=result.png;await bitmap.decode();
            if(ticket!==browsing)return;
            activateMode(p.silhouette?"shape":"text");
            if(shapeMode) layer="color";
            setReviewed({name,index:0,size:p.canvasSize,images:[{bitmap,png:result.png,seed:p.seed}],
              prompt:p.prompt,batch:1,transparent:p.transparent,paletteSelection:historyPaletteFor(p, bitmap)});
            displayJob();
          }catch(err){localizeError(status, err);}
        };
      }
      if(tile!==cursor) rail.insertBefore(tile,cursor);
      cursor=tile.nextElementSibling;
      const [button,more]=tile.children;
      more.hidden=!entry.name;
      if(entry.name) button.dataset.name=more.dataset.name=entry.name;
      else {
        delete button.dataset.name;
        delete more.dataset.name;
      }
      const item=entry.item;
      const seed = item?.seed ?? entry.name?.split("-").pop().replace(".png","");
      attr(button, "aria-label", "{label}{favorite}", () => ({
        label:t("查看图片，种子 {seed}", {seed}),favorite:favorites.has(entry.name) ? t("，已收藏") : ""
      }));
      const img=button.querySelector("img");
      if(item) {
        visible.unobserve(button);
        delete button.dataset.observed;
        if(button.dataset.png !== item.png) img.src=item.png;
        button.dataset.png=item.png;
      } else if(entry.name && button.dataset.observed !== entry.name) {
        visible.unobserve(button);
        observeThumb(button,entry.name);
        button.dataset.observed=entry.name;
        delete button.dataset.png;
      }
      nextEntries.set(entry.key,entry);
    }
    for(const tile of previous.values()) {
      if (tile.contains(contextTrigger)) hideContextMenu();
      visible.unobserve(tile.firstElementChild);
      tile.remove();
    }
    railEntries=nextEntries;
    updateRailSelection();
  }
  function onHistoryContext(event) {
    const tile = event.target.closest("button[data-name]");
    if(!tile) return;
    event.preventDefault();
    openContextMenu(tile, event.clientX, event.clientY);
  }
  rail.addEventListener("contextmenu", onHistoryContext);
  rail.addEventListener("scroll", () => {
    if(rail.contains(contextTrigger)) hideContextMenu();
  });
  historyList.addEventListener("contextmenu", onHistoryContext);
  async function refreshHistory() {
    const request = ++historyRefresh;
    const files = await window.rdFlow.recent();
    if(request !== historyRefresh) return;
    recentNames = files.map(file => file.name);
    favorites = new Set(files.filter(file => file.favorite).map(file => file.name));
    renderRail();
    if (history.open) renderGallery();
  }
  rail.addEventListener("wheel",event=>{
    if(event.ctrlKey || rail.scrollWidth<=rail.clientWidth)return;
    event.preventDefault();
    const delta=Math.abs(event.deltaX)>Math.abs(event.deltaY)?event.deltaX:event.deltaY;
    rail.scrollLeft+=delta*(event.deltaMode===1?16:event.deltaMode===2?rail.clientWidth:1);
  },{passive:false});
  if(window.rdFlow)refreshHistory().catch(err=>{localizeError(status, err);});
  let lastTile;
  get("[data-back-gallery]").onclick = () => {
    ++inspection;
    history.classList.remove("show-detail");
    (lastTile?.isConnected ? lastTile : openOutput).focus();
  };
  let inspected = null;
  let inspection = 0;
  let historyVersion = 0;

  function galleryNames() {
    return galleryView === "favorites" ? recentNames.filter(name => favorites.has(name)) : recentNames;
  }

  function syncDetailActions() {
    const favorite = favorites.has(inspectedName);
    favoriteHistory.disabled = historyBusy || !inspectedName;
    text(favoriteHistory, favorite ? "取消收藏" : "收藏");
    deleteHistory.disabled = historyBusy || !inspectedName || favorite;
    text(deleteHistory, favorite ? "已收藏，无法删除" : "删除图片");
  }

  function syncGalleryControls() {
    const available = galleryNames();
    const protectedCount = [...galleryPicked].filter(name => favorites.has(name)).length;
    const hasUnprotected = galleryPicked.size > protectedCount;
    for (const button of galleryViews) {
      button.setAttribute("aria-pressed", String(button.dataset.galleryView === galleryView));
    }
    text(openOutput, galleryView === "favorites" ? "打开收藏文件夹" : "打开输出文件夹");
    text(bulkToggle, bulkMode ? "完成选择" : "批量选择");
    bulkToggle.setAttribute("aria-pressed", String(bulkMode));
    bulkBar.hidden = !bulkMode;
    text(bulkCount, "{selection}{protected}", () => ({
      selection:t("已选 {n} 张", {n:galleryPicked.size}),
      protected:protectedCount ? t(" · {n} 张已收藏", {n:protectedCount}) : ""
    }));
    bulkAll.disabled = historyBusy || !available.length;
    bulkAll.checked = available.length > 0 && available.length === galleryPicked.size;
    bulkAll.indeterminate = galleryPicked.size > 0 && !bulkAll.checked;
    bulkDelete.disabled = bulkMove.disabled = historyBusy || !hasUnprotected;
    bulkSave.disabled = historyBusy || !galleryPicked.size;
    for (const button of historyList.children) {
      const name = button.dataset.name;
      const favorite = favorites.has(name);
      button.querySelector(".rd-gallery-star").hidden = !favorite;
      button.querySelector(".rd-gallery-pick").hidden = !bulkMode;
      attr(button, "aria-label", "{label}{favorite}", () => {
        const item = button.dataset.date ? t("{date} 的图片，种子 {seed}", button.dataset) : name;
        return {label:t(bulkMode ? "选择 {item}" : "查看 {item}", {item}),favorite:favorite ? t("，已收藏") : ""};
      });
      if (bulkMode) button.setAttribute("aria-pressed", String(galleryPicked.has(name)));
      else button.removeAttribute("aria-pressed");
    }
    syncDetailActions();
  }

  function showGalleryStatus(source, error = false, values) {
    text(galleryStatus, source, values);
    galleryStatus.hidden = !source;
    galleryStatus.classList.toggle("rd-error", error);
  }

  function createGalleryTile(name) {
    const button = document.createElement("button");
    const parts = name.match(/^rd-flow-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-.*-(\d+)\.png$/);
    const thumb = document.createElement("img");
    const check = document.createElement("span");
    const star = document.createElement("span");
    button.type = "button";
    button.className = "rd-gallery-tile";
    if (parts) {
      button.dataset.date = parts[2]+"/"+parts[3]+" "+parts[4]+":"+parts[5];
      button.dataset.seed = parts[7];
    }
    thumb.alt = "";
    check.className = "rd-gallery-pick";
    check.textContent = "✓";
    check.setAttribute("aria-hidden", "true");
    star.className = "rd-gallery-star";
    star.textContent = "★";
    star.setAttribute("aria-hidden", "true");
    button.append(thumb, check, star);
    observeThumb(button, name);
    button.onclick = () => {
      if (historyBusy) return;
      if (bulkMode) {
        if (galleryPicked.has(name)) galleryPicked.delete(name);
        else galleryPicked.add(name);
        syncGalleryControls();
      } else {
        lastTile = button;
        void inspect(name);
      }
    };
    return button;
  }

  function renderGallery() {
    const names = galleryNames();
    const inView = new Set(names);
    for (const name of galleryPicked) {
      if (!inView.has(name)) galleryPicked.delete(name);
    }
    const previous = new Map([...historyList.children].map(button => [button.dataset.name,button]));
    let cursor = historyList.firstElementChild;
    for (const name of names) {
      const button = previous.get(name) || createGalleryTile(name);
      previous.delete(name);
      if (button !== cursor) historyList.insertBefore(button, cursor);
      cursor = button.nextElementSibling;
    }
    for (const button of previous.values()) {
      visible.unobserve(button);
      button.remove();
    }
    text(galleryEmpty, galleryView === "favorites" ? "还没有收藏的图片" : "还没有保存的图片");
    galleryEmpty.hidden = !!names.length;
    syncGalleryControls();
  }

  function resetHistoryDetail() {
    inspected = null;
    inspectedName = null;
    applyPng.disabled = useSilhouette.disabled = true;
    syncDetailActions();
    historyImage.hidden = historyPrompt.hidden = historyReset.disabled = true;
    historyImagePaletteDock.render(null);
    historyGeneratedPalette.hidden = true;
    historyPaletteStatus.textContent = "";
    historyActionError.textContent = "";
  }

  async function inspect(name) {
    const call = ++inspection;
    resetHistoryDetail();
    inspectedName = name;
    syncDetailActions();
    try {
      const item = await record(name);
      if(call !== inspection || !history.open) return;
      historyImage.src = item.png;
      await historyImage.decode();
      if(call !== inspection || !history.open) return;
      history.classList.add("show-detail");
      historyImage.hidden = false;
      historyReset.disabled = false;
      resetHistoryPreview();
      historyCopy.scrollTop = 0;
      get("[data-back-gallery]").focus();
      inspected = item.parameters;
      historyImagePaletteDock.render(sampleImagePalette(historyImage), inspected?.seed);
      const generatedColors = recordedPalette(inspected);
      historyGeneratedPalette.hidden = !generatedColors.length;
      if (generatedColors.length) renderPaletteStrip(historyGeneratedSwatches, generatedColors);
      historyPrompt.hidden = !inspected;
      historyPrompt.textContent = inspected?.prompt ?? "";
      const parameters = inspected;
      text(historyInfo, parameters ? "种子 {seed} · {size} × {size} · {steps} 步 · 引导 {guidance} · {runtime}"
        : "这张 PNG 没有可载入的 RD Flow 参数。", parameters && (() => ({
        ...parameters, size:parameters.canvasSize, runtime:runtimeLabel(parameters.runtime)
      })));
      applyPng.disabled = !inspected;
      useSilhouette.disabled = false;
    } catch(err) {
      if(call !== inspection || !history.open) return;
      localizeError(historyInfo, err);
      history.classList.add("show-detail");
      get("[data-back-gallery]").focus();
    }
  }
  get("[data-history]").onclick = async () => {
    const opening = ++historyVersion;
    ++inspection;
    resetHistoryDetail();
    lastTile = null;
    galleryView = "all";
    bulkMode = false;
    galleryPicked.clear();
    history.classList.remove("show-detail");
    history.showModal();
    renderGallery();
    galleryEmpty.hidden = true;
    showGalleryStatus("正在读取图库…");
    try {
      await refreshHistory();
      if (opening === historyVersion && history.open && !historyBusy) showGalleryStatus("");
    } catch(err) {
      if (opening === historyVersion && history.open) showGalleryStatus("{detail}", true, () => ({detail:errorMessage(err)}));
    }
  };
  for (const button of galleryViews) {
    button.onclick = () => {
      if (historyBusy || galleryView === button.dataset.galleryView) return;
      ++inspection;
      resetHistoryDetail();
      galleryView = button.dataset.galleryView;
      galleryPicked.clear();
      showGalleryStatus("");
      renderGallery();
      historyScroll.scrollTop = 0;
    };
  }
  bulkToggle.onclick = () => {
    if (historyBusy) return;
    ++inspection;
    resetHistoryDetail();
    bulkMode = !bulkMode;
    galleryPicked.clear();
    showGalleryStatus("");
    syncGalleryControls();
  };
  bulkAll.onchange = () => {
    galleryPicked.clear();
    if (bulkAll.checked) for (const name of galleryNames()) galleryPicked.add(name);
    syncGalleryControls();
  };
  history.addEventListener("close", () => {
    if (history.open) return;
    ++historyVersion;
    ++inspection;
    if (contextMenu.parentNode === history) hideContextMenu();
  });
  get("[data-close-history]").onclick = () => history.close();
  openOutput.onclick = async () => {
    try { await window.rdFlow.openOutput(galleryView === "favorites"); }
    catch(err) { showGalleryStatus("{detail}", true, () => ({detail:errorMessage(err)})); }
  };
  function loadHistoryParameters(parameters, targetMode, image) {
    const {prompt, seed, steps, guidance, canvasSize, transparent, runtime, silhouette} = parameters;
    const palette = historyPaletteFor(parameters, image);
    activateMode(targetMode);
    promptField.value = prompt;
    countPrompt();
    form.elements.batch.value = "1";
    form.elements.steps.value = String(steps);
    form.elements.guidance.value = String(guidance);
    form.elements.canvasSize.value = String(canvasSize);
    form.elements.transparent.checked = transparent;
    seedInput.value = String(seed);
    choose(palette);
    const runtimeField = get(".rd-settings [name=runtime]");
    const available = Array.from(runtimeField.options).some(option => option.value === runtime && !option.disabled);
    if(available && runtimeField.value !== runtime) {
      runtimeField.value = runtime;
      runtimeField.dispatchEvent(new Event("change"));
    }
    if(silhouette) applySilhouette(Uint8Array.from(silhouette, Number));
    return available;
  }

  applyPng.onclick = () => {
    if(!inspected || importing) return;
    const {silhouette} = inspected;
    const available = loadHistoryParameters(inspected, silhouette ? "shape" : "text", historyImage);
    history.close();
    text(status, available ? "已载入参数。可以编辑后再生成。" : "已载入参数。原运行配置不可用，沿用当前配置。");
  };
  async function useImageAsSilhouette(image, parameters) {
    let mask;
    try {
      mask = parameters?.silhouette
        ? Uint8Array.from(parameters.silhouette, Number)
        : maskFromImage(image, parameters?.canvasSize);
    } catch(err) {
      localizeError(history.open ? historyActionError : status, err);
      return false;
    }
    let available = true;
    if(parameters) available = loadHistoryParameters(parameters, "shape", image);
    else {
      activateMode("shape");
      choose(historyPaletteFor(null, image));
    }
    applySilhouette(mask);
    if(history.open) history.close();
    text(status, available ? "已使用历史图片的剪影，可编辑后再生成。" : "已使用历史图片的剪影。原运行配置不可用，沿用当前配置。");
    return true;
  }
  useSilhouette.onclick = () => {
    if(useSilhouette.disabled || importing) return;
    return useImageAsSilhouette(historyImage, inspected);
  };
  function forgetHistoryImages(names) {
    ++browsing;
    const removed = new Set(names);
    for (const name of removed) records.delete(name);
    recentNames = recentNames.filter(name => !removed.has(name));
    for(const key of Object.keys(reviewedByMode)) {
      if(removed.has(reviewedByMode[key]?.name)) reviewedByMode[key] = null;
    }
    if(removed.has(reviewed?.name)) reviewed = null;
    for(const key of Object.keys(jobs)) {
      const job = jobs[key];
      if(!job) continue;
      const removedBefore = job.images.slice(0, job.index).filter(item => removed.has(savedName(item))).length;
      job.images = job.images.filter(item => !removed.has(savedName(item)));
      if(!job.images.length) jobs[key] = null;
      else job.index = Math.min(job.index - removedBefore, job.images.length - 1);
    }
    if(shapeMode && !activeJob()) layer = "mask";
    displayJob();
  }

  function reportGalleryAction(source, error = false, values) {
    if (history.open) showGalleryStatus(source, error, values);
    else text(status, source, values);
  }

  function reportGalleryError(error) {
    reportGalleryAction("{detail}", true, () => ({detail:errorMessage(error)}));
  }

  async function runHistoryAction(action, names, confirm = false) {
    if (historyBusy || !names.length) return;
    historyBusy = true;
    syncGalleryControls();
    reportGalleryAction("");
    try {
      const result = await window.rdFlow.historyAction(action, names, confirm);
      if (result.canceled) return;
      if (result.changed.length && action !== "copy") {
        ++historyRefresh;
        for (const name of result.changed) {
          if (action === "favorite") favorites.add(name);
          else if (action === "unfavorite") favorites.delete(name);
          galleryPicked.delete(name);
        }
        if (action === "move" || action === "trash") forgetHistoryImages(result.changed);
        renderRail();
        if (history.open) {
          renderGallery();
          if (inspectedName && !galleryNames().includes(inspectedName)) {
            ++inspection;
            history.classList.remove("show-detail");
            resetHistoryDetail();
            (historyList.querySelector("button") || bulkToggle).focus();
          }
        }
        void refreshHistory().catch(() => {});
      }
      const messages = [];
      if (result.changed.length) {
        const message = {favorite:"已收藏 {n} 张图片。",unfavorite:"已取消收藏 {n} 张图片。",
          trash:"已移至回收站 {n} 张图片。",copy:"已另存 {n} 张图片。",move:"已移动 {n} 张图片。"}[action];
        messages.push(() => t(message, {n:result.changed.length}));
      }
      if (result.protected) messages.push(() => t("已跳过 {n} 张收藏图片。", {n:result.protected}));
      if (result.failed.length) messages.push(() =>
        t("{n} 张未完成：{reason}", {n:result.failed.length, reason:errorMessage(result.failed[0].reason)}));
      reportGalleryAction(messages.length ? "{details}" : "图片状态已更新。", result.failed.length > 0,
        () => ({details:messages.map(message => message()).join(" ")}));
    } catch (error) {
      reportGalleryError(error);
    } finally {
      historyBusy = false;
      syncGalleryControls();
    }
  }

  deleteHistory.onclick = () => {
    if (!deleteHistory.disabled && inspectedName) void runHistoryAction("trash", [inspectedName]);
  };
  favoriteHistory.onclick = () => {
    if (!favoriteHistory.disabled && inspectedName) {
      void runHistoryAction(favorites.has(inspectedName) ? "unfavorite" : "favorite", [inspectedName]);
    }
  };
  bulkDelete.onclick = () => runHistoryAction("trash", [...galleryPicked], true);
  bulkSave.onclick = () => runHistoryAction("copy", [...galleryPicked]);
  bulkMove.onchange = () => {
    const action = bulkMove.value;
    bulkMove.value = "";
    if (action) void runHistoryAction(action, [...galleryPicked]);
  };
  contextLoad.onclick = async () => {
    const name = contextName;
    hideContextMenu();
    try {
      const item = await record(name);
      if(!item.parameters) throw Error("这张图片没有可载入的生成参数。");
      const parameters = item.parameters;
      let image;
      if (!parameters.palette?.length) {
        image = new Image();
        image.src = item.png;
        await image.decode();
      }
      const available = loadHistoryParameters(parameters, parameters.silhouette ? "shape" : "text", image);
      if (history.open) history.close();
      text(status, available ? "已载入参数。可以编辑后再生成。" : "已载入参数。原运行配置不可用，沿用当前配置。");
    } catch(err) { reportGalleryError(err); }
  };
  contextSilhouette.onclick = async () => {
    const name = contextName;
    hideContextMenu();
    try {
      const item = await record(name);
      const image = new Image();
      image.src = item.png;
      await image.decode();
      await useImageAsSilhouette(image,item.parameters);
    } catch(err) { reportGalleryError(err); }
  };
  contextFavorite.onclick = () => {
    const name = contextName;
    hideContextMenu();
    if (name) void runHistoryAction(favorites.has(name) ? "unfavorite" : "favorite", [name]);
  };
  contextDelete.onclick = () => {
    const name = contextName;
    hideContextMenu();
    if (name && !favorites.has(name)) void runHistoryAction("trash", [name]);
  };

  let phaseLabel = "";
  let phaseValues;
  let stopping = false;
  function runtimeLabel(runtime) {
    const labels = {auto:"自动 · 优先使用 GPU",cpu:"CPU · FP32",
      "cuda-bf16":"NVIDIA CUDA · BF16","cuda-fp32":"NVIDIA CUDA · FP32",
      "xpu-bf16":"Intel XPU · BF16","xpu-fp32":"Intel XPU · FP32","rocm-fp32":"AMD ROCm · FP32"};
    return t(labels[runtime] || runtime);
  }
  window.rdFlow?.onProgress(({phase, step, steps, runtime}) => {
    if(!busy || stopping) return;
    phaseLabel = {detect:"检测运行环境",load:"加载模型",prompt:"编码提示词",sample:"绘制 {step}/{steps}",
      save:"保存 PNG",fallback:"切换运行环境"}[phase] || phaseLabel;
    phaseValues = {step,steps};
    if (phase === "fallback") text(status, "当前 GPU 配置失败，正在改用 {runtime}。", () => ({runtime:runtimeLabel(runtime)}));
    stopButton.disabled = phase === "save";
  });
  stopButton.onclick = async () => {
    stopping = true;
    stopButton.disabled = true;
    phaseLabel = "正在停止";
    text(status, "正在等待当前计算阶段结束。");
    try { await window.rdFlow.cancel(); }
    catch(err) {
      localizeError(status, err);
      stopping = false;
      stopButton.disabled = false;
    }
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    if(busy || importing || (shapeMode && !shape.includes(1))) return;
    const submittedMode = mode();
    const submittedSeedMode = seedMode.value;
    const start = seedInput.valueAsNumber;
    const batch = Number(form.elements.batch.value);
    const prompt = form.querySelector("textarea").value.trim();
    if(!prompt){text(status, "请填写提示词。");return;}
    if(countPrompt() > maxPromptChars) {
      text(status, "提示词最多 {limit} 字，请缩短后再生成。", {limit:maxPromptChars});
      promptField.focus();
      return;
    }
    if(start+batch > seedRange){text(status, "这批图像的种子超过上限，请调低起始种子。");return;}
    const paletteSelection = selected;
    const options = {prompt, batch, seed:start, steps:form.elements.steps.valueAsNumber,
      model:get(".rd-settings [name=model]").value, textEncoder:get(".rd-settings [name=textEncoder]").value,
      textDevice:get(".rd-settings [name=textDevice]").value,
      runtime:get(".rd-settings [name=runtime]").value,
      canvasSize:shapeMode ? 64 : Number(form.elements.canvasSize.value),
      guidance:form.elements.guidance.valueAsNumber, transparent:shapeMode || form.elements.transparent.checked, silhouette:shapeMode ? shape.join("") : null,
      palette:paletteSelection?.colors || null};
    busy=true;
    stopping=false;
    stopButton.disabled=false;
    phaseLabel="准备生成";
    syncTools();
    const began = performance.now();
    const jobLabel = submittedMode === "shape" ? "剪影上色" : "文生图";
    text(status, "{mode}正在生成。", () => ({mode:t(jobLabel)}));
    const progress = () => {
      const seconds = Math.floor((performance.now()-began)/1000);
      text(generateLabel, "{phase} · {elapsed}", () => ({phase:t(phaseLabel, phaseValues),elapsed:t("{seconds} 秒", {seconds})}));
    };
    progress();
    const timer=setInterval(progress,1000);
    try {
      const job = await window.rdFlow.generate(options);
      if(job.cancelled) { text(status, "已停止本次生成。"); return; }
      if(job.error) throw new Error(job.error);
      const decoded = await Promise.all(job.images.map(async item=>{
        const bitmap = new Image();
        bitmap.src=item.png;
        await bitmap.decode();
        if (bitmap.naturalWidth !== options.canvasSize || bitmap.naturalHeight !== options.canvasSize) {
          throw new Error("模型返回的图像尺寸与画布不符。");
        }
        return {...item,bitmap};
      }));
      jobs[submittedMode]={images:decoded,index:0,size:options.canvasSize,timing:job.timing,folder:job.folder,
        paletteSelection,transparent:options.transparent,prompt,batch};
      setReviewed(null,submittedMode);
      if(submittedMode === "shape" && !importing && !drag?.before && options.silhouette === shape.join("")) {
        layer="color";
      }
      if(mode() === submittedMode) { renderRail(); displayJob(); }
      refreshHistory().then(()=>{rail.scrollLeft=0;}).catch(()=>{});
      const failedSaves = job.saveErrors?.length ?? 0;
      text(status, "{details}", () => {
        const result = failedSaves
          ? t("已生成 {n} 张，其中 {failed} 张自动保存失败，可手动导出。", {n:decoded.length,failed:failedSaves})
          : t("已保存 {n} 张 PNG 至 {folder}", {n:decoded.length,folder:job.folder});
        return {details:(job.timing?.fallback_from?.length ? t("已切换运行环境。") + " " : "") + result};
      });
      if(seedInput.valueAsNumber === start && seedMode.value === submittedSeedMode) {
        const nextBatch = Number(form.elements.batch.value);
        const count = seedCount(nextBatch);
        switch (submittedSeedMode) {
          case "random": seedInput.value = randomSeed(nextBatch); break;
          case "inc": seedInput.value = start + batch < count ? start + batch : 0; break;
          case "dec": seedInput.value = start >= nextBatch ? Math.min(start - nextBatch,count-1) : count-1; break;
        }
      }
    } catch(err) { text(status, "生成失败：{detail}", () => ({detail:errorMessage(err)})); }
    finally { clearInterval(timer); busy=false; syncTools(); }
  };
  const stage=get(".rd-stage"),sheet=get(".rd-sheet"),scale=get(".rd-scale");
  let zoom=6,x=0,y=0,drag;
  let fitView = true;
  const fitZoom = () => Math.max(1, Math.min(stage.clientWidth, stage.clientHeight) / canvas.width);
  const maxViewZoom = () => Math.max(32, fitZoom() * 2);
  function draw(){
    const displaySize=canvas.width*zoom;
    const w=stage.clientWidth/2+displaySize/2-24,h=stage.clientHeight/2+displaySize/2-24;
    x=Math.max(-w,Math.min(w,x));y=Math.max(-h,Math.min(h,y));
    sheet.style.width=sheet.style.height=displaySize+"px";
    sheet.style.transform="translate(-50%,-50%) translate("+x+"px,"+y+"px)";
    scale.textContent=Number(zoom.toFixed(1))+"×";
    get("[data-minus]").disabled=zoom<=1;get("[data-plus]").disabled=zoom>=maxViewZoom();
  }
  function zoomAt(next,px=0,py=0){
    fitView = false;
    const bounded=Math.max(1,Math.min(Math.max(zoom, maxViewZoom()),next));
    const ratio=bounded/zoom;
    x=px-(px-x)*ratio;y=py-(py-y)*ratio;zoom=bounded;draw();
  }
  bindWheelZoom(stage, (factor, px, py) => zoomAt(zoom * factor, px, py));
  function atPixel(e){
    const rect=canvas.getBoundingClientRect();
    return [Math.floor((e.clientX-rect.left)*64/rect.width),Math.floor((e.clientY-rect.top)*64/rect.height)];
  }
  function mirrorPoint(x,y) {
    switch(symmetryMode) {
      case "horizontal": return [63-x,y];
      case "vertical": return [x,63-y];
      case "diagonal-left": return [63-y,63-x];
      case "diagonal-right": return [y,x];
      default: return null;
    }
  }
  function stamp(cx,cy){
    const radius = (brush.valueAsNumber - 1) / 2;
    function mark(centerX,centerY) {
      for(let row=Math.max(0,centerY-radius);row<=Math.min(63,centerY+radius);row++){
        for(let col=Math.max(0,centerX-radius);col<=Math.min(63,centerX+radius);col++){
          if((col-centerX)**2+(row-centerY)**2 <= (radius+.4)**2) shape[row*64+col]=Number(tool==="ink");
        }
      }
    }
    mark(cx,cy);
    const mirror = mirrorPoint(cx,cy);
    if(mirror) mark(...mirror);
  }
  function stroke(e){
    const [cx,cy]=atPixel(e),[px,py]=drag.last;
    const steps=Math.max(Math.abs(cx-px),Math.abs(cy-py),1);
    for(let s=1;s<=steps;s++)stamp(Math.round(px+(cx-px)*s/steps),Math.round(py+(cy-py)*s/steps));
    drag.last=[cx,cy];recolor();
  }
  function fillRegion(col,row){
    const previous = shape.slice();
    function fill(start){
      if(shape[start]) return;
      const pending = [start];
      shape[start] = 1;
      function visit(index){
        if(shape[index]) return;
        shape[index] = 1;
        pending.push(index);
      }
      while(pending.length){
        const index = pending.pop();
        const column = index%64;
        if(column > 0) visit(index-1);
        if(column < 63) visit(index+1);
        if(index >= 64) visit(index-64);
        if(index < shape.length-64) visit(index+64);
      }
    }
    fill(row*64+col);
    const mirror = mirrorPoint(col,row);
    if(mirror) fill(mirror[1]*64+mirror[0]);
    recordEdit(previous);
    syncTools();
    recolor();
  }
  stage.oncontextmenu=e=>e.preventDefault();
  stage.onpointerdown=e=>{
    if(!e.isPrimary || drag) return;
    if(e.button===0 && get(".rd-assistant-chat:popover-open")) return;
    if(e.button===2){
      e.preventDefault();
      stage.setPointerCapture(e.pointerId);
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,fromX:x,fromY:y};
      stage.classList.add("panning");
      return;
    }
    if(e.button!==0) return;
    if(!shapeMode || layer!=="mask") return;
    const coords=atPixel(e);
    if(coords.some(v=>v<0||v>=64)) return;
    if(tool==="fill"){fillRegion(...coords);return;}
    stage.setPointerCapture(e.pointerId);
    drag={id:e.pointerId,last:coords,before:shape.slice()};
    stroke(e);
  };
  stage.onpointermove=e=>{
    if(!drag||e.pointerId!==drag.id)return;
    if(drag.last){stroke(e);return;}
    const nextX=drag.fromX+e.clientX-drag.x, nextY=drag.fromY+e.clientY-drag.y;
    if (nextX !== x || nextY !== y) fitView = false;
    x=nextX;y=nextY;draw();
  };
  stage.onlostpointercapture = event => {
    if(drag?.id !== event.pointerId) return;
    if(drag.before){
      recordEdit(drag.before);
      syncTools();
    }
    drag = null;
    stage.classList.remove("panning");
  };
  function reset(){
    fitView = true;
    zoom=fitZoom();
    x=0;y=0;draw();
  }
  get("[data-native]").onclick=()=>{
    fitView=false;
    zoom=1;x=0;y=0;draw();
  };
  stage.ondblclick=()=>{if(!shapeMode || layer==="color")reset();};get("[data-reset]").onclick=reset;
  get("[data-minus]").onclick=()=>zoomAt(zoom/1.5);
  get("[data-plus]").onclick=()=>zoomAt(zoom*1.5);
  stage.onkeydown=e=>{
    const move = viewArrows[e.key];
    if(!move)return;
    e.preventDefault();fitView=false;x+=move[0];y+=move[1];draw();
  };
  document.addEventListener("keydown", event => {
    if(!shapeMode || importing || drag || event.defaultPrevented ||
      !event.ctrlKey || event.altKey || event.metaKey || event.isComposing || get("dialog[open]")) return;
    const target = event.target;
    if(target.isContentEditable || target.closest("textarea, select, input:not([type=range]), .rd-assistant-chat")) return;
    const key = event.key.toLowerCase();
    const undo = key === "z" && !event.shiftKey;
    const redo = (key === "y" && !event.shiftKey) || (key === "z" && event.shiftKey);
    if(!undo && !redo) return;
    event.preventDefault();
    get(undo ? "[data-undo]" : "[data-redo]").click();
  });
  syncTools();
  document.addEventListener("rd-language-change", syncTools);
  text(status, "就绪 · 使用本地模型生成。");
  reset();
  const canvasResize = new ResizeObserver(() => {
    if (fitView) reset();
    else draw();
  });
  canvasResize.observe(stage);
  if (window.rdFlow) initPromptAssistant({
    getContext: () => ({
      transparent: shapeMode || form.elements.transparent.checked,
      silhouette: shapeMode,
      size: shapeMode ? 64 : Number(form.elements.canvasSize.value),
      palette: selected?.colors || []
    }),
    insertPrompt: english => {
      promptField.value = english;
      promptField.dispatchEvent(new Event("input", {bubbles:true}));
      promptField.focus();
      text(status, "已将英文提示词插入当前工作台。");
    }
  });
})();
