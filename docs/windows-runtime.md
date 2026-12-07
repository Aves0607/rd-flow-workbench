# Windows 生成环境

工作台需要 RD Flow 64 的官方推理源码和模型缓存。默认使用与工作台同级的 `rd-flow-64` 目录，也支持把工作台放在官方源码目录内。若源码放在其他位置，将 `RD_FLOW_HOME` 设为包含 `rdflow\pipeline.py` 的目录，再从设置该变量的终端安装并启动。各运行环境共用推理源码目录下的 `.hf-cache`。

1. 安装 64 位 Python 3.12 或 3.13。AMD ROCm 方案需要 64 位 Python 3.12 和受支持的 Windows 11 显卡驱动。
2. 双击 `Install RD Flow Runtime.cmd`，按硬件选择下表中的方案。已有可用环境可以直接继续用。
3. 打开工作台，进入 **设置 → 模型配置 → 下载模型文件**。绘图模型和文本编码器会从官方 Hugging Face 仓库下载，首次约 6.8 GB，已有缓存会复用。命令行也可通过安装脚本的 **Download model weights** 选项下载。
4. 点击 **检测运行环境**。「自动」会尝试通过检测的 GPU，再尝试 CPU。也可以手动指定后端和精度。

| 方案 | 运行环境目录 | 适用设备 |
| --- | --- | --- |
| CPU | `.venv` | 运行受支持的 Windows x64 PyTorch CPU 构建的电脑 |
| NVIDIA CUDA 13.0 | `.venv-cuda` | 驱动和架构支持 CUDA 13 PyTorch 的 NVIDIA GPU |
| NVIDIA CUDA 12.6 | `.venv-cuda-legacy` | 需要旧版 CUDA 的机器，例如部分 GTX 和 Volta 设备 |
| Intel XPU | `.venv-xpu` | PyTorch XPU 支持的 Intel Arc 和部分核显 |
| AMD ROCm 7.2.1 | `.venv-rocm` | AMD 兼容列表中的 Radeon 和 Ryzen AI 设备，限受支持的 Windows 11 版本。绘图使用 FP32 |

CUDA 13.0 和 12.6 可以同时安装。工作台会优先使用检测通过的 CUDA 环境。CPU 和 GPU 环境各自使用对应的 PyTorch，切换设备无需重复下载权重。文本编码始终使用 CPU，以便绘图能在显存较小的 GPU 上运行。未安装独立 CPU 环境时，工作台会尝试使用已装 GPU 环境中的 CPU 后端。

自动模式在某个 GPU 配置遇到显存或设备错误时会改用其他可用配置。对生成过程中已经进入保存阶段的任务，工作台不会自动重跑。自动模式跳过本次运行中失败的 GPU 配置，重新检测可以再次尝试。

硬件和驱动要求见 [PyTorch CUDA 安装版本](https://pytorch.org/get-started/previous-versions/)、[Intel XPU 安装文档](https://docs.pytorch.org/docs/stable/notes/get_start_xpu.html)、[AMD Radeon Windows 兼容列表](https://rocm.docs.amd.com/projects/radeon-ryzen/en/latest/docs/compatibility/compatibilityrad/windows/windows_compatibility.html)和 [AMD Ryzen AI 支持列表](https://rocm.docs.amd.com/projects/radeon-ryzen/en/latest/docs/compatibility/compatibilityryz/windows/windows_compatibility.html)。不在厂商支持范围的 GPU 可以使用 CPU。Linux 和 macOS 桌面版暂未纳入这次适配。
