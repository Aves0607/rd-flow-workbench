# RD Flow Workbench

RD Flow Workbench 是面向 RD Flow 系列的独立 Windows 像素画工作台。它通过 Python 直接调用官方推理管线，无需安装 ComfyUI。目前支持 **RD Flow 64**。

- 文生图、剪影上色、自定义色板，以及像素级画布预览。
- PNG 内嵌生成参数，支持从历史图库复用参数和剪影。
- 支持 CPU 及受兼容驱动支持的 NVIDIA CUDA、Intel XPU、AMD ROCm 设备。
- 提供简体中文、繁體中文和 English 界面，以及可选的 API 提示词助手。

这是社区项目。RD Flow 64 模型及推理代码由 Retro Diffusion 开发。

## Windows 安装

需要 Windows x64、Node.js 22.12 或更新版本、64 位 Python 3.12 或 3.13，以及供下载和安装依赖使用的磁盘空间。官方模型和文本编码器合计约 6.8 GB，Python 与 PyTorch 运行环境需额外空间。

1. 将本工作台下载或解压到任意目录。在它的同一级目录从官方仓库获取 [RD Flow 64 推理源码](https://github.com/Retro-Diffusion/rd-flow-64)。例如在两个目录共同的上级执行：

   ```powershell
   git clone https://github.com/Retro-Diffusion/rd-flow-64.git
   ```

   ```text
   工作目录/
     rd-flow-64/         官方推理源码，内含 rdflow/pipeline.py
     rd-flow-workbench/  本仓库，内含 package.json
   ```

2. 打开工作台目录里的 `Install RD Flow Runtime.cmd`，选择 CPU 或与你设备匹配的 GPU 运行环境。已有安装可通过 `RD_FLOW_HOME` 指向原推理源码目录。
3. 在工作台目录打开终端，执行 `npm.cmd ci`，然后双击 `Build RD Flow.bat`。双击 `Start RD Flow.cmd` 或 `desktop/RD Flow 64 Workbench.exe` 启动。
4. 在 **设置 → 模型配置** 中点击 **下载模型文件**。绘图模型和文本编码器从 [Retro Diffusion 的 Hugging Face 仓库](https://huggingface.co/Retro-Diffusion/rd-flow-64) 下载，缓存保存在官方推理源码目录内。可在同一页检测设备并选择运行配置。新生成的图片保存在官方推理目录下的 `outputs/workbench`。

可用 `npm.cmd start` 直接运行源码。硬件要求及不同环境的安装说明见 [Windows 运行环境](docs/windows-runtime.md)。

## Windows 程序包

`Build RD Flow.bat` 生成便携目录 `desktop/`。发布可执行版时，可将这个完整目录打包成 ZIP，作为 GitHub Release 的附件。解压后将程序目录和官方 `rd-flow-64` 目录放在同一级，再运行包内的 `Install RD Flow Runtime.cmd` 安装运行环境。双击 EXE 启动，进入 **设置 → 模型配置** 下载模型文件。EXE 需要和同目录的 Electron 运行文件放在一起。

## 上游项目和授权

- 工作台源码采用 [MIT 许可](LICENSE)。
- [RD Flow 64 官方推理代码](https://github.com/Retro-Diffusion/rd-flow-64)采用 MIT 许可。参见[第三方声明](THIRD_PARTY_NOTICES.md)。
- [官方提示词指南](https://github.com/Retro-Diffusion/rd-flow-64/blob/main/PROMPTING.md)提供完整说明和原始配图。
- 绘图模型和文本编码器由用户本地下载。绘图模型的使用须遵守 [RD Flow 64 模型许可](https://github.com/Retro-Diffusion/rd-flow-64/blob/main/MODEL_LICENSE.md)，其中对本地模型商业使用有限制。配套文本编码器按该许可第 8 节所述的 Apache 2.0 授权。
