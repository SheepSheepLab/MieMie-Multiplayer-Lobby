# 咩咩联机大厅 · 署名与分发 / MieMie Multiplayer Lobby

[项目源码](https://github.com/SheepSheepLab/MieMie-Multiplayer-Lobby) · [许可全文](LICENSE) · [品牌](BRAND.md) · [素材](ASSETS-LICENSE.md) · [第三方声明](THIRD_PARTY_NOTICES.txt)

本项目由 SheepSheep 发起。SheepSheepLab 是官方 GitHub 开发、维护与发布命名空间。复用的展示代码保留 Copyright (C) 2026 louisSSR 及 Copyright (C) 2026 SheepSheepLab 等原声明。其他代码的版权归各自权利人。贡献归属以对应文件及[项目历史](https://github.com/SheepSheepLab/MieMie-Multiplayer-Lobby/commits/main/)为准。

## 本项目包含什么

- [src/presentation/icons.ts](src/presentation/icons.ts) 保留上游文件中 louisSSR 的版权行。[逐文件来源](provenance.json)和[第三方声明](THIRD_PARTY_NOTICES.txt)记录了预设管理、润色工具及通信依赖的来源。
- 大厅的[咩咩保留美术](ASSETS-LICENSE.md)仅为 `assets/multiplayer-lobby-icon.png`。同步中心的 `assets/sync-center-astrolabe.jpg` 按该文件中的专门说明随项目以 GPL-3.0-or-later 分发。
- 游戏画面与音效的制作、重制、素材来源及适用声明见[大厅素材记录](licenses/card-table-assets.md)。游戏素材不因同包分发就纳入咩咩保留图标的许可。引用素材仍须保留适用声明。在[历史来源记录](licenses/card-table-assets.md#历史来源记录)中，早期普通多张落桌声取自 themfish 的 [slap-cards.wav](https://freesound.org/people/themfish/sounds/45821/)，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 使用，做过裁切、淡入淡出和音量调整。核对某一版使用的音效时，请对照该版实际文件和制作记录。棋子字库子集见 [SIL OFL 1.1](licenses/LXGW-WenKai-TC-OFL.txt)。

## 分发软件时的许可要求

本项目的软件代码按 [GNU 通用公共许可证第 3 版或任何后续版本](LICENSE)（`GPL-3.0-or-later`）授权。你可以按许可使用、研究、修改、再分发和商业使用代码，也可收费分发。在适用法律允许的范围内，除另有明确约定外，本软件不提供任何担保。

- **私人修改。** 自己运行或修改而没有向他人提供副本，无需因此公开源码、公告或联系项目方。
- **提供源码。** 原样分发须随附许可副本，并显著保留适当版权、适用的许可及第 7 条相关声明和无担保声明。分发受 GPL 覆盖的修改版还须显著标明修改事实和相关日期、适用许可及条件，按 GPL 授权受其约束的整个作品。见第 4、5 条。
- **交互界面。** 第 0、5(d) 条所指的适当法律声明，应当方便、显眼，说明版权、无担保（另有提供的除外）、按本许可再分发的权利及如何查看许可副本。对于原程序已经提供适当法律声明的交互界面，分发修改版本时，应按照 GPL 第 5(d) 条继续提供符合要求的适当法律声明。具体界面设计及呈现方式可以调整。原程序某个交互界面没有显示这些声明时，第 5(d) 条不要求修改版给该界面补上。品牌、版本号和作者名本身无法完整传达这些信息。
- **提供非源码形式。** 须按第 1、6 条提供与交付版本对应、可修改的机器可读源码和必要的构建、安装等脚本。若采用第 6(d) 条的网络方式，须在下载处提供不另收费的等效源码获取途径。源码在另一服务器时，须在下载处清楚指明位置，确保等效访问并在所需期间保持可用。仅给仓库首页、在线许可链接或压缩后的 JSON，不能据此确认已经履行全部义务。文件扩展名本身不决定它是不是便于修改的源码。
- **在线服务。** 只通过网络交互、没有转交副本时，单凭这项服务不会产生 GPL 的分发义务。用户实际收到的前端脚本及其他副本须另行核对。
- **独立扩展。** 使用相似思路、调用 Hub API、同目录提供文件等事实，单独看都不足以认定构成同一衍生作品。要检查实际复用、组合方式和适用法律。第 5 条的独立作品汇集不使 GPL 自动覆盖其中的其他作品。

## 衍生作品的原始项目署名

对于基于本项目进行修改、扩展或二次开发并对外分发的衍生软件，请在软件内部用户可正常访问的「关于」「版权声明」「开源许可」或同等页面中，保留原始项目名称 [MieMie Multiplayer Lobby](https://github.com/SheepSheepLab/MieMie-Multiplayer-Lobby) 及项目发起人 SheepSheep 的署名。对于没有交互界面的后台组件，请在随附文档或其他便于查阅的材料中保留上述署名。

衍生软件可以使用独立的产品名称、品牌及视觉设计，并可自由调整署名的语言、位置、排版及呈现形式。

原始项目署名无需出现在启动画面、主界面或每个功能页面，也不要求展示官方 Logo。

上述署名方式不构成额外的许可条件。GPL 所规定的版权、许可及法律声明保留义务仍须遵守。

独立 Fork 请使用自己的品牌，注明实际维护者，避免暗示官方合作、认证、维护或背书。可以真实描述来源与兼容性。免费原样转载含保留美术的完整官方包时，请按素材政策保留声明、注明官方来源和转载者身份。该默认许可不涵盖收费转售含保留美术的官方包。在独立修改版中继续分发保留美术，需要另有许可或合法依据，也可以移除或换成有权使用的素材。

咩咩酒馆「坚持免费与开源，AIRP 相关内容永不商业化」是官方运营承诺。GPL 仍允许第三方商业使用和收费分发获许可的代码。品牌及素材按各自政策处理。历史版本依当时适用的条款和法律判断。

## 自愿致谢与排版示例

可以自愿添加致谢、项目链接或平台提及。以下示例可按实际情况改写，不能代替适用的版权及许可声明。

> Based on MieMie Multiplayer Lobby<br>
> Original project initiated by SheepSheep<br>
> 原作版权、其他贡献者及许可见法律声明。<br>
> 本修改版由〔实际维护者〕独立发布，修改日期为〔实际日期〕。

## English

SheepSheep initiated [MieMie Multiplayer Lobby](https://github.com/SheepSheepLab/MieMie-Multiplayer-Lobby). SheepSheepLab is the official development, maintenance and release namespace. Contributors retain rights in their own work. Keep applicable file credits and third-party notices. Preserve louisSSR’s credit for upstream presentation code and all applicable upstream notices. Only the designated lobby icon is reserved. The sync center illustration ships under GPL-3.0-or-later. The [game asset record](licenses/card-table-assets.md) credits themfish’s earlier slap-cards.wav sample under CC BY 4.0. Check each release against its files and production records. Keep applicable sample and font notices.

The code is available under [GPL version 3 or any later version](LICENSE). This software is provided without warranty to the extent permitted by applicable law, unless otherwise expressly agreed. Commercial use and paid redistribution of covered code are permitted. The official commitment to free, noncommercial operation adds no restriction to the GPL.

When distributing GPL-covered software, you must include a copy of the license and preserve all applicable copyright, licensing and no-warranty notices. When distributing a modified version, you must prominently state that you modified it and give the relevant date. You must license the covered work as a whole as required by the GPL. For non-source forms, you must provide the Corresponding Source, including necessary build scripts, as required by Section 6. Private changes and network use alone without transfer of a copy do not trigger distribution duties. Check browser-delivered copies separately. API use or distribution alongside independent software alone does not settle whether a work is covered.

When distributing a modified version, retain appropriate legal notices in interactive interfaces where required by Section 5(d) of the GPL. The interface design and presentation may be changed. If an interactive interface of the original program did not display those notices, Section 5(d) does not require the modified version to add them to that interface. Where required, the notices described in Section 0 must be convenient and prominently visible. They identify the applicable copyright, the absence of warranty except where provided, the right to redistribute under the GPL and how to view a copy of the license.

### Crediting the original project in derivative software

When distributing derivative software based on this project, please retain the original project name, MieMie Multiplayer Lobby, and credit SheepSheep as the project initiator in an accessible in-product About, Copyright, Open Source Licenses or equivalent section. For backend components without an interactive interface, please include this credit in the accompanying documentation or other readily accessible materials.

Derivative software may use its own branding, layout and presentation. No splash screen, permanent watermark or official logo is requested. This attribution request imposes no additional license conditions. All applicable copyright, licensing and legal notice obligations under the GPL remain mandatory. Additional thanks and the example layout are optional.

Use a distinct identity for independent releases and avoid implying endorsement. See the separate [brand](BRAND.md), [asset](ASSETS-LICENSE.md) and [third-party](THIRD_PARTY_NOTICES.txt) terms. Where designated art is included, free unchanged redistribution under the asset policy does not authorize its reuse in independent modified packages.
