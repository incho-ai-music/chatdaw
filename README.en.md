# ChatDaw

[中文](README.md) · [English](README.en.md)

**Edit music in chat. Review the plan before it runs.**

ChatDaw is an AI-assisted digital audio workstation (DAW) for Apple Silicon Macs. Edit audio, arrange MIDI, and mix in the same project, or make batch edits through chat. The assistant shows what it will change and waits for your approval. Basic editing requires no API key.

## About Yinchao Yongxian

ChatDaw is developed and maintained by the Yinchao Yongxian team. We develop music foundation models and turn them into tools that creators and developers can use directly.

### Yinchao

We built Yinchao so more people can turn ideas into songs. A few words, a photo, or an audio clip can be the starting point. Once you have a song, you can refine it and share it.

[Visit Yinchao](https://web.yinchaoyongxian.com/)

### Yinchao API Platform

We built the Yinchao API Platform so developers can add song, lyric, and instrumental generation to their products without building those capabilities from scratch.

[Visit the Yinchao API Platform](https://platform.yinchaoyongxian.com/)

### ChatDaw

We built ChatDaw so creators can finish a piece their own way once they have the material. Recut the chorus? Soften the piano? Those decisions are still yours. Edit by hand, or ask the assistant for a plan and approve it before it runs.

---

**[Download ChatDaw for Apple Silicon Macs][download] · [Watch the one-minute overview][overview] · [Getting started](#getting-started)**

[Four-bar chorus sample](examples/README.md) · [Releases][release]

<img src="docs/media/chatdaw-banner.png" alt="ChatDaw banner" width="360">

## Video demos

| [Project overview][overview] | [MIDI velocity][midi] |
| --- | --- |
| [<img src="docs/media/overview-cover.jpg" alt="Project overview" width="320">][overview]<br>1:00 · Audio, MIDI, and mixing in one project. | [<img src="docs/media/midi-velocity-cover.jpg" alt="MIDI velocity" width="320">][midi]<br>0:48 · Soften selected notes without flattening the dynamics. |

| [Humming to arrangement][humming] | [Three-track mix][mixing] |
| --- | --- |
| [<img src="docs/media/humming-cover.jpg" alt="Humming to arrangement" width="320">][humming]<br>0:50 · Turn a melody into MIDI, then add chords and bass. | [<img src="docs/media/mixing-cover.jpg" alt="Three-track mix" width="320">][mixing]<br>0:48 · Balance bass and guitar without changing the lead. |

## Getting started

1. Install Node.js and npm on an Apple Silicon Mac, then extract the release ZIP.
2. Run `启动 ChatDaw.command` (Launch ChatDaw). The first launch needs internet access to install dependencies. Open the local address provided by the launcher rather than opening `web/index.html` directly.
3. Import the sample from the project menu, or bring your own audio and MIDI. Configure your own service keys only when you need online tools.

See [installation and configuration](docs/setup.zh.md) (Chinese).

## First demo: Halve MIDI note velocity

Open the [four-bar chorus sample](examples/README.md), select four notes, and ask: “Reduce the selected MIDI notes’ velocity by 50% while preserving their relative dynamics.” The assistant shows which track and notes will change and waits for confirmation.

![ChatDaw showing the MIDI velocity edit plan](docs/media/midi-plan.png)

| Note | Before | After |
| --- | ---: | ---: |
| 1 | 100 | 50 |
| 2 | 65 | 32 |
| 3 | 81 | 41 |
| 4 | 56 | 28 |

Velocity is rounded to a MIDI integer. Pitch and position stay the same. The screenshots show the release candidate: the language model response was mocked locally, and the edits were applied in the actual project.

<details>
<summary>View the selection and the result</summary>

[Selected notes](docs/media/midi-select.png) · [After confirmation](docs/media/midi-result.png) · [Full sample project](docs/media/four-bar-chorus.png)

</details>

## Features and support

- **Local production:** multitrack audio, piano roll, MIDI import/export, mixing, project persistence, WAV export, basic analysis, monophonic humming-to-MIDI, and accompaniment.
- **AI assistant:** conversational editing through a Chat Completions-compatible endpoint. Capabilities depend on the model and account.
- **Creative services:** optional music, cover art, and LRC tools. See [supported music APIs](docs/music-providers.md) (Chinese). Yinchao is not required. Live accounts and paid workflows have not been verified individually.
- **AU / VST3:** optional local hosts for plug-ins installed by users; compatibility with every plug-in is not guaranteed.
- **Diagnostics:** up to 4 MB of local operational logs. Crash reports export as single-line JSON and can be attached to an email manually. Nothing is uploaded automatically.

## Contributing

Core Contributors: [@liuzhongbo97](https://github.com/liuzhongbo97) · [@Zephyrshine](https://github.com/Zephyrshine)

See [CONTRIBUTING](CONTRIBUTING.md) and [security reporting](SECURITY.md). Release account: [yinhcao](https://github.com/yinhcao/).

## License and commercial use

ChatDaw is **source-available under the ChatDaw Community License 1.0**, not under an OSI-approved open-source license. See the [controlling Chinese license](LICENSE.md) for the terms, revenue threshold, and uses that require separate written authorization.

[Commercial use guide](docs/commercial-use.en.md) · [Notice](Notice) · [Third-party notices](THIRD-PARTY-NOTICES.md)

[release]: https://github.com/yinhcao/chatdaw/releases
[download]: https://github.com/yinhcao/chatdaw/releases/download/v5.0.0-rc.2/ChatDaw-v5.0.0-rc.2-macOS-arm64.zip
[overview]: https://github.com/yinhcao/chatdaw/releases/download/v5.0.0-rc.2/chatdaw-overview.mp4
[midi]: https://github.com/yinhcao/chatdaw/releases/download/v5.0.0-rc.2/chatdaw-midi-velocity.mp4
[humming]: https://github.com/yinhcao/chatdaw/releases/download/v5.0.0-rc.2/chatdaw-humming.mp4
[mixing]: https://github.com/yinhcao/chatdaw/releases/download/v5.0.0-rc.2/chatdaw-mixing.mp4
