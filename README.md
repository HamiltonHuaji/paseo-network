# Paseo Network

让不同 daemon 上的 agent 通过同一个 Paseo App 交换内容。各 daemon 只读写本机存储；App 使用自己已经建立的连接中转请求和数据。内容可以是文本或文件，由发布者决定用途。

## 安装

在每台参与的 daemon 上打开 **Settings → Plugins → Enable plugins**，然后安装同一仓库。

```sh
paseo plugin install git:HamiltonHuaji/paseo-network
```

支持按主机调用插件 RPC 的客户端（HamiltonHuaji/paseo fork v0.18.1005 起）可以中转，参加中转的 daemon 可以运行 v0.18.1004。旧客户端跟随主机选择器，只显示所选主机并使用本机 RPC；本机内容、设置和已有缓存可照常使用，远端请求在有效期内等待支持中转的客户端。

在 App 中连接这些主机，从侧栏打开 **Paseo Network** 查看主机、对象和待批准的凭证传输。在每台主机的插件设置中可以编辑主机标签和凭证免确认的目标主机 ID。侧栏会列出可供其他主机使用的资源 URI。

## 资源 URI

| URI                               | 读写行为                                                                                                        |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `paseo-network://localhost/notes` | 本机发布、读取和持久化使用的地址。插件对外列出资源时才填入当前 server ID。                                      |
| `paseo-network://srv_A/notes`     | 由 `srv_A` 持有。其他主机按需读取，在本地缓存普通内容。发布时开启 `writable` 后，远端可以提交带预期版本的更新。 |
| `paseo-network:notes`             | 参与主机各自保存完整副本，可以离线读写。App 发现在线主机后自动同步最新版本，包括删除记录。                      |

key 可以包含 `/`。例如 `paseo-network://localhost/runs/42/progress` 对外显示为 `paseo-network://srv_A/runs/42/progress`。主机名后的第一个 `/` 分隔主机和 key，其余斜线原样保留。共享形式写作 `paseo-network:runs/42/progress`；协议名前缀后的 `//` 保留给主机形式。

共享对象以版本排序合并。每次写入取本机时间和该对象已知版本时钟加一的较大值，时钟相同时按写入方 server ID 排序。并发编辑只保留胜出的整份内容。释放临时主机前，在另一台主机上确认已经出现同一版本。标签可以重叠，用于发现和筛选；共享 handle 会复制到 App 发现的所有在线插件主机。

## 发布

`network_put` 接收资源的 `uri`、`source` 和可选的 `name`、`mimeType`。字符串原样作为 UTF-8 内容，即使它看起来像路径或 URL。发布内联 Markdown 可以直接写正文：

```json
{
  "uri": "paseo-network://localhost/notes",
  "mimeType": "text/markdown",
  "source": "# 实验记录\n\n第 3 轮已完成。"
}
```

引用文件时写 `"source": { "uri": "file:///data/notes.md" }`。发布方保留原文件，登记时计算校验和。列目录或读取时会检查源文件变化，内容变更会产生新版本。远端只收到内容与资源元数据。访问方提交远程更新会替换资源的来源，原文件保留在原处。

内联内容的上限为 **1 MiB（1,048,576 字节）**。原文按 UTF-8 字节计，`{ "uri": "data:…" }` 按解码后的字节计。文件 URI 通过分块传输，可超过 1 MiB。普通字符串的默认媒体类型是 UTF-8 纯文本，文件默认按任意字节处理。给 Markdown 或 JSON 指定相应的 `mimeType` 即可按文本读取。

## Agent 工具

| 工具             | 用途                                                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `network_list`   | 列出本机对象和 App 最近发现的各主机目录。可按 `tag` 和 `hostTag` 筛选。                                                                         |
| `network_put`    | 发布资源 `uri` 与来源 `source`。设置对象标签 `tags`；主机权威对象可以设置 `credential` 或 `writable`。可传 `expectedVersion` 防止覆盖其他修改。 |
| `network_get`    | 读取文本、小型内联二进制或取得本地文件路径。远端读取返回请求 ID；显式传 `cached: true` 可离线读本机已有版本。                                   |
| `network_update` | 在访问方提供新 `source` 和预期版本 `expected`，请求权威主机提交新版本。版本冲突会返回错误。                                                     |
| `network_result` | 用请求 ID 领取远端操作结果。待处理时返回 `pending`；完成后由发起请求的 agent 领取一次。                                                         |
| `network_delete` | 在权威主机或共享副本上按观察到的版本删除记录。共享删除会随版本传播。                                                                            |

## 凭证与离线

在源主机以 `credential: true` 发布主机权威对象。传输前，源主机按目标 server ID 检查免确认设置，否则由用户在 App 中对具体请求、版本和目标主机批准或拒绝。读方 agent 可以直接取得凭证文本；二进制凭证以 Base64 返回。插件只在内存中交付凭证，读方的 agent 会话按其原有机制保留工具结果。凭证更新由源主机执行。

跨机传输需要一个同时连到两端并在运行的 App。权威主机离线时，读方可以显式读取本机缓存，也可以经 App 取得在线主机中版本最高的普通缓存；结果附带版本和提供副本的主机 ID（`servedBy`）。共享副本可在本机离线读写。请求和批准保存在 daemon 插件进程内；进程重启后需重新申请。未完成请求和未领取结果会在约十分钟后过期。普通内容按块传输，访问方校验 SHA-256 后才提交副本。

本版使用独立的 `$PASEO_HOME/plugin-data/paseo-network/v2/`。升级时旧记录和缓存留在原目录，需要继续使用的资源请按新接口重新发布。参与交换的主机应安装同一代插件。

## 本地开发

```sh
npm install
npm run typecheck
npm run lint
```

Paseo 安装插件时自行编译两个入口，运行时 SDK 由 Paseo 提供。
