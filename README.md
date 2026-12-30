<p align="right">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<picture>
  <source media="(max-width: 600px)" srcset="docs/brand/readme-header-compact.svg">
  <img src="docs/brand/readme-header.svg" alt="Aivory — Self-hosted AI workspace" width="100%">
</picture>

<p align="center">
  <a href="https://github.com/hjxwz123/Aivory/releases"><img alt="Release" src="https://img.shields.io/github/v/release/hjxwz123/Aivory?include_prereleases&label=release&color=7c5cff"></a>
  <a href="./LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-4fbf8f"></a>
  <img alt="Docker: amd64 / arm64" src="https://img.shields.io/badge/docker-amd64%20%7C%20arm64-2496ed?logo=docker&logoColor=white">
  <img alt="Desktop: Windows / macOS / Linux" src="https://img.shields.io/badge/desktop-Windows%20%7C%20macOS%20%7C%20Linux-555">
  <a href="https://github.com/hjxwz123/Aivory/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/hjxwz123/Aivory?style=flat&color=f5c451"></a>
</p>

<p align="center">
  <a href="https://demo.aivorygo.com"><strong>Live demo</strong></a> ·
  <a href="https://docs.aivorygo.com"><strong>Documentation</strong></a> ·
  <a href="https://github.com/hjxwz123/Aivory/releases"><strong>Desktop download</strong></a> ·
  <a href="#-deploy"><strong>Deploy</strong></a> ·
  <a href="deploy/README.md"><strong>Deployment guide</strong></a> ·
  <a href="#-support-and-custom-development"><strong>Support</strong></a>
</p>

# Aivory

**A self-hosted AI workspace for individuals and teams.** Conversations, research, knowledge bases, files, and team collaboration live in one place. You choose the model providers, and your data stays on your own server.

Aivory is open source under the [Apache License 2.0](./LICENSE). **It is free for personal and commercial use, including inside your company. No license key, no registration.**

The desktop app adds **Work mode**: an agent that reads and writes the files in your project, runs commands, and keeps the conversation, changes, and results of each task together. It can use the models on your Aivory server or run on its own, with no server at all.

![Aivory product overview showing chat, team workspaces, sandbox, and administration](docs/screenshots/aivory-readme-cover.png)

## ✨ Why Aivory

<table>
  <tr>
    <td width="33%" valign="top">
      <h4>🏠 Your server, your data</h4>
      Deploy with Docker in minutes. Use a single SQLite file for personal use, or PostgreSQL + Redis + Qdrant for teams. Images are built for amd64 and arm64.
    </td>
    <td width="33%" valign="top">
      <h4>🔀 Any model, with failover</h4>
      Connect OpenAI Chat and Responses, Anthropic, Gemini, DeepSeek, or any OpenAI-compatible endpoint. Channels are ordered by priority and weight. If one fails before any output appears, the request moves to the next channel.
    </td>
    <td width="33%" valign="top">
      <h4>🧑‍💻 An agent on your computer</h4>
      Work mode plans before it edits, asks before it acts, and shows every tool call and diff. Git, files, a terminal, and a web preview sit next to each task.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h4>🔎 Research that cites sources</h4>
      Web search, deep research that splits findings into confirmed, disputed, and unverified, and knowledge bases that cite the passages they used.
    </td>
    <td valign="top">
      <h4>📊 Answers that do more than text</h4>
      Charts, metric cards, tables, quizzes, and forms render directly in replies. Code runs in an isolated sandbox and produces files you can download, including reports, spreadsheets, and slides.
    </td>
    <td valign="top">
      <h4>🏢 Ready to run for a team</h4>
      Team workspaces, user groups, plans, credits, redemption codes, payments, quotas, usage analytics, audit logs, and backups are all managed in the admin console.
    </td>
  </tr>
</table>

## 📸 Screenshots

### Desktop Work mode

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/work-home.jpg" alt="Work mode home: projects and tasks in the sidebar"><br><sub><b>Work home:</b> start from a project folder or a quick task.</sub></td>
    <td width="50%"><img src="docs/screenshots/work-plan-approval.jpg" alt="Reviewing an implementation plan before the agent edits files"><br><sub><b>Plan first:</b> approve the plan before anything changes.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/work-task.jpg" alt="A finished task with time, model, usage, and changed files"><br><sub><b>A finished task:</b> time, model, tokens, and a summary of changed files.</sub></td>
    <td><img src="docs/screenshots/work-inspect.gif" alt="Expanding tool calls and reviewing the Git diff"><br><sub><b>Review everything:</b> expand tool calls and step through the Git diff.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/work-local-use.jpg" alt="Choosing Use locally on first launch"><br><sub><b>Use locally:</b> run Work mode with no server, using your own keys.</sub></td>
    <td><img src="docs/screenshots/connectors.jpg" alt="Discovering remote connectors with one-click sign-in"><br><sub><b>Connectors:</b> browse the MCP registry and sign in with OAuth.</sub></td>
  </tr>
</table>

### Chat, research, and creation

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/chat-tool-calls.jpg" alt="Reasoning and tool calls during a research task"><br><sub><b>Visible reasoning:</b> each search, page read, and skill used is listed.</sub></td>
    <td width="50%"><img src="docs/screenshots/chat-artifacts.jpg" alt="Charts and a generated PowerPoint file in a reply"><br><sub><b>Results you can use:</b> charts and a generated PPTX from a single request.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/chat-search.jpg" alt="Image gallery and web citations in a search answer"><br><sub><b>Search answers:</b> sourced images and site citations.</sub></td>
    <td><img src="docs/screenshots/illustrated-theme.jpg" alt="Observatory illustrated theme"><br><sub><b>Illustrated themes:</b> six scenes drawn in code, each with its own accent color.</sub></td>
  </tr>
</table>

### Administration

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/admin.jpg" alt="Admin overview"><br><sub><b>Admin console:</b> members, workspaces, plans, and activity.</sub></td>
    <td width="50%"><img src="docs/screenshots/admin-analytics.jpg" alt="Usage and cost analytics"><br><sub><b>Usage and cost:</b> analytics by model, user, and time.</sub></td>
  </tr>
</table>

## 🧩 Features

<details open>
<summary><b>Conversations and research</b></summary>

- Multi-model chat with branches, edit and resend, stop and retry, projects, and sharing as a link or image.
- Web search (including AnySearch, Keenable, Firecrawl, TinySearch, and SearXNG with image search) with an image gallery and site citations.
- Deep research: several rounds of searching, reading, and reflecting. Conclusions are cross-checked and labeled confirmed, disputed, or unverified before the report is written.
- Generative UI: metric cards, tabs, tables, line, bar, pie, scatter, heatmap, and gauge charts, editable function plots, calculators, checklists, quizzes, and forms. The generated HTML runs in an isolated sandbox with no network or storage access.
- A code sandbox that produces images, reports, spreadsheets, and presentations. You can preview and edit Office documents in the browser, and an optional AI PPT workspace is available.
- Voice input with several speech-to-text providers, plus camera capture and a responsive mobile layout.

</details>

<details>
<summary><b>Knowledge, files, and teams</b></summary>

- Turn the documents you use often into knowledge bases. Answers cite the passages they used, and admins can see what was retrieved for each reply.
- Projects keep related conversations, files, and knowledge together.
- Personal and team workspaces are separate. You can invite members to specific workspaces.
- A unified file page for uploads and published Artifacts.

</details>

<details>
<summary><b>Desktop Work mode</b></summary>

- **Projects and quick tasks:** tasks are grouped by project. You can rename, duplicate, hand off, or share a task as a public snapshot.
- **Plan, then act:** plan mode, per-tool approval, and multiple-choice questions when the agent is unsure.
- **Transparent runs:** expandable reasoning and tool calls, inline diffs, and per-turn time, model, and token usage.
- **Steer while it runs:** queue follow-ups, send corrections, stop, retry, and switch between branches.
- **Git, files, and terminal:** stage, commit, branch, and view history. Browse and edit files with conflict checks, open multiple terminal tabs, preview a local dev server, and restore files from checkpoints.
- **Models:** account models from your server (billed in credits), your own API keys, supported OAuth sign-ins, or custom endpoints.
- **Extensions:** skills (including installs from ModelScope), remote MCP connectors with OAuth sign-in, sub-agents, and extension packages from npm or Git.
- **Long tasks:** configurable auto-compaction from 64K to 512K tokens, so long tasks send smaller requests.
- **Paired devices:** follow and continue desktop tasks from a signed-in browser.

</details>

<details>
<summary><b>Administration and operations</b></summary>

- Channels, models, and routing policies; login methods and registration rules; moderation; tools, MCP, and skills.
- User groups, plans, credits, daily check-in, redemption codes, payments, and quotas.
- Usage and cost analytics, call logs, auditing, and tool diagnostics.
- System prompt editor, backup export and import, restore from a server directory, and one-click updates.
- Interface languages: English, 简体中文, 繁體中文, 日本語, Français.

</details>

## 🏗️ Architecture

<p align="center">
  <img src="docs/brand/architecture.svg" alt="Aivory architecture: web, mobile, and desktop clients; a Go server with chat, routing, RAG, tools, teams, auth, billing, and admin; a Work mode agent built on the Pi SDK; data, sandbox, and model providers" width="100%">
</p>

- **Aivory server (Go):** a single app container serves the web UI and the `/api` backend from the same origin. Provider keys are stored in admin channel settings, never in frontend builds.
- **Clients:** a React 19 web app (installable as a PWA) and an Electron desktop app for Windows, macOS, and Linux.
- **Work mode agent:** the desktop agent runtime is built on the [Pi SDK](https://github.com/earendil-works/pi) (`@earendil-works/pi-coding-agent` and `@earendil-works/pi-ai`). Aivory adds the task UI, plan approval, Git, file, and terminal panels, checkpoints, connectors, and server pairing. Files and commands always stay on your computer.
- **Data and sandbox:** the data layer scales with the deployment profile. Code runs in an isolated sandbox service.

| Profile | Business data | Vectors | Cache and queue | Sandbox |
| --- | --- | --- | --- | --- |
| **Personal** | SQLite | SQLite embedded vectors | In-process | Optional (`--profile sandbox` or external) |
| **Full** | PostgreSQL 16 | Qdrant | Redis 7 | Bundled |

## 🚀 Deploy

**Requirements:** a Linux server with Docker 24 or later and the Docker Compose plugin. Use the **personal** profile for one person or a demo, and the **full** profile for teams and long-running instances. Both profiles expose the app on port `80` (container port `8787`).

### Personal deployment

```bash
git clone https://github.com/hjxwz123/Aivory.git
cd Aivory/deploy
cp .env.personal.example .env.personal
# Set JWT_SECRET (e.g. openssl rand -hex 32).
# Set ALLOWED_ORIGINS when serving from a domain or behind an HTTPS reverse proxy.
docker compose --env-file .env.personal -f docker-compose.personal.yml pull
docker compose --env-file .env.personal -f docker-compose.personal.yml up -d
```

The personal profile uses one SQLite database and is designed for a single app instance. Persistent data lives under `DATA_DIR` (default `deploy/data-personal`). To run Python code, connect an external sandbox in **Admin → Tools**, or start the bundled one with `--profile sandbox` (see the [deployment guide](deploy/README.md)).

### Full deployment

```bash
git clone https://github.com/hjxwz123/Aivory.git
cd Aivory/deploy
cp .env.example .env
# Set strong values for POSTGRES_PASSWORD, REDIS_PASSWORD and JWT_SECRET.
# Set ALLOWED_ORIGINS to the exact site origin, e.g. https://chat.example.com
docker compose --env-file .env -f docker-compose.prod.yml pull
docker compose --env-file .env -f docker-compose.prod.yml up -d
```

### First run

1. Open `http://<your-server>`. The first account created on the setup page becomes the administrator.
2. Add a model provider in **Admin → Channels**, then choose the default models.
3. Optional: configure search, embeddings for knowledge bases, login methods, and plans in the admin console.
4. Optional: install the [desktop app](https://github.com/hjxwz123/Aivory/releases) and sign in to your server, or choose **Use locally** to run Work mode without one.

> [!TIP]
> For public deployments, put HTTPS in front of the app and never expose the database services to the internet.

> [!NOTE]
> The OpenAI-compatible endpoint [A2Agent](https://a2agent.me) was tested with `deepseek-v4-flash` using Chat Completions, including streaming text, tool calls, and tool-result continuation. This limited compatibility check is not a certification or endorsement.

### Upgrade

To deploy a specific release, set `IMAGE_TAG` in your environment file to the version without the leading `v` (for example `2.6.0`). If `APP_IMAGE_TAG` or `SANDBOX_IMAGE_TAG` is set, update it to the same version. Keep existing volumes and `DATA_DIR` in place, and back up first. Admins can also use one-click updates in the admin console.

```bash
# Full deployment
docker compose --env-file .env -f docker-compose.prod.yml pull
docker compose --env-file .env -f docker-compose.prod.yml up -d --no-build

# Personal deployment
docker compose --env-file .env.personal -f docker-compose.personal.yml pull
docker compose --env-file .env.personal -f docker-compose.personal.yml up -d --no-build
```

### Backup and restore

To restore a full backup, place the ZIP in `BACKUP_DIR`. The default host path is `deploy/data/backups` for the full profile and `deploy/data-personal/backups` for the personal profile. Open **Admin → Backup & Migration**, select **Restore from server directory**, and type `REPLACE`.

> [!WARNING]
> A restore replaces all current data. Keep a separate copy of the archive, and back up the destination first.

For version-specific deployment, proxy configuration, storage paths, and recovery procedures, see the [deployment guide](deploy/README.md) and the [documentation site](https://docs.aivorygo.com).

## 📚 Documentation

| | |
| --- | --- |
| [Product documentation](https://docs.aivorygo.com) | Getting started, user guide, admin, sandbox, troubleshooting |
| [Deployment guide](deploy/README.md) | Profiles, environment variables, proxies, storage, recovery |
| [Configuration reference](docs/config-reference.md) | All configuration options |
| [Release notes](docs/releases) | Changes in each version |
| [Live demo](https://demo.aivorygo.com) | Try Aivory without installing anything |

## 🏢 Who uses Aivory

Teams use Aivory for their day-to-day AI work. If your team does too, we would love to feature you here and on the project website.

**How to be listed:** email [support@aivorygo.com](mailto:support@aivorygo.com) with:

1. Your team or company name, and a link
2. Your logo (SVG or a transparent PNG)
3. Optional: a sentence on how you use Aivory
4. Confirmation that we may show your name and logo

Listed teams get priority on feedback and feature requests, and first access to support and custom development. Being listed is entirely optional, and you can ask to be removed at any time.

<!-- Showcase: add logos here once teams have confirmed in writing. -->

## 💼 Support and custom development

Need help deploying or running Aivory, or want features built for your team? Email **[support@aivorygo.com](mailto:support@aivorygo.com)**. We can help with:

- **Deployment and operations:** private deployment, upgrades, migration, backups, and troubleshooting.
- **Custom development:** features, integrations with your internal systems and model providers, branding, and single sign-on.
- **Team rollout:** setting up workspaces, models, plans, and permissions for your organization.

For bug reports and feature requests that others can benefit from, please [open an issue](https://github.com/hjxwz123/Aivory/issues) instead.

## 🤝 Contributing

Issues and pull requests are welcome. For substantial changes, open an issue before you start. Pull requests should explain the problem being solved, describe the user-facing result, and include evidence that the change works.

If Aivory is useful to you, a ⭐ helps others find it.

## 🙏 Acknowledgements

- **[LINUX DO](https://linux.do)**: thanks to the LINUX DO community for its feedback, bug reports, and suggestions, which have shaped Aivory release after release.
- **[Pi](https://github.com/earendil-works/pi)**: Aivory's desktop Work mode agent is built on the Pi SDK (`@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai`) by Mario Zechner and contributors. Its agent loop, tools, and provider layer are the foundation that Work mode builds on. The Pi SDK is MIT-licensed, and its license and attribution ship with the desktop build.
- Thanks also to [Qdrant](https://qdrant.tech/), [Radix UI](https://www.radix-ui.com/), and all the open-source projects and contributors who help improve Aivory.

## 📄 License

Aivory is licensed under the [Apache License 2.0](./LICENSE). You may use, modify, and distribute it, including commercially, as long as you keep the license and copyright notices. See the [distribution licenses](./licenses/README.md) for third-party notices and source information.

**Name and logo:** the Apache License does not grant rights to the Aivory name or logo (Section 6). You are welcome to say that your product is "based on Aivory" or "powered by Aivory". Please don't use the name or logo as the name of your own product or service, or in a way that suggests official endorsement, without written permission. For questions, contact [support@aivorygo.com](mailto:support@aivorygo.com).
