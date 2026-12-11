# Windows 生成环境

安装脚本默认复用工作台附近的官方源码，或在工作台目录旁下载官方源码到 `rd-flow-64`。若源码放在其他位置，将 `RD_FLOW_HOME` 设为包含 `rdflow\pipeline.py` 的目录，再从设置该变量的终端安装并启动。各运行环境共用推理源码目录下的 `.hf-cache`。

1. 双击 `install_requirements_and_test_environment.cmd` 开始自动安装。脚本复用已有的 64 位 Python 3.12 或 3.13，缺失时从 Python.org 下载。CPU 环境会独立安装。GPU 后端根据检测到的显卡安装，并实际执行一次张量运算验证。随后会实际启动检测 Electron、WebView2 和默认浏览器 WebUI，并将结果写入 `frontend-support.json`。
2. 脚本从官方 Hugging Face 仓库下载共享的绘图模型和文本编码器。首次权重下载约 6.8 GB，重试时会复用缓存。
3. 安装完成后，运行 `RD Flow 64 Launcher.exe` 选择 Electron、WebView2 或 WebUI。失败的前端会在列表里标出原因；也可直接运行 WebView2 或 WebUI 启动器。模型设备仍可在 **设置 → 模型配置** 中切换。若需只安装某个环境，可用安装脚本的 `-Backend` 参数，取值为 `cpu`、`cuda`、`cuda-legacy`、`xpu`、`rocm` 或 `weights`。

WebView2 和 WebUI 使用独立 Python 本机服务，不会启动 Electron。服务进程由 `.venv` CPU 环境运行，并通过已检测的 CPU/GPU Python 环境启动常驻推理 worker；服务只监听 `127.0.0.1`。安装器会分别启动服务、浏览器和 WebView2 页面验证连接，因此这两种前端不会因 Electron 初始化失败而一起不可用。

| 方案 | 运行环境目录 | 适用设备 |
| --- | --- | --- |
| CPU | `.venv` | 运行受支持的 Windows x64 PyTorch CPU 构建的电脑 |
| NVIDIA CUDA 13.0 | `.venv-cuda` | 驱动和架构支持 CUDA 13 PyTorch 的 NVIDIA GPU |
| NVIDIA CUDA 12.6 | `.venv-cuda-legacy` | 需要旧版 CUDA 的机器，例如部分 GTX 和 Volta 设备 |
| Intel XPU | `.venv-xpu` | PyTorch XPU 支持的 Intel Arc 和部分核显 |
| AMD ROCm 7.2.1 | `.venv-rocm` | AMD 兼容列表中的 Radeon 和 Ryzen AI 设备，限受支持的 Windows 11 版本。绘图使用 FP32 |

CUDA 13.0 和 12.6 可以同时安装。工作台会优先使用检测通过的 CUDA 环境。CPU 和 GPU 环境各自使用对应的 PyTorch，切换设备无需重复下载权重。未安装独立 CPU 环境时，工作台会尝试使用已装 GPU 环境中的 CPU 后端。

**提示词编码设备**可在模型配置中独立设置。自动模式会在设备报告至少 10 GiB 内存的 Intel XPU 或支持原生 BF16 的 NVIDIA CUDA 上尝试 GPU 编码。此数字是自动选择门槛，实际可用内存还受其他进程影响。GPU 编码失败时会改用 CPU，并保留当前绘图设备；也可以手动选 CPU 编码。GPU 编码需要额外加载约 6.2 GB 文本权重，第一次运行可能等得更久，后续新提示词通常更快。结果时间的提示会列出实际编码设备。

自动模式在某个 GPU 配置遇到显存或设备错误时会改用其他可用配置。对生成过程中已经进入保存阶段的任务，工作台不会自动重跑。自动模式跳过本次运行中失败的 GPU 配置，重新检测可以再次尝试。

硬件和驱动要求见 [PyTorch CUDA 安装版本](https://pytorch.org/get-started/previous-versions/)、[Intel XPU 安装文档](https://docs.pytorch.org/docs/stable/notes/get_start_xpu.html)、[AMD Radeon Windows 兼容列表](https://rocm.docs.amd.com/projects/radeon-ryzen/en/latest/docs/compatibility/compatibilityrad/windows/windows_compatibility.html)和 [AMD Ryzen AI 支持列表](https://rocm.docs.amd.com/projects/radeon-ryzen/en/latest/docs/compatibility/compatibilityryz/windows/windows_compatibility.html)。不在厂商支持范围的 GPU 可以使用 CPU。Linux 和 macOS 桌面版暂未纳入这次适配。
