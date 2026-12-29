<p align="center">
<img src="https://raw.githubusercontent.com/cc63/ICON/main/Sub-Store.png" alt="Sub-Store" width="100">
</p>
<h1 align="center">Sub-Store</h1>

> Advanced Subscription Manager for QX, Loon, Surge, Stash, Egern and Shadowrocket

[![Build](https://github.com/sub-store-org/Sub-Store/actions/workflows/main.yml/badge.svg)](https://github.com/sub-store-org/Sub-Store/actions/workflows/main.yml) ![GitHub](https://img.shields.io/github/license/sub-store-org/Sub-Store) ![GitHub issues](https://img.shields.io/github/issues/sub-store-org/Sub-Store) ![GitHub closed pull requests](https://img.shields.io/github/issues-pr-closed-raw/Peng-Ym/Sub-Store) ![Size](https://img.shields.io/github/languages/code-size/sub-store-org/Sub-Store)
<br>
<a href="https://trendshift.io/repositories/4572" target="_blank"><img src="https://trendshift.io/api/badge/repositories/4572" alt="sub-store-org%2FSub-Store | Trendshift" height="20"/></a>
<a href="https://www.buymeacoffee.com/PengYM" target="_blank"><img src="https://www.buymeacoffee.com/assets/img/custom_images/orange_img.png" alt="Buy Me A Coffee" height="20"/></a></a>
[![联系推广](https://img.shields.io/badge/%E8%81%94%E7%B3%BB%E6%8E%A8%E5%B9%BF-26A5E4?style=flat&logo=telegram&logoColor=white)](https://t.me/xream_bot)

<table>
<tbody>
<tr>
<td width="180"><a href="https://www.rapidproxy.io/?ref=sub"><img src="./assets/banners/rapidproxy.jpg" alt="rapidproxy" width="150"></a></td>
<td><a href="https://www.rapidproxy.io/?ref=sub">RapidProxy</a> — 全球住宅代理服务
RapidProxy 提供 90M+ 住宅 IP，覆盖 195+ 个国家和地区，支持 HTTP(S)/SOCKS5、轮换与粘性会话，可灵活配置国家和地区定位，适用于网络访问、数据采集及代理连接测试。流量永不过期，在线率达 99.99%。
<br/>使用优惠码 RAPID10，享受 10% 折扣。<br/><a href="https://www.rapidproxy.io/?ref=sub">访问 RapidProxy</a></td>
</tr>
<tr>
<td width="180"><a href="https://api.muteki.site/register?aff=XREAM&promo=XREAM"><img src="./assets/banners/MaruCode.jpg" alt="MaruCode" width="150"></a></td>
<td><a href="https://api.muteki.site/register?aff=XREAM&promo=XREAM">MaruCode</a> 是一家偶尔做做慈善的小破站 API，自营号池，已运营半年有余，本站不搞充值营销套路，主要提供 Codex(GPT 6.3 Astra Sol等)、Claude Code(Claude Fable 5.2 Opus 5.5等)、GPT Image 2.6 等主流模型，支持 WebSocket 协议，明码标价(Codex 0.04x, Claude 0.25x)，实时汇率,支持Model指纹检测，欢迎学校、企业、工作室个人对接. <a href="https://images-2.muteki.site">生图工作台 🖼</a></td>
</tr>
</tbody>
</table>

📚 [文档/Doc](https://sub-store-org.github.io/doc) 🆕, [Wiki](https://github.com/sub-store-org/Sub-Store/wiki)

> **Frontend update:** Access to `sub-store.vercel.app` on Vercel is restricted. For now, use the default frontend at [sub.xream.eu.org](https://sub.xream.eu.org), hosted on Cloudflare Pages.

## sub.store Domain Safety Notice

### Statement

⚠️ `sub.store` is only the domain used by module-script rewrite MitM rules. It is not a public domain owned by us.

### Risk

If a request does not go through the rewrite, the data will be sent to the public `sub.store` service.

You can map `sub.store` to `127.0.0.1` or another local address to prevent accidental access to the public `sub.store`. However, ordinary users may still send requests to the public `sub.store` after switching or toggling configuration modules.

1. It could, in theory, redirect users to a fake frontend. This is only a possibility and does not imply that the owner of `sub.store` would do this. The current official frontend is [sub.xream.eu.org](https://sub.xream.eu.org).
2. It could receive user data from `sub.store`.

This creates a data leakage risk.

### Plan

After listening to suggestions from the group, we will not switch to a new domain for now. Choosing a new domain is also awkward: it needs to be related, short, and unlikely to be registered by someone else, at least in the short term.

This notice is published only as an announcement. No changes will be made for now.

Example:

```
[Host]
sub.store = 127.0.0.1
```

### CORS Allowlist

Sub-Store also supports a configurable browser CORS allowlist for the backend API. This does not change the module rewrite domain, but it limits which browser origins can read API responses through CORS.

- Node/server deployments use `SUB_STORE_CORS_ALLOWED_ORIGINS`; the default is `https://sub-store.vercel.app,http://substore.stash,https://substore.stash,https://sub.xream.eu.org`.
- Proxy App modules use the `cors` module argument; the default is `https://sub-store.vercel.app,http://substore.stash,https://substore.stash,https://sub.xream.eu.org`.
- Multiple origins can be separated by commas. Origins are matched exactly by scheme, host, and port. Set the value to `*` only when you accept the risk of any website reading the local backend through browser CORS.

## Subscription Flow Info Script

`flow-info.min.js` is a `generic` script that shows the data usage and expiry date of your subscriptions in a proxy app panel (Surge Panel, Stash Tile, Loon generic script). It reads the data stored by Sub-Store and uses the same logic as `/api/sub/flow/:name`, so one line is shown per subscription (nothing is merged). The script requests no Sub-Store HTTP API, so it also works where script requests are not processed by MITM/scripts.

Surge:

```
[Panel]
SubStoreFlow = script-name=SubStoreFlow,update-interval=3600

[Script]
SubStoreFlow = type=generic,timeout=30,script-path=https://github.com/sub-store-org/Sub-Store/releases/latest/download/flow-info.min.js,argument=sub=sub1,sub2&title=Subscriptions
```

Stash:

```yaml
tiles:
  - name: sub-store-flow
    interval: 3600
    title: Subscriptions
    icon: chart.bar.fill
    backgroundColor: "#663399"
    argument: "sub=sub1,sub2"

script-providers:
  sub-store-flow:
    url: https://github.com/sub-store-org/Sub-Store/releases/latest/download/flow-info.min.js
    interval: 86400
```

Loon:

```
[Script]
generic script-path=https://github.com/sub-store-org/Sub-Store/releases/latest/download/flow-info.min.js, tag=SubStoreFlow, timeout=30, argument=[sub=sub1,sub2]
```

Flow requests use the existing Sub-Store `backendRequestConcurrency` and `defaultTimeout` settings.

Arguments are joined by `&` (values may be URL-encoded), or passed as a JSON object:

| Argument                         | Default              | Description                                                                                                            |
| -------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `sub` / `col`                    |                      | Subscription / collection names, comma separated. Without both, every subscription that has flow information is listed |
| `target`                         | auto                 | `surge`, `stash`, `loon`, `egern` or `json` (structured result with a `subscriptions` array)                           |
| `preset`                         | `default`            | Built-in line templates: `default`, `compact`, `detail`, `emoji`                                                       |
| `title`                          | `订阅流量`           | Title template, supports `{count}`                                                                                     |
| `line`                           | from preset          | Template of one subscription                                                                                           |
| `noFlowLine`                     | `{name}: 无流量信息` | Template when a subscription has no flow information                                                                   |
| `errorLine`                      | `{name}: {error}`    | Template when fetching a subscription fails                                                                            |
| `separator`                      | `\n`                 | Line separator                                                                                                         |
| `empty`                          | `没有可显示的订阅`   | Content when nothing is shown                                                                                          |
| `dateFormat`                     | `YYYY-MM-DD`         | Tokens: `YYYY` `MM` `DD` `HH` `mm` `ss`                                                                                |
| `icon`, `iconColor`, `style`     |                      | Surge / Egern (same output as Surge)                                                                                   |
| `icon`, `backgroundColor`, `url` |                      | Stash only                                                                                                             |

Template variables: `{name}` `{rawName}` `{used}` `{upload}` `{download}` `{total}` `{remaining}` `{percent}` `{remainingPercent}` `{expire}` `{expireDays}` `{resetDays}` `{planName}` `{appUrl}` `{index}` `{count}` (`{error}` in `errorLine`). A segment wrapped in `[...]` is dropped when any variable inside it is empty, e.g. `{name}: {used}[ / {total}][ until {expire}]`. Use `\[`, `\]`, `\{`, `\}` for literal brackets and `\n` for a new line.

## Node push notifications

For Node deployments, `SUB_STORE_PUSH_SERVICE` accepts a Shoutrrr URL or an existing HTTP/HTTPS URL template. Shoutrrr URLs are sent in-process with [shoutrrr-ts](https://github.com/Delusions6515/shoutrrr-ts); a separate `shoutrrr` executable is no longer used or required. HTTP/HTTPS URL templates still use the existing request path and `[推送标题]` / `[推送内容]` placeholders.

The supported Shoutrrr URL families are Generic Webhook (`generic://`, `generic+https://`, `generic+http://`), Bark, Discord, Gotify, Google Chat (`hangouts://` alias), IFTTT, Join, Mattermost, ntfy, OpsGenie, Pushover, Pushbullet, Rocket.Chat, Slack, Microsoft Teams, Telegram, and Zulip. **Matrix (`matrix://`) and SMTP (`smtp://`) are not supported, and there is no fallback to the old executable.** Check existing configurations before upgrading; unsupported URLs produce a notification error instead of sending. See [upstream compatibility details](https://github.com/Delusions6515/shoutrrr-ts/blob/main/COMPATIBILITY.md) for URL options and caveats. Upstream checks use local Go-compatibility fixtures, not verified live delivery to every provider. The backend's tested Node version is in `.node-version`; check the upstream package for its current Node support.

Push URLs may contain secrets: treat `SUB_STORE_PUSH_SERVICE` as privileged configuration. Diagnostics from the Shoutrrr path do not print the configured URL. This change does not alter the HTTP/HTTPS URL template path or its existing logging behavior.

## Core functionalities:

1. Conversion among various formats.
2. Subscription formatting.
3. Collect multiple subscriptions in one URL.
4. Host and modify subscriptions/files

> The following descriptions of features may not be updated in real-time. Please refer to the actual available features for accurate information.

## 1. Subscription Conversion

### Supported Input Formats

[本地节点怎么写/How To Write A Local Node](https://telegram.me/zhetengsha/824)

> ⚠️ Do not use `Shadowrocket` or `NekoBox` to export URI and then import it as input. The URIs exported in this way may not be standard URIs. However, we have already supported some very common non-standard URIs (such as VMess, VLESS).

- [x] Proxy URI Scheme(`socks5`, `socks5+tls`, `http`, `https`(it's ok))

  example: `socks5+tls://user:pass@ip:port#name`

- [x] URI(AnyTLS, SOCKS, SS, SSR, VMess, VLESS, Trojan, Hysteria, Hysteria 2, TUIC v5, WireGuard, mieru, NaiveProxy)
  > NaiveProxy links use `naive+https://` or `naive+quic://`. The default port is 443.
  > Please note, HTTP(s) does not have a standard URI format, so it is not supported. Please use other formats.
- [x] Clash Proxies YAML
- [x] Clash Proxy JSON/JSON5/YAML(single line)
  > [NaiveProxy](https://telegram.me/zhetengsha/4308)
- [x] QX (SS, SSR, VMess, Trojan, HTTP, SOCKS5, VLESS, AnyTLS, Hysteria 2, mieru)
- [x] Loon (SS, SSR, VMess, Trojan, HTTP, SOCKS5, SOCKS5-TLS, WireGuard, VLESS, Hysteria 2, AnyTLS, TailScale, Snell)
- [x] Surge (Direct, SS, VMess, Trojan, HTTP, HTTPS, HTTP/2 CONNECT, SOCKS5, SOCKS5-TLS, AnyTLS, TrustTunnel, TUIC, Snell, Hysteria 2, VLESS, MASQUE(Surge), SSH(Password authentication only), External Proxy Program(only for macOS), WireGuard(Surge to Surge))
- [x] mihomo(Clash.Meta) Compatible (Direct, SS, SSR, VMess, Trojan, HTTP, SOCKS5, Snell, VLESS, WireGuard, Hysteria, Hysteria 2, TUIC, SSH, mieru, sudoku, AnyTLS, MASQUE, Tailscale, GOST Relay, Shadow QUIC, ZeroTier, OpenVPN, NaiveProxy)

Deprecated(The frontend doesn't show it, but the backend still supports it, with the query parameter `target=Clash`):

- [x] Clash (SS, SSR, VMess, Trojan, HTTP, SOCKS5, Snell, VLESS, WireGuard)

### Supported Target Platforms

- [x] Plain JSON
- [x] Stash
- [x] Clash.Meta(mihomo)
- [x] Surfboard
- [x] Surge
- [x] SurgeMac(Use mihomo to support protocols that are not supported by Surge itself)
- [x] Loon
- [x] Egern
- [x] Shadowrocket
- [x] QX
- [x] sing-box
- [x] V2Ray
- [x] V2Ray URI

For NaiveProxy (`type: naive`), use `protocol: quic` or `quic: true` to select HTTP/3. HTTPS is the default. If both fields are present, `protocol` takes precedence.

Deprecated:

- [x] Clash

## 2. Subscription Formatting

### Filtering

- [x] **Regex filter**
- [x] **Discard regex filter**
- [x] **Region filter**
- [x] **Type filter**
- [x] **Useless proxies filter**
- [x] **Script filter**

### Proxy Operations

- [x] **Set property operator**: set some proxy properties such as `udp`,`tfo`, `skip-cert-verify` etc.
- [x] **Flag operator**: add flags or remove flags for proxies.
- [x] **Sort operator**: sort proxies by name.
- [x] **Regex sort operator**: sort proxies by keywords (fallback to normal sort).
- [x] **Regex rename operator**: replace by regex in proxy names.
- [x] **Regex delete operator**: delete by regex in proxy names.
- [x] **Script operator**: modify proxy by script.
- [x] **Resolve Domain Operator**: resolve the domain of nodes to an IP address.

### Development

Use the Node.js version in [`.node-version`](.node-version), which CI also uses. The `packageManager` field in [`backend/package.json`](backend/package.json) pins the pnpm version.

From the repository root, enable Corepack and install the backend dependencies:

```sh
corepack enable
cd backend
pnpm install
```

```
SUB_STORE_BACKEND_API_PORT=3000 pnpm esbuild:dev
```

or this one if you're using `Termux`

```
SUB_STORE_BACKEND_API_PORT=3000 pnpm run --parallel "/^dev:.*/"
```

### Build

```
pnpm bundle:esbuild
```

## LICENSE

This project is under the AGPL-3.0 LICENSE.

[![FOSSA Status](https://app.fossa.com/api/projects/git%2Bgithub.com%2FPeng-YM%2FSub-Store.svg?type=large)](https://app.fossa.com/projects/git%2Bgithub.com%2FPeng-YM%2FSub-Store?ref=badge_large)

## Star History

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/sub-store-org/Sub-Store/refs/heads/star-history/assets/my-star-history/star-history-dark.svg">
  <img src="https://raw.githubusercontent.com/sub-store-org/Sub-Store/refs/heads/star-history/assets/my-star-history/star-history-light.svg" alt="Star History">
</picture>

## Acknowledgements

- Special thanks to @KOP-XIAO for his awesome resource-parser. Please give a [star](https://github.com/KOP-XIAO/QuantumultX) for his great work!
- Special thanks to @Orz-3 and @58xinian for their awesome icons.

## Sponsors

[![image](./support.nodeseek.com_page_promotion_id=8.png)](https://yxvm.com)

[NodeSupport](https://github.com/NodeSeekDev/NodeSupport) sponsored this project.

## 致谢

感谢赞助商 [ForZTN](https://sponsorship.forztn.com/github/sub-store-org/Sub-Store) 对项目服务器的支持，感谢。
