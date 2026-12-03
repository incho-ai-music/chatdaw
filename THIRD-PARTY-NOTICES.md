# Third-party credits and licenses / 第三方署名与许可

The bundled components below retain their own terms. The ChatDaw Community License does not replace them.

以下随包分发的内容继续适用各自许可，ChatDaw 社区许可证不替代这些许可。

| Component | Credits and license |
|---|---|
| Salamander Grand Piano recordings | Alexander Holm, CC BY 3.0. [Credits, source and sample notes](web/assets/piano/ATTRIBUTION.md) |
| smplr 1.1.0 | Daniel Garcia, MIT. [License](web/assets/piano/ATTRIBUTION.md) |
| pitchy 4.1.0 and fft.js 4.0.4 | [Copyright and MIT license notices](web/modules/analysis/vendor/LICENSES.txt) |
| Steinberg VST 3 SDK 3.8.1 (selected files) | [SDK license](native-host/vst3-host/vendor/vst3sdk/LICENSE.txt), [base](native-host/vst3-host/vendor/vst3sdk/base/LICENSE.txt), [cmake](native-host/vst3-host/vendor/vst3sdk/cmake/LICENSE.txt), [pluginterfaces](native-host/vst3-host/vendor/vst3sdk/pluginterfaces/LICENSE.txt), [public.sdk](native-host/vst3-host/vendor/vst3sdk/public.sdk/LICENSE.txt). File-specific notices remain with their files; VST branding is subject to the [Steinberg guidelines](https://steinbergmedia.github.io/vst3_dev_portal/pages/VST%2B3%2BLicensing/VST3%2BLicense.html). |

The source archive does not ship `node_modules` or commercial plug-ins. npm installs are resolved using [the lock file](proxy/package-lock.json); installed packages retain their own licenses.
