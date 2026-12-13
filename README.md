# cpa-public-usage

一个**匿名、只读、脱敏**的公开额度 + 用量页面，给 [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)（CPA）和 CPAMP 用。
作为旁路容器（sidecar）跑在你现有的 CPA / CPAMP 旁边，不需要换 CPA 镜像，也不需要挂载 auth 目录。

![desktop, light](shots/rich-light-1440.png)

![desktop, dark](shots/rich-dark-1440.png)

<p align="center"><img src="shots/sparse-light-1440.png" width="49%" alt="sparse data"> <img src="shots/sparse-dark-1440.png" width="49%" alt="sparse data, dark"></p>
<p align="center"><img src="shots/sparse-light-390.png" width="260" alt="mobile"></p>

浅色 / 深色 / 跟随系统 三种主题（右上角切换，记在浏览器本地，加载时不闪烁）。

## 它展示什么

- **额度池**：Codex / Claude / Gemini CLI / Antigravity 每类账号的可用数、平均剩余额度、最近恢复时间；其他类型（如 Qwen）只显示可用数。
- **账号**：每个账号只显示别名（`Codex #1`）、套餐、状态（正常 / 已用尽 / 需重新登录 / 已停用…）和各窗口（5 小时、每周、按模型）的剩余百分比与重置倒计时。
- **用量**（需要 CPAMP）：24h / 7d / 30d 的请求数、Tokens、费用估算（可关闭）、趋势图和按模型分布。

不会出现：邮箱、auth 文件名、auth_index、项目 ID、token、上游地址/端口/版本、管理接口路径。详见 [SECURITY-AUDIT.md](SECURITY-AUDIT.md)。

## 部署

### 1. 准备 `.env`

```bash
cp .env.example .env
```

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `CPA_BASE_URL` | CPA 管理 API 地址，填**内网**服务名，如 `http://cli-proxy-api:8317` | – |
| `CPA_MANAGEMENT_KEY` | CPA 管理密钥（remote-management secret-key） | – |
| `CPAMP_BASE_URL` | CPAMP Manager Server 地址，如 `http://cpamp:18317`（可选） | – |
| `CPAMP_ADMIN_KEY` | CPAMP Admin Key（可选） | – |
| `CACHE_TTL_SECONDS` | 快照缓存秒数（≥10）。无论多少访问，上游每个 TTL 最多被请求一次 | `60` |
| `MASK_MODE` | `alias`（`Codex #1`，推荐）或 `partial`（邮箱前两位，如 `al***@`） | `alias` |
| `SITE_TITLE` | 页面标题 | `服务状态` |
| `HIDE_COST` | 隐藏费用估算 | `false` |
| `HIDE_PROVIDERS` | 逗号分隔，完全隐藏某些类型，如 `qwen,antigravity` | 空 |
| `TIME_ZONE` | 用量图表分桶与时间标签的时区（24 个小时桶 / 7、30 个自然日桶，空桶补零） | `Asia/Shanghai` |
| `RATE_LIMIT_PER_MINUTE` | 每个客户端每分钟请求 `/api/public` 的上限 | `60` |
| `TRUST_PROXY` | 用 `X-Forwarded-For` 识别客户端（在自己的反代/CDN 后面时为 `true`） | `true` |

只配 CPAMP 时，额度会通过 CPAMP 的 `/v0/management` 代理获取；只配 CPA 时不显示用量卡片。

### 2. 加到你的 compose 里

把下面这段加进 CPA / CPAMP 所在的 `docker-compose.yml`（完整示例见 [docker-compose.example.yml](docker-compose.example.yml)）：

```yaml
services:
  cpa-public-usage:
    image: ghcr.io/sakuralaaa/cpa-public-usage:latest
    container_name: cpa-public-usage
    restart: unless-stopped
    env_file: .env
    ports:
      - "127.0.0.1:3000:3000"   # 只给本机反代用
    read_only: true
    tmpfs: [/tmp, /app/.next/cache]
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    # 与 CPA / CPAMP 在同一个内部网络里，.env 里用它们的服务名
```

```bash
docker compose up -d cpa-public-usage
curl -s http://127.0.0.1:3000/api/health   # {"ok":true}
```

### 3. 反代 / CDN

用**单独的域名**（例如 `status.example.com`）通过 Caddy / Nginx / Cloudflare Tunnel 指向 `127.0.0.1:3000`。Caddy 示例：

```
status.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

镜像：`ghcr.io/sakuralaaa/cpa-public-usage`，`linux/amd64` + `linux/arm64`，标签 `latest` / `x.y.z` / `x.y` / `sha-xxxxxxx`。

## 安全建议（务必看）

这个页面的目的就是让别人**看不出、也摸不到**你的 CPA / CPAMP。代码层面已经做到（见 [SECURITY-AUDIT.md](SECURITY-AUDIT.md)），部署时还需要：

1. **用独立域名，最好套 CDN**（如 Cloudflare 代理模式），不要和 CPA / CPAMP 面板共用域名或子路径，也不要用源站 IP 直接访问。
2. **不要把 CPA（8317）和 CPAMP 的端口暴露到公网**。compose 里去掉它们的 `ports:`，或者只绑 `127.0.0.1`；防火墙只放行 80/443。
3. **sidecar 只放在内部 docker 网络**里访问 CPA / CPAMP，`.env` 里填服务名，不要填公网地址。
4. 本容器只发布在 `127.0.0.1:3000`，由反代对外；如果直接对外暴露，请把 `TRUST_PROXY=false`，否则伪造 `X-Forwarded-For` 可以绕过限流（上游仍受缓存保护）。
5. 管理密钥只放在 `.env` / secrets 里，不要用 `NEXT_PUBLIC_` 前缀，不要作为 build 参数传入镜像。
6. 默认 `MASK_MODE=alias`；`partial` 会显示邮箱前两位，介意就别开。
7. 页面带 `noindex`，但公开页面终究是公开的：不想让人知道的类型用 `HIDE_PROVIDERS` 隐藏。

## 开发

```bash
npm ci
npm run mock          # 本地 mock CPA(:8317) + CPAMP(:18317)；MOCK_SCENARIO=sparse npm run mock 为只有 1 个账号、2 次请求的稀疏数据
CPA_BASE_URL=http://127.0.0.1:8317 CPA_MANAGEMENT_KEY=mock-mgmt-key \
CPAMP_BASE_URL=http://127.0.0.1:18317 CPAMP_ADMIN_KEY=mock-admin-key npm run dev
npm test              # vitest（含安全测试）
npm run build && npm run leak-check   # 对生产构建做来源泄漏检查
```

CI（`.github/workflows/docker.yml`）：类型检查 → 单元/安全测试 → 带 canary 上游值的生产构建 → leak-check → 分别在原生 `ubuntu-latest`（amd64）和 `ubuntu-24.04-arm`（arm64）runner 上构建并按 digest 推送 → 合并多架构 manifest。不使用 QEMU。

## 致谢 / License

MIT。额度解析（Codex / Claude normalizer、登出检测、采样退避策略）改编自 [magoz/usage](https://github.com/magoz/usage)（MIT，Copyright (c) 2026 Magoz）。

---

## English

**cpa-public-usage** is an anonymous, read-only, desensitized public quota + usage page for CLIProxyAPI (CPA) and CPAMP. It runs as a sidecar next to your existing stack; no CPA image swap and no auth-dir mount (quota is fetched through CPA's `/v0/management/api-call` with `$TOKEN$` substitution).

- Shows per-provider pools, aliased accounts (`Codex #1`) with window percentages and reset countdowns, and CPAMP usage (requests / tokens / est. cost, by model).
- Never shows emails, auth file names, auth indexes, tokens, or anything that identifies the origin (URLs, hosts, ports, versions, management routes). See [SECURITY-AUDIT.md](SECURITY-AUDIT.md).

Deploy: `cp .env.example .env`, fill `CPA_BASE_URL` / `CPA_MANAGEMENT_KEY` (and optionally `CPAMP_BASE_URL` / `CPAMP_ADMIN_KEY`), add the service from [docker-compose.example.yml](docker-compose.example.yml), and put it behind its own domain/CDN via a reverse proxy. Keep CPA/CPAMP ports off the public internet and reach them only over the internal docker network.

Image: `ghcr.io/sakuralaaa/cpa-public-usage` (amd64 + arm64). License: MIT; quota parsing adapted from [magoz/usage](https://github.com/magoz/usage) (MIT, © 2026 Magoz).
