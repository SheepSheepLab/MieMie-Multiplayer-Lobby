# 回合处理 API

咩咩联机大厅 0.8.0 在酒馆主窗口提供版本 1 的回合处理接口。脚本可注册润色、翻译或记忆更新，在房主生成完整回复后处理，然后由大厅写入房主和来宾各自的联机聊天。房主可在房间的「脚本同步」里启停已注册的处理器。

```js
const host = window.parent?.SillyTavern ? window.parent : window;
let unregister;

function register(api) {
  if (api?.version !== 1) return;
  unregister?.();
  unregister = api.registerRoundProcessor({
    id: 'example-memory',
    name: '记忆处理',
    isEnabled: () => settings.autoRemember,
    async process({raw, round, attemptId, kind, signal}) {
      await updateMemory({raw, round, attemptId, kind, signal});
    },
  });
}

const lobbyReady = event => register(event.detail);
host.addEventListener('miemie:lobby:ready', lobbyReady);
register(host.MieMieMultiplayerLobby);

// 脚本停用时调用。
function dispose() {
  host.removeEventListener('miemie:lobby:ready', lobbyReady);
  unregister?.();
}
```

- `id` 为稳定 ID，由字母开头，可包含字母、数字、点、下划线和连字符。一个主窗口同一时间可注册一个同名 ID。
- `kind` 为 `round` 或 `reroll`。返回新的字符串可替换回复，返回 `undefined` 保存当前回复。请用 `attemptId` 给副作用去重，重试会获得新编号。
- 返回 Promise 可让大厅等到处理完成。对回调式 API，在 `process` 调用期间用 `const hold = defer()` 获取本次等待的控制柄，再调用 `hold.complete(text?)` 或 `hold.fail(error)`。完成一个处理器后继续后续处理器，全部完成后大厅提交一次。
- **2027.1.0 候选版** 等待处理器返回结果、明确失败或收到取消信号。正常等待超过 120 秒仍可完成。使用 `defer()` 的扩展应在工作结束时调用一次 `complete` 或 `fail`，并在 `signal` 取消后停止请求、丢弃迟到结果。注册时检查 `api.version === 1`，脚本同步的 `apiVersion` 单独判断。
- 下条为 0.8.0 时期的等待规则，仅供对照。
- 每个处理器最多等待 120 秒。出错或超时时大厅保留原有剧情和行动，房主可以重试或停用对应处理器。取消生成、离开绑定聊天或结束房间会触发 `AbortSignal`。脚本应同时终止自己的请求并丢弃迟到结果。
- 原文含每位玩家独立的状态段。改写公开剧情时应保留 `<userN><status>…</status></userN>`。如果需调用外部服务，应只发送该处理所需内容。已保存的联机楼层带有 `extra.miemie_lobby_result`，处理器在发布前工作。


## 联机主请求上下文（1.0.0）

故事规划一类需要在主模型发送之前处理请求的工具，可以在酒馆的 `CHAT_COMPLETION_SETTINGS_READY` 回调中调用 `MieMieMultiplayerLobby.generationContext(payload)`。房主当前的联机生成返回 `{id, input}`，其中 `input` 对应本轮发送给模型的玩家输入，`id` 标识这次尝试。普通酒馆请求返回 `null`，工具继续使用现有的酒馆生成流程。该方法在本地提供主请求上下文，跨玩家数据更新使用 [脚本同步 V2](SCRIPT-SYNC-V2.md)。

### 组装前读取已锁定的公开行动（2027.1.0 候选版）

需要在提示词组装前召回记忆的工具，可以在酒馆的 `GENERATION_AFTER_COMMANDS` 回调中把原始 `options` 传给同一个方法。请在原有的自动触发判断之前读取，避免漏掉独立组装和重生成。

```js
async function beforeGeneration(type, options, dryRun) {
  if (dryRun || type !== 'normal') return;
  const turn = host.MieMieMultiplayerLobby?.generationContext?.(options);
  if (!turn) return handleOrdinaryGeneration(type, options);
  if (turn.input) await recallForTurn(turn.id, turn.input);
}
```

- 在支持该事件的房主主请求中，`id` 与本次发送阶段的标识相同。重试或重生成会得到新的标识。按标识去重，避免在两个阶段重复执行。
- 此时的 `input` 只含各席位已提交的公开行动。混合行动只提供公开段，没有公开内容时返回空字符串。不要再读取输入框或待发附件。普通请求、来宾、复制的参数及已结束的请求返回 `null`。
- 发送阶段的 `payload` 面向主模型，可能包含仅供裁判使用的信息。只需公开行动的脚本应使用组装前的入口。该入口不改变脚本同步权限和分发范围。
