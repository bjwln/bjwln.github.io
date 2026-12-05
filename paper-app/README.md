# 论文分析工作台部署说明

这个目录是从桌面版“小软件”拆出的独立 Web 服务。它使用自己的登录页、会话和用户目录，不嵌入 Hexo 博客，也不把博客的任何内容暴露在论文服务的路由中。

## 访问边界

推荐把服务放在独立子域名 `paper.tysweb.site`。学生打开这个子域名时只会看到登录页和论文分析工作台。

**重要：** 子域名不能自动隐藏博客主站。如果 `tysweb.site`、`www.tysweb.site` 或 Pages 自带的 `*.pages.dev` 地址仍然是公开的，学生仍然可以直接访问它。若学生完全不能看到博客，必须保护这些入口，至少做到以下一项：

- 给博客主站、自定义域名和 Pages 的 `*.pages.dev` 地址增加教师专用访问控制，例如 Cloudflare Access。
- 使用与博客无关联的独立域名承载论文服务，并在分享时只提供该域名。
- 在课程期间关闭博客公开访问。

论文服务的 Cookie 只属于论文子域名，不会与博客共享会话。

## 推荐架构

```text
学生浏览器
    |
    | HTTPS
    v
Cloudflare (paper.tysweb.site)
    ^
    | 出站 Tunnel
    |
cloudflared
    |
    v
Gunicorn + Flask
    |
    +-- /data/users.db                 # 教师管理的账号
    +-- /data/users/<user_id>/documents
    +-- /data/users/<user_id>/uploads
    +-- /data/users/<user_id>/exports
```

每个学生的文献、上传文件和导出文件都在独立的用户目录中。API 端的所有读取和写入都会先绑定当前登录用户，不开放跨用户文献 ID。

## 当前内网服务器：Cloudflare Tunnel

这台 4090 服务器没有可用的公网入站地址，因此不要使用开放 80/443 的 Caddy 模式。Tunnel 只需要服务器主动向外连接 Cloudflare，不需要路由器端口映射。

### 1. 先检查出站网络

Cloudflare 当前要求 `cloudflared` 能出站访问以下域名的 `7844/TCP` 和 `7844/UDP`：

```text
region1.v2.argotunnel.com
region2.v2.argotunnel.com
```

先测试 DNS 和 TCP：

```bash
getent ahostsv4 region1.v2.argotunnel.com
getent ahostsv4 region2.v2.argotunnel.com
nc -vz -w 3 region1.v2.argotunnel.com 7844
nc -vz -w 3 region2.v2.argotunnel.com 7844
```

如果 `nc` 没有安装，可以使用固定 IP 测试：

```bash
timeout 5 bash -c '</dev/tcp/198.41.192.27/7844' && echo "region1 TCP 7844 OK"
timeout 5 bash -c '</dev/tcp/198.41.200.43/7844' && echo "region2 TCP 7844 OK"
```

如果 TCP 被拒绝或超时，需要让校方网络管理员放行到这两个域名的 `7844/TCP+UDP` 出站流量。DNS 的 A/CNAME 记录不能绕过这种出站限制。

### 2. 创建 Tunnel 和公开主机名

在 Cloudflare 控制台按以下顺序操作：

1. 打开 `Zero Trust > Networks > Tunnels`，创建名为 `paper-app` 的 Tunnel。
2. 选择 Docker 连接器，复制生成的 Tunnel Token。Token 等同服务器凭据，不要发到聊天或提交到 Git。
3. 在 Tunnel 的 `Public Hostname` 中添加：

```text
Subdomain: paper
Domain: tysweb.site
Service: http://paper:8000
```

`paper` 是 Docker Compose 内的服务名，不能写成 `localhost:8000`，因为 `cloudflared` 本身也在容器里运行。

Cloudflare 通常会自动创建以下代理记录，不需要手工填写服务器 IP：

```text
paper.tysweb.site CNAME <tunnel-id>.cfargotunnel.com Proxied
```

这里必须使用 CNAME。A 记录只适用于服务器有公网 IPv4、直接开放 `80/443` 的情况。`paper.tysweb.site` 只是 `tysweb.site` DNS 区域下的子域名，不需要单独购买。

### 3. 配置并启动

在服务器上创建环境文件：

```bash
cd /opt/paper-app
cp .env.example .env
python3 -c "import secrets; print(secrets.token_hex(32))"
```

把随机密钥和 Tunnel Token 写入 `.env`：

```dotenv
PAPER_SECRET_KEY=替换为刚生成的随机密钥
PAPER_SESSION_COOKIE_SECURE=true
PAPER_TUNNEL_TOKEN=替换为Cloudflare生成的Token
PAPER_LLM_BASE_URL=http://host.docker.internal:8001/v1
PAPER_LLM_MODEL=替换为实际模型名
PAPER_LLM_API_KEY=
```

启动论文应用和 Tunnel：

```bash
docker compose --profile tunnel up -d --build
docker compose ps
docker compose logs --tail=100 cloudflared
```

Tunnel 模式不会启动 Caddy，也不会向宿主机开放 `80/443`。确认 Tunnel 日志出现 `Registered tunnel connection` 后检查：

```bash
curl -fsS https://paper.tysweb.site/api/health
```

### 4. 封住博客的其他入口

只保护 `tysweb.site` 还不够，至少还要处理 `www.tysweb.site` 和 `tysweb.pages.dev`。

1. 在 `Zero Trust > Access controls > Applications` 创建自托管应用，分别保护 `tysweb.site` 和 `www.tysweb.site`，策略只允许教师账号或指定邮箱。
2. 在 `Workers & Pages > tysweb > Settings > General` 启用 Access policy，保护 Pages 项目。
3. 按 Cloudflare 当前文档，Pages 的默认策略主要保护预览部署；如果还需要保护生产 `tysweb.pages.dev`，在该策略对应的 Access 应用中将 Public hostname 改为 `tysweb.pages.dev`。如果仍要保护随机预览地址，再回到 Pages 设置重新启用一次 Access policy，使预览策略也保留。

完成后用无痕窗口逐项确认：

```text
https://tysweb.site              -> Cloudflare Access 登录
https://www.tysweb.site          -> Cloudflare Access 登录
https://tysweb.pages.dev         -> Cloudflare Access 登录
https://paper.tysweb.site        -> 论文应用自己的登录页
```

论文应用不需要再套一层 Cloudflare Access，否则学生会先遇到 Cloudflare 登录，再遇到应用登录。Cloudflare Access 在这里只用于封住博客入口。

## 有公网 IP：Caddy 直连模式

以下步骤假设服务器的 80 和 443 端口没有其他站点占用。

1. 把论文应用的 DNS 子域名指向服务器公网 IP，并确认路由器或云防火墙允许外部访问 80 和 443。
2. 在服务器安装 Docker Engine 和 Docker Compose Plugin。
3. 进入本目录并创建环境文件：

```bash
cd /opt/paper-app
cp .env.example .env
python3 -c "import secrets; print(secrets.token_hex(32))"
```

4. 把生成的值填入 `.env` 的 `PAPER_SECRET_KEY`，把 `PAPER_DOMAIN` 改成真实子域名，并把 DNS 配置为指向服务器公网 IPv4 的 A 记录。
5. 放行 80 和 443 端口，然后启动：

```bash
docker compose --profile direct up -d --build
docker compose ps
docker compose logs -f caddy
```

Caddy 会自动申请 HTTPS 证书。DNS 未生效、80/443 未放行或域名写错时，证书申请会失败。

如果 4090 服务器位于家庭或校园内网、没有公网 IP，直接填写这个 IP 无法让校外学生访问。请使用上面的 Cloudflare Tunnel 模式。无论使用哪种方案，服务器都必须保持开机、网络稳定，并让 Docker 随系统启动。

## 创建教师管理的账号

不开放自助注册。学生账号由教师在服务器上创建：

```bash
docker compose exec paper python -m core.users create student01 --display-name "学生一"
```

命令会交互式要求输入两次密码，密码不会写入命令历史。其他管理命令：

```bash
docker compose exec paper python -m core.users list
docker compose exec paper python -m core.users reset-password student01
docker compose exec paper python -m core.users disable student01
docker compose exec paper python -m core.users enable student01
```

停用账号不会删除其数据；重新启用后仍可使用原来的文献库。

## 连接服务器上的模型

模型配置只从服务器环境变量读取，学生页面不会显示地址、模型 ID 或 API Key。

在 `.env` 中配置 OpenAI 兼容接口：

```dotenv
PAPER_LLM_BASE_URL=http://host.docker.internal:8001/v1
PAPER_LLM_MODEL=your-model-name
PAPER_LLM_API_KEY=
PAPER_LLM_TIMEOUT=300
```

`paper` 服务已配置 `host.docker.internal`，因此 4090 服务器上如果把 vLLM、Ollama 的兼容接口监听在宿主机 `8001` 端口，容器通常可以直接访问。模型名称必须与推理服务实际暴露的名称一致。

修改模型配置后重启应用：

```bash
docker compose up -d --force-recreate paper
```

没有配置模型时，上传和本地检索仍可使用，页面会显示“离线检索模式”。4090 不是运行网页本身的必要条件；它只用于本地推理。

## 已有 Nginx 占用 80/443

如果服务器已经有博客或其他站点，不要直接启动本目录里的 `caddy` 服务。保留 `paper` 容器，并把现有 Nginx 反向代理到它：

```nginx
server {
    listen 443 ssl http2;
    server_name paper.tysweb.site;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    client_max_body_size 50m;
    proxy_read_timeout 300s;
    proxy_send_timeout 300s;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

此时只运行应用容器：

```bash
docker compose up -d --build paper
```

并让 Nginx 对外提供 HTTPS。Nginx 的站点配置只包含论文子域名，不要在其中增加博客主站的代理规则。

## 数据备份与恢复

账号数据库、文献解析结果、原文件和导出都在 Docker 卷 `paper_data` 中。备份时先短暂停止应用，确保 SQLite 处于一致状态：

```bash
docker compose stop paper
docker run --rm \
  -v paper-app_paper_data:/data:ro \
  -v "$PWD":/backup \
  alpine tar czf /backup/paper-data-$(date +%Y%m%d-%H%M%S).tar.gz -C /data .
docker compose start paper
```

如果 Compose 项目名不是 `paper-app`，用 `docker volume ls` 查看实际的 `*_paper_data` 名称。恢复前也应停止 `paper`，只向空数据卷解压，避免覆盖正在使用的数据库。

## 运维检查

```bash
curl -fsS https://paper.tysweb.site/api/health
docker compose ps
docker compose logs --tail=100 paper
```

长期在线依赖 Docker 的 `restart: unless-stopped`、持久化数据卷和已启动的 Docker 服务。服务器重启后，Docker 会自动重新拉起容器。

## 本地开发与测试

```bash
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
python -m pytest -q
python app.py
```

本地开发默认地址为 `http://127.0.0.1:8000`。生产环境必须通过 HTTPS 访问，并保持 `PAPER_SESSION_COOKIE_SECURE=true`。
