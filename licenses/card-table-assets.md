# 大厅素材记录

## 1.0.0 本地候选 · 当前使用清单

本清单按大厅的构建入口、牌桌组件及安装包核对。安装包包含 48 个独立素材文件，源码另保留 2 个生成现用图片的 SVG 原稿。下表的游戏素材路径均以 `src/games/` 为起点。

| 用途 | 当前文件或实现 | 来源与备注 |
| --- | --- | --- |
| 大厅、悬浮球及 Hub 产品图标 | 仓库根目录 `assets/multiplayer-lobby-icon.png` | SheepSheep 提供的指定品牌素材，适用 [品牌素材说明](../ASSETS-LICENSE.md)。大厅其余界面图形、开局及回合动画由源码绘制。 |
| 象棋与揭棋 | `assets/lxgw-wenkai-tc-game-glyphs.ttf` | 棋盘、棋子外观与阴影由界面代码绘制，落子、吃子和翻子等由 Web Audio 合成。棋子字库为霞鹜文楷 TC 子集，适用 [SIL OFL 1.1](LXGW-WenKai-TC-OFL.txt)。 |
| 五款纸牌游戏的桌面背景 | `card-desk/assets/` 下的 `moon-pavilion.jpg`、`sevens.jpg`、`fast.jpg`、`holdem.jpg`、`blackjack.jpg` | 独立纸牌工程为各桌生成的背景。 |
| 经典扑克牌 | `assets/classic-card-faces.png` | 来自所提供 C-265 扑克牌样机，含花色、大小王和牌背，五款纸牌桌共用。 |
| 纸牌按钮底纹与洗牌演出 | `assets/table/command.png`、`assets/table/shuffle.png` | 按钮底纹沿用本地候选的共用素材，当前来源记录仅能追到该本地候选。洗牌图由所提供的 `xipai03` Spine 动画导出。 |
| 炸弹、王炸、飞机、确定地主及斩龙 | `card-desk/assets/` 下的 `bomb-burst.png`、`rocket-launch.png`、`rocket-burst.png`、`plane-pass.png`、`plane-formation.png`、`landlord-flare.png`、`sevens-seal.png` | 来自「UI 特效序列 SPINE 500 套」的 041、368、054、365、364、357、344。震动与播放控制由大厅实现。素材包原说明保留在下方历史记录对应条目。 |
| 纸牌及共用音轨 | `assets/table/` 下的 `shuffle.wav`、`knock.wav`、`flip.wav`、`card.wav`、`stack.wav`；`card-desk/assets/` 下的 `deal.wav`、`pass.wav`、`bid.wav`、`landlord.wav`、`bomb.wav`、`rocket.wav`、`plane.wav`、`win.wav`、`loss.wav` | 使用大厅整理的近距离录音和独立纸牌工程的音轨。早期采样来源与署名见下方。两种麻将也使用共用的 `shuffle.wav`。 |
| 两种麻将的手牌、桌面牌身与牌背 | `assets/table/` 下的 `mahjong-hand.png`、`mahjong-{north,south,east,west}.png`、`wall-{north,east,west}.png` | 独立麻将工程整理自「148麻将子拆分」。两桌共用图集，由规则决定实际使用的牌种。 |
| 两种麻将的操作圆印与中央风盘 | `assets/riichi/actions.png`、`assets/riichi/compass.png` 及同名 SVG 原稿 | 项目自绘。四川麻将和日本麻将共用这套圆印与风盘。 |
| 两种麻将的非语音音效 | `assets/table/` 下的 `draw.wav`、`tile.wav`、`meld.wav`、`kan.wav`、`reach.wav`、`hu.wav`、`self-draw.wav` | 使用第九版交付中的摸牌、打牌、吃碰、杠、立直、点和和自摸音效。两桌按玩法播放对应动作。 |

### 第九版素材接入

- 接入 Owner 提供的第九版共 17 个替换文件。画面包括按钮底纹、洗牌、炸弹、王炸俯冲和爆炸、单机和编队、地主确定及憋七斩龙标记。音频包括上表七种麻将音效及 `card-desk/assets/rocket.wav`。
- 第九版在已有炸弹和王炸序列上增加火核与辉光。王炸落桌约 494 毫秒时播放爆炸画面及桌面震动，配合新版音轨的落地声。立直使用两次拍击与立体声回响。
- 四川麻将和日本麻将继续使用同一套自绘操作圆印和中央风盘。

### 第十版飞机退场修订

- 采用 Owner 提供的 `plane-pass.png` 和 `plane-formation.png`。两套图集继续使用原有的 20 帧规格和播放时长，尾段在图集安全区内向前飞行并逐渐淡出。

### 第十一版飞机带翅膀入场修订

- 编队使用 Owner 提供的新版 `plane-formation.png`。第 1–6 帧调整三架飞机与尾烟的淡入。第 7–20 帧沿用第十版，单机沿用第十版的 `plane-pass.png`。

### 本轮清理

从大厅源码移出 13 个闲置文件，原文件存入本机备份。所有现用图集、音效、编辑原稿和许可文件保留在工程。

- 旧麻将图稿共 6 个文件。雀姬旧操作圆章 `assets/table/mahjong-commands.png`、旧平面牌面 `assets/mahjong-faces.png`，以及 `assets/riichi/` 中的 `seat-seal`、`waves` 各两份 SVG 与 PNG。
- 旧特效和麻将点按音共 4 个文件。`assets/table/` 中的 `blast.png`、`flare.png`、`wake.png`、`tap.wav`。其中 `tap.wav` 曾随包载入，当前无对应播放调用。
- 旧纸牌音轨共 3 个文件。`card-desk/assets/` 中的旧版 `card.wav`、`card-stack.wav`、`select.wav`。现用单张、多张和选牌音频均由 `assets/table/` 提供。

## 历史来源记录

以下为早期独立工程和本地候选的来源记载。当前实际使用情况以上方清单为准。

- `assets/moon-pavilion.jpg` 为本工程生成的原创月夜山亭背景。`sevens.jpg`、`fast.jpg`、`holdem.jpg`、`blackjack.jpg` 同样为独立生成的背景，分别采用暖铜、水墨蓝、紫棕、青蓝色调。扑克牌以通用点数与花色自行绘制，大小王使用自行绘制的小丑插画。牌面、牌背与角标由组件渲染。
- 选牌、发牌等提示来自 Brian MacIntosh 的 CC0 实录。[Playing Card Sounds](https://opengameart.org/content/playing-card-sounds)
- 单张和三种特殊牌型中的落桌声来自 HogantheLogan 的 CC0 录音。普通多张落桌声裁自 themfish 的 `slap-cards.wav`，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 使用，调整了裁切、淡入淡出和音量。[Throwing Cards On Table](https://freesound.org/people/HogantheLogan/sounds/466796/) · [slap-cards.wav](https://freesound.org/people/themfish/sounds/45821/)
- 新增的低频冲击、爆裂和掠过声来自下列 CC0 素材，分别做了裁切、淡入淡出和混音。[Wax_vibe 的 Cinematic impact.wav](https://freesound.org/people/Wax_vibe/sounds/546622/) · [johnjohnfm 的 PLASMA IMPACT ONE](https://freesound.org/people/johnjohnfm/sounds/804681/) · [Jofae 的 Swing Woosh](https://freesound.org/people/Jofae/sounds/389590/)
- `assets/*.wav` 可用 `npm run sounds` 重新混音。运行时所需素材随包交付，浏览器离线播放。
- `src/rules/cards.mjs`、`src/rules/climbing.mjs`、`src/rules/climbing-patterns.mjs` 取自 `SheepSheepLab/MieMie-Multiplayer-Lobby` 的 `src/games/`，沿用原项目 GPL-3.0-or-later。此工程在 `climbing-patterns.mjs` 增加了划选和轮换提示，出牌规则沿用原判定。原仓库 Git 历史记录各位贡献者的署名和贡献。见 `LICENSE`。
- 新增规则来自大厅本地 1.0.0 候选版本的 `src/games/sevens.mjs`、`fast.mjs`、`holdem.mjs`、`blackjack.mjs`。保留大厅规则与署名。该预览给 `fast.mjs` 附加了循环提示的候选枚举，使用原规则的牌型和比较函数。
- 试玩后来按确认的规则更新了憋七的黑桃 7 开局、扣牌、超时与结算。憋七规则仍沿用上述源码许可与署名。

### 1.0.0 本地候选版牌面

- `src/games/assets/classic-card-faces.png` 取自 Owner 提供的「【C-265】56张扑克牌纸牌样机大小王与背面设计源文件PSD」中的 `扑克牌.png`。裁出四门花色、黑色小王、彩色大王和两款牌背，按游戏内部牌序整理为 PNG。五款纸牌游戏使用这一套经典图样。
- `src/games/assets/mahjong-faces.png` 取自 Owner 提供的「148麻将子拆分」中的 `2D麻将分开/lay1`。保留万、筒、条、风和三元牌的原始图案，按牌序拼合为 PNG。四川麻将使用三门数牌，日本麻将同时使用字牌。
- 上述图样由 Owner 提供用于本地候选版，未随素材提供公开再分发条款。卡通扑克牌素材留在原目录，本候选采用经典款。

### 1.0.0 本地候选版桌面演出素材

- 日麻操作圆印及中央风盘收录在 `src/games/assets/riichi/`。该套矢量图的字形路径、纹样、外轮廓和配色为本项目绘制。PNG 由同目录的 SVG 输出。
- 川麻操作圆章采用 Owner 提供的雀姬包底框、原字图及补绘字样。两桌的摸打、吃碰杠、立直和和牌提示取自该包的非语音音效。
- 纸牌的洗牌画面取自 Owner 提供的 Spine 动画 `xipai03`，依照原骨骼及纹理离线导出为连续帧。洗牌、翻牌等音效取自提供的纸牌近距离录音。特殊牌型演出组合提供的光效纹理与游戏内绘制的动画。这些外部素材用于本地候选版，公开再分发条款待核实。
- 两桌的牌河及副露直接采用「148麻将子拆分 / 3D麻将和一起」四组完整牌身图，分别为近家的 `mj_z2`、对家的 `mj_z_f`、左家的 `mj_z_l`、右家的 `mj_z_r`，暗杠使用同方向的牌背。
- 本地候选版的纸牌序列取自 Owner 提供的「UI特效序列SPINE 500套 / UI特效合集【序列】」。炸弹的火环为 041（`bomb-burst.png`），王炸的火箭和爆裂分别为 368 与 054（`rocket-launch.png`、`rocket-burst.png`）。单机与编队分别为 365 和 364 的 `ddz_paixing_fjfeiji_ani`（`plane-pass.png`、`plane-formation.png`），地主确定的金光为 357（`landlord-flare.png`）。这些序列经过定幅裁切、抽帧和压缩，原有牌型文字由游戏显示。随素材附带的说明仅提供学习研究用途，公开再分发授权待核实。
- `src/games/mahjong-desk/` 合并自同项目的「咩咩麻将独立试玩」，沿用 GPL-3.0-or-later。四向牌身、背牌、风盘、圆章和非语音音效复用上文的本地素材。
- 五款扑克牌桌合并自同项目「咩咩牌桌独立试玩」最终版，沿用 GPL-3.0-or-later 及上文的素材来源。憋七斩龙标记 `sevens-seal.png` 使用 Owner 提供的「UI 特效序列SPINE 500套」中 344 `uitowerlock` 的 `skeleton-a_08.png`。
