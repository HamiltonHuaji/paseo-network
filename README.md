# Paseo Resource Dashboard

Paseo 插件，在同一页查看各 daemon 上由 agent 或采集器发布的资源快照。数据集、任务队列和配额可以分别接入。每个接入自行定义显示字段，并在拥有资源访问权限的机器上读取数据。

## 安装

在每台参与汇总的 daemon 中开启 **Settings → Plugins → Enable plugins**，再使用同一插件 ID 安装。

```sh
paseo plugin install git:HamiltonHuaji/paseo-dashboard
```

在 Paseo 中分别连接这些 daemon，从侧栏打开 **Resource Dashboard**。支持跨主机插件订阅的 App 会汇总已连接的主机。其他兼容 App 显示当前所选主机。

Paseo 在安装时编译插件。运行时依赖由 Paseo 提供。

## 让 agent 接入资源

在资源所在 daemon 上开启 agent。用下面的提示词指定实际资源，数据源字段由 agent 根据机器环境选择。

> 用 `dashboard_sources` 查看这台机器的 Dashboard 数据源和目录。检查我指定的资源，选择稳定的来源 ID，把数据写成适合查看的指标和表格，并用 `dashboard_publish` 发布实际观测结果。需要持续更新时，在这台机器上写一个采集器并安排现有调度器运行。只有观察到真实事件且需要提醒时，才用 `dashboard_notice` 排队通知。

| 工具                | 用法                                                         |
| ------------------- | ------------------------------------------------------------ |
| `dashboard_sources` | 查当前快照 ID、观测时间、落盘问题和发布目录。                |
| `dashboard_publish` | 以来源 ID 为键保存一份完整快照。再次发布同 ID 会替换该来源。 |
| `dashboard_notice`  | 以来源 ID 和事件 ID 为键排队通知。重试时复用同一事件 ID。    |

例如，数据集更新 agent 可以在下载校验后更新清单。云任务 agent 可以读取云厂商 CLI 或 API，自定义队列状态、进度和配额字段。长期采集由你选择的调度器运行，Dashboard 在同一页显示它们的结果。

## 从采集器发布

插件数据目录是 `$PASEO_HOME/plugin-data/paseo-dashboard`。未配置 `PASEO_HOME` 时使用 `~/.paseo`。用 `dashboard_sources` 查询本机实际目录。

采集器在 `sources/` 里写入 UTF-8 的 `<id>.json`。先写临时文件，再原子重命名到目标文件。来源和行 ID 使用小写字母、数字、下划线或短横线，文件名要和来源 ID 一致。外部采集器填入实际观测时间 `observedAt`。通过 agent 工具发布时可省略，daemon 会填入发布时间。

```json
{
  "id": "training-pool",
  "title": "Training pool",
  "observedAt": "2026-01-01T12:00:00Z",
  "staleAfterSeconds": 180,
  "metrics": [{ "label": "Available GPUs", "value": 2 }],
  "tables": [
    {
      "id": "runs",
      "title": "Runs",
      "columns": [
        { "id": "name", "label": "Task" },
        { "id": "state", "label": "State" },
        { "id": "progress", "label": "Progress" }
      ],
      "rows": [
        {
          "id": "run-12",
          "cells": {
            "name": "Baseline",
            "state": { "kind": "status", "label": "Running", "tone": "neutral" },
            "progress": { "kind": "progress", "current": 320, "total": 800, "unit": "steps" }
          }
        }
      ]
    }
  ]
}
```

指标和表格是可选的。普通单元格可用字符串、数字、布尔值或空值。状态色支持 `neutral`、`good`、`warning` 和 `error`。进度总量未知时省略 `total`。完整数据契约见 [shared/contracts.ts](shared/contracts.ts)。删除来源文件会从面板移除该来源。

Dashboard 打开时每台 daemon 维持一条订阅，先发完整快照，之后只发变动的来源和移除的 ID。daemon 共用一次本地扫描，多个 App 同时打开也无需重复执行数据采集。来自采集器的文件更新通常在五秒内显示。重连时重新取得快照。

## 通知

在相应 daemon 的 **Settings → Plugins → Resource Dashboard → Notifications** 启用资源通知。只要该 daemon 在运行，Dashboard 关闭时也会处理队列。通知的观测时机由 agent 或采集器决定。

采集器也可在 `notices/` 中以独立文件发布事件，例如 `training-pool-run-12-failed.json`。

```json
{
  "sourceId": "training-pool",
  "id": "run-12-failed",
  "title": "Baseline failed",
  "body": "Run 12 exited with an error."
}
```

每个文件保存一个事件。重试时使用同一文件名。daemon 记录 Paseo 已接受的事件，待发送事件和去重记录可跨重启保留。启用通知后会处理已排队事件。

## 开发

类型检查跨主机 API 时使用含该能力的 Paseo fork SDK。先在相邻的 Paseo checkout 运行 `npm run build:plugin`，再在本仓库安装依赖并验证。

```sh
npm install
npm install --no-save --package-lock=false ../paseo/packages/plugin
npm run typecheck
npm run lint
```

用本地目录安装进行开发，修改后执行 `paseo plugin reload paseo-dashboard`。
