import {
    getUdpOverTcpOptions,
    isPresent,
    produceProxyListOutput,
    supportsShadowsocksV2rayPluginMode,
} from '@/core/proxy-utils/producers/utils';
import { normalizeClashVmessSecurity } from '../vmess-security';
import { getNaiveProtocol, parseNaiveHeaders } from '../naive';
import {
    deleteHttpUpgradeEarlyDataMetadata,
    normalizeWebSocketEarlyDataPath,
} from '../transport-path';
import $ from '@/core/app';
import { isNotBlank } from '@/utils';

const VMESS_NETWORKS = ['tcp', 'ws', 'h2', 'http', 'grpc'];
const VLESS_REALITY_NETWORKS = [...VMESS_NETWORKS, 'xhttp'];
const VLESS_ENCRYPTION =
    /^mlkem768x25519plus\.(?:native|xorpub|random)\.[01]rtt\.\S+$/;

export default function Stash_Producer() {
    const type = 'ALL';
    const produce = (proxies, type, opts = {}) => {
        // https://stash.wiki/proxy-protocols/proxy-types#shadowsocks
        const list = proxies
            .filter((proxy) => {
                if (opts['include-unsupported-proxy']) return true;
                if (
                    ![
                        'ss',
                        'ssr',
                        'vmess',
                        'socks5',
                        'http',
                        'snell',
                        'trojan',
                        'tuic',
                        'vless',
                        'wireguard',
                        'hysteria',
                        'hysteria2',
                        'ssh',
                        'juicity',
                        'anytls',
                        'tailscale',
                        'trusttunnel',
                        'naive',
                        'masque',
                        'mieru',
                    ].includes(proxy.type) ||
                    (['ss', 'ssr'].includes(proxy.type) &&
                        ![
                            'aes-128-gcm',
                            'aes-192-gcm',
                            'aes-256-gcm',
                            'aes-128-cfb',
                            'aes-192-cfb',
                            'aes-256-cfb',
                            'aes-128-ctr',
                            'aes-192-ctr',
                            'aes-256-ctr',
                            'rc4-md5',
                            'chacha20',
                            'chacha20-ietf',
                            'xchacha20',
                            'chacha20-ietf-poly1305',
                            'xchacha20-ietf-poly1305',
                            '2022-blake3-aes-128-gcm',
                            '2022-blake3-aes-256-gcm',
                        ].includes(proxy.cipher)) ||
                    (proxy.type === 'snell' && proxy.version > 6)
                ) {
                    return false;
                } else if (
                    proxy.type === 'naive' &&
                    !['https', 'quic'].includes(getNaiveProtocol(proxy))
                ) {
                    return false;
                } else if (
                    !supportsShadowsocksV2rayPluginMode(proxy, ['websocket'])
                ) {
                    return false;
                } else if (
                    proxy.type === 'ss' &&
                    proxy.plugin === 'shadow-tls' &&
                    isPresent(proxy['plugin-opts'], 'version') &&
                    ![2, 3].includes(Number(proxy['plugin-opts'].version))
                ) {
                    return false;
                } else if (
                    proxy.type === 'vmess' &&
                    proxy.network &&
                    !VMESS_NETWORKS.includes(proxy.network)
                ) {
                    return false;
                } else if (
                    proxy.type === 'vless' &&
                    proxy['reality-opts'] &&
                    proxy.network &&
                    !VLESS_REALITY_NETWORKS.includes(proxy.network)
                ) {
                    return false;
                } else if (
                    proxy.type === 'vless' &&
                    proxy.network === 'xhttp' &&
                    proxy.flow === 'xtls-rprx-vision' &&
                    (typeof proxy.encryption !== 'string' ||
                        !VLESS_ENCRYPTION.test(proxy.encryption))
                ) {
                    return false;
                } else if (
                    ['anytls'].includes(proxy.type) &&
                    proxy.network &&
                    (!['tcp'].includes(proxy.network) ||
                        (['tcp'].includes(proxy.network) &&
                            proxy['reality-opts']))
                ) {
                    return false;
                } else if (
                    !['vless'].includes(proxy.type) &&
                    ['xhttp'].includes(proxy.network)
                ) {
                    return false;
                } else if (
                    ['ws'].includes(proxy.network) &&
                    proxy['ws-opts']?.['v2ray-http-upgrade']
                ) {
                    return false;
                }
                return true;
            })
            .map((proxy) => {
                if (proxy.type === 'vmess') {
                    // handle vmess aead
                    if (isPresent(proxy, 'aead')) {
                        if (proxy.aead) {
                            proxy.alterId = 0;
                        }
                        delete proxy.aead;
                    }
                    if (isPresent(proxy, 'sni')) {
                        proxy.servername = proxy.sni;
                        delete proxy.sni;
                    }
                    // https://github.com/MetaCubeX/Clash.Meta/blob/Alpha/docs/config.yaml#L400
                    // https://stash.wiki/proxy-protocols/proxy-types#vmess
                    proxy.cipher = normalizeClashVmessSecurity(proxy.cipher);
                } else if (proxy.type === 'naive') {
                    const protocol = getNaiveProtocol(proxy);
                    if (['https', 'quic'].includes(protocol)) {
                        proxy.quic = protocol === 'quic';
                        delete proxy.protocol;
                    }
                    if (proxy['quic-congestion-control'] != null) {
                        proxy['congestion-controller'] ??=
                            proxy['quic-congestion-control'];
                    }
                    delete proxy['quic-congestion-control'];
                    if (proxy['extra-headers'] != null) {
                        proxy['extra-headers'] = parseNaiveHeaders(
                            proxy['extra-headers'],
                        );
                    }
                    const { udp, uot } = getUdpOverTcpOptions(proxy);
                    if (udp != null) proxy.udp = udp;
                    if (uot != null) proxy['udp-over-tcp'] = uot;
                    delete proxy.uot;
                } else if (proxy.type === 'tuic') {
                    const alpn = (
                        Array.isArray(proxy.alpn) ? proxy.alpn : [proxy.alpn]
                    ).filter(isNotBlank);
                    proxy.alpn = alpn.length ? alpn : ['h3'];
                    if (
                        isPresent(proxy, 'tfo') &&
                        !isPresent(proxy, 'fast-open')
                    ) {
                        proxy['fast-open'] = proxy.tfo;
                        delete proxy.tfo;
                    }
                    // https://github.com/MetaCubeX/Clash.Meta/blob/Alpha/adapter/outbound/tuic.go#L197
                    if (
                        (!proxy.token || proxy.token.length === 0) &&
                        !isPresent(proxy, 'version')
                    ) {
                        proxy.version = 5;
                    }
                } else if (proxy.type === 'hysteria') {
                    // auth_str 将会在未来某个时候删除 但是有的机场不规范
                    if (
                        isPresent(proxy, 'auth_str') &&
                        !isPresent(proxy, 'auth-str')
                    ) {
                        proxy['auth-str'] = proxy['auth_str'];
                    }
                    if (isPresent(proxy, 'alpn')) {
                        proxy.alpn = Array.isArray(proxy.alpn)
                            ? proxy.alpn
                            : [proxy.alpn];
                    }
                    if (
                        isPresent(proxy, 'tfo') &&
                        !isPresent(proxy, 'fast-open')
                    ) {
                        proxy['fast-open'] = proxy.tfo;
                        delete proxy.tfo;
                    }
                    if (
                        isPresent(proxy, 'down') &&
                        !isPresent(proxy, 'down-speed')
                    ) {
                        proxy['down-speed'] = proxy.down;
                        delete proxy.down;
                    }
                    if (
                        isPresent(proxy, 'up') &&
                        !isPresent(proxy, 'up-speed')
                    ) {
                        proxy['up-speed'] = proxy.up;
                        delete proxy.up;
                    }
                    if (isPresent(proxy, 'down-speed')) {
                        proxy['down-speed'] =
                            `${proxy['down-speed']}`.match(/\d+/)?.[0] || 0;
                    }
                    if (isPresent(proxy, 'up-speed')) {
                        proxy['up-speed'] =
                            `${proxy['up-speed']}`.match(/\d+/)?.[0] || 0;
                    }
                } else if (proxy.type === 'hysteria2') {
                    if (
                        isPresent(proxy, 'password') &&
                        !isPresent(proxy, 'auth')
                    ) {
                        proxy.auth = proxy.password;
                        delete proxy.password;
                    }
                    if (
                        isPresent(proxy, 'tfo') &&
                        !isPresent(proxy, 'fast-open')
                    ) {
                        proxy['fast-open'] = proxy.tfo;
                        delete proxy.tfo;
                    }
                    if (
                        isPresent(proxy, 'down') &&
                        !isPresent(proxy, 'down-speed')
                    ) {
                        proxy['down-speed'] = proxy.down;
                        delete proxy.down;
                    }
                    if (
                        isPresent(proxy, 'up') &&
                        !isPresent(proxy, 'up-speed')
                    ) {
                        proxy['up-speed'] = proxy.up;
                        delete proxy.up;
                    }
                    if (isPresent(proxy, 'down-speed')) {
                        proxy['down-speed'] =
                            `${proxy['down-speed']}`.match(/\d+/)?.[0] || 0;
                    }
                    if (isPresent(proxy, 'up-speed')) {
                        proxy['up-speed'] =
                            `${proxy['up-speed']}`.match(/\d+/)?.[0] || 0;
                    }
                } else if (proxy.type === 'wireguard') {
                    proxy.keepalive =
                        proxy.keepalive ?? proxy['persistent-keepalive'];
                    proxy['persistent-keepalive'] = proxy.keepalive;
                    proxy['preshared-key'] =
                        proxy['preshared-key'] ?? proxy['pre-shared-key'];
                    proxy['pre-shared-key'] = proxy['preshared-key'];
                } else if (proxy.type === 'snell' && proxy.version < 3) {
                    delete proxy.udp;
                } else if (
                    proxy.type === 'ssh' &&
                    isPresent(proxy, 'username')
                ) {
                    proxy.user ??= proxy.username;
                    delete proxy.username;
                } else if (proxy.type === 'vless') {
                    const download =
                        proxy.network === 'xhttp'
                            ? proxy['xhttp-opts']?.['download-settings']
                            : undefined;
                    for (const endpoint of [proxy, download]) {
                        if (isPresent(endpoint, 'servername')) {
                            endpoint.sni ??= endpoint.servername;
                            delete endpoint.servername;
                        }
                    }
                }

                if (
                    ['vmess', 'vless'].includes(proxy.type) &&
                    proxy.network === 'http'
                ) {
                    let httpPath = proxy['http-opts']?.path;
                    if (
                        isPresent(proxy, 'http-opts.path') &&
                        !Array.isArray(httpPath)
                    ) {
                        proxy['http-opts'].path = [httpPath];
                    }
                    let httpHost = proxy['http-opts']?.headers?.Host;
                    if (
                        isPresent(proxy, 'http-opts.headers.Host') &&
                        !Array.isArray(httpHost)
                    ) {
                        proxy['http-opts'].headers.Host = [httpHost];
                    }
                }
                if (
                    ['vmess', 'vless'].includes(proxy.type) &&
                    proxy.network === 'h2'
                ) {
                    let path = proxy['h2-opts']?.path;
                    if (
                        isPresent(proxy, 'h2-opts.path') &&
                        Array.isArray(path)
                    ) {
                        proxy['h2-opts'].path = path[0];
                    }
                    let host =
                        proxy['h2-opts']?.host ??
                        proxy['h2-opts']?.headers?.host ??
                        proxy['h2-opts']?.headers?.Host;
                    if (
                        isPresent(proxy, 'h2-opts.host') ||
                        isPresent(proxy, 'h2-opts.headers.host') ||
                        isPresent(proxy, 'h2-opts.headers.Host')
                    ) {
                        proxy['h2-opts'].host = Array.isArray(host)
                            ? host
                            : [host];
                    }
                    if (proxy['h2-opts']?.headers) {
                        delete proxy['h2-opts'].headers.host;
                        delete proxy['h2-opts'].headers.Host;
                        if (
                            Object.keys(proxy['h2-opts'].headers).length === 0
                        ) {
                            delete proxy['h2-opts'].headers;
                        }
                    }
                }
                if (['ws'].includes(proxy.network)) {
                    const networkOptsKey = `${proxy.network}-opts`;
                    proxy[networkOptsKey] = proxy[networkOptsKey] || {};
                    if (!proxy[networkOptsKey].path) {
                        proxy[networkOptsKey].path = '/';
                    }
                    normalizeWebSocketEarlyDataPath(proxy[networkOptsKey]);
                }

                if (proxy['plugin-opts']?.tls) {
                    if (isPresent(proxy, 'skip-cert-verify')) {
                        proxy['plugin-opts']['skip-cert-verify'] =
                            proxy['plugin-opts']['skip-cert-verify'] ||
                            proxy['skip-cert-verify'];
                    }
                }
                if (
                    [
                        'trojan',
                        'tuic',
                        'hysteria',
                        'hysteria2',
                        'juicity',
                        'anytls',
                        'trusttunnel',
                        'naive',
                    ].includes(proxy.type)
                ) {
                    delete proxy.tls;
                }
                if (proxy['tls-fingerprint']) {
                    proxy['server-cert-fingerprint'] = proxy['tls-fingerprint'];
                }
                delete proxy['tls-fingerprint'];

                if (proxy['underlying-proxy']) {
                    proxy['dialer-proxy'] = proxy['underlying-proxy'];
                }
                delete proxy['underlying-proxy'];

                if (isPresent(proxy, 'tls') && typeof proxy.tls !== 'boolean') {
                    delete proxy.tls;
                }

                if (proxy['test-url']) {
                    proxy['benchmark-url'] = proxy['test-url'];
                    delete proxy['test-url'];
                }
                if (proxy['test-timeout']) {
                    proxy['benchmark-timeout'] = proxy['test-timeout'];
                    delete proxy['test-timeout'];
                }

                if (Object.hasOwn(proxy, 'ecn')) {
                    const supportsEcn =
                        ['hysteria', 'hysteria2', 'tuic', 'juicity'].includes(
                            proxy.type,
                        ) ||
                        (proxy.type === 'masque' &&
                            (!proxy.network || proxy.network === 'h3'));
                    const enabled = [true, 'true', 'on'].includes(proxy.ecn);
                    const disabled = [false, 'false', 'off'].includes(
                        proxy.ecn,
                    );
                    if (supportsEcn && (enabled || disabled)) {
                        proxy.ecn = enabled;
                    } else {
                        delete proxy.ecn;
                    }
                }

                delete proxy.subName;
                delete proxy.collectionName;
                delete proxy.id;
                delete proxy.resolved;
                delete proxy['no-resolve'];
                delete proxy['ip-cidr'];
                delete proxy['ipv6-cidr'];
                if (type !== 'internal') {
                    for (const key in proxy) {
                        if (proxy[key] == null || /^_/i.test(key)) {
                            delete proxy[key];
                        }
                    }
                    deleteHttpUpgradeEarlyDataMetadata(
                        proxy[`${proxy.network}-opts`],
                    );
                }
                if (
                    ['grpc'].includes(proxy.network) &&
                    proxy[`${proxy.network}-opts`]
                ) {
                    delete proxy[`${proxy.network}-opts`]['_grpc-type'];
                    delete proxy[`${proxy.network}-opts`]['_grpc-authority'];
                }
                return proxy;
            });
        return produceProxyListOutput(list, type, opts, { preserveEcn: true });
    };
    return { type, produce };
}
