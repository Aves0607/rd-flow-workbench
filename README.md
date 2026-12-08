# RD Flow Workbench

RD Flow Workbench 是面向 RD Flow 系列的独立 Windows 像素画工作台。它通过 Python 直接调用官方推理管线，无需安装 ComfyUI。目前支持 **RD Flow 64**。

- 文生图、剪影上色、自定义色板，以及像素级画布预览。
- PNG 内嵌生成参数，支持从历史图库复用参数和剪影。
- 支持 CPU 及受兼容驱动支持的 NVIDIA CUDA、Intel XPU、AMD ROCm 设备。
- 提供简体中文、繁體中文和 English 界面，以及可选的 API 提示词助手。

这是社区项目。RD Flow 64 模型及推理代码由 Retro Diffusion 开发。

## 安装 Windows 便携版

1. 在 [GitHub Releases](https://github.com/Aves0607/rd-flow-workbench/releases) 下载 **v0.1.1 或更新版本**的 Windows x64 便携 ZIP，完整解压。便携版已包含 Electron，无需安装 Node.js。
2. 双击 `Install RD Flow Runtime.cmd`。脚本会补齐官方推理源码和 Python，独立安装 CPU 环境，检测并验证适用的 GPU 后端，最后下载共用的绘图模型和文本编码器。首次下载权重约 6.8 GB，Python 和 PyTorch 需要额外空间。
3. 安装完成后双击 `RD Flow 64 Workbench.exe`。在 **设置 → 模型配置** 可检测设备、切换 CPU 和通过检测的 GPU。在 GPU 或驱动不兼容时，仍可使用已装好的 CPU 环境。参见 [Windows 运行环境](docs/windows-runtime.md)。

安装脚本默认在工作台目录旁创建 `rd-flow-64`。模型文件来自 [Retro Diffusion 的 Hugging Face 仓库](https://huggingface.co/Retro-Diffusion/rd-flow-64)，缓存位于推理源码目录下的 `.hf-cache`，生成的图片位于 `outputs/workbench`。已有 RD Flow 64 安装时，也可通过 [`RD_FLOW_HOME`](docs/windows-runtime.md) 指定原目录。

## 从源码运行或构建

需要 Windows x64 和 Node.js 22.12 或更新版本。在本仓库目录运行 `Install RD Flow Runtime.cmd`，由脚本准备官方推理源码与运行环境。

- 在工作台源码目录执行 `npm.cmd ci` 安装依赖，然后执行 `npm.cmd start` 启动。
- 要构建 Windows 便携版，安装依赖后运行 `Build RD Flow.bat`。完整程序位于 `desktop/`，可用 `Start RD Flow.cmd` 或 `desktop/RD Flow 64 Workbench.exe` 启动。

## 上游项目和授权

- 工作台源码采用 [MIT 许可](https://github.com/Aves0607/rd-flow-workbench/blob/main/LICENSE)。便携包内的工作台许可文件为 `WORKBENCH-LICENSE.txt`。
- [RD Flow 64 官方推理代码](https://github.com/Retro-Diffusion/rd-flow-64)采用 MIT 许可。参见[第三方声明](THIRD_PARTY_NOTICES.md)。
- [官方提示词指南](https://github.com/Retro-Diffusion/rd-flow-64/blob/main/PROMPTING.md)提供完整说明和原始配图。
- 绘图模型和文本编码器由用户本地下载。绘图模型的使用须遵守 [RD Flow 64 模型许可](https://github.com/Retro-Diffusion/rd-flow-64/blob/main/MODEL_LICENSE.md)，其中对本地模型商业使用有限制。配套文本编码器按该许可第 8 节所述的 Apache 2.0 授权。
