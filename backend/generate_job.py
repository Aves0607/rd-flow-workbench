import base64
import io
import json
from pathlib import Path
import sys
import time
from datetime import datetime
from uuid import uuid4
from contextlib import contextmanager
from dataclasses import replace
from unittest.mock import patch
from runtime_device import (
    MODEL_WEIGHTS, DeviceUnavailable, activate_device, configure_environment, resolve_weights, supports_native_bf16,
)


MIN_GPU_ENCODER_MEMORY = 10 * 1024 ** 3


class JobInterrupted(Exception):
    pass


class PromptTooLong(Exception):
    pass


def write_message(kind, payload):
    print(f"RD_{kind} " + json.dumps(payload), flush=True)


def check_cancel(cancelled):
    if cancelled is not None and cancelled.is_file():
        raise JobInterrupted()


def load_pipeline(root, runtime, device_index=0, text_device="cpu"):
    configure_environment(root)
    snapshot = resolve_weights(root)
    if snapshot is None:
        raise ValueError("模型文件缺失，请在设置的模型配置中点击下载模型文件。")
    import torch
    from rdflow import Pipeline

    device, precision, device_name = activate_device(torch, runtime, device_index)
    encoder_dir = snapshot / "text_encoder"
    # The upstream loader accepts local drawing weights, but resolves the encoder internally.
    with patch("rdflow.text._snapshot", return_value=encoder_dir):
        pipe = Pipeline.load(str(snapshot / MODEL_WEIGHTS), text_device="cpu", model_device=device, precision=precision)
    pipe.workbench_encoder_dir = encoder_dir
    pipe.workbench_device_name = device_name
    if device == "xpu":
        from rdflow import flow
        if precision == "bf16":
            pipe._autocast = lambda: torch.autocast("xpu", dtype=torch.bfloat16)
        # Index the small palette guess on CPU to avoid an XPU allocation error.
        original = getattr(flow.extract_palette, "_workbench_original", flow.extract_palette)
        def extract_on_cpu(guess, **kwargs):
            return original(guess.cpu(), **kwargs)
        extract_on_cpu._workbench_original = original
        flow.extract_palette = extract_on_cpu
    pipe.workbench_encoder_fallback = False
    if text_device == "auto":
        enable_gpu_encoder(pipe, torch, runtime, device_index)
    return pipe


def device_failure(error, runtime, phase):
    if runtime == "cpu" or phase == "save":
        return False
    if isinstance(error, (DeviceUnavailable, MemoryError)):
        return True
    if not isinstance(error, (RuntimeError, OSError)):
        return False
    message = str(error).lower()
    return any(marker in message for marker in (
        "cuda error", "cuda out of memory", "out of memory", "could not allocate",
        "cublas", "cudnn", "device-side assert", "device lost", "hip error", "hip out of memory",
        "miopen", "rocblas", "xpu", "sycl", "level_zero", "no kernel image", "no available kernel",
        "invalid device function", "torch not compiled", "not implemented for",
    ))


def enable_gpu_encoder(pipe, torch, runtime, index):
    family = runtime.split("-", 1)[0]
    if family == "xpu":
        backend = torch.xpu
    elif family == "cuda" and supports_native_bf16(torch.cuda):
        backend = torch.cuda
    else:
        return
    if backend.get_device_properties(index).total_memory < MIN_GPU_ENCODER_MEMORY:
        return

    device = torch.device(pipe.placement.model_device)
    try:
        # The CPU loader memory-maps the weights before moving them to the GPU.
        pipe.text.to(device)
        backend.synchronize()
    except (RuntimeError, OSError, MemoryError) as error:
        if not device_failure(error, runtime, "load"):
            raise
    else:
        pipe.text.device = device
        pipe.placement = replace(pipe.placement, text_device=device.type)
        # Finish GPU encoding before the pipeline starts its drawing timer.
        def finish_encoding(_module, _inputs, _output):
            backend.synchronize()
        pipe.text.register_forward_hook(finish_encoding)
        return
    restore_cpu_encoder(pipe)


def restore_cpu_encoder(pipe):
    import torch
    from rdflow.text import TextEncoder

    pipe._prompts.clear()
    pipe.text = None
    backend = torch.xpu if pipe.placement.model_device == "xpu" else torch.cuda
    backend.empty_cache()
    with patch("rdflow.text._snapshot", return_value=pipe.workbench_encoder_dir):
        pipe.text = TextEncoder("cpu")
    pipe.placement = replace(pipe.placement, text_device="cpu")
    pipe.workbench_encoder_fallback = True


def canvas_bounds(size):
    if size == 64:
        return None
    if size not in (16, 32):
        raise ValueError("画布尺寸必须为 16、32 或 64。")
    margin = (64 - size) // 2
    return margin, margin, margin + size, margin + size


@contextmanager
def constrain_generation(pipe, silhouette, bounds, transparent):
    if silhouette is None and bounds is None:
        yield
        return
    import torch
    device = pipe.placement.model_device
    if silhouette is not None:
        inside = torch.tensor([char == "1" for char in silhouette], device=device).reshape(64, 64)
    else:
        left, top, right, bottom = bounds
        inside = torch.zeros((64, 64), dtype=torch.bool, device=device)
        inside[top:bottom, left:right] = True
    lock_foreground = silhouette is not None or not transparent
    outside = ~inside
    original_pointer = pipe.model.pointer_logits

    def lock_prediction(module, inputs, outputs):
        pixels, features = outputs
        pixels = pixels.clone()
        pixels[..., :3].masked_fill_(outside[..., None], 0)
        pixels[..., 3].masked_fill_(outside, -1)
        if lock_foreground:
            pixels[..., 3].masked_fill_(inside, 1)
        return pixels, features

    def lock_pointer(*args, **kwargs):
        logits = original_pointer(*args, **kwargs)
        if lock_foreground:
            logits[..., 0].masked_fill_(inside.flatten(), float("-inf"))
        logits[..., 1:].masked_fill_(outside.reshape(-1, 1), float("-inf"))
        return logits

    hook = pipe.model.register_forward_hook(lock_prediction)
    pipe.model.pointer_logits = lock_pointer
    try:
        yield
    finally:
        hook.remove()
        del pipe.model.pointer_logits


def generate(root, pipe, options, started, cpu_start, load_seconds, reused, progress, cancelled):
    from rdflow.text import TEXT_LEN

    progress("prompt")
    prompt = options["prompt"]
    token_count = len(pipe.text.tok(prompt, truncation=False, verbose=False)["input_ids"])
    if token_count > TEXT_LEN:
        raise PromptTooLong("这段提示词超出模型能完整读取的长度，请缩短描述后再生成。")
    check_cancel(cancelled)
    size = options.get("canvasSize", 64)
    bounds = canvas_bounds(size)
    mask = options.get("silhouette")
    if mask is not None and bounds is not None:
        raise ValueError("剪影上色使用 64 × 64 画布。")
    step = 0

    def before_step(_model, _inputs):
        nonlocal step
        check_cancel(cancelled)
        step += 1
        progress("sample", step=step, steps=options["steps"])

    hook = pipe.model.register_forward_pre_hook(before_step)
    try:
        with constrain_generation(pipe, mask, bounds, options["transparent"]):
            images = pipe(
                prompt, n=options["batch"], seed=options["seed"], steps=options["steps"],
                guidance=options["guidance"], palette=options["palette"], transparent=options["transparent"],
            )
    finally:
        hook.remove()
    check_cancel(cancelled)
    if mask is not None:
        expected_alpha = bytes(255 if char == "1" else 0 for char in mask)
        if any(image.getchannel("A").tobytes() != expected_alpha for image in images):
            raise ValueError("生成图像与输入剪影不匹配。")
    if bounds is not None:
        images = [image.crop(bounds) for image in images]
    from PIL.PngImagePlugin import PngInfo

    progress("save")
    folder = root / "outputs" / "workbench"
    batch_id = f"{datetime.now():%Y%m%d-%H%M%S-%f}-{uuid4().hex[:8]}"
    precision = "BF16" if str(pipe.placement.model_dtype) == "torch.bfloat16" else "FP32"
    family = options.get("runtime", "cpu").split("-", 1)[0]
    timing = dict(pipe.timings, elapsed_s=round(time.perf_counter() - started, 2),
                  cpu_s=round(time.process_time() - cpu_start, 2), device=family.upper(),
                  device_name=pipe.workbench_device_name,
                  precision=precision, load_s=round(load_seconds, 2), model_reused=reused,
                  prompt_tokens=token_count, text_device=pipe.placement.text_device,
                  text_fallback=pipe.workbench_encoder_fallback)
    results = []
    save_errors = []
    for index, (seed, image) in enumerate(zip(pipe.timings["seeds"], images), start=1):
        parameters = dict(options, seed=seed, batchSeed=options["seed"], batchIndex=index, timing=timing)
        metadata = PngInfo()
        metadata.add_itxt("rd_flow", json.dumps(parameters, ensure_ascii=False, separators=(",", ":")))
        stream = io.BytesIO()
        image.save(stream, format="PNG", pnginfo=metadata)
        png = stream.getvalue()
        file = folder / f"rd-flow-{batch_id}-{index:02d}-{seed}.png"
        staged = None
        saved_file = None
        try:
            folder.mkdir(parents=True, exist_ok=True)
            staged = file.with_suffix(".tmp")
            with staged.open("xb") as output:
                output.write(png)
            staged.replace(file)
            saved_file = str(file)
        except OSError as error:
            save_errors.append({"seed": seed, "message": str(error)})
            if staged is not None:
                try:
                    staged.unlink(missing_ok=True)
                except OSError:
                    pass
        results.append({"seed": seed, "file": saved_file,
                        "png": "data:image/png;base64," + base64.b64encode(png).decode("ascii")})
    return {"images": results, "timing": timing, "folder": str(folder), "saveErrors": save_errors}


def main():
    root = Path.cwd()
    configure_environment(root)
    serve = len(sys.argv) > 1 and sys.argv[1] == "--serve"
    runtime = sys.argv[2] if serve else None
    device_index = int(sys.argv[3]) if serve and len(sys.argv) > 3 else 0
    requests = sys.stdin if serve else [sys.stdin.read()]
    phase = None

    def progress(current_phase, **details):
        nonlocal phase
        phase = current_phase
        if serve:
            write_message("PROGRESS", dict(phase=phase, **details))

    pipe = None
    loaded_text_device = None
    for line in requests:
        phase = None
        started = time.perf_counter()
        cpu_start = time.process_time()
        options = json.loads(line)
        cancel_file = options.pop("_cancelFile", None) if serve else None
        cancelled = Path(cancel_file) if cancel_file else None
        requested_runtime = options.get("runtime", "cpu")
        requested_text_device = options.get("textDevice", "cpu")
        if serve and requested_runtime != runtime:
            raise ValueError("运行配置与当前生成进程不一致。")
        reused = pipe is not None and loaded_text_device == requested_text_device
        load_seconds = 0
        try:
            check_cancel(cancelled)
            if not reused:
                progress("load")
                pipe = None
                pipe = load_pipeline(root, requested_runtime, device_index, requested_text_device)
                loaded_text_device = requested_text_device
                load_seconds = time.perf_counter() - started
            check_cancel(cancelled)
            try:
                result = generate(root, pipe, options, started, cpu_start, load_seconds, reused, progress, cancelled)
            except (RuntimeError, OSError, MemoryError) as error:
                if pipe.placement.text_device == "cpu" or not device_failure(error, requested_runtime, phase):
                    raise
                retry_on_cpu = True
            else:
                retry_on_cpu = False
            if retry_on_cpu:
                check_cancel(cancelled)
                progress("load")
                fallback_start = time.perf_counter()
                restore_cpu_encoder(pipe)
                load_seconds += time.perf_counter() - fallback_start
                result = generate(root, pipe, options, started, cpu_start, load_seconds, False, progress, cancelled)
        except (PromptTooLong, JobInterrupted) as error:
            if not serve:
                raise
            result = {"error": str(error), "cancelled": isinstance(error, JobInterrupted)}
        except Exception as error:
            if not serve:
                raise
            failed_device = device_failure(error, requested_runtime, phase)
            result = {"error": str(error) or type(error).__name__, "deviceError": failed_device}
            if failed_device:
                pipe = None
        if serve:
            write_message("RESULT", result)
        else:
            print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
