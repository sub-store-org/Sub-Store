import _ from 'lodash';
import $ from '@/core/app';
import YAML from '@/utils/yaml';
import { isIPv4, isIPv6, isNotBlank } from '@/utils';
import { normalizeClashYaml } from '@/core/proxy-utils/preprocessors';

export class Result {
    constructor(proxy) {
        this.proxy = proxy;
        this.output = [];
    }

    append(data) {
        if (typeof data === 'undefined') {
            throw new Error('required field is missing');
        }
        this.output.push(data);
    }

    appendIfPresent(data, attr) {
        if (isPresent(this.proxy, attr)) {
            this.append(data);
        }
    }

    toString() {
        return this.output.join('');
    }
}

export function isPresent(obj, attr) {
    const data = _.get(obj, attr);
    return typeof data !== 'undefined' && data !== null;
}

export function parseUdpFlag(value) {
    if (value == null) return;
    if (typeof value === 'string') value = value.trim().toLowerCase();
    return [true, 1, '1', 'true', 'on'].includes(value);
}

export function getUdpOverTcpOptions(proxy) {
    const version = proxy['udp-over-tcp-version'];
    return {
        udp: parseUdpFlag(proxy.udp),
        uot: parseUdpFlag(proxy['udp-over-tcp'] ?? proxy.uot),
        version:
            typeof version === 'string' && /^\d+$/.test(version.trim())
                ? Number(version)
                : version,
    };
}

export function quoteProxyValue(value) {
    return `"${String(value).replace(/["\\]/g, '\\$&')}"`;
}

export function quoteSnellPsk(value) {
    const psk = String(value);
    // 旧配置保留中间的字面反斜杠。双引号或末尾反斜杠需要成对转义。
    return psk.includes('"') || psk.endsWith('\\')
        ? quoteProxyValue(psk)
        : `"${psk}"`;
}

export function supportsVlessTransportSecurity(proxy) {
    const { network, flow, encryption } = proxy;
    const reality = proxy['reality-opts'];
    const secure = Boolean(proxy.tls || reality);

    if (network === 'ws' && reality) return false;
    if (network === 'grpc') return secure && !flow;
    if (!flow) return true;

    const encrypted = isNotBlank(encryption) && encryption.trim() !== 'none';
    return encrypted || (secure && !['ws', 'xhttp'].includes(network));
}

export function isTrojanGrpcH2c(proxy) {
    return (
        proxy.type === 'trojan' &&
        proxy.network === 'grpc' &&
        proxy.tls === false &&
        !proxy['reality-opts']
    );
}

export function supportsTrustTunnelClientRandomOptions(proxy, targetPlatform) {
    if (
        proxy.type !== 'trusttunnel' ||
        ['surge', 'surgemac', 'json'].includes(targetPlatform.toLowerCase())
    ) {
        return true;
    }
    const field = ['client-random-auth-key', 'client-random-prefix'].find(
        (key) => isPresent(proxy, key),
    );
    if (!field) return true;

    $.error(
        `Target platform ${targetPlatform} does not support ${field} for TrustTunnel proxy ${
            proxy.name || `${proxy.server}:${proxy.port}`
        }. Proxy has been filtered.`,
    );
    return false;
}

export function isShadowsocksOverTls(proxy) {
    const normalizedNetwork =
        typeof proxy?.network === 'string'
            ? proxy.network.trim().toLowerCase()
            : proxy?.network;
    return (
        proxy?.type === 'ss' &&
        proxy?.tls === true &&
        !isPresent(proxy, 'plugin') &&
        (!isPresent(proxy, 'network') || normalizedNetwork === 'tcp')
    );
}

export function normalizePluginMuxValue(mux) {
    if (typeof mux === 'boolean') return Number(mux);
    if (typeof mux === 'string') {
        const normalized = mux.trim().toLowerCase();
        if (normalized === 'true') return 1;
        if (normalized === 'false') return 0;
        if (/^\d+$/.test(normalized)) return parseInt(normalized, 10);
    }
    return mux;
}

export function normalizePluginMuxBooleanValue(mux) {
    return Boolean(normalizePluginMuxValue(mux));
}

export function supportsShadowsocksV2rayPluginMode(proxy, supportedModes) {
    if (proxy?.type !== 'ss' || proxy?.plugin !== 'v2ray-plugin') return true;

    const normalizedMode =
        typeof proxy?.['plugin-opts']?.mode === 'string'
            ? proxy['plugin-opts'].mode.trim().toLowerCase()
            : proxy?.['plugin-opts']?.mode;

    return supportedModes.includes(normalizedMode);
}

function restoreShadowTLSOpts(target, serverNameKey) {
    if (target?.plugin !== 'shadow-tls' || !target['plugin-opts']) {
        return undefined;
    }

    const opts = target['plugin-opts'];
    const enabled =
        Boolean(opts.password) ||
        (opts.version != null && Number(opts.version) !== 0);
    target['shadow-tls-opts'] = {
        password: opts.password,
        version: opts.version,
    };
    if (opts.host != null) target[serverNameKey] = opts.host;
    if (opts.alpn != null) target.alpn = opts.alpn;
    delete target.plugin;
    delete target['plugin-opts'];
    return enabled;
}

export function restoreShadowTLSProxyOpts(proxy) {
    if (['vmess', 'vless', 'trojan', 'anytls'].includes(proxy.type)) {
        const restored = restoreShadowTLSOpts(proxy, 'sni');
        if (restored && ['vmess', 'vless'].includes(proxy.type)) {
            proxy.tls = true;
        }
    }

    if (proxy.type === 'vless' && proxy.network === 'xhttp') {
        const downloadSettings = proxy['xhttp-opts']?.['download-settings'];
        if (restoreShadowTLSOpts(downloadSettings, 'servername')) {
            downloadSettings.tls = true;
        }
    }
}

function parseWireGuardCIDR(cidr, max) {
    if (cidr == null) return undefined;
    const normalized = `${cidr}`.trim();
    if (!/^\d+$/.test(normalized)) return undefined;
    const parsed = parseInt(normalized, 10);
    if (parsed < 0 || parsed > max) return undefined;
    return parsed;
}

function parseWireGuardInterfaceAddress(value, family) {
    if (value == null) return null;
    const raw = `${value}`.trim();
    if (!raw) return null;
    const [, hostRaw = raw, cidrRaw] = /^(.*?)(?:\/(\d+))?$/.exec(raw) || [];
    const host = `${hostRaw}`.trim().replace(/^\[/, '').replace(/\]$/, '');
    const isIPv4Family = family === 'ipv4';
    const isValid = isIPv4Family ? isIPv4(host) : isIPv6(host);
    if (!isValid) return null;
    const max = isIPv4Family ? 32 : 128;
    return {
        address: host,
        cidr: parseWireGuardCIDR(cidrRaw, max),
    };
}

function normalizeWireGuardInterfaceAddress(proxy, config) {
    const { addressKey, cidrKey, family, defaultCIDR } = config;
    const parsed = parseWireGuardInterfaceAddress(proxy[addressKey], family);
    if (!parsed) {
        if (
            proxy[addressKey] == null ||
            `${proxy[addressKey]}`.trim().length === 0
        ) {
            delete proxy[cidrKey];
        }
        return;
    }
    proxy[addressKey] = parsed.address;
    const normalizedCIDR = parseWireGuardCIDR(proxy[cidrKey], defaultCIDR);
    proxy[cidrKey] = normalizedCIDR ?? parsed.cidr ?? defaultCIDR;
}

export function normalizeWireGuardInterface(proxy = {}) {
    normalizeWireGuardInterfaceAddress(proxy, {
        addressKey: 'ip',
        cidrKey: 'ip-cidr',
        family: 'ipv4',
        defaultCIDR: 32,
    });
    normalizeWireGuardInterfaceAddress(proxy, {
        addressKey: 'ipv6',
        cidrKey: 'ipv6-cidr',
        family: 'ipv6',
        defaultCIDR: 128,
    });
    return proxy;
}

export function getWireGuardAddressWithCIDR(proxy = {}, family = 'ipv4') {
    const config =
        family === 'ipv6'
            ? { addressKey: 'ipv6', cidrKey: 'ipv6-cidr', defaultCIDR: 128 }
            : { addressKey: 'ip', cidrKey: 'ip-cidr', defaultCIDR: 32 };
    const parsed = parseWireGuardInterfaceAddress(
        proxy[config.addressKey],
        family,
    );
    if (!parsed) return undefined;
    const normalizedCIDR = parseWireGuardCIDR(
        proxy[config.cidrKey],
        config.defaultCIDR,
    );
    return `${parsed.address}/${
        normalizedCIDR ?? parsed.cidr ?? config.defaultCIDR
    }`;
}

export function produceProxyListOutput(
    list,
    type,
    opts = {},
    { preserveEcn = false } = {},
) {
    if (!preserveEcn) {
        list = list.map((proxy) => {
            if (!Object.hasOwn(proxy, 'ecn')) return proxy;
            const config = { ...proxy };
            delete config.ecn;
            return config;
        });
    }

    if (type === 'internal') return list;

    if (opts.prettyYaml || opts['pretty-yaml']) {
        return normalizeClashYaml(
            YAML.safeDump(
                {
                    proxies: list,
                },
                {
                    lineWidth: -1,
                },
            ),
        );
    }

    return (
        'proxies:\n' +
        list.map((proxy) => '  - ' + JSON.stringify(proxy) + '\n').join('')
    );
}
