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
- `channel.send({data, files}, {key?, messageId?})` 立即发送。提供 `key` 时，保存该通道、发送者和作用范围内该键的最新值。省略 `key` 时记录一次事件。发送方会收到含 `id` 与 `changed` 的确认。
- `data` 可以是 JSON 值。 `files` 可以包含最多 8 个 `File` 或 `Blob`，类型由作者决定。JSON 与文件清单合计最多 64 KiB。单条消息及其文件合计最多 16 MiB。
- `messageId` 可选，填发送端当前联机聊天的楼层数字索引。大厅会将它换成房间里的楼层、候选与分支标识。楼层监听绑定登记时的楼层，消息编号调整后仍跟随该楼层。切到其他聊天时先暂停读取，返回联机聊天后处理待更新的值。重 Roll 或切换分支后，已经失效的楼层数据停止分发。房间级数据省略该选项。
- `channel.subscribe(callback)` 收到 `{id, key, sender, message, data, files}`。 `message` 在房间级数据中为 `null`。回调也会收到配对时已缓存的当前记录，返回的取消函数可解除订阅。
- `channel.release()` 注销本机通道和监听。 `channel.roomId`、`channel.channelId` 和 `channel.role` 可查询当前状态。未建立相应绑定时字段值为 `null`。
- 房间最多登记 24 个通道，保留最近 96 条记录，缓存上限为 128 MiB。需要恢复的状态应使用固定 `key`，并在本机保留原始数据。

房间成员可以收到作者明确提交的载荷。共享前由脚本决定哪些字段属于房间数据，并向使用者说明。比如同一个配置里有声音选项、接口地址和私钥时，脚本可只读取要共享的声音选项。第三方脚本的数据变化由作者的订阅触发。联机正文由大厅监听房主的酒馆楼层保存事件，已发布的正文被改写后，在来宾原楼层更新。

0.9.x 的协作接口与独立的 [回合处理 API](ROUND-PROCESSOR-API.md) 沿用各自版本。新接入的数据同步使用 `apiVersion === 2`。
