<p align="center">
  <img src="assets/icons/rd-icon.png" width="72" alt="RD Flow Workbench 图标">
</p>
<h1 align="center">RD Flow Workbench</h1>
<p align="center">基于 RD Flow 64 的独立 Windows 像素画生成工作台。</p>
<p align="center">
  <a href="https://github.com/Aves0607/rd-flow-workbench/releases/latest"><img src="https://img.shields.io/github/v/release/Aves0607/rd-flow-workbench?label=release" alt="最新版本"></a>
  <a href="https://github.com/Aves0607/rd-flow-workbench/releases/latest"><img src="https://img.shields.io/badge/platform-Windows%20x64-0078D4" alt="Windows x64"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/workbench%20license-MIT-green" alt="工作台许可：MIT"></a>
</p>
<p align="center">
  <a href="README.md">English</a> · 简体中文
  <br>
  <a href="https://github.com/Aves0607/rd-flow-workbench/releases/latest"><strong>下载 Windows 版</strong></a>
  · <a href="https://github.com/Aves0607/rd-flow-workbench/releases">发布记录</a>
  · <a href="https://github.com/Aves0607/rd-flow-workbench/issues">反馈问题</a>
</p>

**RD Flow Workbench 是一个在 Windows 本机生成像素图的桌面应用。** 输入一段描述，就能为游戏生成道具图标、角色精灵、怪物或小场景，并导出为 PNG。工作台提供色板控制、剪影上色和历史图库，无需安装 ComfyUI。

![RD Flow 工作台界面，包含提示词编辑器、生成的像素宝箱、图片色板和历史缩略图](docs/workbench-zh.png)

绘图模型 **RD Flow 64** 由 Retro Diffusion 开发。它直接在 64 × 64 的像素网格上作画，每个像素从色板中取色，既能生成透明背景的精灵，也能生成铺满画布的场景。工作台也提供 16 × 16 和 32 × 32 画布，通过限制模型的中央生成区域并裁切得到。 [RD Flow 64 官方模型卡](https://huggingface.co/Retro-Diffusion/rd-flow-64)

## 实际出图

| 宝箱 | 仓鸮 | 河谷 |
| :---: | :---: | :---: |
| <img src="docs/examples/treasure-chest.png" width="192" alt="透明背景的像素宝箱"> | <img src="docs/examples/owl.png" width="192" alt="站在树枝上的像素仓鸮，背景透明"> | <img src="docs/examples/river-valley.png" width="192" alt="带有远山和松树的像素河谷场景"> |

示例由本地 RD Flow 64 生成，原图均为 64 × 64。此处采用无平滑放大，保留原始像素边缘。

## 快速开始

1. 从[最新版本](https://github.com/Aves0607/rd-flow-workbench/releases/latest)下载 **Windows x64 ZIP**，完整解压到有写入权限的文件夹。
2. 双击 `install_requirements_and_test_environment.cmd`。脚本会准备官方推理源码、按需安装 Python、独立安装 CPU 环境，并检测和验证适用的 GPU 后端。随后从 [Hugging Face](https://huggingface.co/Retro-Diffusion/rd-flow-64) 下载共用的绘图模型和文本编码器。首次下载权重约 **6.8 GB**，Python 和 PyTorch 需要额外磁盘空间。
3. 运行 `RD Flow 64 Launcher.exe`，选择 **Electron**、**WebView2** 或 **WebUI**。安装器会实际检查本机各前端能否启动，并标出失败的选项；启动器会记住上次选择。在 **设置 → 模型配置** 中选择 CPU 或通过检测的 GPU。

ZIP 还包含独立的 `RD Flow 64 WebView2.exe` 和 `RD Flow 64 WebUI.exe`。这两种方式不会启动 Electron：独立 Python 进程会在本机回环地址提供页面和 API，并通过所选的常驻模型进程完成生成。WebUI 会在默认浏览器打开工作台，同时保留一个标题为 **RD Flow 64 后端服务** 的命令行窗口；关闭该窗口即停止服务。关闭浏览器标签页或刷新页面都不受影响。因此，即使 Electron 无法初始化，也可以使用 WebView2 或 WebUI。

选择 Electron 时仍使用随包附带的 Electron。独立服务由已安装的 CPU Python 环境承载；图片推理仍按 **设置 → 模型配置** 中选择的 CPU 或 GPU 环境运行。

便携包已包含 Electron，Node.js 只在从源码启动或构建时需要。安装器会尝试复用已有的 RD Flow 64 目录，也可以在解压目录旁创建 `rd-flow-64`。权重缓存在推理源码目录下的 `.hf-cache`，生成的 PNG 保存在该目录下的 `outputs/workbench`。

通过 **设置 → 软件更新** 可更新 Windows 便携版。联网时工作台会检查 GitHub，你可以自行选择何时下载和重启。工作台设置、模型文件、运行环境和生成图片会保留。

已安装 GitHub 上的 v0.1.2 便携包时，首次需要手动下载解压 v0.1.3。之后可在工作台内更新。

## 功能

- **文生图与剪影上色。** 用提示词生成像素图，或为自己绘制、导入的剪影上色。
- **色板管理。** 使用模型配色、自定义色板，也可以保存生成图的色板。
- **历史图库与参数复用。** 图库可选四档缩略图大小，详情支持缩放和平移，也可以把历史结果转为剪影。载入生成参数时，优先使用 PNG 记录的生成色板，缺少记录时从图片提取颜色。临时色板可手动存入色板库。
- **像素画布与导出。** 缩放、拖动画布查看细节，支持原图和放大尺寸 PNG 导出。
- **可选 API 提示词助手。** 界面支持简体中文、繁體中文和 English。

## 系统要求

| 项目 | 支持情况 |
| --- | --- |
| 桌面程序 | Windows x64 |
| CPU | 自动安装时会准备独立的 CPU 环境 |
| GPU | 支持兼容显卡和驱动上的 NVIDIA CUDA、Intel Arc/XPU 或 AMD ROCm |
| 首次部署 | 需要联网，并为权重和运行环境预留磁盘空间 |

后端兼容性、通过 `RD_FLOW_HOME` 复用已有安装的方法，以及手动安装选项，见 [Windows 运行环境](docs/windows-runtime.md)。提示词示例和配图见[上游提示词指南](https://github.com/Retro-Diffusion/rd-flow-64/blob/main/PROMPTING.md)。

## 从源码运行

在 Windows x64 上安装 Node.js 22.12 或更新版本，以及 .NET 10 SDK。从仓库根目录运行环境安装脚本，再安装应用依赖并启动：

```powershell
& '.\install_requirements_and_test_environment.cmd'
npm.cmd ci
npm.cmd start
```

安装 Node.js 依赖后可运行 `Build RD Flow.bat` 构建便携版和三个启动器。构建 Windows 启动器还需要 **.NET 10 SDK** 和 Windows .NET Framework C# 编译器（`csc.exe`）。产物位于 `desktop/`，包含 Electron、WebView2、WebUI 和总启动器。启动应用时直接运行 `desktop/RD Flow 64 Launcher.exe`，它会打开前端选择器。

## 许可与鸣谢

- **工作台源码**采用 [MIT 许可](LICENSE)。便携包里的许可文件名为 `WORKBENCH-LICENSE.txt`。
- **上游推理代码**由 Retro Diffusion 开发，[RD Flow 64 仓库](https://github.com/Retro-Diffusion/rd-flow-64)采用 MIT 许可。
- **下载的模型权重**有各自的授权。绘图模型适用 [RD Flow 64 模型许可](https://github.com/Retro-Diffusion/rd-flow-64/blob/main/MODEL_LICENSE.md)，该许可限制本地模型的商业使用。第 8 节说明配套文本编码器按 Apache 2.0 授权。Windows 便携版在安装时下载这些权重。
- **依赖与来源**见[第三方声明](THIRD_PARTY_NOTICES.md)。
