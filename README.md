<p align="center">
  <img src="assets/icons/rd-icon.png" width="72" alt="RD Flow Workbench icon">
</p>
<h1 align="center">RD Flow Workbench</h1>
<p align="center">A standalone pixel art generation app for Windows, powered by RD Flow 64.</p>
<p align="center">
  <a href="https://github.com/Aves0607/rd-flow-workbench/releases/latest"><img src="https://img.shields.io/github/v/release/Aves0607/rd-flow-workbench?label=release" alt="Latest release"></a>
  <a href="https://github.com/Aves0607/rd-flow-workbench/releases/latest"><img src="https://img.shields.io/badge/platform-Windows%20x64-0078D4" alt="Windows x64"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/workbench%20license-MIT-green" alt="Workbench license: MIT"></a>
</p>
<p align="center">
  English · <a href="README.zh-CN.md">简体中文</a>
  <br>
  <a href="https://github.com/Aves0607/rd-flow-workbench/releases/latest"><strong>Download for Windows</strong></a>
  · <a href="https://github.com/Aves0607/rd-flow-workbench/releases">Release notes</a>
  · <a href="https://github.com/Aves0607/rd-flow-workbench/issues">Report an issue</a>
</p>

**RD Flow Workbench turns text prompts into small pixel-art assets on your Windows PC.** Describe a game item, a character, a creature, or a small scene, then generate it locally and export a PNG. The desktop app gives you palette controls, silhouette coloring, and a gallery for revisiting and reusing past results. It runs without ComfyUI.

![RD Flow Workbench showing the prompt editor, a generated treasure chest, its color palette, and image history](docs/workbench-en.png)

The drawing model, **RD Flow 64**, was created by Retro Diffusion. It generates images directly on a 64 × 64 pixel grid, with an exact color palette and support for transparent sprites or opaque scenes. This makes it useful for inventory icons, character sprites, and other small game assets. The workbench also offers 16 × 16 and 32 × 32 canvases by constraining and cropping the center of the model's grid. [RD Flow 64 model card](https://huggingface.co/Retro-Diffusion/rd-flow-64)

## Example outputs

| Treasure chest | Barn owl | River valley |
| :---: | :---: | :---: |
| <img src="docs/examples/treasure-chest.png" width="192" alt="Pixel-art treasure chest on a transparent background"> | <img src="docs/examples/owl.png" width="192" alt="Pixel-art barn owl perched on a branch on a transparent background"> | <img src="docs/examples/river-valley.png" width="192" alt="Opaque pixel-art river valley with mountains and pine trees"> |

These are local RD Flow 64 generations. Each was generated at 64 × 64 and enlarged for display without smoothing.

## Quick start

1. Download the **Windows x64 ZIP** from the [latest release](https://github.com/Aves0607/rd-flow-workbench/releases/latest) and extract the entire archive to a writable folder.
2. Run `install_requirements_and_test_environment.cmd`. It sets up the upstream inference code, installs Python if needed, installs a separate CPU environment, and detects and verifies a suitable GPU backend. It then downloads the shared drawing model and text encoder from [Hugging Face](https://huggingface.co/Retro-Diffusion/rd-flow-64). The weights require about **6.8 GB** of downloads, plus disk space for Python and PyTorch.
3. Run `RD Flow 64 Launcher.exe` and choose **Electron**, **WebView2**, or **WebUI**. The installer tests the available frontends and marks options that cannot start on this PC. The launcher remembers your last choice. Choose CPU or a verified GPU under **Settings → Model Configuration**.

The ZIP includes separate `RD Flow 64 WebView2.exe` and `RD Flow 64 WebUI.exe` launchers too. These modes do not start Electron: a standalone Python process serves the UI and local API on loopback, and runs generation through the selected persistent model worker. WebUI opens your default browser and keeps the backend in a console window titled **RD Flow 64 后端服务** ("RD Flow 64 backend service") and prints the page URL inside it; closing that window stops the service. Closing browser tabs or refreshing the page does not stop it. This lets WebView2 and WebUI work on PCs where Electron cannot initialize.

Electron remains bundled for users who choose the Electron frontend. The local service uses the installed CPU Python environment as its host; image generation still follows the selected CPU or GPU environment in **Settings → Model Configuration**.

The portable ZIP includes Electron, so Node.js is only needed when building or running from source. Setup may reuse an existing RD Flow 64 installation or create an adjacent `rd-flow-64` folder. Model weights are cached in `.hf-cache` under that folder, and generated PNGs are saved to `outputs/workbench`.

To update the Windows portable build, open **Settings → Software Updates**. The app checks GitHub when online. Choose **Download update** and then **Restart and update** when you are ready. Workbench settings, model files, runtimes, and generated images stay in place.

The public v0.1.2 ZIP predates the updater. Download and extract v0.1.3 manually once to enable in-app updates for later releases.

## Features

- **Generate and color silhouettes.** Create sprites from text or color a silhouette you draw or import.
- **Work with palettes.** Use model colors or a custom palette, and save palettes from generated images.
- **Review and reuse results.** Browse history at four thumbnail sizes, zoom and pan in image details, and reuse results as silhouettes. Loading generation parameters restores the palette recorded in the PNG or samples the image colors when no palette was recorded. You can save the temporary palette to your library.
- **Inspect and export pixel art.** Zoom and pan on the canvas, then export at the original or an enlarged PNG size.
- **Write prompts with optional API assistance.** The interface is available in English, Simplified Chinese, and Traditional Chinese.

## System requirements

| Component | Support |
| --- | --- |
| Desktop app | Windows x64 |
| CPU | A separate fallback environment is set up on every automatic install |
| GPU | NVIDIA CUDA, Intel Arc/XPU, or AMD ROCm on supported hardware and drivers |
| First-time setup | Internet connection and space for the weights and local runtimes |

See the [Windows runtime guide (简体中文)](docs/windows-runtime.md) for backend compatibility, reuse of existing installations via `RD_FLOW_HOME`, and manual setup options. See the [upstream prompting guide](https://github.com/Retro-Diffusion/rd-flow-64/blob/main/PROMPTING.md) for prompt examples and images.

## Run from source

On Windows x64, install Node.js 22.12 or newer and the .NET 10 SDK. From the repository root, run the runtime installer, install the app dependencies, and launch Electron:

```powershell
& '.\install_requirements_and_test_environment.cmd'
npm.cmd ci
npm.cmd start
```

To build the portable app and its three launchers, run `Build RD Flow.bat` after installing the Node.js dependencies. Building the Windows launcher also needs the **.NET 10 SDK** and the Windows .NET Framework C# compiler (`csc.exe`). The build goes to `desktop/` and includes the Electron, WebView2, WebUI and combined selector executables. Start the application with `desktop/RD Flow 64 Launcher.exe`; it opens the frontend selector.

## License and credits

- **Workbench source:** [MIT License](LICENSE). The portable package includes it as `WORKBENCH-LICENSE.txt`.
- **Upstream inference code:** Retro Diffusion's [RD Flow 64 repository](https://github.com/Retro-Diffusion/rd-flow-64) is MIT licensed.
- **Downloaded weights:** The drawing model is covered by the [RD Flow 64 Model License](https://github.com/Retro-Diffusion/rd-flow-64/blob/main/MODEL_LICENSE.md), which restricts commercial use of the local model. Section 8 identifies the bundled upstream text encoder as Apache 2.0 licensed. The Windows ZIP downloads these weights during setup.
- **Dependencies and attribution:** See [Third-party notices](THIRD_PARTY_NOTICES.md).
