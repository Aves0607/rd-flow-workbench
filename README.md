# RD Flow Workbench

RD Flow Workbench 是面向 RD Flow 系列的独立 Windows 像素画工作台。它通过 Python 直接调用官方推理管线，无需安装 ComfyUI。目前支持 **RD Flow 64**。

- 文生图、剪影上色、自定义色板，以及像素级画布预览。
- PNG 内嵌生成参数，支持从历史图库复用参数和剪影。
- 支持 CPU 及受兼容驱动支持的 NVIDIA CUDA、Intel XPU、AMD ROCm 设备。
- 提供简体中文、繁體中文和 English 界面，以及可选的 API 提示词助手。

这是社区项目。RD Flow 64 模型及推理代码由 Retro Diffusion 开发。

## 安装 Windows 便携版

1. 在 [GitHub Releases](https://github.com/Aves0607/rd-flow-workbench/releases/latest) 下载 **RD-Flow-Workbench-…-Windows-x64.zip**，将整个包解压到一个目录。便携版已包含 Electron，无需安装 Node.js。
2. 安装 64 位 Python 3.12 或 3.13。AMD ROCm 方案需要 Python 3.12，以及受支持的 Windows 11 和显卡驱动。首次下载模型约 6.8 GB，Python 与 PyTorch 还需要额外空间。
3. 下载 [RD Flow 64 官方推理源码 ZIP](https://github.com/Retro-Diffusion/rd-flow-64/archive/refs/heads/main.zip)，解压后把 `rd-flow-64-main` 改名为 `rd-flow-64`，放在工作台目录旁边。

   ```text
   工作目录/
     rd-flow-64/
       rdflow/pipeline.py
     rd-flow-workbench/
       Install RD Flow Runtime.cmd
       RD Flow 64 Workbench.exe
   ```

4. 双击工作台目录里的 `Install RD Flow Runtime.cmd`，安装 CPU 或与显卡匹配的运行环境。参见 [Windows 运行环境](docs/windows-runtime.md)。
5. 双击 `RD Flow 64 Workbench.exe`。在 **设置 → 模型配置** 点击 **下载模型文件**，等待绘图模型和文本编码器下载完成。可在同一页检测设备并选择运行配置。

模型文件来自 [Retro Diffusion 的 Hugging Face 仓库](https://huggingface.co/Retro-Diffusion/rd-flow-64)。缓存位于官方推理源码目录的 `.hf-cache`，生成的图片位于该目录下的 `outputs/workbench`。已有 RD Flow 64 安装时，也可通过 [`RD_FLOW_HOME`](docs/windows-runtime.md) 指定原目录。

## 从源码运行或构建

需要 Windows x64 和 Node.js 22.12 或更新版本。将本仓库的源码放在官方 `rd-flow-64` 目录旁，按上面的步骤准备 Python 和运行环境。

- 在工作台源码目录执行 `npm.cmd ci` 安装依赖，然后执行 `npm.cmd start` 启动。
- 要构建 Windows 便携版，安装依赖后运行 `Build RD Flow.bat`。完整程序位于 `desktop/`，可用 `Start RD Flow.cmd` 或 `desktop/RD Flow 64 Workbench.exe` 启动。

## 上游项目和授权

- 工作台源码采用 [MIT 许可](https://github.com/Aves0607/rd-flow-workbench/blob/main/LICENSE)。便携包内的工作台许可文件为 `WORKBENCH-LICENSE.txt`。
- [RD Flow 64 官方推理代码](https://github.com/Retro-Diffusion/rd-flow-64)采用 MIT 许可。参见[第三方声明](THIRD_PARTY_NOTICES.md)。
- [官方提示词指南](https://github.com/Retro-Diffusion/rd-flow-64/blob/main/PROMPTING.md)提供完整说明和原始配图。
- 绘图模型和文本编码器由用户本地下载。绘图模型的使用须遵守 [RD Flow 64 模型许可](https://github.com/Retro-Diffusion/rd-flow-64/blob/main/MODEL_LICENSE.md)，其中对本地模型商业使用有限制。配套文本编码器按该许可第 8 节所述的 Apache 2.0 授权。
