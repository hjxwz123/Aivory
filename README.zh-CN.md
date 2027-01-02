<p align="right">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<picture>
  <source media="(max-width: 600px)" srcset="docs/brand/readme-header-compact.svg">
  <img src="docs/brand/readme-header.svg" alt="Aivory — 自部署 AI 工作空间" width="100%">
</picture>

<p align="center">
  <a href="https://github.com/hjxwz123/Aivory/releases"><img alt="Release" src="https://img.shields.io/github/v/release/hjxwz123/Aivory?include_prereleases&label=release&color=7c5cff"></a>
  <a href="./LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-4fbf8f"></a>
  <img alt="Docker: amd64 / arm64" src="https://img.shields.io/badge/docker-amd64%20%7C%20arm64-2496ed?logo=docker&logoColor=white">
  <img alt="Desktop: Windows / macOS / Linux" src="https://img.shields.io/badge/desktop-Windows%20%7C%20macOS%20%7C%20Linux-555">
  <a href="https://github.com/hjxwz123/Aivory/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/hjxwz123/Aivory?style=flat&color=f5c451"></a>
</p>

<p align="center">
  <a href="https://demo.aivorygo.com"><strong>在线体验</strong></a> ·
  <a href="https://docs.aivorygo.com"><strong>产品文档</strong></a> ·
  <a href="https://github.com/hjxwz123/Aivory/releases"><strong>桌面版下载</strong></a> ·
  <a href="#-部署"><strong>快速部署</strong></a> ·
  <a href="deploy/README.zh-CN.md"><strong>部署指南</strong></a> ·
  <a href="#-支持与定制开发"><strong>获取支持</strong></a>
</p>

# Aivory

**一个可以自己部署的 AI 工作空间，个人和团队都能用。** 对话、搜索研究、知识库、文件和团队协作都在一个地方。模型接你自己选择的服务商，数据留在你自己的服务器上。

Aivory 基于 [Apache License 2.0](./LICENSE) 开源。**个人和商业使用都免费，包括在公司内部使用，无需授权码，也不用登记。**

桌面客户端还提供 **「工作」模式**：Agent 可以直接读写你电脑上的项目文件、运行命令，每个任务的对话、改动和结果都留在同一处。它可以使用 Aivory 服务器上的账号模型，也可以不连服务器单独使用。

![Aivory 产品概览：对话、团队空间、沙箱与管理后台](docs/screenshots/aivory-readme-cover.png)

## ✨ 为什么选择 Aivory

<table>
  <tr>
    <td width="33%" valign="top">
      <h4>🏠 自部署，数据自己掌控</h4>
      用 Docker 几分钟就能部署。个人版只用一个 SQLite 文件，团队版使用 PostgreSQL + Redis + Qdrant。镜像同时支持 amd64 和 arm64。
    </td>
    <td width="33%" valign="top">
      <h4>🔀 多模型，自动切换渠道</h4>
      支持 OpenAI Chat / Responses、Anthropic、Gemini、DeepSeek 及任意 OpenAI 兼容端点。渠道按优先级和权重排队，在输出可见内容之前失败会自动换到下一个渠道。
    </td>
    <td width="33%" valign="top">
      <h4>🧑‍💻 在你电脑上干活的 Agent</h4>
      「工作」模式先给计划再动手，执行操作前先征求你的同意，每次工具调用和改动差异都看得见。Git、文件、终端和网页预览就在任务旁边。
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h4>🔎 有据可查的研究</h4>
      联网搜索；深度研究会把结论分成已确认、有争议和未证实；知识库回答时会引用原文并标出来源。
    </td>
    <td valign="top">
      <h4>📊 回答不只是文字</h4>
      图表、指标卡、表格、测验和表单可以直接显示在回复里。代码在隔离沙箱中运行，生成报告、表格、演示文稿等文件，可以直接下载。
    </td>
    <td valign="top">
      <h4>🏢 团队运营开箱即用</h4>
      团队空间、用户组、套餐、积分、兑换码、支付、额度、用量统计、审计和备份都在管理后台配置。
    </td>
  </tr>
</table>

## 📸 产品截图

### 桌面「工作」模式

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/work-home.jpg" alt="工作首页：侧边栏按项目列出任务"><br><sub><b>工作首页：</b>选择项目文件夹开始，也可以直接开始一个快速任务。</sub></td>
    <td width="50%"><img src="docs/screenshots/work-plan-approval.jpg" alt="Agent 修改文件前先确认实施计划"><br><sub><b>先看计划再动手：</b>确认计划之后才开始改动。</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/work-task.jpg" alt="已完成的任务：用时、模型、用量和改动文件"><br><sub><b>完成一次任务：</b>回复下方显示用时、模型、用量和改动摘要。</sub></td>
    <td><img src="docs/screenshots/work-inspect.gif" alt="展开工具记录并审查 Git 差异"><br><sub><b>过程全透明：</b>展开工具记录，逐处查看 Git 差异。</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/work-local-use.jpg" alt="首次启动时选择「本地使用」"><br><sub><b>本地使用：</b>不部署服务器，用自己的密钥直接进入「工作」模式。</sub></td>
    <td><img src="docs/screenshots/connectors.jpg" alt="发现远程连接器，点「登录」即可使用"><br><sub><b>连接器：</b>浏览 MCP 注册表，通过 OAuth 一键登录。</sub></td>
  </tr>
</table>

### 对话、研究与创作

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/chat-tool-calls.jpg" alt="研究任务中的思考过程与工具调用"><br><sub><b>过程看得见：</b>每一次搜索、读网页和调用技能都会列出来。</sub></td>
    <td width="50%"><img src="docs/screenshots/chat-artifacts.jpg" alt="回复中的图表与生成的 PPT 文件"><br><sub><b>能直接用的结果：</b>一次提问生成图表和 PPTX。</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/chat-search.jpg" alt="搜索回答中的配图与网页引用"><br><sub><b>搜索回答：</b>配图注明来源，网页引用显示为站点链接。</sub></td>
    <td><img src="docs/screenshots/illustrated-theme.jpg" alt="星轨观测台插画主题"><br><sub><b>插画主题：</b>六个用代码绘制的场景，各有配套的强调色。</sub></td>
  </tr>
</table>

### 管理后台

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/admin.jpg" alt="管理后台概览"><br><sub><b>管理后台：</b>成员、工作空间、套餐和动态。</sub></td>
    <td width="50%"><img src="docs/screenshots/admin-analytics.jpg" alt="用量与成本统计"><br><sub><b>用量与成本：</b>按模型、用户和时间统计。</sub></td>
  </tr>
</table>

## 🧩 功能一览

<details open>
<summary><b>对话与研究</b></summary>

- 多模型对话：支持分支、编辑重发、停止重试和项目整理，可以分享为链接或图片。
- 联网搜索（含 AnySearch、Keenable、Firecrawl、TinySearch，以及支持图片搜索的 SearXNG），回答上方显示配图，网页引用显示为站点链接。
- 深度研究：多轮搜索、通读网页、反思。结论经交叉验证后分为已确认、有争议和未证实，然后再写报告。
- 生成式界面：指标卡、标签页、表格，折线、柱状、饼图、散点、热力图和仪表盘，可编辑的函数图像、计算器、清单、测验和表单。生成的 HTML 运行在隔离沙盒里，不能联网，也不能读写存储。
- 代码沙箱：生成图片、报告、表格和演示文稿。Office 文档可以在浏览器里预览和编辑，还有可选的 AI PPT 工作台。
- 支持多家语音识别服务的语音输入、拍照上传，以及适配移动端的布局。

</details>

<details>
<summary><b>知识库、文件与团队</b></summary>

- 把常用文档整理成知识库，回答时引用原文并标出来源；管理员可以查看每轮回复实际检索到的内容。
- 项目把相关的对话、文件和知识放在一起。
- 个人与团队空间分开，可以邀请成员进入指定空间一起协作。
- 统一的文件页，集中管理上传的文件和已发布的 Artifact。

</details>

<details>
<summary><b>桌面「工作」模式</b></summary>

- **项目与快速任务：** 任务按项目分组，可以重命名、复制、交接到新任务，或者分享成公开快照。
- **先计划再执行：** 支持计划模式和逐项批准工具操作，Agent 拿不准时会用选择题来问你。
- **过程透明：** 思考过程和工具调用可以展开，编辑结果直接显示差异，每轮记录用时、模型和用量。
- **运行中可插话：** 可以排队补充消息、发送纠正、停止、重试，或者切换分支。
- **Git、文件与终端：** 暂存、提交、切换分支、查看历史；浏览和编辑文件，保存前检查冲突；多标签终端、本地开发服务器预览，从检查点恢复文件。
- **模型来源：** 可以用服务器开放的账号模型（按积分计费），也可以用自己的 API Key、支持的 OAuth 登录或自定义端点。
- **扩展：** 技能（可以从魔搭社区安装）、支持 OAuth 登录的远程 MCP 连接器、子代理，以及来自 npm 或 Git 的扩展包。
- **长任务：** 自动压缩上限可以在 64K 到 512K 之间调整，让长任务每次发出的请求更小。
- **配对设备：** 在已登录的浏览器里查看并继续桌面端的任务。

</details>

<details>
<summary><b>管理与运维</b></summary>

- 渠道、模型和路由策略；登录方式和注册规则；内容审核；工具、MCP 和技能。
- 用户组、套餐、积分、每日签到、兑换码、支付和额度。
- 用量与成本统计、调用记录、审计和工具诊断。
- 系统提示词编辑器、备份导出与导入、从服务器目录恢复、一键更新。
- 界面语言：简体中文、繁體中文、English、日本語、Français。

</details>

## 🏗️ 产品架构

<p align="center">
  <img src="docs/brand/architecture.zh-CN.svg" alt="Aivory 架构：网页、移动端与桌面客户端；Go 服务端负责对话、渠道路由、知识库、工具、团队、认证、计费与管理；基于 Pi SDK 的「工作」模式 Agent；数据层、沙箱与模型服务商" width="100%">
</p>

- **Aivory 服务端（Go）：** 一个应用容器在同一个域名下同时提供网页界面和 `/api` 后端。模型服务商的密钥保存在管理后台的渠道配置里，不会写进前端构建。
- **客户端：** React 19 网页端（可以安装为 PWA），以及支持 Windows、macOS、Linux 的 Electron 桌面客户端。
- **「工作」模式 Agent：** 桌面端的 Agent 运行时基于 [Pi SDK](https://github.com/earendil-works/pi)（`@earendil-works/pi-coding-agent` 和 `@earendil-works/pi-ai`）构建。Aivory 在此之上加入了任务界面、计划确认，Git、文件和终端面板，文件检查点、连接器和服务器配对。文件和命令始终留在你自己的电脑上。
- **数据层与沙箱：** 数据层随部署方式选择，代码在隔离的沙箱服务中运行。

| 部署方式 | 业务数据 | 向量 | 缓存与队列 | 沙箱 |
| --- | --- | --- | --- | --- |
| **个人版** | SQLite | SQLite 内置向量 | 进程内 | 可选（`--profile sandbox` 或外部沙箱） |
| **完整版** | PostgreSQL 16 | Qdrant | Redis 7 | 内置 |

## 🚀 部署

**环境要求：** 一台 Linux 服务器，安装 Docker 24 或更新版本以及 Docker Compose 插件。**个人版**适合个人使用和演示，**完整版**适合团队和长期运行的实例。两个版本都通过 `80` 端口对外提供服务（容器端口 `8787`）。

### 个人版

```bash
git clone https://github.com/hjxwz123/Aivory.git
cd Aivory/deploy
cp .env.personal.example .env.personal
# 设置 JWT_SECRET（例如 openssl rand -hex 32）
# 使用域名或 HTTPS 反向代理时，同时设置 ALLOWED_ORIGINS
docker compose --env-file .env.personal -f docker-compose.personal.yml pull
docker compose --env-file .env.personal -f docker-compose.personal.yml up -d
```

个人版使用单个 SQLite 数据库，适合单个应用实例。持久化数据保存在 `DATA_DIR` 下（默认 `deploy/data-personal`）。需要运行 Python 代码时，可以在 **管理后台 → 工具** 中连接外部沙箱，或者加上 `--profile sandbox` 启动内置沙箱（详见[部署指南](deploy/README.zh-CN.md)）。

### 完整版

```bash
git clone https://github.com/hjxwz123/Aivory.git
cd Aivory/deploy
cp .env.example .env
# 为 POSTGRES_PASSWORD、REDIS_PASSWORD 和 JWT_SECRET 设置强密码
# 将 ALLOWED_ORIGINS 设置为站点的完整来源，例如 https://chat.example.com
docker compose --env-file .env -f docker-compose.prod.yml pull
docker compose --env-file .env -f docker-compose.prod.yml up -d
```

### 首次使用

1. 打开 `http://<服务器地址>`，在初始化页面创建的第一个账号会成为管理员。
2. 在 **管理后台 → 渠道** 中添加模型服务商，然后选择默认模型。
3. 可选：在管理后台配置搜索、知识库所需的向量模型、登录方式和套餐。
4. 可选：安装[桌面客户端](https://github.com/hjxwz123/Aivory/releases)并连接你的服务器，或者选择 **「本地使用」**，不连服务器直接使用「工作」模式。

> [!TIP]
> 公网部署时请在应用前面配置 HTTPS，不要把数据库服务暴露到公网。

> [!NOTE]
> OpenAI 兼容端点 [A2Agent](https://a2agent.me) 已使用 `deepseek-v4-flash` 通过 Chat Completions 测试，包括流式文本、工具调用和工具结果续写。这只是有限的兼容性检查，不代表认证或背书。

### 升级

部署指定版本时，把环境文件中的 `IMAGE_TAG` 设置为不带开头 `v` 的版本号（例如 `2.6.0`）。如果设置了 `APP_IMAGE_TAG` 或 `SANDBOX_IMAGE_TAG`，也要改成同一版本。保留已有的数据卷和 `DATA_DIR`，升级前先备份。管理员也可以在管理后台使用一键更新。

```bash
# 完整版
docker compose --env-file .env -f docker-compose.prod.yml pull
docker compose --env-file .env -f docker-compose.prod.yml up -d --no-build

# 个人版
docker compose --env-file .env.personal -f docker-compose.personal.yml pull
docker compose --env-file .env.personal -f docker-compose.personal.yml up -d --no-build
```

### 备份与恢复

恢复完整备份时，把 ZIP 文件放进 `BACKUP_DIR`。完整版默认的主机路径是 `deploy/data/backups`，个人版是 `deploy/data-personal/backups`。打开 **管理后台 → 备份与迁移**，选择 **从服务器目录恢复**，然后输入 `REPLACE`。

> [!WARNING]
> 恢复会替换当前所有数据。请另外保存一份备份文件，并先备份目标实例。

指定版本部署、反向代理配置、存储路径和故障恢复等内容，请参阅[部署指南](deploy/README.zh-CN.md)和[产品文档](https://docs.aivorygo.com)。

## 📚 文档

| | |
| --- | --- |
| [产品文档](https://docs.aivorygo.com) | 快速开始、使用指南、管理后台、沙箱、故障排查 |
| [部署指南](deploy/README.zh-CN.md) | 部署方式、环境变量、反向代理、存储、恢复 |
| [配置参考](docs/config-reference.zh-CN.md) | 全部配置项 |
| [更新日志](docs/releases) | 各版本的改动 |
| [在线体验](https://demo.aivorygo.com) | 无需安装，直接试用 |

## 🏢 谁在使用 Aivory

已经有团队在日常工作中使用 Aivory。如果你的团队也在用，欢迎让我们把你们展示在这里和项目网站上。

**如何加入展示：** 发邮件至 [support@aivorygo.com](mailto:support@aivorygo.com)，附上：

1. 团队或公司名称，以及网站链接
2. Logo（SVG 或透明背景的 PNG）
3. 可选：一句话介绍你们怎么使用 Aivory
4. 同意我们展示你们名称和 Logo 的确认

加入展示的团队，反馈和功能建议会被优先处理，也可以优先获得技术支持和定制开发服务。是否加入完全自愿，随时可以要求撤下。

<!-- 用户展示：团队书面确认后，在这里添加 Logo。 -->

## 💼 支持与定制开发

需要部署或运维方面的帮助，或者想为团队定制功能，请发邮件至 **[support@aivorygo.com](mailto:support@aivorygo.com)**。可以提供：

- **部署与运维：** 私有化部署、版本升级、数据迁移、备份和故障排查。
- **定制开发：** 新功能开发，对接内部系统和模型服务商，品牌定制，单点登录。
- **团队落地：** 为你的组织配置工作空间、模型、套餐和权限。

对其他人也有帮助的 bug 和功能建议，欢迎直接[提 issue](https://github.com/hjxwz123/Aivory/issues)。

## 🤝 参与贡献

欢迎提 issue 和 PR。较大的改动请先开 issue 讨论。PR 请说明要解决的问题和用户能看到的效果，并附上改动有效的证据。

如果 Aivory 对你有帮助，点个 ⭐ 能让更多人看到它。

## 🙏 致谢

- **[LINUX DO](https://linux.do)**：感谢 LINUX DO 社区的佬友们。大家的反馈、bug 报告和建议，一个版本接一个版本地塑造了今天的 Aivory。
- **[Pi](https://github.com/earendil-works/pi)**：Aivory 桌面端「工作」模式的 Agent 基于 Mario Zechner 及贡献者开发的 Pi SDK（`@earendil-works/pi-coding-agent`、`@earendil-works/pi-ai`）构建。Pi 的 Agent 循环、工具体系和模型接入层是「工作」模式的基础。Pi SDK 采用 MIT 协议，其许可证和署名随桌面版一同分发。
- 同样感谢 [Qdrant](https://qdrant.tech/)、[Radix UI](https://www.radix-ui.com/)，以及所有帮助 Aivory 变得更好的开源项目和贡献者。

## 📄 许可证

Aivory 采用 [Apache License 2.0](./LICENSE)。你可以自由使用、修改和分发，包括商业用途，只需保留许可证和版权声明。第三方声明和源码信息请参阅[分发许可证说明](./licenses/README.md)。

**名称与 Logo：** Apache License 不授予 Aivory 名称和 Logo 的使用权（第 6 条）。欢迎说明你的产品“基于 Aivory”或“由 Aivory 驱动”；但未经书面许可，请不要把 Aivory 的名称或 Logo 用作你自己的产品或服务名称，也不要以让人误以为获得官方认可的方式使用。如有疑问，请联系 [support@aivorygo.com](mailto:support@aivorygo.com)。
