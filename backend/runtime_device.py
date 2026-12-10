"""Resolve the PyTorch devices used by the workbench without loading model weights."""

import errno
import json
from pathlib import Path
import sys


class DeviceUnavailable(RuntimeError):
    pass


def configure_environment(root):
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))
    # The original Windows XPU install used the CPU environment for non-Torch
    # dependencies. Only reuse those wheels with the same Python ABI.
    if Path(sys.prefix).name.lower() != ".venv-xpu":
        return
    shared = root / ".venv"
    try:
        version = next(line.split("=", 1)[1].strip() for line in
                       (shared / "pyvenv.cfg").read_text(encoding="utf-8").splitlines()
                       if line.split("=", 1)[0].strip() == "version")
    except (OSError, StopIteration):
        return
    site = str(shared / "Lib" / "site-packages")
    if version.split(".")[:2] == [str(part) for part in sys.version_info[:2]] and site not in sys.path:
        sys.path.append(site)


def backend_for(torch, family):
    if family == "xpu":
        backend = getattr(torch, "xpu", None)
    elif family in ("cuda", "rocm"):
        if (family == "rocm" and not getattr(torch.version, "hip", None)) or (family == "cuda" and not torch.version.cuda):
            raise DeviceUnavailable("当前 PyTorch 环境和所选显卡后端不匹配。")
        backend = torch.cuda  # PyTorch uses the CUDA namespace for AMD HIP too.
    else:
        raise ValueError("不支持的运行配置。")
    if backend is None or not backend.is_available():
        raise DeviceUnavailable("PyTorch 未找到可用 GPU，请检查驱动和运行环境。")
    return backend


def supports_native_bf16(backend):
    try:
        return backend.is_bf16_supported(including_emulation=False)
    except TypeError:
        return backend.is_bf16_supported()
    except AttributeError:
        return False


def activate_device(torch, runtime, index):
    if runtime == "cpu":
        return "cpu", "fp32", None
    family, precision = runtime.split("-", 1)
    backend = backend_for(torch, family)
    if not 0 <= index < backend.device_count():
        raise DeviceUnavailable("所选 GPU 已不可用，请重新检测设备。")
    backend.set_device(index)
    if precision == "bf16" and not supports_native_bf16(backend):
        raise DeviceUnavailable("这块 GPU 不支持原生 BF16，请选择 FP32。")
    device = "xpu" if family == "xpu" else "cuda"
    return device, precision, backend.get_device_name(index)


def probe_device(torch, device, dtype):
    # An adapter can be listed even when its driver or packaged kernels cannot execute.
    value = torch.ones((1, 2, 8, 16), device=device, dtype=dtype)
    output = torch.nn.functional.scaled_dot_product_attention(value, value, value)
    if output.reshape(-1)[0].item() != 1:
        raise DeviceUnavailable("运行环境未通过 GPU 运算检测。")


def probe_runtime(family):
    import torch
    import huggingface_hub
    import numpy
    import PIL
    import safetensors
    import transformers

    if family == "cpu":
        probe_device(torch, "cpu", torch.float32)
        return {"devices": [{"name": "CPU", "index": 0, "fp32": True, "bf16": False}], "torch": torch.__version__}
    backend = backend_for(torch, family)
    devices = []
    last_error = None
    for index in range(backend.device_count()):
        try:
            backend.set_device(index)
            device = "xpu" if family == "xpu" else "cuda"
            probe_device(torch, device, torch.float32)
            info = {"name": backend.get_device_name(index), "index": index, "fp32": True, "bf16": False,
                    "memoryMiB": getattr(backend.get_device_properties(index), "total_memory", 0) // (1024 ** 2)}
            if family != "rocm":
                try:
                    if supports_native_bf16(backend):
                        probe_device(torch, device, torch.bfloat16)
                        info["bf16"] = True
                except (RuntimeError, OSError):
                    pass
            devices.append(info)
        except (RuntimeError, OSError) as error:
            last_error = error
    if not devices and last_error is not None:
        raise last_error
    return {"devices": devices, "torch": torch.__version__}


def complete_safetensors(file):
    try:
        with file.open("rb") as stream:
            header_size = int.from_bytes(stream.read(8), "little")
            if not 0 < header_size <= 16 * 1024 * 1024:
                return False
            header = json.loads(stream.read(header_size))
            data_size = max(tensor["data_offsets"][1] for name, tensor in header.items() if name != "__metadata__")
            return data_size > 0 and stream.seek(0, 2) == 8 + header_size + data_size
    except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError):
        return False


MODEL_WEIGHTS = "rd-flow-64.safetensors"


def resolve_weights(root):
    repo = root / ".hf-cache" / "hub" / "models--Retro-Diffusion--rd-flow-64"
    snapshots = repo / "snapshots"
    candidates = [root]
    try:
        ref = (repo / "refs" / "main").read_text(encoding="utf-8").strip()
        if len(ref) == 40 and all(char in "0123456789abcdef" for char in ref):
            candidates.append(snapshots / ref)
    except (OSError, UnicodeError):
        pass
    candidates.extend(snapshots.glob("*"))
    for candidate in dict.fromkeys(candidates):
        encoder = candidate / "text_encoder"
        required = (candidate / "config.json", encoder / "config.json",
                    encoder / "tokenizer_config.json", encoder / "tokenizer.json")
        try:
            if not all(file.is_file() and file.stat().st_size > 0 for file in required):
                continue
        except OSError:
            continue
        if complete_safetensors(candidate / MODEL_WEIGHTS) and complete_safetensors(encoder / "model.safetensors"):
            return candidate
    return None


def download_weights(report):
    root = Path.cwd()
    if resolve_weights(root):
        return True
    from rdflow.pipeline import _files
    from rdflow.text import _snapshot

    cache = str(root / ".hf-cache" / "hub")
    report("model")
    _files(None, cache)
    report("encoder")
    _snapshot(cache)
    if not resolve_weights(root):
        raise FileNotFoundError("The downloaded model snapshot is incomplete.")
    return False


def main():
    configure_environment(Path.cwd())
    command = sys.argv[1]
    stream_progress = command == "--weights-progress"
    try:
        if command == "--weights-status":
            print(json.dumps({"ready": resolve_weights(Path.cwd()) is not None}))
        elif stream_progress:
            reused = download_weights(lambda phase: print(json.dumps({"phase": phase}), flush=True))
            print(json.dumps({"reused": reused}), flush=True)
        elif command == "--weights":
            download_weights(lambda phase: print(f"Downloading {phase} files...", flush=True))
            print("Model weights are ready.")
        else:
            print(json.dumps(probe_runtime(command), ensure_ascii=True))
    except Exception as error:
        if stream_progress:
            if isinstance(error, ImportError):
                reason = "runtime"
            elif getattr(error, "errno", None) == errno.ENOSPC:
                reason = "space"
            elif isinstance(error, PermissionError):
                reason = "permission"
            else:
                reason = "download"
            print(json.dumps({"reason": reason}), flush=True)
            print(f"{type(error).__name__}: {error}", file=sys.stderr)
        else:
            print(json.dumps({"devices": [], "error": str(error)}, ensure_ascii=True))
        sys.exit(1)


if __name__ == "__main__":
    main()
