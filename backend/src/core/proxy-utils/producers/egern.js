import $ from '@/core/app';
import { isNotBlank, isPlainObject } from '@/utils';
import { isEgernUserAgentAtLeast } from '@/utils/user-agent';
import {
    getWireGuardAddressWithCIDR,
    isPresent,
    produceProxyListOutput,
} from './utils';
import { normalizeVmessSecurity } from '../vmess-security';
import { normalizeXhttpIntegerValue } from '../xhttp-utils';

const ipVersions = {
    dual: 'dual_stack',
    ipv4: 'v4_only',
    ipv6: 'v6_only',
    'v4-only': 'v4_only',
    'v6-only': 'v6_only',
    'ipv4-prefer': 'v4_prefer',
    'ipv6-prefer': 'v6_prefer',
    'prefer-v4': 'v4_prefer',
    'prefer-v6': 'v6_prefer',
};

// Egern 2.22.0 (802) 起支持 XHTTP、HTTPUpgrade、VLESS Encryption、xtls-rprx-vision-udp443、
// Snell v6 及 mode / udp_port / aes / obfs_uri、Hysteria 2 的 bandwidth_up / bandwidth_down。
// 旧版读不了其中的传输层，有一个节点读不了整份订阅都会加载失败，所以只在请求来自
// 2.22.0 (802) 及以后的 Egern，或开启了“包含官方/商店版不支持的协议”时输出
const EGERN_2_22_VERSION = [2, 22, 0];
const EGERN_2_22_BUILD = 802;

function supportsEgern222(opts) {
    return (
        Boolean(opts['include-unsupported-proxy']) ||
        isEgernUserAgentAtLeast(
            opts['client-user-agent'],
            EGERN_2_22_VERSION,
            EGERN_2_22_BUILD,
        )
    );
}

// Egern VMess / VLESS 支持的 network
const EGERN_LEGACY_V2RAY_NETWORKS = ['h2', 'http', 'ws', 'tcp', 'grpc'];
// 2.22.0 (802) 起加上 XHTTP 与 HTTPUpgrade；httpupgrade 是 3x-ui 的 Clash 写法
const EGERN_V2RAY_NETWORKS = [
    ...EGERN_LEGACY_V2RAY_NETWORKS,
    'xhttp',
    'httpupgrade',
];

export default function Egern_Producer() {
    const type = 'ALL';
    const produce = (proxies, type, opts = {}) => {
        const egern222 = supportsEgern222(opts);
        const v2rayNetworks = egern222
            ? EGERN_V2RAY_NETWORKS
            : EGERN_LEGACY_V2RAY_NETWORKS;
        const trojanNetworks = egern222
            ? ['http', 'ws', 'tcp', 'httpupgrade']
            : ['http', 'ws', 'tcp'];
        const vlessFlows = egern222
            ? [
                  'xtls-rprx-vision',
                  // Xray 客户端的写法，Egern 按 xtls-rprx-vision 处理
                  'xtls-rprx-vision-udp443',
                  '',
              ]
            : ['xtls-rprx-vision', ''];
        const maxSnellVersion = egern222 ? 6 : 5;
        // https://egernapp.com/zh-CN/docs/configuration/proxies
        const list = proxies
            .filter((proxy) => {
                if (
                    ![
                        'http',
                        'https',
                        'socks5',
                        'ss',
                        'ssr',
                        'trojan',
                        'hysteria2',
                        'vless',
                        'vmess',
                        'tuic',
                        'wireguard',
                        'anytls',
                        'ssh',
                        'snell',
                    ].includes(proxy.type) ||
                    (proxy.type === 'ss' &&
                        ((proxy.plugin === 'obfs' &&
                            !['http', 'tls'].includes(
                                proxy['plugin-opts']?.mode,
                            )) ||
                            ![
                                'chacha20-ietf-poly1305',
                                'chacha20-poly1305',
                                'aes-256-gcm',
                                'aes-128-gcm',
                                'none',
                                'tbale',
                                'rc4',
                                'rc4-md5',
                                'aes-128-cfb',
                                'aes-192-cfb',
                                'aes-256-cfb',
                                'aes-128-ctr',
                                'aes-192-ctr',
                                'aes-256-ctr',
                                'bf-cfb',
                                'camellia-128-cfb',
                                'camellia-192-cfb',
                                'camellia-256-cfb',
                                'cast5-cfb',
                                'des-cfb',
                                'idea-cfb',
                                'rc2-cfb',
                                'seed-cfb',
                                'salsa20',
                                'chacha20',
                                'chacha20-ietf',
                                '2022-blake3-aes-128-gcm',
                                '2022-blake3-aes-256-gcm',
                            ].includes(proxy.cipher))) ||
                    (proxy.type === 'vmess' &&
                        ((!v2rayNetworks.includes(proxy.network) &&
                            proxy.network) ||
                            !isEgernGrpcGun(proxy))) ||
                    (proxy.type === 'trojan' &&
                        !trojanNetworks.includes(proxy.network) &&
                        proxy.network) ||
                    (proxy.type === 'vless' &&
                        ((!v2rayNetworks.includes(proxy.network) &&
                            proxy.network) ||
                            !isEgernGrpcGun(proxy) ||
                            (typeof proxy.flow !== 'undefined' &&
                                !vlessFlows.includes(proxy.flow)))) ||
                    (proxy.type === 'tuic' &&
                        proxy.token &&
                        proxy.token.length !== 0)
                ) {
                    return false;
                } else if (
                    proxy.type === 'snell' &&
                    normalizeSnellVersion(proxy.version, maxSnellVersion) ===
                        null
                ) {
                    return false;
                } else if (proxy.type === 'ssr' && !isEgernSsr(proxy)) {
                    return false;
                } else if (
                    ['anytls'].includes(proxy.type) &&
                    proxy.network &&
                    !['tcp'].includes(proxy.network)
                ) {
                    return false;
                } else if (
                    !egern222 &&
                    ['ws'].includes(proxy.network) &&
                    proxy['ws-opts']?.['v2ray-http-upgrade']
                ) {
                    // 2.22.0 (802) 之前没有 HTTPUpgrade，与原来一样有值即丢弃
                    return false;
                } else if (
                    egern222 &&
                    isEgernHttpUpgrade(proxy) &&
                    !['vmess', 'vless', 'trojan'].includes(proxy.type)
                ) {
                    // HTTPUpgrade 只有 VMess、VLESS 和 Trojan 实现了
                    return false;
                }
                return true;
            })
            .map((proxy) => {
                const sourceProxy = proxy;

                try {
                    const original = { ...proxy };
                    let flow;
                    if (proxy.tls && !proxy.sni) {
                        proxy.sni = proxy.server;
                    }
                    const prev_hop =
                        proxy.prev_hop ||
                        proxy['underlying-proxy'] ||
                        proxy['dialer-proxy'] ||
                        proxy.detour;

                    if (proxy.type === 'http') {
                        proxy = {
                            type: proxy.tls ? 'https' : 'http',
                            name: proxy.name,
                            server: proxy.server,
                            port: proxy.port,
                            username: proxy.username,
                            password: proxy.password,
                            ...(hasHeaders(proxy)
                                ? {
                                      headers: proxy.headers,
                                  }
                                : {}),
                            tfo: getTfo(proxy),
                            ...(proxy.tls
                                ? {
                                      sni: proxy.sni,
                                      skip_tls_verify:
                                          proxy['skip-cert-verify'],
                                      reality: getReality(proxy),
                                  }
                                : {}),
                        };
                    } else if (proxy.type === 'https') {
                        proxy = {
                            type: 'https',
                            name: proxy.name,
                            server: proxy.server,
                            port: proxy.port,
                            username: proxy.username,
                            password: proxy.password,
                            ...(hasHeaders(proxy)
                                ? {
                                      headers: proxy.headers,
                                  }
                                : {}),
                            tfo: getTfo(proxy),
                            sni: proxy.sni,
                            skip_tls_verify: proxy['skip-cert-verify'],
                            reality: getReality(proxy),
                        };
                    } else if (proxy.type === 'socks5') {
                        proxy = {
                            type: proxy.tls ? 'socks5_tls' : 'socks5',
                            name: proxy.name,
                            server: proxy.server,
                            port: proxy.port,
                            username: proxy.username,
                            password: proxy.password,
                            tfo: getTfo(proxy),
                            udp_relay: getUdpRelay(proxy),
                            ...(proxy.tls
                                ? {
                                      sni: proxy.sni,
                                      skip_tls_verify:
                                          proxy['skip-cert-verify'],
                                      reality: getReality(proxy),
                                  }
                                : {}),
                        };
                    } else if (proxy.type === 'ss') {
                        proxy = {
                            type: 'shadowsocks',
                            name: proxy.name,
                            method:
                                proxy.cipher === 'chacha20-ietf-poly1305'
                                    ? 'chacha20-poly1305'
                                    : proxy.cipher,
                            server: proxy.server,
                            port: proxy.port,
                            password: proxy.password,
                            tfo: getTfo(proxy),
                            udp_relay: getUdpRelay(proxy),
                        };
                        if (isPresent(original, 'plugin')) {
                            if (original.plugin === 'obfs') {
                                proxy.obfs = original['plugin-opts'].mode;
                                proxy.obfs_host = original['plugin-opts'].host;
                                proxy.obfs_uri = original['plugin-opts'].path;
                            } else if (
                                !['shadow-tls'].includes(original.plugin)
                            ) {
                                throw new Error(
                                    `plugin ${original.plugin} is not supported`,
                                );
                            }
                        }
                    } else if (proxy.type === 'ssr') {
                        proxy = {
                            type: 'shadowsocksr',
                            name: proxy.name,
                            method: normalizeSsrMethod(proxy.cipher),
                            server: proxy.server,
                            port: proxy.port,
                            password: proxy.password,
                            protocol: normalizeSsrPlugin(proxy.protocol),
                            protocol_param: proxy['protocol-param'],
                            obfs: normalizeSsrPlugin(proxy.obfs),
                            obfs_param: proxy['obfs-param'],
                            tfo: getTfo(proxy),
                            udp_relay: getUdpRelay(proxy),
                        };
                    } else if (proxy.type === 'hysteria2') {
                        proxy = {
                            type: 'hysteria2',
                            name: proxy.name,
                            server: proxy.server,
                            port: proxy.port,
                            auth: proxy.password,
                            ...(egern222
                                ? getEgernBandwidths(proxy)
                                : isPresent(proxy, 'up')
                                ? {
                                      // 2.22.0 (802) 之前只有 bandwidth（Mbps 整数）
                                      bandwidth: parseInt(
                                          `${proxy.up}`.match(/\d+/)?.[0] || 0,
                                          10,
                                      ),
                                  }
                                : {}),
                            tfo: getTfo(proxy),
                            udp_relay: getUdpRelay(proxy),
                            sni: proxy.sni,
                            skip_tls_verify: proxy['skip-cert-verify'],
                            port_hopping: proxy.ports,
                            port_hopping_interval: proxy['hop-interval'],
                        };
                        if (
                            original['obfs-password'] &&
                            original.obfs == 'salamander'
                        ) {
                            proxy.obfs = 'salamander';
                            proxy.obfs_password = original['obfs-password'];
                        }
                    } else if (proxy.type === 'tuic') {
                        proxy = {
                            type: 'tuic',
                            name: proxy.name,
                            server: proxy.server,
                            port: proxy.port,
                            uuid: proxy.uuid,
                            password: proxy.password,
                            sni: proxy.sni,
                            alpn: Array.isArray(proxy.alpn)
                                ? proxy.alpn
                                : [proxy.alpn || 'h3'],
                            skip_tls_verify: proxy['skip-cert-verify'],
                            port_hopping: proxy.ports,
                            port_hopping_interval: proxy['hop-interval'],
                        };
                    } else if (proxy.type === 'trojan') {
                        if (isEgernHttpUpgrade(proxy)) {
                            proxy.http_upgrade = getEgernHttpUpgrade(proxy);
                        } else if (proxy.network === 'ws') {
                            proxy.websocket = {
                                path: proxy['ws-opts']?.path,
                                host: proxy['ws-opts']?.headers?.Host,
                            };
                        }
                        proxy = {
                            type: 'trojan',
                            name: proxy.name,
                            server: proxy.server,
                            port: proxy.port,
                            password: proxy.password,
                            tfo: getTfo(proxy),
                            udp_relay: getUdpRelay(proxy),
                            sni: proxy.sni,
                            skip_tls_verify: proxy['skip-cert-verify'],
                            reality: getReality(proxy),
                            websocket: proxy.websocket,
                            http_upgrade: proxy.http_upgrade,
                        };
                    } else if (proxy.type === 'anytls') {
                        proxy = {
                            type: 'anytls',
                            name: proxy.name,
                            server: proxy.server,
                            port: proxy.port,
                            password: proxy.password,
                            tfo: getTfo(proxy),
                            udp_relay: getUdpRelay(proxy),
                            sni: proxy.sni,
                            skip_tls_verify: proxy['skip-cert-verify'],
                            reality: getReality(proxy),
                        };
                    } else if (proxy.type === 'vmess') {
                        // Egern：传输层，支持 ws/wss/http_upgrade(_tls)/http1/http2/grpc/xhttp/tls，不配置则为 tcp
                        const security = normalizeVmessSecurity(proxy.cipher);
                        if (isEgernHttpUpgrade(proxy)) {
                            proxy.transport =
                                getEgernHttpUpgradeTransport(proxy);
                        } else if (proxy.network === 'ws') {
                            proxy.transport = {
                                [proxy.tls ? 'wss' : 'ws']: {
                                    path: proxy['ws-opts']?.path,
                                    headers: {
                                        Host: proxy['ws-opts']?.headers?.Host,
                                    },
                                    sni: proxy.tls ? proxy.sni : undefined,
                                    skip_tls_verify: proxy.tls
                                        ? proxy['skip-cert-verify']
                                        : undefined,
                                },
                            };
                        } else if (proxy.network === 'http') {
                            proxy.transport = {
                                http1: {
                                    method: proxy['http-opts']?.method,
                                    path: Array.isArray(
                                        proxy['http-opts']?.path,
                                    )
                                        ? proxy['http-opts']?.path[0]
                                        : proxy['http-opts']?.path,
                                    headers: {
                                        Host: Array.isArray(
                                            proxy['http-opts']?.headers?.Host,
                                        )
                                            ? proxy['http-opts']?.headers
                                                  ?.Host[0]
                                            : proxy['http-opts']?.headers?.Host,
                                    },
                                    skip_tls_verify: proxy['skip-cert-verify'],
                                },
                            };
                        } else if (proxy.network === 'h2') {
                            proxy.transport = {
                                http2: {
                                    method: proxy['h2-opts']?.method,
                                    path: Array.isArray(proxy['h2-opts']?.path)
                                        ? proxy['h2-opts']?.path[0]
                                        : proxy['h2-opts']?.path,
                                    headers: getH2Headers(proxy['h2-opts']),
                                    sni: proxy.sni,
                                    skip_tls_verify: proxy['skip-cert-verify'],
                                },
                            };
                        } else if (proxy.network === 'grpc') {
                            proxy.transport = getGrpcTransport(proxy);
                        } else if (proxy.network === 'xhttp') {
                            proxy.transport = getEgernXhttpTransport(
                                proxy,
                                original,
                            );
                        } else if (
                            (proxy.network === 'tcp' || !proxy.network) &&
                            proxy.tls
                        ) {
                            proxy.transport = {
                                tls: {
                                    sni: proxy.tls ? proxy.sni : undefined,
                                    skip_tls_verify: proxy.tls
                                        ? proxy['skip-cert-verify']
                                        : undefined,
                                },
                            };
                        }
                        let legacy = false;
                        if (isPresent(proxy, 'aead') && !proxy.aead) {
                            legacy = true;
                        } else if (
                            isPresent(proxy, 'alterId') &&
                            proxy.alterId !== 0
                        ) {
                            legacy = true;
                        }
                        proxy = {
                            type: 'vmess',
                            name: proxy.name,
                            server: proxy.server,
                            port: proxy.port,
                            user_id: proxy.uuid,
                            security,
                            tfo: getTfo(proxy),
                            legacy,
                            udp_relay: getUdpRelay(proxy),
                            transport: proxy.transport,
                        };
                    } else if (proxy.type === 'vless') {
                        if (
                            !egern222 &&
                            proxy.encryption &&
                            proxy.encryption !== 'none'
                        ) {
                            throw new Error(
                                `VLESS encryption is not supported`,
                            );
                        }
                        const encryption = egern222
                            ? getEgernVlessEncryption(proxy.encryption)
                            : undefined;
                        if (isEgernHttpUpgrade(proxy)) {
                            proxy.transport =
                                getEgernHttpUpgradeTransport(proxy);
                        } else if (proxy.network === 'ws') {
                            proxy.transport = {
                                [proxy.tls ? 'wss' : 'ws']: {
                                    path: proxy['ws-opts']?.path,
                                    headers: {
                                        Host: proxy['ws-opts']?.headers?.Host,
                                    },
                                    sni: proxy.tls ? proxy.sni : undefined,
                                    skip_tls_verify: proxy.tls
                                        ? proxy['skip-cert-verify']
                                        : undefined,
                                },
                            };
                        } else if (proxy.network === 'http') {
                            proxy.transport = {
                                http1: {
                                    method: proxy['http-opts']?.method,
                                    path: Array.isArray(
                                        proxy['http-opts']?.path,
                                    )
                                        ? proxy['http-opts']?.path[0]
                                        : proxy['http-opts']?.path,
                                    headers: {
                                        Host: Array.isArray(
                                            proxy['http-opts']?.headers?.Host,
                                        )
                                            ? proxy['http-opts']?.headers
                                                  ?.Host[0]
                                            : proxy['http-opts']?.headers?.Host,
                                    },
                                    skip_tls_verify: proxy['skip-cert-verify'],
                                },
                            };
                        } else if (proxy.network === 'h2') {
                            proxy.transport = {
                                http2: {
                                    method: proxy['h2-opts']?.method,
                                    path: Array.isArray(proxy['h2-opts']?.path)
                                        ? proxy['h2-opts']?.path[0]
                                        : proxy['h2-opts']?.path,
                                    headers: getH2Headers(proxy['h2-opts']),
                                    sni: proxy.sni,
                                    skip_tls_verify: proxy['skip-cert-verify'],
                                },
                            };
                        } else if (proxy.network === 'grpc') {
                            proxy.transport = getGrpcTransport(proxy);
                        } else if (proxy.network === 'xhttp') {
                            proxy.transport = getEgernXhttpTransport(
                                proxy,
                                original,
                            );
                        } else if (proxy.network === 'tcp' || !proxy.network) {
                            proxy.transport = {
                                [proxy.tls ? 'tls' : 'tcp']: {
                                    sni: proxy.tls ? proxy.sni : undefined,
                                    skip_tls_verify: proxy.tls
                                        ? proxy['skip-cert-verify']
                                        : undefined,
                                    reality: getReality(proxy),
                                },
                            };
                            flow = proxy.flow;
                        }
                        // 有 VLESS Encryption 时 Vision 走在加密层之上，不限传输层
                        if (encryption) flow = proxy.flow;
                        if (flow === '') flow = undefined;
                        proxy = {
                            type: 'vless',
                            name: proxy.name,
                            server: proxy.server,
                            port: proxy.port,
                            user_id: proxy.uuid,
                            security: proxy.cipher,
                            tfo: getTfo(proxy),
                            udp_relay: getUdpRelay(proxy),
                            transport: proxy.transport,
                            flow,
                            ...(encryption ? { encryption } : {}),
                        };
                    } else if (proxy.type === 'wireguard') {
                        if (
                            Array.isArray(proxy.peers) &&
                            proxy.peers.length > 0
                        ) {
                            proxy.server = proxy.peers[0].server;
                            proxy.port = proxy.peers[0].port;
                            proxy.ip = proxy.peers[0].ip;
                            proxy.ipv6 = proxy.peers[0].ipv6;
                            proxy['public-key'] = proxy.peers[0]['public-key'];
                            proxy['preshared-key'] =
                                proxy.peers[0]['pre-shared-key'];
                            proxy['allowed-ips'] =
                                proxy.peers[0]['allowed-ips'];
                            proxy.reserved = proxy.peers[0].reserved;
                        }
                        proxy = {
                            type: 'wireguard',
                            name: proxy.name,
                            local_ipv4: getWireGuardAddressWithCIDR(
                                proxy,
                                'ipv4',
                            ),
                            local_ipv6: getWireGuardAddressWithCIDR(
                                proxy,
                                'ipv6',
                            ),
                            server: proxy.server,
                            port: proxy.port,
                            private_key: proxy['private-key'],
                            peer_public_key: proxy['public-key'],
                            preshared_key:
                                proxy['preshared-key'] ??
                                proxy['pre-shared-key'],
                            reserved: proxy.reserved
                                ? Array.isArray(proxy.reserved)
                                    ? proxy.reserved
                                    : proxy.reserved
                                          .split(/\s*\/\s*/)
                                          .map((item) => item.trim())
                                          .filter((item) => item.length > 0)
                                : undefined,
                            dns_servers: proxy.dns
                                ? Array.isArray(proxy.dns)
                                    ? proxy.dns
                                    : proxy.dns
                                          .split(/\s*,\s*/)
                                          .map((item) => item.trim())
                                          .filter((item) => item.length > 0)
                                : undefined,
                            mtu: proxy.mtu,
                            keepalive: proxy.keepalive,
                        };
                    } else if (proxy.type === 'ssh') {
                        proxy = {
                            type: 'ssh',
                            name: proxy.name,
                            server: proxy.server,
                            port: proxy.port,
                            username: proxy.username,
                            password: proxy.password,
                            private_key: proxy['private-key'],
                            // private_key_passphrase: proxy['private-key-passphrase'],
                            host_keys: proxy['host-key'],
                            tfo: getTfo(proxy),
                        };
                    } else if (proxy.type === 'snell') {
                        const snellVersion = normalizeSnellVersion(
                            proxy.version,
                            maxSnellVersion,
                        );
                        const obfs = proxy['obfs-opts']?.mode || proxy.obfs;
                        // 与 Surge 一致：v6 不支持混淆，v4/v5 不支持 TLS 混淆
                        if (egern222 && snellVersion === 6 && obfs) {
                            throw new Error(
                                `Snell version 6 does not support obfs`,
                            );
                        }
                        if (
                            egern222 &&
                            [4, 5].includes(snellVersion) &&
                            obfs === 'tls'
                        ) {
                            throw new Error(
                                `Snell version ${snellVersion} does not support TLS obfs`,
                            );
                        }
                        const supportsUdp =
                            snellVersion == null || snellVersion >= 3;
                        proxy = {
                            type: 'snell',
                            name: proxy.name,
                            server: proxy.server,
                            port: proxy.port,
                            psk: proxy.psk,
                            version: snellVersion,
                            ...(supportsUdp
                                ? {
                                      udp_relay: getUdpRelay(proxy),
                                  }
                                : {}),
                            reuse: proxy.reuse,
                            obfs,
                            obfs_host:
                                proxy['obfs-opts']?.host ||
                                proxy['obfs-host'] ||
                                proxy.obfs_host,
                            tfo: getTfo(proxy),
                            ...(egern222
                                ? getEgernSnellOptions(
                                      original,
                                      snellVersion,
                                      supportsUdp,
                                  )
                                : {}),
                        };
                    }
                    if (
                        [
                            'http',
                            'https',
                            'socks5',
                            'ss',
                            'ssr',
                            'trojan',
                            'vless',
                            'vmess',
                            'anytls',
                            'ssh',
                            'snell',
                        ].includes(original.type)
                    ) {
                        if (
                            ['shadow-tls'].includes(original.plugin) &&
                            original['plugin-opts']
                        ) {
                            if (original['plugin-opts'].version != 3)
                                throw new Error(
                                    `shadow-tls version ${original['plugin-opts'].version} is not supported`,
                                );
                            proxy.shadow_tls = {
                                password: original['plugin-opts'].password,
                                sni: original['plugin-opts'].host,
                            };
                        }
                    }
                    const fingerprintSha256 = getFingerprintSha256(original);
                    if (fingerprintSha256) {
                        if (supportsRootFingerprintSha256(original, proxy)) {
                            proxy.fingerprint_sha256 = fingerprintSha256;
                        }
                        addTransportFingerprintSha256(
                            proxy.transport,
                            fingerprintSha256,
                        );
                    }
                    if (
                        [
                            'socks5',
                            'ss',
                            'ssr',
                            'trojan',
                            'vless',
                            'vmess',
                            'wireguard',
                            'tuic',
                            'hysteria2',
                            'anytls',
                            'ssh',
                            'snell',
                        ].includes(original.type)
                    ) {
                        if (
                            ['on', 'true', true, '1', 1].includes(
                                original['block-quic'],
                            )
                        ) {
                            proxy.block_quic = true;
                        } else if (
                            ['off', 'false', false, '0', 0].includes(
                                original['block-quic'],
                            )
                        ) {
                            proxy.block_quic = false;
                        }
                    }
                    if (
                        ['ss', 'ssr'].includes(original.type) &&
                        proxy.shadow_tls &&
                        original['udp-port'] > 0 &&
                        original['udp-port'] <= 65535
                    ) {
                        proxy['udp_port'] = original['udp-port'];
                    }

                    if (original['ip-version']) {
                        proxy.ip_version =
                            ipVersions[original['ip-version']] ||
                            original['ip-version'];
                    }

                    delete proxy.subName;
                    delete proxy.collectionName;
                    delete proxy.id;
                    delete proxy.resolved;
                    delete proxy['no-resolve'];

                    if (proxy.transport) {
                        for (const key in proxy.transport) {
                            if (
                                // 这些传输层没有参数也成立，不能删成 tcp
                                ![
                                    'grpc',
                                    'xhttp',
                                    'http_upgrade',
                                    'http_upgrade_tls',
                                ].includes(key) &&
                                (Object.keys(proxy.transport[key]).length ===
                                    0 ||
                                    Object.values(proxy.transport[key]).every(
                                        (value) => value == null,
                                    ))
                            ) {
                                delete proxy.transport[key];
                            }
                        }
                        if (Object.keys(proxy.transport).length === 0) {
                            delete proxy.transport;
                        }
                    }

                    if (type !== 'internal') {
                        for (const key in proxy) {
                            if (proxy[key] == null || /^_/i.test(key)) {
                                delete proxy[key];
                            }
                        }
                    }
                    return {
                        [proxy.type]: {
                            ...proxy,
                            type: undefined,
                            prev_hop,
                        },
                    };
                } catch (err) {
                    $.error(
                        `Cannot produce proxy: ${proxy.name}\nReason: ${err}`,
                    );
                    return null;
                }
            })
            .filter(Boolean);
        return produceProxyListOutput(list, type, opts);
    };
    return { type, produce };
}

function hasHeaders(proxy) {
    return (
        proxy?.headers &&
        typeof proxy.headers === 'object' &&
        Object.keys(proxy.headers).length > 0
    );
}

function getTfo(proxy) {
    return !!(proxy.tfo ?? proxy['fast-open']);
}

function getUdpRelay(proxy) {
    return proxy.udp ?? proxy.udp_relay;
}

function getNonEmptyValue(value) {
    if (value == null) return undefined;
    if (typeof value === 'string' && value.length === 0) return undefined;
    return value;
}

// 去掉值为 undefined / null 的键
function compact(object) {
    return Object.fromEntries(
        Object.entries(object).filter(([, value]) => value != null),
    );
}

function getReality(proxy) {
    const realityOpts = proxy?.['reality-opts'];
    if (!realityOpts) return undefined;

    const reality = {};
    const publicKey = getNonEmptyValue(realityOpts['public-key']);
    const shortId = getNonEmptyValue(realityOpts['short-id']);
    if (publicKey != null) reality.public_key = publicKey;
    if (shortId != null) reality.short_id = shortId;

    return Object.keys(reality).length > 0 ? reality : undefined;
}

// XHTTP 的 reality 必须有 public_key：缺了整份订阅都读不进去，当成普通 TLS 输出又会
// 被 REALITY 服务端转给伪装站点，密码、UUID 随之发给第三方。与 Egern 自己导入时一样
// 丢弃该节点（mihomo 下行用空 public-key 取消继承，见 getEgernXhttpDownloadSettings）
function getEgernXhttpReality(proxy) {
    const realityOpts = proxy?.['reality-opts'];
    if (realityOpts && getNonEmptyValue(realityOpts['public-key']) == null) {
        throw new Error('REALITY requires a non-blank public-key');
    }
    return getReality(proxy);
}

function getGrpcTransport(proxy) {
    return {
        grpc: {
            service_name: proxy['grpc-opts']?.['grpc-service-name'],
            sni: proxy.sni,
            reality: getReality(proxy),
            skip_tls_verify: proxy['skip-cert-verify'],
        },
    };
}

function isEgernGrpcGun(proxy) {
    if (proxy.network !== 'grpc') return true;

    const grpcType = proxy['grpc-opts']?.['_grpc-type'];
    if (grpcType == null) return true;

    return `${grpcType}`.trim().toLowerCase() === 'gun';
}

function normalizeSnellVersion(version, maxVersion) {
    if (version == null) return undefined;

    const normalized = `${version}`.trim();
    if (!/^[1-9]$/.test(normalized)) return null;

    const parsed = parseInt(normalized, 10);
    return parsed <= maxVersion ? parsed : null;
}

// 2.22.0 (802) 起 Snell 的 mode（v6）、aes（v1）、udp_port 与 obfs_uri
function getEgernSnellOptions(proxy, snellVersion, supportsUdp) {
    const mode = snellVersion === 6 ? getEgernSnellMode(proxy.mode) : undefined;
    // udp_port 缺省或为 0 时 UDP 走主端口；不在 1–65535 的不写，Egern 读到越界的端口
    // 整份订阅都会加载失败
    const udpPort = supportsUdp ? getPort(proxy['udp-port']) : undefined;
    const obfsUri =
        proxy['obfs-opts']?.path || proxy['obfs-uri'] || proxy.obfs_uri;
    return {
        ...(mode ? { mode } : {}),
        ...((snellVersion == null || snellVersion === 1) &&
        [true, 'true'].includes(proxy.aes)
            ? { aes: true }
            : {}),
        ...(udpPort != null ? { udp_port: udpPort } : {}),
        ...(obfsUri ? { obfs_uri: obfsUri } : {}),
    };
}

const EGERN_SNELL_MODES = ['default', 'unshaped', 'unsafe-raw'];

// Snell v6 的 mode，与 Surge 一样不区分大小写；留空即 default
function getEgernSnellMode(mode) {
    if (mode == null || `${mode}`.trim() === '') return undefined;

    const normalized = `${mode}`.trim().toLowerCase();
    if (!EGERN_SNELL_MODES.includes(normalized)) {
        throw new Error(`Snell mode ${mode} is not supported`);
    }
    return normalized;
}

function getPort(value) {
    const port = normalizeXhttpIntegerValue(value, { allowNegative: false });
    return port != null && port >= 1 && port <= 65535 ? port : undefined;
}

const BANDWIDTH_BIT_UNITS = {
    '': 1e6,
    b: 1,
    bps: 1,
    k: 1e3,
    kb: 1e3,
    kbps: 1e3,
    m: 1e6,
    mb: 1e6,
    mbps: 1e6,
    g: 1e9,
    gb: 1e9,
    gbps: 1e9,
    t: 1e12,
    tb: 1e12,
    tbps: 1e12,
};

const BANDWIDTH_BYTE_PREFIXES = { '': 1, k: 1e3, m: 1e6, g: 1e9, t: 1e12 };

// Hysteria 2 带宽的 bit/s：数字按 Mbps；字符串按 Hysteria 的单位表读
// （1g、512 kbps、100 Mbps），没有单位按 Mbps，大写 B 加 ps 是字节（512 KBps，mihomo 的读法）
function parseBandwidthBps(value) {
    if (typeof value === 'number') {
        return Number.isSafeInteger(value) && value >= 0
            ? value * 1e6
            : undefined;
    }
    const match = /^(\d+)\s*([a-z]*)$/i.exec(`${value}`.trim());
    if (!match) return undefined;

    const [, digits, unit] = match;
    let scale;
    if (unit.endsWith('Bps')) {
        const prefix = unit.slice(0, -3).toLowerCase();
        if (Object.hasOwn(BANDWIDTH_BYTE_PREFIXES, prefix)) {
            scale = BANDWIDTH_BYTE_PREFIXES[prefix] * 8;
        }
    } else if (Object.hasOwn(BANDWIDTH_BIT_UNITS, unit.toLowerCase())) {
        scale = BANDWIDTH_BIT_UNITS[unit.toLowerCase()];
    }
    if (scale == null) return undefined;

    const bps = parseInt(digits, 10) * scale;
    return Number.isSafeInteger(bps) ? bps : undefined;
}

// Egern 的 bandwidth_up / bandwidth_down：整 Mbps 写成数字，其余写成带单位的字符串。
// 0 与读不懂的写法视为未配置
function getEgernBandwidth(proxy, key) {
    const value = proxy[key];
    if (value == null || `${value}`.trim() === '') return undefined;

    const bps = parseBandwidthBps(value);
    if (bps == null) {
        $.warn(
            `Egern Hysteria2 proxy ${proxy.name}: ${key} ${value} is not a valid bandwidth; ignored`,
        );
        return undefined;
    }
    if (bps === 0) return undefined;
    if (bps % 1e6 === 0) return bps / 1e6;
    return bps % 1e3 === 0 ? `${bps / 1e3} kbps` : `${bps} bps`;
}

// 只配上行时下行写 0：Egern 缺省把下行当作与上行相同，
// 0 才是 mihomo / 官方客户端“只配上行”的意思（不告诉服务端）
function getEgernBandwidths(proxy) {
    const up = getEgernBandwidth(proxy, 'up');
    const down = getEgernBandwidth(proxy, 'down');
    return {
        ...(up != null ? { bandwidth_up: up } : {}),
        ...(down != null
            ? { bandwidth_down: down }
            : up != null
            ? { bandwidth_down: 0 }
            : {}),
    };
}

function getEgernHeaders(headers) {
    if (!isPlainObject(headers)) return undefined;

    const result = {};
    for (const [key, value] of Object.entries(headers)) {
        const headerValue = getFirstValue(value);
        if (
            !isNotBlank(key) ||
            headerValue == null ||
            typeof headerValue === 'object'
        ) {
            continue;
        }
        result[key] = `${headerValue}`;
    }
    return Object.keys(result).length > 0 ? result : undefined;
}

// HTTPUpgrade：mihomo 的 network: ws 加 ws-opts.v2ray-http-upgrade（分享链接的
// type=httpupgrade 解析后也是这样），或 3x-ui 的 network: httpupgrade 加 http-upgrade-opts
function isEgernHttpUpgrade(proxy) {
    return (
        proxy.network === 'httpupgrade' ||
        (proxy.network === 'ws' &&
            Boolean(proxy['ws-opts']?.['v2ray-http-upgrade']))
    );
}

// 不写 fast_open：mihomo 的 v2ray-http-upgrade-fast-open 与 Xray 路径里的 ed 是面板统一写的，
// 并不知道 TLS 在哪里终止。TLS 终止于 Xray 之前的反代时，抢在 101 之前发出的数据会被 Xray 丢掉，
// Egern 自己导入订阅时也不读这两项
function getEgernHttpUpgrade(proxy) {
    // Xray 不支持 REALITY over HTTPUpgrade
    if (proxy['reality-opts']) {
        throw new Error('REALITY over HTTPUpgrade is not supported');
    }
    const opts =
        (proxy.network === 'httpupgrade'
            ? proxy['http-upgrade-opts']
            : proxy['ws-opts']) ?? {};
    return compact({
        path: getNonEmptyValue(opts.path) ?? '/',
        headers: getEgernHeaders(opts.headers),
    });
}

function getEgernHttpUpgradeTransport(proxy) {
    const upgrade = getEgernHttpUpgrade(proxy);
    if (!proxy.tls) return { http_upgrade: upgrade };

    return {
        http_upgrade_tls: compact({
            ...upgrade,
            sni: proxy.sni,
            skip_tls_verify: proxy['skip-cert-verify'],
        }),
    };
}

// Xray 的 VLESS Encryption：mlkem768x25519plus.<native|xorpub|random>.<0rtt|1rtt>.[padding.]<公钥>。
// 未设置、空串或 none 即不加密
function getEgernVlessEncryption(value) {
    if (value == null) return undefined;

    const encryption = `${value}`.trim();
    if (!encryption || encryption.toLowerCase() === 'none') return undefined;

    const [method, mode, rtt, ...settings] = encryption.split('.');
    if (
        method !== 'mlkem768x25519plus' ||
        !['native', 'xorpub', 'random'].includes(mode) ||
        !['0rtt', '1rtt'].includes(rtt) ||
        !settings.some((part) => part && !/^-?\d+-\d+-\d+$/.test(part))
    ) {
        throw new Error('Unsupported VLESS encryption format');
    }
    return encryption;
}

const EGERN_XHTTP_MODES = ['auto', 'packet-up', 'stream-up', 'stream-one'];

// xhttp-opts（mihomo 的字段名）→ Egern xhttp.extra，以及 Egern 要求的取值类型
const EGERN_XHTTP_EXTRA_FIELDS = {
    'x-padding-bytes': ['x_padding_bytes', 'range'],
    'x-padding-obfs-mode': ['x_padding_obfs_mode', 'boolean'],
    'x-padding-key': ['x_padding_key', 'string'],
    'x-padding-header': ['x_padding_header', 'string'],
    'x-padding-placement': ['x_padding_placement', 'string'],
    'x-padding-method': ['x_padding_method', 'string'],
    'no-grpc-header': ['no_grpc_header', 'boolean'],
    'uplink-http-method': ['uplink_http_method', 'string'],
    'session-placement': ['session_placement', 'string'],
    'session-key': ['session_key', 'string'],
    'session-table': ['session_table', 'string'],
    'session-length': ['session_length', 'range'],
    'seq-placement': ['seq_placement', 'string'],
    'seq-key': ['seq_key', 'string'],
    'uplink-data-placement': ['uplink_data_placement', 'string'],
    'uplink-data-key': ['uplink_data_key', 'string'],
    'uplink-chunk-size': ['uplink_chunk_size', 'range'],
    'sc-max-each-post-bytes': ['sc_max_each_post_bytes', 'range'],
    'sc-min-posts-interval-ms': ['sc_min_posts_interval_ms', 'range'],
};

// reuse-settings（mihomo 的 XMUX）→ Egern xhttp.extra.xmux
const EGERN_XHTTP_XMUX_FIELDS = {
    'max-concurrency': ['max_concurrency', 'range'],
    'max-connections': ['max_connections', 'range'],
    'c-max-reuse-times': ['c_max_reuse_times', 'range'],
    'h-max-request-times': ['h_max_request_times', 'range'],
    'h-max-reusable-secs': ['h_max_reusable_secs', 'range'],
    'h-keep-alive-period': ['h_keep_alive_period', 'integer'],
};

// 类型不对的值不输出：Egern 读不了的值会让整份订阅解析失败
function getEgernXhttpValue(value, kind) {
    if (value == null) return undefined;

    switch (kind) {
        case 'range':
            // Xray 的区间：整数或 "100-1000" 这样的字符串
            if (typeof value === 'number') {
                return Number.isSafeInteger(value) ? value : undefined;
            }
            return typeof value === 'string' ? value : undefined;
        case 'integer':
            return normalizeXhttpIntegerValue(value);
        case 'boolean':
            if (typeof value === 'boolean') return value;
            return value === 'true' || value === 'false'
                ? value === 'true'
                : undefined;
        default:
            if (typeof value === 'string') return value;
            return typeof value === 'number' && Number.isFinite(value)
                ? `${value}`
                : undefined;
    }
}

function getEgernXhttpFields(source, fields) {
    const result = {};
    if (!isPlainObject(source)) return result;

    for (const [key, [name, kind]] of Object.entries(fields)) {
        const value = getEgernXhttpValue(source[key], kind);
        if (value !== undefined) result[name] = value;
    }
    return result;
}

function getEgernXhttpExtra(source, reuseSettings, downloadSettings) {
    const extra = getEgernXhttpFields(source, EGERN_XHTTP_EXTRA_FIELDS);
    const xmux = getEgernXhttpFields(reuseSettings, EGERN_XHTTP_XMUX_FIELDS);
    if (Object.keys(xmux).length > 0) extra.xmux = xmux;
    if (downloadSettings) extra.download_settings = downloadSettings;
    return Object.keys(extra).length > 0 ? extra : undefined;
}

// 与 Xray 的 decideHTTPVersion 一致：只写了一个 http/1.1、h2，或 TLS 下的 h3 时才指定，
// 其余交给 Egern 的缺省（REALITY 与 TLS 下 HTTP/2，明文 HTTP/1.1）。mihomo 写法（Clash
// 订阅，mihomo 为 true）明文下只有恰为 http/1.1 或 h3 时才不走 HTTP/2，其余即 h2c，
// 与 mihomo 和 Egern 自己导入 Clash 时相同
function getEgernXhttpAlpn(alpn, tls, reality, mihomo = false) {
    const list = (Array.isArray(alpn) ? alpn : [])
        .map((item) => `${item}`.trim().toLowerCase())
        .filter((item) => item.length > 0);
    if (
        mihomo &&
        !tls &&
        !(list.length === 1 && ['http/1.1', 'h3'].includes(list[0]))
    ) {
        return 'h2';
    }
    if (list.length !== 1) return undefined;

    const [only] = list;
    if (only === 'h3') return tls && !reality ? 'h3' : undefined;
    return ['h2', 'http/1.1'].includes(only) ? only : undefined;
}

function getEgernXhttpHttpVersion(tls, reality, alpn) {
    if (reality) return 'h2';
    if (tls) return ['http/1.1', 'h3'].includes(alpn) ? alpn : 'h2';
    return alpn === 'h2' ? 'h2' : 'http/1.1';
}

// 节点上写明的 sni：解析时自动补出的（见 lastParse 记下的 _auto_sni）不算
function getExplicitSni(proxy) {
    return proxy.sni === proxy._auto_sni ? undefined : proxy.sni;
}

// 上下行分离（mihomo 的 download-settings、Xray 的 downloadSettings）。Egern 的下行线路
// 不从上行继承，这里按来源补全：mihomo 写法（Clash 订阅）未设置的项沿用节点本身，
// Xray 写法（分享链接等）各项自成一体。proxy 是补 sni 之前的节点
function getEgernXhttpDownloadSettings(proxy, opts) {
    const download = opts['download-settings'];
    if (!isPlainObject(download)) return undefined;

    if (
        download.plugin === 'shadow-tls' ||
        isPlainObject(download['shadow-tls-opts'])
    ) {
        throw new Error(
            'XHTTP download-settings with ShadowTLS is not supported',
        );
    }
    const inherit = proxy._mihomo_xhttp_download === true;
    const pick = (key, nodeValue) =>
        download[key] ?? (inherit ? nodeValue : undefined);
    const address =
        getNonEmptyValue(download.server) ??
        (inherit ? proxy.server : undefined);
    // 下行没有地址（如 Xboard XHTTP 预设里留空的模板）：下行沿用上行线路
    if (address == null) return undefined;

    const port =
        getPort(download.port) ?? (inherit ? getPort(proxy.port) : undefined);
    if (port == null) {
        throw new Error('XHTTP download-settings require a port');
    }
    // mihomo 的下行写 public-key: '' 即不用 REALITY（取消继承节点本身的），与 Sub-Store
    // 导出前对 VLESS 的检查相同只认这一种写法；Xray 写法 security 为 reality 却没有公钥的丢弃
    const downloadReality = download['reality-opts'];
    const reality =
        downloadReality != null
            ? inherit &&
              isPlainObject(downloadReality) &&
              downloadReality['public-key'] === ''
                ? undefined
                : getEgernXhttpReality(download)
            : inherit
            ? getEgernXhttpReality(proxy)
            : undefined;
    const tls = Boolean(pick('tls', proxy.tls)) || reality != null;
    // 证书指纹：mihomo 的下行没写 fingerprint 时沿用节点本身的
    const fingerprint = getFingerprintSha256({
        'tls-fingerprint':
            download['tls-fingerprint'] ??
            download.fingerprint ??
            (inherit ? proxy['tls-fingerprint'] : undefined),
    });
    return compact({
        address,
        port,
        path: getNonEmptyValue(pick('path', opts.path)),
        host: getNonEmptyValue(pick('host', opts.host)),
        headers: getEgernHeaders(pick('headers', opts.headers)),
        tls,
        // mihomo 只继承节点上写明的 servername，两边都没写时用下行自己的地址
        sni: tls
            ? getNonEmptyValue(
                  download.servername ??
                      download.sni ??
                      (inherit ? getExplicitSni(proxy) : undefined),
              )
            : undefined,
        reality,
        alpn: getEgernXhttpAlpn(
            pick('alpn', proxy.alpn),
            tls,
            reality,
            inherit,
        ),
        skip_tls_verify: tls
            ? pick('skip-cert-verify', proxy['skip-cert-verify'])
            : undefined,
        fingerprint_sha256: tls && !reality ? fingerprint : undefined,
        // mihomo 的下行只有自己的 reuse-settings，填充等其余各项沿用节点本身
        extra: getEgernXhttpExtra(
            inherit ? opts : download,
            pick('reuse-settings', opts['reuse-settings']),
        ),
    });
}

// XHTTP（Xray xhttp / splithttp）。proxy 是补过 sni 的节点，original 是补 sni 之前的
function getEgernXhttpTransport(proxy, original) {
    const opts = isPlainObject(proxy['xhttp-opts']) ? proxy['xhttp-opts'] : {};
    const mode = getNonEmptyValue(opts.mode);
    if (mode != null && !EGERN_XHTTP_MODES.includes(mode)) {
        throw new Error(`XHTTP mode ${mode} is not supported`);
    }
    const reality = getEgernXhttpReality(proxy);
    const tls = Boolean(proxy.tls) || reality != null;
    let alpn = getEgernXhttpAlpn(
        proxy.alpn,
        tls,
        reality,
        original._mihomo_xhttp === true,
    );
    // Egern 走 HTTP/1.1 时只支持 packet-up。Xray 写法明文缺省 HTTP/1.1，没指定 HTTP 版本时
    // 改走 h2c（Xray 服务端明文下两种都接受）；写明了 http/1.1 的丢弃
    if (
        ['stream-up', 'stream-one'].includes(mode) &&
        getEgernXhttpHttpVersion(tls, reality, alpn) === 'http/1.1'
    ) {
        if (alpn === 'http/1.1') {
            throw new Error(
                `XHTTP mode ${mode} is not supported over HTTP/1.1`,
            );
        }
        alpn = 'h2';
    }
    // Xray 的 scMinPostsIntervalMs 可以从 0 或负数起（-1 即不限速），Sub-Store 的解析器只收
    // 正数，把它留在 _extra_unsupported 里
    const parkedInterval = original._extra_unsupported?.scMinPostsIntervalMs;
    const extraOpts =
        opts['sc-min-posts-interval-ms'] == null && parkedInterval != null
            ? { ...opts, 'sc-min-posts-interval-ms': parkedInterval }
            : opts;
    return {
        xhttp: compact({
            path: getNonEmptyValue(opts.path),
            host: getNonEmptyValue(opts.host),
            mode,
            headers: getEgernHeaders(opts.headers),
            // Egern 的 xhttp 缺省走 TLS，明文要写 tls: false
            tls,
            sni: tls ? proxy.sni : undefined,
            reality,
            alpn,
            skip_tls_verify: tls ? proxy['skip-cert-verify'] : undefined,
            extra: getEgernXhttpExtra(
                extraOpts,
                opts['reuse-settings'],
                getEgernXhttpDownloadSettings(original, opts),
            ),
        }),
    };
}

// Egern 的 shadowsocksr 只支持流加密，protocol / obfs 沿用 SSR 上游插件名。
const EGERN_SSR_METHODS = [
    'none',
    'dummy',
    'rc4-md5',
    'aes-128-cfb',
    'aes-192-cfb',
    'aes-256-cfb',
    'aes-128-ctr',
    'aes-192-ctr',
    'aes-256-ctr',
    'chacha20',
    'chacha20-ietf',
    'xchacha20',
];

const EGERN_SSR_PROTOCOLS = [
    'origin',
    'auth_sha1_v4',
    'auth_aes128_md5',
    'auth_aes128_sha1',
    'auth_chain_a',
    'auth_chain_b',
];

const EGERN_SSR_OBFS = [
    'plain',
    'http_simple',
    'http_post',
    'random_head',
    'tls1.2_ticket_auth',
    'tls1.2_ticket_fastauth',
];

function normalizeSsrPlugin(value) {
    if (value == null) return undefined;

    const normalized = `${value}`.trim().toLowerCase();
    return normalized.length > 0 ? normalized : undefined;
}

function normalizeSsrMethod(cipher) {
    const method = normalizeSsrPlugin(cipher);
    // Egern 的空加密写作 none / dummy
    return method === 'plain' ? 'none' : method;
}

function isEgernSsr(proxy) {
    if (!EGERN_SSR_METHODS.includes(normalizeSsrMethod(proxy.cipher))) {
        return false;
    }
    // protocol / obfs 留空时由 Egern 补 origin / plain
    const protocol = normalizeSsrPlugin(proxy.protocol);
    if (protocol != null && !EGERN_SSR_PROTOCOLS.includes(protocol)) {
        return false;
    }
    const obfs = normalizeSsrPlugin(proxy.obfs);
    return obfs == null || EGERN_SSR_OBFS.includes(obfs);
}

function getFirstHeaderValue(headers, ...keys) {
    for (const key of keys) {
        const value = getFirstValue(headers?.[key]);
        if (value) return value;
    }
    return undefined;
}

function getFirstH2Host(h2Opts) {
    return (
        getFirstValue(h2Opts?.host) ||
        getFirstHeaderValue(h2Opts?.headers, 'host', 'Host')
    );
}

function getH2Headers(h2Opts) {
    const headers = {};
    if (
        h2Opts?.headers &&
        typeof h2Opts.headers === 'object' &&
        !Array.isArray(h2Opts.headers)
    ) {
        for (const [key, value] of Object.entries(h2Opts.headers)) {
            if (/^host$/i.test(key)) continue;
            const headerValue = getFirstValue(value);
            if (headerValue != null) {
                headers[key] = headerValue;
            }
        }
    }
    const host = getFirstH2Host(h2Opts);
    if (host) {
        headers.Host = host;
    }
    return Object.keys(headers).length > 0 ? headers : undefined;
}

function getFirstValue(value) {
    if (Array.isArray(value)) return value[0];
    if (value != null) return value;
    return undefined;
}

function getFingerprintSha256(proxy) {
    const fingerprint = proxy?.['tls-fingerprint'];
    if (typeof fingerprint !== 'string') return undefined;
    const trimmedFingerprint = fingerprint.trim();
    return trimmedFingerprint.length > 0 ? trimmedFingerprint : undefined;
}

function supportsRootFingerprintSha256(original, proxy) {
    return (
        ['anytls', 'https', 'hysteria2', 'trojan', 'tuic'].includes(
            original.type,
        ) ||
        (original.type === 'socks5' && proxy.type === 'socks5_tls') ||
        (original.type === 'http' && proxy.type === 'https')
    );
}

function addTransportFingerprintSha256(transport, fingerprintSha256) {
    if (!transport) return;

    for (const key of ['grpc', 'http2', 'tls', 'wss', 'http_upgrade_tls']) {
        if (transport[key]) {
            transport[key].fingerprint_sha256 = fingerprintSha256;
        }
    }
    // XHTTP 只在 TLS（含 HTTP/3）下校验证书指纹，REALITY 与明文不用
    if (transport.xhttp?.tls && !transport.xhttp.reality) {
        transport.xhttp.fingerprint_sha256 = fingerprintSha256;
    }
}
