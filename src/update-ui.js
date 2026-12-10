document.addEventListener("DOMContentLoaded", () => {
  const api = window.rdFlow?.updates;
  const panel = document.getElementById("rd-update-panel");
  if (!api) {
    document.getElementById("rd-update-tab").hidden = true;
    return;
  }
  const { text, locale } = window.rdI18n;
  const get = selector => panel.querySelector(selector);
  const card = get(".rd-update-status");
  const title = get("[data-update-title]");
  const description = get("[data-update-description]");
  const installed = get("[data-update-current]");
  const target = get("[data-update-target]");
  const progress = get(".rd-update-progress");
  const notes = get(".rd-update-notes");
  const auto = get("[data-update-auto]");
  const check = get("[data-update-check]");
  const download = get("[data-update-download]");
  const install = get("[data-update-install]");
  const dots = document.querySelectorAll("[data-update-dot]");
  const labels = {
    idle: ["软件更新", ""],
    current: ["已是最新版本", "当前工作台已是 GitHub 上的最新正式版。"],
    checking: ["正在检查更新", "正在查看 GitHub 的最新正式版。"],
    available: ["发现新版本", "下载后可选择何时重启并应用更新。"],
    downloading: ["正在下载更新", "下载完成后，你可以选择何时重启。"],
    ready: ["更新已准备好", "重启工作台以应用新版本。"],
    installing: ["工作台正在重启更新。", ""],
    offline: ["当前未联网", "联网后会再次检查，也可以手动重试。"],
    error: ["暂时无法检查更新", ""],
    unsupported: ["软件更新", "自动更新适用于 Windows x64 便携版。"]
  };
  const notices = {
    offline: "当前未联网，请联网后重试。",
    checkError: "无法连接 GitHub，请稍后重试。",
    noPackage: "这个版本还没有可用的 Windows 更新包，请稍后重试。",
    downloadError: "下载未完成，请检查网络和可用磁盘空间后重试。",
    badDownload: "下载包校验失败，请重新下载。",
    busy: "请等生成或模型下载完成后再重启更新。",
    installError: "更新未完成。可以重试，或从 GitHub 下载新版。"
  };
  let latest;

  function displayNotes(source) {
    const lines = source.split(/\r?\n/);
    const heading = locale() === "en" ? "English" : "中文";
    const first = lines.findIndex(line => line.trim() === "## " + heading);
    const last = first === -1 ? -1 : lines.findIndex((line, index) => index > first && /^##\s/.test(line));
    return (first === -1 ? lines : lines.slice(first + 1, last === -1 ? undefined : last))
      .filter(line => !/^ZIP SHA-256:/i.test(line))
      .map(line => line.replace(/^#{1,6}\s+/, "").replace(/^[-*]\s+/, "• ").replaceAll("**", ""))
      .join("\n").trim();
  }

  function render(status, force = false) {
    if (!status || !labels[status.state]) return;
    const previous = latest;
    latest = status;
    const { state, notice, version, currentVersion, size, downloaded, autoCheck } = status;
    if (state === "downloading") {
      const percent = size ? Math.min(100, Math.floor(100 * downloaded / size)) : 0;
      progress.querySelector("progress").value = percent;
      progress.querySelector("small").textContent = percent + "%";
    }
    if (!force && previous && state === previous.state && notice === previous.notice &&
        version === previous.version && autoCheck === previous.autoCheck) return;
    card.dataset.state = state;
    text(title, labels[state][0]);
    text(description, (state === "offline" ? null : notices[notice]) ?? labels[state][1]);
    installed.textContent = currentVersion ? "v" + currentVersion : "";
    target.hidden = !version;
    target.querySelector("strong").textContent = version ?? "";
    progress.hidden = state !== "downloading";
    const releaseNotes = displayNotes(status.notes);
    notes.hidden = !version || !releaseNotes;
    text(get("[data-update-notes-title]"), "{version} 更新说明", {version: version ?? ""});
    get("[data-update-notes]").textContent = releaseNotes;
    for (const dot of dots) dot.hidden = !["available", "ready"].includes(state);
    download.hidden = state !== "available";
    install.hidden = state !== "ready";
    check.hidden = ["ready", "installing", "downloading", "unsupported"].includes(state);
    check.disabled = state === "checking";
    text(check, state === "checking" ? "检查中…" : ["offline", "error"].includes(state) ? "重试" : "检查更新");
    auto.checked = autoCheck;
    auto.disabled = state === "unsupported";
  }

  async function perform(action, value) {
    try { render(await action(value)); }
    catch {
      if (latest) auto.checked = latest.autoCheck;
      text(description, "无法完成更新操作，请稍后重试。");
    }
  }
  check.onclick = () => perform(api.check);
  download.onclick = () => perform(api.download);
  install.onclick = () => perform(api.install);
  auto.onchange = () => perform(api.preferences, auto.checked);
  get("[data-update-releases]").onclick = () => perform(api.releases);
  api.onStatus(render);
  document.addEventListener("rd-language-change", () => render(latest, true));
  void perform(api.status);
});
