---
type: reference
title: "JATLAS 项目结构与推送边界"
status: current
source: existing-project-record
updated: 2026-06-16
tags: [project-structure, github-boundary]
---
# JATLAS 项目结构与推送边界

本文档用于区分 GitHub 需要保留的源码结构、本机运行时文件、打包产物和项目私有记录。

## GitHub 保留结构

```text
.
├── apps/desktop/              # Electron 桌面应用
│   ├── core/                  # 桌面端数据、配置、任务、初始化逻辑
│   ├── electron/              # Electron 主进程与 preload
│   ├── renderer/              # React 渲染层
│   ├── shared/                # 主进程与渲染层共享类型
│   ├── tsconfig.electron.json
│   └── vite.config.ts
├── apps/marketing/            # JATLAS 产品宣传页（独立静态文件）
├── docs/                      # 可推送的项目说明与公开资料
│   └── assets/screenshots/    # README 或发布说明可引用的截图
├── prisma/
│   └── schema.prisma          # SQLite 数据结构定义
├── tests/                     # 桌面端逻辑与通用工具测试
├── AGENTS.md                  # AI 协作规则
├── README.md                  # 人类读者入口
├── package.json
└── package-lock.json
```

## 当前源码分层

`apps/desktop/` 是当前桌面应用主线。新功能默认优先落在这里：

- `apps/desktop/core/` 负责 SQLite 数据服务、任务执行、Emby 对接、存储扫描和数据库初始化。
- `apps/desktop/electron/` 负责窗口、IPC、文件选择和系统级能力。
- `apps/desktop/renderer/` 负责界面与交互。
- `apps/desktop/shared/` 放 IPC channel 与调用类型。

根目录旧 `src/` 服务层已移除。业务逻辑不再双轨维护，新增代码应进入 `apps/desktop/` 下对应层级。

## 宣传页预览与部署

`apps/marketing/` 可独立作为静态站点托管。开发时从仓库根目录运行 `python3 -m http.server 4178 --bind 127.0.0.1 --directory apps/marketing`，在浏览器访问 `http://127.0.0.1:4178/`。宣传页的导览使用内置示例数据。发布新桌面版本时，同步检查页面标注的版本号和两条下载链接。

在 Vercel 导入 `xfcc/JATLAS` 时，将 Root Directory 设为 `apps/marketing`，Production Branch 设为 `main`。该目录的 `vercel.json` 选择静态托管，跳过依赖安装和构建。宣传页直接链接到 GitHub Release 的 macOS 和 Windows 安装包。

## 本地保留但不推送

以下目录和文件只用于本机开发、运行或交接，不进入 GitHub：

- `dict/`：本地项目记录、需求、变更、决策和交接笔记。
- `release/`：Electron 打包输出和发布资产，发布时通过 GitHub Release 上传，不提交到代码仓库。
- `apps/desktop/dist/`：渲染层构建输出。
- `apps/desktop/dist-electron/`：Electron 主进程构建输出。
- `*.db`、`*.sqlite`、`*.sqlite3`：本地 SQLite 数据库和验证数据库。
- `.env`、`.env.*`：本地环境变量和密钥。
- `backups/`、`logs/`、`trace/`：本机备份、日志和追踪文件。

## 推送前检查

开发环境使用 Node.js 20.19+（20.x）或 22.12+。首次检出后运行 `npm ci` 安装依赖并生成 Prisma Client。桌面端数据库和 Emby 连接在应用内设置。

推送代码前建议执行：

```bash
npm run verify
git diff --check
git status --short
```

`git status --short` 中不应出现数据库、构建产物、release 包、私有配置或 `dict/` 记录。

## 打包与发布边界

`npm run desktop:pack:*` 会生成 `release/`。这些文件通常较大，不进入 Git 提交。Prisma CLI 用于开发时生成 Client。发布包携带生成后的 Client 和原生查询引擎，数据库初始化及迁移使用应用内的 SQLite 逻辑。

发布流程应分开处理：

- GitHub 仓库：提交源码、测试、文档和配置。
- GitHub Release：上传 `release/` 中生成的安装包或压缩包。

## 后续瘦身方向

后续结构优化应优先围绕 `apps/desktop/renderer/src/App.tsx` 的界面拆分、桌面数据服务边界和测试分组命名展开，不再恢复根目录 `src/` 双轨结构。
