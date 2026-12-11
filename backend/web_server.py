"""Standalone loopback service for the WebUI and WebView2 frontends.

This process deliberately uses only Python's standard library. The selected
model environment is launched as a persistent worker for generation, while
this small HTTP process serves the UI and its authenticated local API.
"""

from __future__ import annotations

import base64
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import queue
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse, urlunparse
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen


# Closing a console window ends this process immediately: no exception, no
# finally block, no chance to terminate() a worker. A worker that is busy
# inside inference never reads stdin, so it never sees EOF and would keep
# holding system and GPU memory long after the service is gone. Binding every
# worker to a kernel job object makes Windows tear the whole tree down with
# this process, which is the only cleanup that survives an abrupt close.
if os.name == "nt":
    import ctypes
    from ctypes import wintypes

    class _JobBasicLimits(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        ]

    class _JobExtendedLimits(ctypes.Structure):
        _fields_ = [
            ("BasicLimitInformation", _JobBasicLimits),
            ("IoInfo", ctypes.c_ulonglong * 6),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        ]

    _JOB_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
    _JOB_EXTENDED_LIMIT_INFORMATION = 9

    def _load_job_api():
        try:
            api = ctypes.WinDLL("kernel32", use_last_error=True)
            api.CreateJobObjectW.restype = wintypes.HANDLE
            api.CreateJobObjectW.argtypes = [wintypes.LPVOID, wintypes.LPCWSTR]
            api.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD]
            api.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
            return api
        except Exception:
            return None

    def _create_job(api):
        try:
            job = api.CreateJobObjectW(None, None)
            if not job:
                return None
            limits = _JobExtendedLimits()
            limits.BasicLimitInformation.LimitFlags = _JOB_LIMIT_KILL_ON_JOB_CLOSE
            if not api.SetInformationJobObject(job, _JOB_EXTENDED_LIMIT_INFORMATION,
                                               ctypes.byref(limits), ctypes.sizeof(limits)):
                return None
            return job
        except Exception:
            return None

    _JOB_API = _load_job_api()
    _WORKER_JOB = _create_job(_JOB_API) if _JOB_API else None

    def bind_worker_to_job(process):
        """Tie a worker's lifetime to this process, including abrupt exits."""
        if _WORKER_JOB is None:
            return False
        try:
            return bool(_JOB_API.AssignProcessToJobObject(_WORKER_JOB, wintypes.HANDLE(int(process._handle))))
        except Exception:
            return False
else:
    def bind_worker_to_job(process):
        return False


MAX_PROMPT = 1500
MODES = ("auto", "cpu", "cuda-bf16", "cuda-fp32", "xpu-bf16", "xpu-fp32", "rocm-fp32")
GPU_ORDER = ("cuda", "rocm", "xpu")
ENVIRONMENTS = {
    "cpu": (".venv", ".venv-cuda", ".venv-cuda-legacy", ".venv-xpu", ".venv-rocm"),
    "cuda": (".venv-cuda", ".venv-cuda-legacy"), "rocm": (".venv-rocm",),
    "xpu": (".venv-xpu",),
}
LABELS = {"cpu": "CPU", "cuda": "NVIDIA CUDA", "xpu": "Intel XPU", "rocm": "AMD ROCm"}


class Workbench:
    def __init__(self, app_root: Path, model_root: Path):
        self.app_root = app_root.resolve()
        self.model_root = model_root.resolve()
        self.backend = self.app_root / "backend"
        self.output = self.model_root / "outputs" / "workbench"
        self.favorites = self.output / "favorites"
        self.user_data = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "RD Flow Workbench"
        self.lock = threading.RLock()
        self.event_clients: set[queue.Queue] = set()
        self.workers: dict[tuple[str, str, int], dict] = {}
        self.detect_cache: dict[str, dict] = {}
        self.active_job: dict | None = None
        self.active_download: dict | None = None
        self.shutting_down = threading.Event()
        self.assistant_file = self.user_data / "prompt-assistant.json"
        self.assistant_config = None
        self.version = self._read_version()
        self.install_dir = self.app_root.parent.parent
        self.update_store = self.user_data / "workbench-updates"
        self.update_preferences = self.update_store / "preferences.json"
        self.update_archive = self.update_store / "update.zip"
        self.update_partial = self.update_store / "update.part"
        self.update_pending = self.update_store / "pending.json"
        self.update_release = None
        self.update_downloaded = 0
        self.update_last_check = 0
        self.update_auto = True
        self.update_state = "idle"
        self.update_notice = None
        self.update_lock = threading.Lock()
        self.updates_supported = (os.name == "nt" and (self.install_dir / "RD Flow 64 Workbench.exe").is_file()
            and (self.install_dir / "RD Flow 64 Launcher.exe").is_file()
            and (self.app_root / "updater" / "apply-update.ps1").is_file())
        self.server = None
        try:
            self.update_auto = json.loads(self.update_preferences.read_text(encoding="utf-8")).get("autoCheck") is not False
        except Exception: pass
        if not self.updates_supported: self.update_state = "unsupported"

    def _read_version(self):
        try:
            manifest = json.loads((self.app_root / "package.json").read_text(encoding="utf-8"))
            return str(manifest.get("version", "0.1.3"))
        except Exception:
            return "0.1.3"

    def update_snapshot(self):
        release = self.update_release or {}
        return {"state": self.update_state, "notice": self.update_notice, "autoCheck": self.update_auto,
                "currentVersion": self.version, "downloaded": self.update_downloaded,
                "version": release.get("tag"), "notes": release.get("notes", ""),
                "size": release.get("size", 0), "lastCheck": self.update_last_check}

    def _set_update_state(self, state, notice=None):
        self.update_state = state
        self.update_notice = notice
        self.emit("rd:update-status-changed", self.update_snapshot())

    def _update_asset_valid(self, tag, asset):
        if not re.fullmatch(r"v?\d{1,8}\.\d{1,8}\.\d{1,8}", str(tag)) or not isinstance(asset, dict): return False
        version = str(tag).removeprefix("v")
        name = f"RD-Flow-Workbench-{version}-Windows-x64.zip"
        return (asset.get("name") == name and asset.get("state") == "uploaded" and
            isinstance(asset.get("size"), int) and asset["size"] > 0 and
            re.fullmatch(r"sha256:[a-f0-9]{64}", str(asset.get("digest", "")), re.I) and
            asset.get("browser_download_url") == f"https://github.com/Aves0607/rd-flow-workbench/releases/download/{tag}/{name}")

    @staticmethod
    def _newer_version(candidate, current):
        try:
            new = tuple(int(part) for part in str(candidate).removeprefix("v").split("."))
            old = tuple(int(part) for part in str(current).removeprefix("v").split("."))
            return len(new) == len(old) == 3 and new > old
        except Exception: return False

    def update_check(self):
        if not self.updates_supported: return self.update_snapshot()
        if self.update_state in ("ready", "downloading", "installing"): return self.update_snapshot()
        if not self.update_lock.acquire(blocking=False): return self.update_snapshot()
        self.update_last_check = int(time.time() * 1000)
        self._set_update_state("checking")
        try:
            request = Request("https://api.github.com/repos/Aves0607/rd-flow-workbench/releases/latest",
                headers={"Accept": "application/vnd.github+json", "User-Agent": "RD-Flow-Workbench"})
            with urlopen(request, timeout=12) as response: latest = json.loads(response.read(4 * 1024 * 1024 + 1))
            tag = latest.get("tag_name")
            if latest.get("draft") or latest.get("prerelease") or not re.fullmatch(r"v?\d+\.\d+\.\d+", str(tag)):
                raise ValueError("Invalid GitHub release.")
            if not self._newer_version(tag, self.version):
                self.update_release = None
                self._set_update_state("current")
                return self.update_snapshot()
            asset = next((item for item in latest.get("assets", []) if self._update_asset_valid(tag, item)), None)
            if not asset: self._set_update_state("error", "noPackage"); return self.update_snapshot()
            self.update_release = {"tag": tag, "asset": asset, "size": asset["size"],
                                   "notes": str(latest.get("body") or "")[:20000]}
            cached = self.update_archive.is_file() and self.update_archive.stat().st_size == asset["size"]
            if cached:
                digest = hashlib.sha256(self.update_archive.read_bytes()).hexdigest()
                if "sha256:" + digest == asset["digest"].lower():
                    self.update_downloaded = asset["size"]
                    self._set_update_state("ready")
                    return self.update_snapshot()
            self._set_update_state("available")
            return self.update_snapshot()
        except Exception:
            self._set_update_state("error", "checkError")
            return self.update_snapshot()
        finally: self.update_lock.release()

    def update_download(self):
        if self.update_state != "available" or not self.update_release: return self.update_snapshot()
        asset = self.update_release["asset"]
        self.update_store.mkdir(parents=True, exist_ok=True)
        self.update_partial.unlink(missing_ok=True)
        self.update_downloaded = 0
        self._set_update_state("downloading")
        digest = hashlib.sha256()
        class GitHubRedirects(HTTPRedirectHandler):
            hosts = {"github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"}
            def redirect_request(self, req, fp, code, msg, headers, newurl):
                from urllib.parse import urlsplit
                target = urlsplit(newurl)
                if target.scheme != "https" or target.hostname not in self.hosts or target.port:
                    raise ValueError("Invalid update download redirect.")
                return super().redirect_request(req, fp, code, msg, headers, newurl)
        try:
            opener = build_opener(GitHubRedirects())
            with opener.open(Request(asset["browser_download_url"], headers={"User-Agent": "RD-Flow-Workbench"}), timeout=30) as response:
                with self.update_partial.open("xb") as output:
                    while True:
                        chunk = response.read(1024 * 1024)
                        if not chunk: break
                        self.update_downloaded += len(chunk)
                        if self.update_downloaded > asset["size"]: raise ValueError("Update exceeded the declared size.")
                        digest.update(chunk); output.write(chunk)
                        self.emit("rd:update-status-changed", self.update_snapshot())
            if self.update_downloaded != asset["size"] or "sha256:" + digest.hexdigest() != asset["digest"].lower():
                self.update_partial.unlink(missing_ok=True)
                self._set_update_state("available", "badDownload")
                return self.update_snapshot()
            self.update_partial.replace(self.update_archive)
            self.update_pending.write_text(json.dumps(self.update_release), encoding="utf-8")
            self._set_update_state("ready")
        except Exception:
            self.update_partial.unlink(missing_ok=True)
            self.update_downloaded = 0
            self._set_update_state("available", "downloadError")
        return self.update_snapshot()

    def update_install(self):
        if self.update_state != "ready" or not self.update_release: return self.update_snapshot()
        if self.active_job or self.active_download:
            self._set_update_state("ready", "busy")
            return self.update_snapshot()
        helper_source = self.app_root / "updater" / "apply-update.ps1"
        helper = self.update_store / "apply-update.ps1"
        try:
            self.update_store.mkdir(parents=True, exist_ok=True)
            shutil.copy2(helper_source, helper)
            result_file = self.update_store / "install-result.json"
            result_file.unlink(missing_ok=True)
            powershell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe"
            asset = self.update_release["asset"]
            subprocess.Popen([str(powershell), "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
                "-ExecutionPolicy", "Bypass", "-File", str(helper), "-InstallDir", str(self.install_dir),
                "-Archive", str(self.update_archive), "-ResultFile", str(result_file),
                "-ExpectedHash", asset["digest"][7:], "-ExpectedVersion", self.update_release["tag"].removeprefix("v")],
                cwd=self.install_dir, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            self._set_update_state("installing")
            threading.Timer(0.7, self._stop_service).start()
        except Exception:
            self._set_update_state("ready", "installError")
        return self.update_snapshot()

    def _stop_service(self):
        self.shutting_down.set()
        if self.server: threading.Thread(target=self.server.shutdown, daemon=True).start()

    def _update_monitor(self):
        was_online = False
        while not self.shutting_down.wait(15):
            online = False
            try:
                with socket.create_connection(("api.github.com", 443), timeout=2): online = True
            except Exception: pass
            if self.update_auto and online and (not was_online or int(time.time() * 1000) - self.update_last_check >= 6 * 60 * 60 * 1000):
                threading.Thread(target=self.update_check, daemon=True).start()
            if not online and self.update_state == "idle": self._set_update_state("offline")
            was_online = online

    def start_update_monitor(self):
        threading.Thread(target=self._update_monitor, name="RD Flow update check", daemon=True).start()

    def emit(self, channel: str, payload):
        data = (channel, json.dumps(payload, ensure_ascii=False))
        with self.lock:
            clients = tuple(self.event_clients)
        for client in clients:
            try:
                client.put_nowait(data)
            except queue.Full:
                try:
                    client.get_nowait()
                    client.put_nowait(data)
                except Exception:
                    pass

    def python(self, environment: str) -> Path | None:
        executable = self.model_root / environment / "Scripts" / "python.exe"
        return executable if executable.is_file() else None

    def installed(self):
        return {family: any(self.python(folder) for folder in folders)
                for family, folders in ENVIRONMENTS.items()}

    def _probe(self, family):
        folders = ENVIRONMENTS[family]
        for folder in folders:
            executable = self.python(folder)
            if not executable:
                continue
            command = [str(executable), "-B", str(self.backend / "runtime_device.py"), family]
            try:
                result = subprocess.run(command, cwd=self.model_root, capture_output=True, text=True,
                                        timeout=30, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                                        env={**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"})
                report = json.loads(result.stdout.strip().splitlines()[-1])
            except Exception as error:
                report = {"devices": [], "error": str(error)}
            devices = report.get("devices", [])
            if devices:
                devices.sort(key=lambda item: item.get("memoryMiB", 0), reverse=True)
                return {"family": family, "python": str(executable), "devices": devices, "error": ""}
            last_error = report.get("error", "未检测到可用设备。")
        else:
            last_error = "运行环境未安装。"
        return {"family": family, "devices": [], "error": last_error}

    def probe_runtimes(self):
        with self.lock:
            if self.active_job:
                raise ValueError("请等待本次生成完成后再检测。")
        reports = {family: self._probe(family) for family in (*GPU_ORDER, "cpu")}
        with self.lock:
            self.detect_cache = reports
        return {family: {"devices": report["devices"], "error": report["error"]}
                for family, report in reports.items()}

    def _candidate(self, mode):
        if mode != "auto":
            family, _, precision = mode.partition("-")
            report = self.detect_cache.get(family) or self._probe(family)
            device = next((item for item in report["devices"] if item.get(precision or "fp32")), None)
            if not device:
                raise ValueError(f"{LABELS.get(family, family)} 不可用。{report['error']} 可在设置中改用自动模式。")
            return {"runtime": "cpu" if family == "cpu" else f"{family}-{precision or 'fp32'}",
                    "family": family, "python": report["python"], "index": device.get("index", 0)}
        for family in GPU_ORDER:
            report = self.detect_cache.get(family) or self._probe(family)
            for precision in ("bf16", "fp32"):
                for device in report["devices"]:
                    if device.get(precision):
                        return {"runtime": f"{family}-{precision}", "family": family,
                                "python": report["python"], "index": device.get("index", 0)}
        report = self.detect_cache.get("cpu") or self._probe("cpu")
        if report["devices"]:
            return {"runtime": "cpu", "family": "cpu", "python": report["python"], "index": 0}
        raise ValueError("找不到可用的 CPU 运行环境。请先运行 install_requirements_and_test_environment.cmd。")

    def validate(self, options):
        prompt = options.get("prompt")
        batch, seed = options.get("batch"), options.get("seed")
        size = options.get("canvasSize", 64)
        palette = options.get("palette")
        silhouette = options.get("silhouette")
        if (not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT or
                batch not in (1, 2, 4) or not isinstance(seed, int) or isinstance(seed, bool) or
                seed < 0 or seed + batch > 2147483648 or size not in (16, 32, 64) or
                options.get("runtime", "auto") not in MODES or
                not isinstance(options.get("steps", 16), int) or not 4 <= options.get("steps", 16) <= 64 or
                not isinstance(options.get("guidance", 4), (int, float)) or not 1 <= options.get("guidance", 4) <= 10 or
                not isinstance(options.get("transparent", True), bool) or
                not (palette is None or (isinstance(palette, list) and 0 < len(palette) <= 256 and
                    all(isinstance(color, str) and re.fullmatch(r"[\da-fA-F]{6}", color) for color in palette))) or
                (silhouette is not None and (size != 64 or not isinstance(silhouette, str) or
                    len(silhouette) != 4096 or set(silhouette) - {"0", "1"} or "1" not in silhouette or
                    not options.get("transparent", True)))):
            raise ValueError("生成参数无效，请检查提示词、种子和色板。")
        result = {key: options.get(key) for key in ("prompt", "batch", "seed", "steps", "guidance", "transparent",
                 "palette", "silhouette", "canvasSize", "model", "textEncoder", "textDevice", "runtime")}
        result.update(model="rd-flow-64", textEncoder="qwen3-vl-4b", canvasSize=size,
                      textDevice=options.get("textDevice", "cpu"), runtime=options.get("runtime", "auto"))
        return result

    def _worker_request(self, candidate, options, cancel_file):
        key = (candidate["runtime"], candidate["python"], candidate["index"])
        with self.lock:
            worker = self.workers.get(key)
            if worker and worker["process"].poll() is not None:
                self.workers.pop(key, None)
                worker = None
            if worker is None:
                env = {**os.environ, "HF_HOME": str(self.model_root / ".hf-cache"), "HF_HUB_OFFLINE": "1",
                       "TRANSFORMERS_OFFLINE": "1", "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}
                process = subprocess.Popen([candidate["python"], "-B", str(self.backend / "generate_job.py"),
                    "--serve", candidate["runtime"], str(candidate["index"])], cwd=self.model_root,
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                    encoding="utf-8", bufsize=1, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), env=env)
                bind_worker_to_job(process)
                worker = {"process": process, "lock": threading.Lock(), "stderr": queue.Queue()}
                self.workers[key] = worker
                threading.Thread(target=self._read_stderr, args=(worker,), daemon=True).start()
            worker_lock = worker["lock"]
        with worker_lock:
            process = worker["process"]
            process.stdin.write(json.dumps({**options, "runtime": candidate["runtime"], "_cancelFile": str(cancel_file)}) + "\n")
            process.stdin.flush()
            errors = []
            while True:
                line = process.stdout.readline()
                if not line:
                    while not worker["stderr"].empty():
                        errors.append(worker["stderr"].get_nowait())
                    raise RuntimeError("\n".join(errors).strip().splitlines()[-1] if errors else "生成进程已结束。")
                if line.startswith("RD_PROGRESS "):
                    try:
                        progress = json.loads(line[12:])
                        self.emit("rd:progress", progress)
                    except Exception:
                        pass
                elif line.startswith("RD_RESULT "):
                    return json.loads(line[10:])

    @staticmethod
    def _read_stderr(worker):
        process = worker["process"]
        for line in process.stderr:
            try:
                worker["stderr"].put_nowait(line.rstrip())
                while worker["stderr"].qsize() > 40:
                    worker["stderr"].get_nowait()
            except Exception:
                pass

    def generate(self, raw):
        options = self.validate(raw)
        with self.lock:
            if self.active_job:
                raise ValueError("请等待本次生成完成。")
            if self.active_download:
                raise ValueError("模型文件正在下载，请等待下载完成。")
            job = {"cancel": False, "file": self.user_data / ("rd-flow-stop-" + secrets.token_hex(16))}
            self.active_job = job
        failed = []
        try:
            self.emit("rd:progress", {"phase": "detect"})
            attempted = set()
            while True:
                if job["cancel"]:
                    return {"cancelled": True}
                mode = options["runtime"]
                if mode != "auto":
                    candidate = self._candidate(mode)
                    candidates = [candidate]
                else:
                    candidates = []
                    for family in GPU_ORDER:
                        report = self.detect_cache.get(family) or self._probe(family)
                        for precision in ("bf16", "fp32"):
                            for device in report["devices"]:
                                if device.get(precision):
                                    candidate = {"runtime": f"{family}-{precision}", "family": family,
                                        "python": report["python"], "index": device.get("index", 0)}
                                    if candidate["runtime"] not in attempted:
                                        candidates.append(candidate)
                    if not any(item["family"] == "cpu" for item in candidates):
                        report = self.detect_cache.get("cpu") or self._probe("cpu")
                        if report["devices"]:
                            candidates.append({"runtime": "cpu", "family": "cpu", "python": report["python"], "index": 0})
                if not candidates:
                    raise ValueError("没有可用的运行环境。")
                candidate = candidates[0]
                attempted.add(candidate["runtime"])
                if failed:
                    self.emit("rd:progress", {"phase": "fallback", "runtime": candidate["runtime"]})
                try:
                    result = self._worker_request(candidate, options, job["file"])
                except Exception as error:
                    if mode != "auto" or candidate["family"] == "cpu": raise
                    failed.append(candidate["runtime"])
                    for worker_key, worker in tuple(self.workers.items()):
                        if worker_key[0] == candidate["runtime"]:
                            try: worker["process"].kill()
                            except Exception: pass
                            self.workers.pop(worker_key, None)
                    continue
                if result.get("cancelled"):
                    return result
                if result.get("deviceError") and mode == "auto" and candidate["family"] != "cpu":
                    failed.append(candidate["runtime"])
                    self.detect_cache.pop(candidate["family"], None)
                    for worker_key, worker in tuple(self.workers.items()):
                        if worker_key[0] == candidate["runtime"]:
                            try: worker["process"].kill()
                            except Exception: pass
                            self.workers.pop(worker_key, None)
                    continue
                if result.get("timing"):
                    result["timing"]["fallback_from"] = failed
                return result
        finally:
            try: job["file"].unlink(missing_ok=True)
            except OSError: pass
            with self.lock:
                self.active_job = None

    def weights_status(self):
        python = next((self.python(folder) for folder in ENVIRONMENTS["cpu"] if self.python(folder)), None)
        if not python:
            raise ValueError("请先运行 install_requirements_and_test_environment.cmd 安装运行环境。")
        result = subprocess.run([str(python), "-B", str(self.backend / "runtime_device.py"), "--weights-status"],
            cwd=self.model_root, capture_output=True, text=True, timeout=30,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try: return json.loads(result.stdout.strip().splitlines()[-1]).get("ready") is True
        except Exception as error: raise ValueError("无法检查本地模型文件，请重启工作台后重试。") from error

    def download_weights(self):
        with self.lock:
            if self.active_job: raise ValueError("请等待本次生成完成后再下载。")
            if self.active_download: raise ValueError("模型文件正在下载，请等待下载完成。")
            python = next((self.python(folder) for folder in ENVIRONMENTS["cpu"] if self.python(folder)), None)
            if not python: raise ValueError("请先安装 CPU 运行环境。")
            env = {**os.environ, "HF_HOME": str(self.model_root / ".hf-cache"), "HF_ENDPOINT": "https://huggingface.co",
                   "HF_HUB_OFFLINE": "0", "TRANSFORMERS_OFFLINE": "0", "HF_HUB_DISABLE_PROGRESS_BARS": "1",
                   "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}
            process = subprocess.Popen([str(python), "-B", str(self.backend / "runtime_device.py"), "--weights-progress"],
                cwd=self.model_root, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8",
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), env=env)
            bind_worker_to_job(process)
            threading.Thread(target=process.stderr.read, daemon=True).start()
            download = {"process": process, "cancelled": False}
            self.active_download = download
        try:
            reused = False
            for line in process.stdout:
                try: message = json.loads(line)
                except Exception: continue
                if message.get("phase") in ("model", "encoder"):
                    self.emit("rd:weights-progress", message["phase"])
                if message.get("reused"): reused = True
            code = process.wait()
            if download["cancelled"]: return {"cancelled": True}
            if code: raise ValueError("模型下载失败，请检查网络和磁盘空间后重试。")
            return {"complete": True, "reused": reused}
        finally:
            with self.lock: self.active_download = None

    def recent(self):
        def names(folder):
            try: return {path.name for path in folder.iterdir() if path.is_file() and re.fullmatch(r"rd-flow-[a-z0-9-]+\.png", path.name)}
            except FileNotFoundError: return set()
        favorites = names(self.favorites)
        all_names = names(self.output) | favorites
        return [{"name": name, "favorite": name in favorites} for name in sorted(all_names, reverse=True)]

    def locate(self, name):
        if not isinstance(name, str) or not re.fullmatch(r"rd-flow-[a-z0-9-]+\.png", name):
            raise ValueError("文件名无效。")
        for folder, favorite in ((self.favorites, True), (self.output, False)):
            file = folder / name
            if file.is_file(): return file, favorite
        raise ValueError("找不到原文件。")

    def inspect_png(self, name):
        file, _ = self.locate(name)
        if file.stat().st_size > 4_800_000: raise ValueError("请选择小于 4.8 MB 的 PNG。")
        data = file.read_bytes()
        from PIL import Image
        with Image.open(file) as image:
            if max(image.size) > 4096: raise ValueError("请选择宽高都不超过 4096 像素的 PNG。")
        parameters = None
        try:
            with Image.open(file) as image:
                raw = image.info.get("rd_flow")
            saved = json.loads(raw) if raw else None
            if isinstance(saved, dict):
                parameters = self.validate({"palette": None, **saved, "batch": 1})
        except Exception:
            pass
        return {"name": file.name, "png": "data:image/png;base64," + base64.b64encode(data).decode("ascii"),
                "parameters": parameters}

    @staticmethod
    def _png_bytes(payload, original_png=None):
        from PIL import Image, PngImagePlugin
        if isinstance(payload, str):
            if not payload.startswith("data:image/png;base64,"):
                raise ValueError("PNG 数据无效。")
            try: raw = base64.b64decode(payload.split(",", 1)[1], validate=True)
            except Exception as error: raise ValueError("PNG 数据无效。") from error
            opened = Image.open(__import__("io").BytesIO(raw))
            generation = opened.info.get("rd_flow")
            image = opened.convert("RGBA")
            metadata = None
            if generation:
                metadata = PngImagePlugin.PngInfo(); metadata.add_itxt("rd_flow", generation)
        elif isinstance(payload, dict):
            size, source_size = payload.get("size"), payload.get("sourceSize")
            pixels = payload.get("pixels")
            if size not in (512, 1024, 4096, 8192) or source_size not in (16, 32, 64) or not isinstance(pixels, dict):
                raise ValueError("导出尺寸或像素数据无效。")
            try: data = bytes(int(pixels[str(index)]) for index in range(source_size * source_size * 4))
            except Exception as error: raise ValueError("像素数据无效。") from error
            image = Image.frombytes("RGBA", (source_size, source_size), data).resize((size, size), Image.Resampling.NEAREST)
            metadata = None
        else:
            raise ValueError("PNG 数据无效。")
        if original_png:
            try:
                raw = base64.b64decode(original_png.split(",", 1)[1], validate=True)
                original = Image.open(__import__("io").BytesIO(raw))
                generation = original.info.get("rd_flow")
                if generation:
                    metadata = PngImagePlugin.PngInfo(); metadata.add_itxt("rd_flow", generation)
            except Exception as error: raise ValueError("未找到原图中的生成参数。") from error
        stream = __import__("io").BytesIO()
        image.save(stream, format="PNG", pnginfo=metadata)
        return stream.getvalue()

    def save_png(self, name, png, original_png=None):
        if not isinstance(name, str) or not re.fullmatch(r"rd-flow-[a-z0-9-]+\.png", name):
            raise ValueError("文件名无效。")
        data = self._png_bytes(png, original_png)
        return {"name": name, "data": base64.b64encode(data).decode("ascii")}

    @staticmethod
    def _endpoint(value):
        from urllib.parse import urlsplit
        if not isinstance(value, str) or len(value) > 1024: raise ValueError("请输入完整的 API 地址。")
        parsed = urlsplit(value)
        local = parsed.hostname in ("localhost", "127.0.0.1", "::1")
        if parsed.scheme != "https" and not (local and parsed.scheme == "http"):
            raise ValueError("远程 API 请使用 HTTPS。本机服务可以使用 HTTP。")
        if parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError("请填写 API 基础地址或 Chat Completions 地址，密钥单独填写。")
        path = parsed.path.rstrip("/")
        if not path.endswith("/chat/completions"): path = (path or "/v1") + "/chat/completions"
        return urlunparse((parsed.scheme, parsed.netloc, path, "", "", ""))

    @staticmethod
    def _protect_secret(secret, decrypt=False):
        if not secret: return ""
        if os.name != "nt": raise ValueError("系统密钥存储不可用。")
        import ctypes
        from ctypes import wintypes
        class Blob(ctypes.Structure):
            _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]
        source = base64.b64decode(secret) if decrypt else secret.encode("utf-8")
        buffer = (ctypes.c_ubyte * len(source)).from_buffer_copy(source)
        source_blob = Blob(len(source), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_ubyte)))
        output = Blob()
        crypt = ctypes.windll.crypt32
        crypt.CryptProtectData.argtypes = [ctypes.POINTER(Blob), wintypes.LPCWSTR, ctypes.POINTER(Blob),
            wintypes.LPVOID, wintypes.LPVOID, wintypes.DWORD, ctypes.POINTER(Blob)]
        crypt.CryptProtectData.restype = wintypes.BOOL
        crypt.CryptUnprotectData.argtypes = [ctypes.POINTER(Blob), ctypes.POINTER(wintypes.LPWSTR),
            ctypes.POINTER(Blob), wintypes.LPVOID, wintypes.LPVOID, wintypes.DWORD, ctypes.POINTER(Blob)]
        crypt.CryptUnprotectData.restype = wintypes.BOOL
        if decrypt:
            ok = crypt.CryptUnprotectData(ctypes.byref(source_blob), None, None, None, None, 1, ctypes.byref(output))
        else:
            ok = crypt.CryptProtectData(ctypes.byref(source_blob), "RD Flow Workbench", None, None, None, 1, ctypes.byref(output))
        if not ok: raise ValueError("无法读取已保存的 API 密钥，请在设置中重新填写并验证。")
        try:
            result = ctypes.string_at(output.pbData, output.cbData)
            return result.decode("utf-8") if decrypt else base64.b64encode(result).decode("ascii")
        finally:
            ctypes.windll.kernel32.LocalFree.argtypes = [wintypes.HLOCAL]
            ctypes.windll.kernel32.LocalFree.restype = wintypes.HLOCAL
            ctypes.windll.kernel32.LocalFree(output.pbData)

    def _read_assistant(self):
        if self.assistant_config is None:
            try: self.assistant_config = json.loads(self.assistant_file.read_text(encoding="utf-8"))
            except FileNotFoundError: self.assistant_config = {}
            except Exception as error: raise ValueError("无法读取提示词助手的连接设置。") from error
        return self.assistant_config

    @staticmethod
    def _api_request(url, key, body=None, timeout=30, stream=False):
        headers = {"Accept": "text/event-stream, application/json" if stream else "application/json"}
        if key: headers["Authorization"] = "Bearer " + key
        data = json.dumps(body).encode("utf-8") if body is not None else None
        if data is not None: headers["Content-Type"] = "application/json"
        request = Request(url, data=data, headers=headers)
        try: return urlopen(request, timeout=timeout)
        except Exception as error: raise ValueError("无法连接提示词 API，请检查地址、密钥和网络。") from error

    def assistant_models(self, draft):
        endpoint = self._endpoint((draft or {}).get("endpoint", ""))
        config = self._read_assistant()
        key = (draft or {}).get("apiKey", "").strip()
        if not key and config.get("endpoint") == endpoint and config.get("encryptedKey"):
            key = self._protect_secret(config["encryptedKey"], decrypt=True)
        models_url = endpoint.removesuffix("/chat/completions") + "/models"
        with self._api_request(models_url, key, timeout=20) as response:
            data = json.loads(response.read(8 * 1024 * 1024 + 1))
        ids = sorted({entry["id"] for entry in data.get("data", []) if isinstance(entry.get("id"), str)
                      and 0 < len(entry["id"]) <= 256}, key=str.casefold)
        return ids

    def assistant_connect(self, draft):
        endpoint = self._endpoint((draft or {}).get("endpoint", ""))
        model = (draft or {}).get("model", "").strip()
        if not model or len(model) > 256: raise ValueError("请从列表中选择一个模型。")
        config = self._read_assistant()
        key = (draft or {}).get("apiKey", "").strip()
        if not key and config.get("endpoint") == endpoint and config.get("encryptedKey"):
            key = self._protect_secret(config["encryptedKey"], decrypt=True)
        with self._api_request(endpoint, key, {"model": model, "messages": [{"role": "user", "content": "Reply only with OK."}]}, timeout=90) as response:
            json.loads(response.read(512 * 1024 + 1))
        encrypted = self._protect_secret(key) if key else ""
        next_config = {"endpoint": endpoint, "model": model, "encryptedKey": encrypted}
        self.user_data.mkdir(parents=True, exist_ok=True)
        temporary = self.assistant_file.with_suffix(".tmp")
        temporary.write_text(json.dumps(next_config), encoding="utf-8")
        temporary.replace(self.assistant_file)
        self.assistant_config = next_config
        return self._assistant_summary()

    def _assistant_summary(self):
        config = self._read_assistant()
        return {"endpoint": config.get("endpoint", ""), "model": config.get("model", ""),
                "hasKey": bool(config.get("encryptedKey")), "connected": bool(config.get("endpoint") and config.get("model"))}

    def _assistant_stream(self, body, request_id, content_type="content"):
        config = self._read_assistant()
        key = self._protect_secret(config.get("encryptedKey", ""), decrypt=True)
        content = ""
        reasoning = ""
        with self._api_request(config["endpoint"], key, body, timeout=180, stream=True) as response:
            for raw in response:
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:"): continue
                data = line[5:].strip()
                if data == "[DONE]": break
                try: packet = json.loads(data)
                except Exception: continue
                delta = packet.get("choices", [{}])[0].get("delta", {})
                for field in ("reasoning_content", "reasoning"):
                    value = delta.get(field)
                    if isinstance(value, str) and value and len(reasoning) < 32000:
                        reasoning += value
                        self.emit("rd:assistant-stream", {"requestId": request_id, "type": "reasoning", "text": value})
                value = delta.get("content")
                if isinstance(value, str) and value:
                    content += value
                    self.emit("rd:assistant-stream", {"requestId": request_id, "type": content_type, "text": value})
        return content, reasoning

    @staticmethod
    def _caption_rules(max_chars):
        return [f"Write complete present-tense English sentences. Aim for 120–200 words when useful, with a hard limit of {max_chars} characters including spaces.",
            "Describe the main subject, its parts from top to bottom, pose or action and facing direction, viewpoint and framing, any visible surroundings, then outlines, shading, light direction and colors.",
            "Keep the requested subject, action and viewpoint. Use concrete shapes, sizes, color names and positions. Add visible details without introducing unrelated objects. Omit generation settings.",
            "Avoid medium labels, resolution, keyword lists, hedging and negative prompts. Express corrections through what should appear without naming unwanted objects."]

    def assistant_prompt(self, input_data):
        data = input_data or {}
        request = data.get("request", "")
        history = data.get("history", [])
        context = data.get("context", {})
        preview_language = str(data.get("previewLanguage", "")).strip()
        effort = data.get("reasoningEffort", "off")
        request_id = data.get("requestId")
        if (not isinstance(request, str) or not request.strip() or len(request) > 2000 or not isinstance(history, list) or
            len(history) > 6 or effort not in ("off", "low", "medium", "high") or not isinstance(request_id, int)):
            raise ValueError("提示词助手收到的参数无效。")
        config = self._read_assistant()
        if not self._assistant_summary()["connected"]: raise ValueError("请先在设置中验证 API 连接。")
        rules = self._caption_rules(MAX_PROMPT)
        if context.get("transparent") is True: rules.append("For an isolated subject, describe clear margins unless the brief requests a close-up or crop.")
        colors = context.get("palette")
        if isinstance(colors, list) and colors:
            rules.append("Describe only these colors by name: " + ", ".join("#" + str(color) for color in colors) + ".")
        if context.get("size") in (16, 32): rules.append("Keep shapes simple and readable without mentioning the dimensions.")
        output = ('Return exactly {"english":"<complete English caption>","preview":"<complete translation in the requested language>"}. Both fields are required. Translate the same caption into ' + json.dumps(preview_language, ensure_ascii=False) + '.') if preview_language else 'Return exactly {"english":"<complete English caption>"}.'
        system = "Write an RD Flow 64 caption from the latest visual brief. Use earlier drafts as reference, and apply the latest changes.\n" + "\n".join(rules + [output])
        body = {"model": config["model"], "stream": True, "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": json.dumps({"previousDrafts": history, "latestBrief": request.strip()}, ensure_ascii=False)}]}
        host = urlparse(config["endpoint"]).hostname
        enabled = effort != "off"
        if host == "openrouter.ai": body["reasoning"] = {"effort": effort} if enabled else {"enabled": False, "exclude": True}
        elif host == "api.deepseek.com":
            body["thinking"] = {"type": "enabled" if enabled else "disabled"}
            if enabled: body["reasoning_effort"] = {"low": "low", "medium": "high", "high": "max"}[effort]
        elif host in ("api.siliconflow.cn", "api.siliconflow.com") or re.match(r"dashscope[^.]*\.aliyuncs\.com$", host or ""):
            body["enable_thinking"] = enabled
            if enabled: body["thinking_budget"] = {"low": 1024, "medium": 4096, "high": 8192}[effort]
        elif enabled: body["reasoning_effort"] = effort
        content, reasoning = self._assistant_stream(body, request_id)
        try:
            fields = json.loads(re.sub(r"^```(?:json)?\s*|\s*```$", "", content.strip(), flags=re.I))
        except Exception:
            match = re.search(r'"english"\s*:\s*"((?:[^"\\]|\\.)*)', content)
            fields = {"english": json.loads('"' + match.group(1) + '"')} if match else {}
        english = fields.get("english", "").strip() if isinstance(fields.get("english"), str) else ""
        preview = fields.get("preview", "").strip() if isinstance(fields.get("preview"), str) else ""
        if not re.search(r"[a-z]{2}", english, re.I): raise ValueError("本次没有收到可插入的英文提示词，请重试。")
        if len(english) > MAX_PROMPT: raise ValueError(f"英文提示词超过 {MAX_PROMPT} 字，请重试或要求助手精简描述。")
        notices = []
        if preview_language and not preview:
            self.emit("rd:assistant-stream", {"requestId": request_id, "type": "preview-start", "text": ""})
            translation = {"model": config["model"], "stream": True, "messages": [
                {"role": "system", "content": "Translate the caption into the requested language. Return only the translation as plain text, preserving all visual details."},
                {"role": "user", "content": json.dumps({"language": preview_language, "caption": english}, ensure_ascii=False)}]}
            try:
                translated, _ = self._assistant_stream(translation, request_id, "preview")
                preview = translated.strip()
            except Exception: pass
        if preview_language and not preview: notices.append("本次未收到完整的母语预览。")
        return {"english": english, "preview": preview, "reasoning": reasoning,
                "reasoningSummary": False, "notice": "".join(notices)}

    def history_action(self, data):
        action, names = data.get("action"), data.get("names")
        if action not in ("favorite", "unfavorite", "trash", "copy", "move") or not isinstance(names, list) or not names:
            raise ValueError("无效的图库操作。")
        result = {"changed": [], "protected": 0, "failed": [], "canceled": False}
        unique_names = set(names)
        if action == "trash" and (data.get("confirm") is True or len(unique_names) > 1):
            if not self._confirm_delete(len(unique_names)): return {**result, "canceled": True}
        destination = None
        if action in ("copy", "move"):
            destination = self._pick_folder("选择另存位置" if action == "copy" else "选择移动位置")
            if not destination: return {**result, "canceled": True}
            dest = Path(destination).resolve()
            managed = [self.output.resolve(), self.favorites.resolve()]
            if any(dest == folder for folder in managed):
                raise ValueError("请选择图库以外的文件夹。")
        else:
            destination = self.favorites if action == "favorite" else self.output
            if action in ("favorite", "unfavorite"): destination.mkdir(parents=True, exist_ok=True)
        for name in dict.fromkeys(names):
            try:
                source, favorite = self.locate(name)
                if favorite and action in ("trash", "move"):
                    result["protected"] += 1
                    continue
                if action == "favorite" and favorite or action == "unfavorite" and not favorite:
                    continue
                if action == "trash":
                    self._recycle(source)
                else:
                    target_dir = Path(destination)
                    target_dir.mkdir(parents=True, exist_ok=True)
                    target = target_dir / source.name
                    i = 1
                    while target.exists():
                        target = target_dir / f"{source.stem}-copy-{i}.png"; i += 1
                    shutil.copy2(source, target)
                    if action != "copy": source.unlink()
                result["changed"].append(name)
            except Exception as error:
                result["failed"].append({"name": name, "reason": str(error)})
        return result

    @staticmethod
    def _pick_folder(title):
        script = ("Add-Type -AssemblyName System.Windows.Forms; $d=New-Object Windows.Forms.FolderBrowserDialog; "
                  f"$d.Description='{title}'; if($d.ShowDialog() -eq 'OK'){{$d.SelectedPath}}")
        powershell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe"
        try:
            result = subprocess.run([str(powershell), "-NoProfile", "-STA", "-Command", script], capture_output=True,
                text=True, timeout=300, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            return result.stdout.strip()
        except Exception: return ""

    @staticmethod
    def _confirm_delete(count):
        message = f"将 {count} 张图片移至回收站？"
        script = ("Add-Type -AssemblyName System.Windows.Forms; "
                  f"$r=[Windows.Forms.MessageBox]::Show('{message}','删除所选图片',"
                  "[Windows.Forms.MessageBoxButtons]::YesNo,[Windows.Forms.MessageBoxIcon]::Question); "
                  "if($r -eq [Windows.Forms.DialogResult]::Yes){exit 0}else{exit 1}")
        powershell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe"
        try:
            result = subprocess.run([str(powershell), "-NoProfile", "-STA", "-Command", script], timeout=300,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            return result.returncode == 0
        except Exception: return False

    @staticmethod
    def _recycle(file):
        import ctypes
        from ctypes import wintypes
        class SHFILEOPSTRUCTW(ctypes.Structure):
            _fields_ = [("hwnd", wintypes.HWND), ("wFunc", wintypes.UINT), ("pFrom", wintypes.LPCWSTR),
                ("pTo", wintypes.LPCWSTR), ("fFlags", wintypes.WORD), ("fAnyOperationsAborted", wintypes.BOOL),
                ("hNameMappings", wintypes.LPVOID), ("lpszProgressTitle", wintypes.LPCWSTR)]
        source = ctypes.create_unicode_buffer(str(file) + "\0")
        op = SHFILEOPSTRUCTW(None, 3, ctypes.cast(source, wintypes.LPCWSTR), None,
            0x0040 | 0x0010 | 0x0004, False, None, None)
        result = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
        if result or op.fAnyOperationsAborted: raise OSError("无法将图片移至回收站。")

    def dispatch(self, channel, args):
        arg = args[0] if args else None
        if channel == "rd:runtime-info": return self.installed()
        if channel == "rd:probe-runtimes": return self.probe_runtimes()
        if channel == "rd:weights-status": return self.weights_status()
        if channel == "rd:download-weights": return self.download_weights()
        if channel == "rd:cancel-weights-download":
            if self.active_download:
                self.active_download["cancelled"] = True
                self.active_download["process"].terminate()
            return None
        if channel == "rd:generate": return self.generate(arg or {})
        if channel == "rd:cancel":
            with self.lock:
                if not self.active_job: return False
                self.active_job["cancel"] = True
                self.active_job["file"].parent.mkdir(parents=True, exist_ok=True)
                self.active_job["file"].touch()
                return True
        if channel == "rd:recent": return self.recent()
        if channel == "rd:inspect-png": return self.inspect_png(arg)
        if channel == "rd:history-action": return self.history_action(arg or {})
        if channel == "rd:save": return self.save_png(*args)
        if channel == "rd:open-output":
            folder = self.favorites if arg is True else self.output
            folder.mkdir(parents=True, exist_ok=True)
            os.startfile(str(folder))
            return None
        if channel == "rd:copy-caption-instructions": return None
        if channel == "rd:assistant-config": return self._assistant_summary()
        if channel == "rd:assistant-models": return self.assistant_models(arg)
        if channel == "rd:assistant-connect": return self.assistant_connect(arg)
        if channel == "rd:assistant-disconnect":
            self.assistant_file.unlink(missing_ok=True); self.assistant_config = {}
            return self._assistant_summary()
        if channel == "rd:assistant-prompt": return self.assistant_prompt(arg)
        if channel == "rd:update-status":
            if self.update_auto and self.update_state in ("idle", "offline"):
                threading.Thread(target=self.update_check, daemon=True).start()
            return self.update_snapshot()
        if channel == "rd:update-check": return self.update_check()
        if channel == "rd:update-download": return self.update_download()
        if channel == "rd:update-install": return self.update_install()
        if channel == "rd:update-releases":
            webbrowser.open("https://github.com/Aves0607/rd-flow-workbench/releases")
            return self.update_snapshot()
        if channel == "rd:update-preferences":
            if isinstance(arg, bool):
                self.update_auto = arg
                self.update_store.mkdir(parents=True, exist_ok=True)
                self.update_preferences.write_text(json.dumps({"autoCheck": arg}), encoding="utf-8")
                self.emit("rd:update-status-changed", self.update_snapshot())
                if arg and self.update_state in ("idle", "offline"):
                    threading.Thread(target=self.update_check, daemon=True).start()
            return self.update_snapshot()
        raise ValueError("不支持的工作台操作。")


class RequestHandler(BaseHTTPRequestHandler):
    server_version = "RD Flow Local Service"
    protocol_version = "HTTP/1.1"

    @property
    def app(self): return self.server.app

    @property
    def token(self): return self.server.token

    @property
    def origin(self): return f"http://127.0.0.1:{self.server.server_port}"

    def log_message(self, _format, *_args): pass

    def _authorized(self):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        return (self.client_address[0] in ("127.0.0.1", "::1") and
                (self.headers.get("X-RD-Flow-Token") == self.token or query.get("token", [None])[0] == self.token))

    def _json(self, status, value):
        data = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers(); self.wfile.write(data)

    def _body(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length > 8 * 1024 * 1024: raise ValueError("请求内容过大。")
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/":
            self.send_response(302); self.send_header("Location", "/src/index.html?token=" + self.token)
            self.send_header("Content-Length", "0"); self.end_headers(); return
        if parsed.path == "/api/health":
            if not self._authorized(): self.send_error(401); return
            self._json(200, {"ready": True, "version": self.app.version}); return
        if parsed.path == "/api/events":
            if not self._authorized(): self.send_error(401); return
            client = queue.Queue(maxsize=256)
            with self.app.lock: self.app.event_clients.add(client)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache, no-transform")
            self.send_header("Connection", "keep-alive"); self.end_headers()
            try:
                self.wfile.write(b": connected\n\n"); self.wfile.flush()
                while not self.app.shutting_down.is_set():
                    try: channel, data = client.get(timeout=20)
                    except queue.Empty:
                        self.wfile.write(b": keep-alive\n\n"); self.wfile.flush(); continue
                    self.wfile.write(f"event: {channel}\ndata: {data}\n\n".encode("utf-8")); self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError): pass
            finally:
                with self.app.lock: self.app.event_clients.discard(client)
            return
        if parsed.path.startswith("/api/"): self.send_error(404); return
        relative = unquote(parsed.path).lstrip("/")
        allowed = relative.startswith("src/") or relative.startswith("assets/icons/") or relative == "node_modules/lucide/dist/umd/lucide.min.js"
        if not allowed or ".." in Path(relative).parts: self.send_error(404); return
        file = (self.app.app_root / relative).resolve()
        try:
            file.relative_to(self.app.app_root)
            data = file.read_bytes()
        except (ValueError, FileNotFoundError): self.send_error(404); return
        content_type = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
        if file.suffix in (".html", ".js", ".css"): content_type += "; charset=utf-8"
        self.send_response(200); self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data))); self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; form-action 'none'; base-uri 'none'; object-src 'none'")
        self.end_headers(); self.wfile.write(data)

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path not in ("/api/client-ready", "/api/shutdown", "/api/invoke", "/api/send"):
            self.send_error(404); return
        if not self._authorized() or (self.headers.get("Origin") and self.headers["Origin"] != self.origin):
            self._json(403, {"error": "无效的本机请求。"}); return
        if parsed.path == "/api/client-ready":
            marker = getattr(self.server, "ready_file", None)
            if marker: Path(str(marker) + ".client").write_text("ready", encoding="utf-8")
            self._json(200, {"ready": True}); return
        if parsed.path == "/api/shutdown":
            self._json(200, {"stopping": True}); self.app.shutting_down.set()
            threading.Thread(target=self.server.shutdown, daemon=True).start(); return
        try:
            body = self._body()
            if parsed.path == "/api/send":
                channel = body.get("channel")
                if channel == "rd:theme": return self._json(200, {"ok": True})
                if channel == "rd:language": return self._json(200, {"ok": True})
                raise ValueError("不支持的工作台操作。")
            channel = body.get("channel")
            if not isinstance(channel, str) or not channel.startswith("rd:"): raise ValueError("不支持的工作台操作。")
            result = self.app.dispatch(channel, body.get("args") if isinstance(body.get("args"), list) else [])
            self._json(200, {"result": result})
        except Exception as error:
            self._json(400, {"error": str(error) or "工作台操作失败。"})


def _console_attached() -> bool:
    """True only when this process was started with a real console window.

    The WebUI launch mode shows the backend in a console so the user can stop
    it by closing that window. The hidden and WebView2 modes get no console,
    where stdout is not a terminal.
    """
    try:
        return bool(sys.stdout) and sys.stdout.isatty()
    except (AttributeError, ValueError, OSError):
        return False


def _set_console_title(title: str) -> None:
    try:
        import ctypes
        ctypes.windll.kernel32.SetConsoleTitleW(title)
    except Exception:
        pass


def _purge_stale_ready_files(target: Path) -> None:
    """Remove ready files left by sessions that ended without cleanup.

    Closing the visible console ends this process without running the shutdown
    path, so that session's ready file stays on disk. Left alone they pile up
    one pair per launch.
    """
    cutoff = time.time() - 86400
    for stale in target.parent.glob("*.json"):
        if stale.name == target.name:
            continue
        try:
            if stale.stat().st_mtime >= cutoff:
                continue
            stale.unlink(missing_ok=True)
            Path(str(stale) + ".client").unlink(missing_ok=True)
        except OSError:
            pass


CONSOLE_TITLE = "RD Flow 64 Backend"


def main():
    args = dict(zip(sys.argv[1::2], sys.argv[2::2]))
    app_root = Path(args["--app-root"])
    model_root = Path(args["--model-root"])
    app = Workbench(app_root, model_root)
    token = args.get("--token") or secrets.token_hex(32)
    requested_port = int(args.get("--port", "0"))
    server = ThreadingHTTPServer(("127.0.0.1", requested_port), RequestHandler)
    server.daemon_threads = True
    server.app = app
    app.server = server
    server.token = token
    server.ready_file = args.get("--ready-file")
    port = server.server_port
    ready = {"port": port, "token": token, "url": f"http://127.0.0.1:{port}/src/index.html?token={token}"}
    if server.ready_file:
        target = Path(server.ready_file); target.parent.mkdir(parents=True, exist_ok=True)
        _purge_stale_ready_files(target)
        target.write_text(json.dumps(ready), encoding="utf-8")
    console_attached = _console_attached()
    if console_attached:
        _set_console_title(CONSOLE_TITLE)
        print(f"Address  http://127.0.0.1:{port}/", flush=True)
    app.start_update_monitor()
    try: server.serve_forever(poll_interval=0.25)
    finally:
        app.shutting_down.set()
        for worker in app.workers.values():
            try: worker["process"].terminate()
            except Exception: pass
        server.server_close()
        if server.ready_file:
            try: Path(server.ready_file).unlink(missing_ok=True)
            except OSError: pass
        if console_attached:
            print("", flush=True)
            print("Service stopped.", flush=True)


if __name__ == "__main__":
    main()
