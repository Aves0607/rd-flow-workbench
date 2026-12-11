# Third-party notices

- [RD Flow 64](https://github.com/Retro-Diffusion/rd-flow-64) is developed by Astropulse, LLC (Retro Diffusion). The workbench calls its MIT-licensed inference code from a separate local checkout. The in-app prompting guide and its `red-potion.png` and `autumn-forest.png` previews come from the upstream project. See the [upstream MIT notice](docs/rd-flow-mit.txt).
- [Electron](https://github.com/electron/electron) and Chromium power the desktop app. The Windows build includes the license and third-party notices shipped with the Electron runtime.
- [Lucide](https://lucide.dev/) supplies the interface icons. Its full license is included with the icons in the Windows build.
- [resedit](https://github.com/jet2jet/resedit-js) is a build-time dependency used to set the Windows executable icon.
- Microsoft's WebView2 SDK 1.0.2903.40 is used by the optional WebView2 launcher. Its redistributed SDK assemblies and license notices are in `launchers/vendor/` and are copied into the Windows package. The WebView2 Runtime itself is supplied by Microsoft Windows or its Evergreen Runtime installer.

The upstream model and text encoder are downloaded from the official model repository. See the [RD Flow 64 model card](https://huggingface.co/Retro-Diffusion/rd-flow-64) for the applicable terms.
