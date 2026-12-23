# 脚本同步 V2

咩咩联机大厅 1.0.0 提供脚本同步 V2。脚本决定共享的字段、文件和触发时机。大厅负责在当前房间分配通道、转发数据并在来宾重连时补发最新状态。需要解释数据和更新界面的玩家应安装并开启兼容脚本。

## 注册与配对

酒馆助手脚本向 `MieMieMultiplayerLobby.register` 传入本地 `getScriptId()`。该值只用于在本机定位当前的脚本定义。房主为房间里的每个兼容脚本分配一个独立通道编号，开局时同步给来宾。同一份脚本的源码可自动配对。来宾使用不同版本，或遇到无法唯一匹配的脚本时，可以在「脚本同步」中为该通道选择本地脚本。点击「刷新」可重新取得房主的通道表和最新数据。

```js
const host = window.parent?.SillyTavern ? window.parent : window;
const scriptId = getScriptId();
let channel, currentApi, disposed = false;

async function connect(api) {
  if (api?.apiVersion !== 2 || api === currentApi || disposed) return;
  currentApi = api;
  channel?.release();
  const next = await api.register({scriptId});
  if (disposed || api !== currentApi) {
    next.release();
    return;
  }
  channel = next;
  channel.subscribe(({key, data}) => {
    if (key === 'party-progress') renderSharedProgress(data);
  });
  channel.watch(
    'party-progress',
    () => ({data: readSharedProgress()}),
    notify => onSharedProgressChanged(notify),
    {role: 'host'},
  );
}

const start = api => { void connect(api).catch(console.error); };
const lobbyReady = event => start(event.detail);
host.addEventListener('miemie:lobby:ready', lobbyReady);
window.addEventListener('pagehide', dispose, {once: true});
start(host.MieMieMultiplayerLobby);

function dispose() {
  disposed = true;
  host.removeEventListener('miemie:lobby:ready', lobbyReady);
  channel?.release();
}
```

`readSharedProgress`、`onSharedProgressChanged` 和 `renderSharedProgress` 由接入脚本提供。共享数据保存后，调用 `notify`。示例由房主维护状态，来宾配对后订阅。收到同步后写入本地副本的代码应避免把同一次写入重新广播。

## 共享状态与事件

- `channel.watch(key, read, observe, options?)` 在通道配对后读取当前值。脚本的变更订阅触发后，大厅读取并发送新值。内容相同的写入会去重。用 `{role: 'host'}` 或 `{role: 'guest'}` 指定仅由一端发布。方法返回停止监听的函数。
- `channel.send({data, files}, {key?, messageId?})` 立即发送。提供 `key` 时，按去除首尾空白后的完整键，保存该通道、发送者和作用范围内的最新值。省略 `key` 时记录一次事件。发送方会收到含 `id` 与 `changed` 的确认。
- `data` 可以是 JSON 值。 `files` 可以包含 `File` 或 `Blob`，类型由作者决定。数据头包括 JSON、完整状态键和文件清单，其实际字节长度使用四字节无符号整数。发送和接收会核对整包长度与 SHA-256。数据能否写入取决于各端浏览器的可用存储。
- `messageId` 可选，填发送端当前联机聊天的楼层数字索引。大厅会将它换成房间里的楼层、候选与分支标识。楼层监听绑定登记时的楼层，消息编号调整后仍跟随该楼层。切到其他聊天时先暂停读取，返回联机聊天后处理待更新的值。重 Roll 或切换分支后，已经失效的楼层数据停止分发。房间级数据省略该选项。
- `channel.subscribe(callback)` 收到 `{id, key, sender, message, data, files}`。 `message` 在房间级数据中为 `null`。回调也会收到配对时已缓存的当前记录，返回的取消函数可解除订阅。
- `channel.release()` 注销本机通道和监听。 `channel.roomId`、`channel.channelId` 和 `channel.role` 可查询当前状态。未建立相应绑定时字段值为 `null`。
- 房间保留已保存的有效事件和各键的最新值。需要恢复的状态应使用固定 `key`，并在本机保留原始数据。2027.1.0 的房主和来宾须使用支持分批同步的同一版本，房主已有的旧记录仍可回放。

房间成员可以收到作者明确提交的载荷。共享前由脚本决定哪些字段属于房间数据，并向使用者说明。比如同一个配置里有声音选项、接口地址和私钥时，脚本可只读取要共享的声音选项。第三方脚本的数据变化由作者的订阅触发。联机正文由大厅监听房主的酒馆楼层保存事件，已发布的正文被改写后，在来宾原楼层更新。

0.9.x 的协作接口与独立的 [回合处理 API](ROUND-PROCESSOR-API.md) 沿用各自版本。新接入的数据同步使用 `apiVersion === 2`。

## 按角色定向分发

支持定向分发的 V2 候选版提供 `channel.to(target)`。继续使用 `channel.send` 和 `channel.watch` 时仍向全房共享。脚本可以在同一通道中分别发送队伍进度、角色物品和楼层附件。

```js
// 通道配对后，由房主把当前楼层的线索交给指定角色。
async function shareClue(channel, messageId, file) {
  if (!channel.supportsRecipients) throw new Error('当前房间尚未开启定向同步');
  const player = channel.players.find(p => p.seat === 1);
  if (!player) throw new Error('user1 暂无角色');
  return channel.to(player.id).send(
    {data: {title: '灯塔里的线索'}, files: [file]},
    {key: 'clue', messageId},
  );
}
```

- `channel.players` 列出当前房间的角色，每项包含 `{id, name, seat, online}`。`channel.myId` 是本机当前角色的编号。`channel.onPlayersChange(callback)` 在配对后提供当前名单，名单变化时再次通知，返回取消订阅的函数。
- `target` 可以是角色编号、席位名 `user0` 至 `user3`、房主别名 `host`，或由这些值组成的数组。例如 `channel.to(['user1', 'user2']).send({data})` 只发给两个角色，`channel.to('host').send({data})` 只交给房主。重复指定同一角色只投递一次。
- `channel.to(target).watch(key, read, observe, options?)` 和普通监听用法相同。席位名在发送时换成房间内的角色编号。监听可以在入座前登记，等指定席位都有角色后开始读取，并在本房间内跟随首次确定的角色。选项 `role` 仍指定由哪一端发布。
- 接收回调的 `recipients` 是本次定向分发的角色编号数组，全房共享时省略。明确选中自己时也能收到。不同接收范围的同名状态分别保存，调整数组顺序不会产生第二份状态。
- 离线角色重连后可以补收仍有效的事件和各键的最新状态，包括文件。房主批准接管后，新玩家继承这个角色的同步数据。队伍聊天室单独处理，新玩家只能看到批准接管后发送的队聊消息。
- `api.supportsRecipients` 表示本机大厅提供此接口，配对后用 `channel.supportsRecipients` 判断当前通道与房主是否支持。接收端也需支持定向分发才能取得对应数据。目标为空、失效或不支持定向发送时，不会改为全房广播。请勿用普通 `send` 作为定向发送失败时的替代。
- 房主负责保存和转发。发送确认表示房主已经接收处理，不代表每位收件人都已下载。请只提交可以由房主和目标角色持有的数据，不要发送密钥、个人设置或私人通信。

## 楼层内排版与正文读取

带有楼层排版接口的 V2 客户端允许来宾脚本把附件放在正文中的指定位置。房主仍用原脚本显示内容，用 `channel.send` 或 `channel.to(...).send` 发送带 `messageId` 的数据。位置由适配脚本定义，既可以用正文中的标记，也可以用附带楼层版本的文字位置。无需发送页面代码或复制整段正文。

下面的脚本在房主保存一份线索后发送附件。来宾用本机楼层的 `[[clue]]` 决定位置。正文和附件到达的先后顺序不影响匹配。

```js
function shareClueFile(channel, messageId, file) {
  return channel.send({files: [file], data: {type: 'clue'}}, {messageId, key: 'clue'});
}

function displayClue(channel) {
  if (!channel.presentFloor) return;
  return channel.presentFloor(({text, packets, hostId}) => {
    const marker = '[[clue]]';
    const start = text.indexOf(marker);
    if (start < 0) return [];
    const clue = packets.find(p =>
      p.sender === hostId && p.key === 'clue' && p.data?.type === 'clue');
    return [{start, end: start + marker.length, parts: clue?.files ?? [], label: '线索'}];
  });
}
```

- `channel.presentFloor(project)` 返回取消订阅的函数。来宾本机的同步回调接收 `{text, message, hostId, packets}`。其中 `text` 是当前玩家看到的楼层原文，`message` 包含 `resultId`、`branch`、`variant` 和正文修订号 `revision`。同一楼层可多次排版，回调只返回显示内容，不在其中发送或保存数据。
- `packets` 与 `subscribe` 使用相同的记录格式。只包含该通道在当前分支和候选中已交付给本机的楼层数据。脚本可按发送者、键和自定义字段选择附件。房间级数据仍用 `subscribe`。没有匹配的记录时可以保留原文，或像示例一样隐藏占位。
- 返回数组中的每一项用 `start` 和 `end` 指定原文区间，起点包含、终点不包含。位置与 JavaScript 的 `indexOf`、`slice` 一致。省略 `end` 表示在该位置插入。按原文顺序处理，已替换范围内的重叠项跳过。应根据当前原文计算位置，避免把旧候选的偏移用在另一份正文上。
- `parts` 可混排纯文字和本地 `Blob` 或 `File`。支持行内图片、音频和视频，其他文件可用 `label` 给出名称。`kind` 可标识本地组件类型。字符串按文字显示。排版只作用于可见文本节点，不执行传来的 HTML、脚本或远程地址，也不会把显示结果写回聊天。美化规则主动移除的段落不会另行追加到楼层末尾。
- `channel.declareFloorPlaceholders(pattern)` 用本地正则表达式声明本脚本占用的标记，返回取消声明的函数。例如 `channel.declareFloorPlaceholders?.(/\[\[clue\]\]/g)`。不要匹配需要朗读或保留的正文。
- `channel.readFloorText(text)` 从传入的文字中去掉本房间已配对脚本声明的占位，适合朗读、翻译等需要读取正文的功能。传入 `{withOffsets: true}` 作为第二个参数时返回 `{text, sourceOffset}`，可用 `sourceOffset(end)` 将处理后的句尾映射回原文中的插入位置。紧邻句尾的占位保留在插入位置之后。只在调用方本地处理文字，不向声明占位的脚本发送正文。
- 上述接口按需使用，注册前可检查方法是否存在。`channel.release()` 一并撤销排版与占位声明。其他 V2 发送、订阅和定向规则保持不变。
