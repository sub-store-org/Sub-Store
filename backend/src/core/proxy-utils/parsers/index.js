import {
    isIPv4,
    isIPv6,
    getIfNotBlank,
    isPresent,
    isNotBlank,
    getIfPresent,
    getRandomPort,
    isPlainObject,
} from '@/utils';
import getSurgeParser from './peggy/surge';
import getLoonParser, { setLoonInterfaceOption } from './peggy/loon';
import getQXParser from './peggy/qx';
import getTrojanURIParser from './peggy/trojan-uri';
import $ from '@/core/app';
import JSON5 from 'json5';
import YAML from '@/utils/yaml';
import _ from 'lodash';

import { Base64 } from 'js-base64';
import {
    normalizeXhttpIntegerValue,
    normalizeXhttpNonNegativeRange,
    normalizeXhttpPositiveRange,
    normalizeXhttpReceiveWindow,
    normalizeXhttpStrictPositiveRangeString,
    normalizeXhttpStrictPositiveRangeValue,
} from '../xhttp-utils';
import {
    extractPathQueryParam,
    getPathQueryParam,
    splitQueryPart,
} from '../transport-path';
import {
    buildMihomoEchOptsFromXrayFields,
    isSupportedXrayEchConfigList,
    isSupportedXrayEchForceQuery,
} from '../ech-utils';
import { normalizeVmessSecurity } from '../vmess-security';
import { SNELL_V6_MODES } from '../snell';

function splitURIFragment(raw) {
    const [__, content, fragment] = /^(.*?)(?:#(.*?))?$/.exec(raw);
    return {
        content,
        fragment: fragment != null ? decodeURIComponent(fragment) : undefined,
    };
}

function decodeShadowsocksUserInfo(rawUserInfoStr) {
    const separatorIndex = rawUserInfoStr.indexOf(':');
    if (separatorIndex !== -1) {
        return [
            decodeURIComponent(rawUserInfoStr.slice(0, separatorIndex)),
            decodeURIComponent(rawUserInfoStr.slice(separatorIndex + 1)),
        ].join(':');
    }

    const decodedUserInfoStr = decodeURIComponent(rawUserInfoStr);
    if (decodedUserInfoStr.includes(':')) {
        return decodedUserInfoStr;
    }

    return Base64.decode(decodedUserInfoStr);
}

function isNumericEarlyData(value) {
    if (value == null || !/^\d+$/.test(`${value}`)) return false;

    return Number.isSafeInteger(parseInt(`${value}`, 10));
}

function extractEarlyDataFromPath(path) {
    const ed = getPathQueryParam(path, 'ed');
    if (!isNumericEarlyData(ed)) {
        return {
            path,
            ed: '',
        };
    }

    return {
        path: extractPathQueryParam(path, 'ed').path,
        ed,
    };
}

function parseEarlyDataSize(value) {
    const raw = `${value}`;
    if (!/^\d+$/.test(raw)) {
        throw new Error(`bad WebSocket max early data size: ${value}`);
    }
    const parsed = parseInt(raw, 10);
    if (!Number.isSafeInteger(parsed)) {
        throw new Error(`bad WebSocket max early data size: ${value}`);
    }
    return parsed;
}

function splitURIHostList(host) {
    if (Array.isArray(host)) {
        return host.flatMap((item) => splitURIHostList(item) || []);
    }
    if (typeof host !== 'string') {
        return host == null ? undefined : [host];
    }
    const hosts = host
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
    return hosts.length > 0 ? hosts : undefined;
}

function parseWireGuardURIAddressValue(value) {
    if (value == null) return null;
    const raw = `${value}`.trim();
    if (!raw) return null;
    const [, hostRaw = raw, cidrRaw] = /^(.*?)(?:\/(\d+))?$/.exec(raw) || [];
    const host = `${hostRaw}`.trim().replace(/^\[/, '').replace(/\]$/, '');
    const normalizeCIDR = (cidr, max) => {
        if (cidr == null) return undefined;
        if (!/^\d+$/.test(cidr)) return undefined;
        const parsed = parseInt(cidr, 10);
        if (parsed < 0 || parsed > max) return undefined;
        return parsed;
    };
    if (isIPv4(host)) {
        return {
            family: 'ipv4',
            address: host,
            cidr: normalizeCIDR(cidrRaw, 32),
        };
    }
    if (isIPv6(host)) {
        return {
            family: 'ipv6',
            address: host,
            cidr: normalizeCIDR(cidrRaw, 128),
        };
    }
    return null;
}

function URI_PROXY() {
    // socks5+tls
    // socks5
    // http, https(可以这么写)
    const name = 'URI PROXY Parser';
    const test = (line) => {
        return /^(socks5\+tls|socks5|http|https):\/\//.test(line);
    };
    const parse = (line) => {
        // parse url
        // eslint-disable-next-line no-unused-vars
        let [__, type, tls, username, password, server, port, query, name] =
            line.match(
                /^(socks5|http|http)(\+tls|s)?:\/\/(?:(.*?):(.*?)@)?(.*?)(?::(\d+?))?\/?(\?.*?)?(?:#(.*?))?$/,
            );
        if (port) {
            port = parseInt(port, 10);
        } else {
            if (tls) {
                port = 443;
            } else if (type === 'http') {
                port = 80;
            } else {
                $.error(`port is not present in line: ${line}`);
                throw new Error(`port is not present in line: ${line}`);
            }
            $.info(`port is not present in line: ${line}, set to ${port}`);
        }

        const proxy = {
            name:
                name != null
                    ? decodeURIComponent(name)
                    : `${type} ${server}:${port}`,
            type,
            tls: tls ? true : false,
            server,
            port,
            username:
                username != null ? decodeURIComponent(username) : undefined,
            password:
                password != null ? decodeURIComponent(password) : undefined,
        };

        if (tls && query) {
            const fingerprint =
                getPathQueryParam(query, 'fp') ||
                getPathQueryParam(query, 'client-fingerprint');
            if (fingerprint) proxy['client-fingerprint'] = fingerprint;
        }

        return proxy;
    };
    return { name, test, parse };
}
function URI_Naive() {
    const name = 'URI NaiveProxy Parser';
    const test = (line) => /^naive\+(https|quic):\/\//i.test(line);
    const parse = (line) => {
        const { content, fragment } = splitURIFragment(line);
        const match =
            /^naive\+(https|quic):\/\/(?:([^:@/?]*):([^@/?]*)@)?(\[[^\]]+\]|[^:/?@\s]+)(?::(\d+))?\/?(\?.*)?$/i.exec(
                content,
            );
        if (!match) throw new Error('Invalid NaiveProxy URI');
        const [, protocol, username, password, server, port = '443', query] =
            match;
        if (Number(port) < 1 || Number(port) > 65535)
            throw new Error('Invalid NaiveProxy port');
        const proxy = {
            type: 'naive',
            name: fragment || `naive ${server}:${port}`,
            server,
            port: Number(port),
            protocol: protocol.toLowerCase(),
        };
        if (username != null) {
            proxy.username = decodeURIComponent(username);
            proxy.password = decodeURIComponent(password);
        }
        const headers = getPathQueryParam(query, 'extra-headers');
        if (headers) proxy['extra-headers'] = headers;
        return proxy;
    };
    return { name, test, parse };
}

function URI_SOCKS() {
    const name = 'URI SOCKS Parser';
    const test = (line) => {
        return /^socks:\/\//.test(line);
    };
    const parse = (line) => {
        // parse url
        // eslint-disable-next-line no-unused-vars
        let [__, type, auth, server, port, query, name] = line.match(
            /^(socks)?:\/\/(?:(.*)@)?(.*?)(?::(\d+?))?(\?.*?)?(?:#(.*?))?$/,
        );
        if (port) {
            port = parseInt(port, 10);
        } else {
            $.error(`port is not present in line: ${line}`);
            throw new Error(`port is not present in line: ${line}`);
        }
        let username, password;
        if (auth) {
            const parsed = Base64.decode(decodeURIComponent(auth)).split(':');
            username = parsed[0];
            password = parsed[1];
        }

        const proxy = {
            name:
                name != null
                    ? decodeURIComponent(name)
                    : `${type} ${server}:${port}`,
            type: 'socks5',
            server,
            port,
            username,
            password,
        };

        return proxy;
    };
    return { name, test, parse };
}
// Parse SS URI format (only supports new SIP002, legacy format is depreciated).
// reference: https://github.com/shadowsocks/shadowsocks-org/wiki/SIP002-URI-Scheme
function URI_SS() {
    const name = 'URI SS Parser';
    const test = (line) => {
        return /^ss:\/\//.test(line);
    };
    const parse = (line) => {
        // parse url
        let { content, fragment: name } = splitURIFragment(
            line.split('ss://')[1],
        );
        const proxy = {
            type: 'ss',
        };
        // handle IPV4 and IPV6
        let serverAndPortArray = content.match(/@([^/?]*)(\/|\?|$)/);

        let userInfoStr = decodeShadowsocksUserInfo(content.split('@')[0]);

        let query = '';
        if (!serverAndPortArray) {
            if (content.includes('?')) {
                const parsed = content.match(/^(.*)(\?.*)$/);
                content = parsed[1];
                query = parsed[2];
            }
            content = Base64.decode(content);

            if (query) {
                if (/(&|\?)v2ray-plugin=/.test(query)) {
                    const parsed = query.match(/(&|\?)v2ray-plugin=(.*?)(&|$)/);
                    let v2rayPlugin = parsed[2];
                    if (v2rayPlugin) {
                        proxy.plugin = 'v2ray-plugin';
                        proxy['plugin-opts'] = JSON.parse(
                            Base64.decode(v2rayPlugin),
                        );
                    }
                }
                content = `${content}${query}`;
            }
            userInfoStr = content.match(/(^.*)@/)?.[1];
            serverAndPortArray = content.match(/@([^/@]*)(\/|$)/);
        } else if (content.includes('?')) {
            const parsed = content.match(/(\?.*)$/);
            query = parsed[1];
        }
        const params = {};
        for (const addon of query.replace(/^\?/, '').split('&')) {
            if (addon) {
                const [key, valueRaw] = addon.split('=');
                let value = valueRaw;
                value = decodeURIComponent(valueRaw);
                params[key] = value;
            }
        }
        proxy.tls = params.security && params.security !== 'none';
        proxy['skip-cert-verify'] = !!params['allowInsecure'];
        proxy.sni = params['sni'] || params['peer'];
        proxy['client-fingerprint'] = params.fp;
        proxy.alpn = params.alpn
            ? decodeURIComponent(params.alpn).split(',')
            : undefined;

        if (params['ws']) {
            proxy.network = 'ws';
            _.set(proxy, 'ws-opts.path', params['wspath']);
        }

        if (params['type']) {
            let httpupgrade;
            let httpUpgradeEd = '';
            let pathEarlyData = '';
            proxy.network = params['type'];
            if (proxy.network === 'httpupgrade') {
                proxy.network = 'ws';
                httpupgrade = true;
            }
            if (['grpc'].includes(proxy.network)) {
                proxy[proxy.network + '-opts'] = {
                    'grpc-service-name': params['serviceName'],
                    '_grpc-type': params['mode'],
                    '_grpc-authority': params['authority'],
                };
            } else {
                if (params['path']) {
                    let transportPath = params['path'];
                    if (proxy.network === 'ws') {
                        const extracted =
                            extractEarlyDataFromPath(transportPath);
                        transportPath = extracted.path;
                        if (httpupgrade) {
                            httpUpgradeEd = extracted.ed;
                        } else {
                            pathEarlyData = extracted.ed;
                        }
                    }
                    _.set(proxy, proxy.network + '-opts.path', transportPath);
                }
                if (params['host']) {
                    _.set(
                        proxy,
                        proxy.network + '-opts.headers.Host',
                        decodeURIComponent(params['host']),
                    );
                }
                if (httpupgrade) {
                    httpUpgradeEd =
                        httpUpgradeEd ||
                        (isNumericEarlyData(params.ed) ? `${params.ed}` : '');
                    _.set(
                        proxy,
                        proxy.network + '-opts.v2ray-http-upgrade',
                        true,
                    );
                    if (httpUpgradeEd !== '') {
                        _.set(
                            proxy,
                            proxy.network +
                                '-opts.v2ray-http-upgrade-fast-open',
                            true,
                        );
                        _.set(
                            proxy,
                            proxy.network + '-opts._v2ray-http-upgrade-ed',
                            httpUpgradeEd,
                        );
                    }
                } else if (proxy.network === 'ws' && pathEarlyData !== '') {
                    _.set(
                        proxy,
                        proxy.network + '-opts.max-early-data',
                        parseEarlyDataSize(pathEarlyData),
                    );
                    _.set(
                        proxy,
                        proxy.network + '-opts.early-data-header-name',
                        'Sec-WebSocket-Protocol',
                    );
                }
            }
            if (['reality'].includes(params.security)) {
                const opts = {};
                if (params.pbk) {
                    opts['public-key'] = params.pbk;
                }
                if (params.sid) {
                    opts['short-id'] = params.sid;
                }
                if (params.spx) {
                    opts['_spider-x'] = params.spx;
                }
                if (params.mode) {
                    proxy._mode = params.mode;
                }
                if (Object.keys(opts).length > 0) {
                    _.set(proxy, params.security + '-opts', opts);
                }
            }
            if (
                params.extra &&
                (proxy.network === 'xhttp' || params.security === 'reality')
            ) {
                proxy._extra = params.extra;
            }
        }

        proxy.udp = ![false, 0, '0', 'false', 'off'].includes(
            typeof params['udp'] === 'string'
                ? params['udp'].toLowerCase()
                : params['udp'],
        );

        const serverAndPort = serverAndPortArray[1];
        const portIdx = serverAndPort.lastIndexOf(':');
        proxy.server = serverAndPort.substring(0, portIdx);
        proxy.port = `${serverAndPort.substring(portIdx + 1)}`.match(
            /\d+/,
        )?.[0];
        let userInfo = userInfoStr.match(/(^.*?):(.*$)/);
        proxy.cipher = userInfo?.[1];
        proxy.password = userInfo?.[2];
        // if (!proxy.cipher || !proxy.password) {
        //     userInfo = rawUserInfoStr.match(/(^.*?):(.*$)/);
        //     proxy.cipher = userInfo?.[1];
        //     proxy.password = userInfo?.[2];
        // }

        // handle obfs
        const pluginMatch = content.match(/[?&]plugin=([^&]+)/);
        const shadowTlsMatch = content.match(/[?&]shadow-tls=([^&]+)/);
        const gostMatch = content.match(/[?&]gost=([^&]+)/);

        if (pluginMatch) {
            const pluginInfo = (
                'plugin=' + decodeURIComponent(pluginMatch[1])
            ).split(';');
            const params = {};
            for (const item of pluginInfo) {
                const separatorIndex = item.indexOf('=');
                if (separatorIndex === -1) {
                    if (item) params[item] = true; // some options like "tls" will not have value
                    continue;
                }
                const key = item.slice(0, separatorIndex);
                const val = item.slice(separatorIndex + 1).replace(/\\=/g, '=');
                if (key) params[key] = val || true;
            }
            switch (params.plugin) {
                case 'obfs-local':
                case 'simple-obfs':
                    proxy.plugin = 'obfs';
                    proxy['plugin-opts'] = {
                        mode: params.obfs,
                        host: getIfNotBlank(params['obfs-host']),
                    };
                    break;
                case 'v2ray-plugin':
                    proxy.plugin = 'v2ray-plugin';
                    proxy['plugin-opts'] = {
                        mode:
                            getIfNotBlank(params['obfs']) ||
                            getIfNotBlank(params['mode']) ||
                            'websocket',
                        host:
                            getIfNotBlank(params['obfs-host']) ||
                            getIfNotBlank(params['host']),
                        path: getIfNotBlank(params.path),
                        tls: getIfPresent(params.tls),
                        sni: getIfPresent(params.sni),
                        'skip-cert-verify': ['1', 'true', 1, true].includes(
                            params['skip-cert-verify'],
                        ),
                        mux: /^\d+$/.test(params.mux)
                            ? parseInt(params.mux, 10)
                            : undefined,
                    };
                    break;
                case 'shadow-tls': {
                    proxy.plugin = 'shadow-tls';
                    const version = getIfNotBlank(params['version']);
                    proxy['plugin-opts'] = {
                        host: getIfNotBlank(params['host']),
                        password: getIfNotBlank(params['password']),
                        version: version ? parseInt(version, 10) : undefined,
                    };
                    break;
                }
                default:
                    throw new Error(
                        `Unsupported plugin option: ${params.plugin}`,
                    );
            }
        }
        // Shadowrocket
        if (shadowTlsMatch) {
            const params = JSON.parse(Base64.decode(shadowTlsMatch[1]));
            const version = getIfNotBlank(params['version']);
            const address = getIfNotBlank(params['address']);
            const port = getIfNotBlank(params['port']);
            proxy.plugin = 'shadow-tls';
            proxy['plugin-opts'] = {
                host: getIfNotBlank(params['host']),
                password: getIfNotBlank(params['password']),
                version: version ? parseInt(version, 10) : undefined,
            };
            if (address) {
                proxy.server = address;
            }
            if (port) {
                proxy.port = parseInt(port, 10);
            }
        }
        if (gostMatch) {
            const params = JSON.parse(
                Base64.decode(decodeURIComponent(gostMatch[1])),
            );
            const address = getIfNotBlank(params['address']);
            const port = getIfNotBlank(params['port']);
            const route = getIfNotBlank(params['route']);
            const normalizedRoute = route?.trim().toLowerCase();
            const isWebsocketRoute = ['ws', 'wss', 'websocket'].includes(
                normalizedRoute,
            );
            proxy.plugin = 'gost-plugin';
            proxy['plugin-opts'] = {
                mode: isWebsocketRoute ? 'websocket' : route,
                host: getIfNotBlank(params['host']),
                path: getIfNotBlank(params['path']),
            };
            if (normalizedRoute === 'wss') {
                proxy['plugin-opts'].tls = true;
            }
            if (address) {
                proxy.server = address;
            }
            if (port) {
                proxy.port = parseInt(port, 10);
            }
        }
        if (/(&|\?)uot=(1|true)/i.test(query)) {
            proxy['udp-over-tcp'] = true;
        }
        if (/(&|\?)tfo=(1|true)/i.test(query)) {
            proxy.tfo = true;
        }
        proxy.name = name ?? `SS ${proxy.server}:${proxy.port}`;
        return proxy;
    };
    return { name, test, parse };
}

// Parse URI SSR format, such as ssr://xxx
function URI_SSR() {
    const name = 'URI SSR Parser';
    const test = (line) => {
        return /^ssr:\/\//.test(line);
    };
    const parse = (line) => {
        line = Base64.decode(line.split('ssr://')[1]);

        // handle IPV6 & IPV4 format
        let splitIdx = line.indexOf(':origin');
        if (splitIdx === -1) {
            splitIdx = line.indexOf(':auth_');
        }
        const serverAndPort = line.substring(0, splitIdx);
        const server = serverAndPort.substring(
            0,
            serverAndPort.lastIndexOf(':'),
        );
        const port = serverAndPort.substring(
            serverAndPort.lastIndexOf(':') + 1,
        );

        let params = line
            .substring(splitIdx + 1)
            .split('/?')[0]
            .split(':');
        let proxy = {
            type: 'ssr',
            server,
            port,
            protocol: params[0],
            cipher: params[1],
            obfs: params[2],
            password: Base64.decode(params[3]),
        };
        // get other params
        const other_params = {};
        line = line.split('/?')[1].split('&');
        if (line.length > 1) {
            for (const item of line) {
                let [key, val] = item.split('=');
                val = val.trim();
                if (val.length > 0 && val !== '(null)') {
                    other_params[key] = val;
                }
            }
        }
        proxy = {
            ...proxy,
            name: other_params.remarks
                ? Base64.decode(other_params.remarks)
                : proxy.server,
            'protocol-param': getIfNotBlank(
                Base64.decode(
                    other_params.protoparam || other_params.protocolparam || '',
                ).replace(/\s/g, ''),
            ),
            'obfs-param': getIfNotBlank(
                Base64.decode(other_params.obfsparam || '').replace(/\s/g, ''),
            ),
        };
        return proxy;
    };

    return { name, test, parse };
}

// V2rayN URI VMess format
// reference: https://github.com/2dust/v2rayN/wiki/%E5%88%86%E4%BA%AB%E9%93%BE%E6%8E%A5%E6%A0%BC%E5%BC%8F%E8%AF%B4%E6%98%8E(ver-2)

// Quantumult VMess format
function URI_VMess() {
    const name = 'URI VMess Parser';
    const test = (line) => {
        return /^vmess:\/\//.test(line);
    };
    const parse = (line) => {
        if (/^vmess:\/\/[^/?#]+@/.test(line)) {
            return URI_VLESS().parse(line, 'vmess');
        }
        let { content: lineWithoutFragment, fragment: fragmentName } =
            splitURIFragment(line.split('vmess://')[1]);
        let content = Base64.decode(lineWithoutFragment.replace(/\?.*?$/, ''));
        if (/=\s*vmess/.test(content)) {
            // Quantumult VMess URI format
            const partitions = content.split(',').map((p) => p.trim());
            // get keyword params
            const params = {};
            for (const part of partitions) {
                if (part.indexOf('=') !== -1) {
                    const [key, val] = part.split('=');
                    params[key.trim()] = val.trim();
                }
            }

            const proxy = {
                name: partitions[0].split('=')[0].trim(),
                type: 'vmess',
                server: partitions[1],
                port: partitions[2],
                cipher: normalizeVmessSecurity(
                    getIfNotBlank(partitions[3], 'auto'),
                ),
                uuid: partitions[4].match(/^"(.*)"$/)[1],
                tls: params.obfs === 'wss',
                udp: getIfPresent(params['udp-relay']),
                tfo: getIfPresent(params['fast-open']),
                'skip-cert-verify': isPresent(params['tls-verification'])
                    ? !params['tls-verification']
                    : undefined,
            };

            // handle ws headers
            if (isPresent(params.obfs)) {
                if (params.obfs === 'ws' || params.obfs === 'wss') {
                    proxy.network = 'ws';
                    proxy['ws-opts'].path = (
                        getIfNotBlank(params['obfs-path']) || '"/"'
                    ).match(/^"(.*)"$/)[1];
                    let obfs_host = params['obfs-header'];
                    if (obfs_host && obfs_host.indexOf('Host') !== -1) {
                        obfs_host = obfs_host.match(
                            /Host:\s*([a-zA-Z0-9-.]*)/,
                        )[1];
                    }
                    if (isNotBlank(obfs_host)) {
                        proxy['ws-opts'].headers = {
                            Host: obfs_host,
                        };
                    }
                } else {
                    throw new Error(`Unsupported obfs: ${params.obfs}`);
                }
            }
            if (isNotBlank(fragmentName)) {
                proxy.name = fragmentName;
            }
            return proxy;
        } else {
            let params = {};

            try {
                // V2rayN URI format
                params = JSON.parse(content);
            } catch (e) {
                // Shadowrocket URI format
                // eslint-disable-next-line no-unused-vars
                let [__, base64Line, qs] = /(^[^?]+?)\/?\?(.*)$/.exec(
                    lineWithoutFragment,
                );
                content = Base64.decode(base64Line);

                for (const addon of qs.split('&')) {
                    const [key, valueRaw] = addon.split('=');
                    let value = valueRaw;
                    value = decodeURIComponent(valueRaw);
                    if (value.indexOf(',') === -1) {
                        params[key] = value;
                    } else {
                        params[key] = value.split(',');
                    }
                }
                // eslint-disable-next-line no-unused-vars
                let [___, cipher, uuid, server, port] =
                    /(^[^:]+?):([^:]+?)@(.*):(\d+)$/.exec(content);

                params.scy = cipher;
                params.id = uuid;
                params.port = port;
                params.add = server;
            }
            const server = params.add;
            const port = parseInt(getIfPresent(params.port), 10);
            const proxy = {
                name:
                    params.ps ??
                    params.remarks ??
                    params.remark ??
                    `VMess ${server}:${port}`,
                type: 'vmess',
                server,
                port,
                // https://github.com/2dust/v2rayN/wiki/Description-of-VMess-share-link
                // https://github.com/XTLS/Xray-core/issues/91
                cipher: normalizeVmessSecurity(params.scy),
                uuid: params.id,
                alterId: parseInt(
                    getIfPresent(params.aid ?? params.alterId, 0),
                    10,
                ),
                tls: ['tls', true, 1, '1'].includes(params.tls),
                'skip-cert-verify': isPresent(params.verify_cert)
                    ? !params.verify_cert
                    : undefined,
            };
            if (!proxy['skip-cert-verify'] && isPresent(params.allowInsecure)) {
                proxy['skip-cert-verify'] = /(TRUE)|1/i.test(
                    params.allowInsecure,
                );
            }
            // https://github.com/2dust/v2rayN/wiki/%E5%88%86%E4%BA%AB%E9%93%BE%E6%8E%A5%E6%A0%BC%E5%BC%8F%E8%AF%B4%E6%98%8E(ver-2)
            if (proxy.tls) {
                if (params.sni && params.sni !== '') {
                    proxy.sni = params.sni;
                } else if (params.peer && params.peer !== '') {
                    proxy.sni = params.peer;
                }
            }
            let httpupgrade = false;
            // handle obfs
            if (params.net === 'ws' || params.obfs === 'websocket') {
                proxy.network = 'ws';
            } else if (
                ['http'].includes(params.obfs) ||
                ['http'].includes(params.type)
            ) {
                proxy.network = 'http';
            } else if (params.net === 'http') {
                proxy.network = 'h2';
            } else if (['grpc', 'kcp', 'quic'].includes(params.net)) {
                proxy.network = params.net;
            } else if (
                params.net === 'httpupgrade' ||
                proxy.network === 'httpupgrade'
            ) {
                proxy.network = 'ws';
                httpupgrade = true;
            } else if (params.net === 'h2' || proxy.network === 'h2') {
                proxy.network = 'h2';
            }
            // 暂不支持 tcp + host + path
            // else if (params.net === 'tcp' || proxy.network === 'tcp') {
            //     proxy.network = 'tcp';
            // }
            if (proxy.network) {
                let transportHost = params.host ?? params.obfsParam;
                try {
                    const parsedObfs = JSON.parse(transportHost);
                    const parsedHost = parsedObfs?.Host;
                    if (parsedHost) {
                        transportHost = parsedHost;
                    }
                    // eslint-disable-next-line no-empty
                } catch (e) {}
                let transportPath = params.path;
                let httpUpgradeEd = '';
                let pathEarlyData = '';
                if (proxy.network === 'ws' && transportPath) {
                    const extracted = extractEarlyDataFromPath(transportPath);
                    transportPath = extracted.path;
                    if (httpupgrade) {
                        httpUpgradeEd = extracted.ed;
                    } else {
                        pathEarlyData = extracted.ed;
                    }
                }

                // 补上默认 path
                if (['ws'].includes(proxy.network)) {
                    transportPath = transportPath || '/';
                }

                if (proxy.network === 'http') {
                    if (transportHost) {
                        // 1)http(tcp)->host中间逗号(,)隔开
                        transportHost = transportHost
                            .split(',')
                            .map((i) => i.trim());
                        transportHost = Array.isArray(transportHost)
                            ? transportHost[0]
                            : transportHost;
                    }
                    if (transportPath) {
                        transportPath = Array.isArray(transportPath)
                            ? transportPath[0]
                            : transportPath;
                    } else {
                        transportPath = '/';
                    }
                } else if (proxy.network === 'h2') {
                    if (!transportPath) {
                        transportPath = '/';
                    }
                }
                // 传输层应该有配置, 暂时不考虑兼容不给配置的节点
                if (
                    transportPath ||
                    transportHost ||
                    ['kcp', 'quic'].includes(proxy.network)
                ) {
                    if (['grpc'].includes(proxy.network)) {
                        proxy[`${proxy.network}-opts`] = {
                            'grpc-service-name': getIfNotBlank(transportPath),
                            '_grpc-type': getIfNotBlank(params.type),
                            '_grpc-authority': getIfNotBlank(params.authority),
                        };
                    } else if (['kcp', 'quic'].includes(proxy.network)) {
                        proxy[`${proxy.network}-opts`] = {
                            [`_${proxy.network}-type`]: getIfNotBlank(
                                params.type,
                            ),
                            [`_${proxy.network}-host`]: getIfNotBlank(
                                getIfNotBlank(transportHost),
                            ),
                            [`_${proxy.network}-path`]:
                                getIfNotBlank(transportPath),
                        };
                    } else {
                        const opts = {
                            path: getIfNotBlank(transportPath),
                        };
                        const normalizedTransportHost =
                            getIfNotBlank(transportHost);
                        if (proxy.network === 'h2') {
                            const h2Hosts = splitURIHostList(
                                normalizedTransportHost,
                            );
                            if (h2Hosts) {
                                opts.host = h2Hosts;
                            }
                        } else {
                            opts.headers = { Host: normalizedTransportHost };
                        }
                        if (httpupgrade) {
                            opts['v2ray-http-upgrade'] = true;
                            httpUpgradeEd =
                                httpUpgradeEd ||
                                (isNumericEarlyData(params.ed)
                                    ? `${params.ed}`
                                    : '');
                            if (httpUpgradeEd !== '') {
                                opts['v2ray-http-upgrade-fast-open'] = true;
                                opts['_v2ray-http-upgrade-ed'] = httpUpgradeEd;
                            }
                        } else if (
                            proxy.network === 'ws' &&
                            pathEarlyData !== ''
                        ) {
                            opts['max-early-data'] =
                                parseEarlyDataSize(pathEarlyData);
                            opts['early-data-header-name'] =
                                'Sec-WebSocket-Protocol';
                        }
                        proxy[`${proxy.network}-opts`] = opts;
                    }
                } else {
                    delete proxy.network;
                }
            }

            proxy['client-fingerprint'] =
                params.fp ?? params['client-fingerprint'];
            proxy.alpn = params.alpn ? params.alpn.split(',') : undefined;
            // 然而 wiki 和 app 实测中都没有字段表示这个
            // proxy['skip-cert-verify'] = /(TRUE)|1/i.test(params.allowInsecure);
            if (isNotBlank(fragmentName)) {
                proxy.name = fragmentName;
            }

            return proxy;
        }
    };
    return { name, test, parse };
}

function URI_VLESS() {
    const name = 'URI VLESS Parser';
    const test = (line) => {
        return /^vless:\/\//.test(line);
    };
    const parse = (line, protocol = 'vless') => {
        const mapXmuxToReuseSettings = (xmux) => {
            if (!isPlainObject(xmux)) {
                return undefined;
            }

            const reuseSettings = {};
            const xmuxFieldMap = {
                maxConnections: 'max-connections',
                maxConcurrency: 'max-concurrency',
                cMaxReuseTimes: 'c-max-reuse-times',
                hMaxRequestTimes: 'h-max-request-times',
                hMaxReusableSecs: 'h-max-reusable-secs',
            };

            for (const [sourceKey, targetKey] of Object.entries(xmuxFieldMap)) {
                const normalizedValue = normalizeXhttpNonNegativeRange(
                    xmux[sourceKey],
                );
                if (normalizedValue != null) {
                    reuseSettings[targetKey] =
                        typeof normalizedValue === 'number'
                            ? `${normalizedValue}`
                            : normalizedValue;
                }
            }

            const hKeepAlivePeriod = normalizeXhttpIntegerValue(
                xmux.hKeepAlivePeriod,
            );
            if (hKeepAlivePeriod != null) {
                reuseSettings['h-keep-alive-period'] = hKeepAlivePeriod;
            }

            return Object.keys(reuseSettings).length > 0
                ? reuseSettings
                : undefined;
        };

        const toStringHeaderMap = (headers) => {
            if (!isPlainObject(headers)) {
                return undefined;
            }

            const parsedHeaders = {};
            for (const [key, value] of Object.entries(headers)) {
                if (typeof value === 'string') {
                    parsedHeaders[key] = value;
                }
            }

            return Object.keys(parsedHeaders).length > 0
                ? parsedHeaders
                : undefined;
        };

        const cloneUnsupportedXhttpValue = (value) => {
            if (Array.isArray(value)) {
                return value.map(cloneUnsupportedXhttpValue);
            }

            if (isPlainObject(value)) {
                const clonedValue = {};
                for (const [key, entryValue] of Object.entries(value)) {
                    clonedValue[key] = cloneUnsupportedXhttpValue(entryValue);
                }
                return clonedValue;
            }

            return value;
        };

        const compactUnsupportedXhttpValue = (value) => {
            if (Array.isArray(value)) {
                return value
                    .map(compactUnsupportedXhttpValue)
                    .filter((entryValue) => entryValue !== undefined);
            }

            if (!isPlainObject(value)) {
                return value;
            }

            const compactedValue = {};
            for (const [key, entryValue] of Object.entries(value)) {
                const compactedEntryValue =
                    compactUnsupportedXhttpValue(entryValue);
                if (compactedEntryValue !== undefined) {
                    compactedValue[key] = compactedEntryValue;
                }
            }

            return Object.keys(compactedValue).length > 0
                ? compactedValue
                : undefined;
        };

        const setUnsupportedXhttpField = (target, key, value) => {
            const normalizedValue = compactUnsupportedXhttpValue(
                cloneUnsupportedXhttpValue(value),
            );
            if (normalizedValue !== undefined) {
                target[key] = normalizedValue;
            }
        };

        const collectUnsupportedXhttpHeaders = (headers) => {
            if (headers == null) {
                return undefined;
            }

            if (!isPlainObject(headers)) {
                return cloneUnsupportedXhttpValue(headers);
            }

            const unsupportedHeaders = {};
            for (const [key, value] of Object.entries(headers)) {
                if (typeof value === 'string') {
                    continue;
                }

                setUnsupportedXhttpField(unsupportedHeaders, key, value);
            }

            return compactUnsupportedXhttpValue(unsupportedHeaders);
        };

        const isSupportedXmuxFieldValue = (key, value) => {
            if (
                [
                    'maxConnections',
                    'maxConcurrency',
                    'cMaxReuseTimes',
                    'hMaxRequestTimes',
                    'hMaxReusableSecs',
                ].includes(key)
            ) {
                return normalizeXhttpNonNegativeRange(value) != null;
            }

            if (key === 'hKeepAlivePeriod') {
                return normalizeXhttpIntegerValue(value) != null;
            }

            return false;
        };

        const collectUnsupportedXmux = (xmux) => {
            if (xmux == null) {
                return undefined;
            }

            if (!isPlainObject(xmux)) {
                return cloneUnsupportedXhttpValue(xmux);
            }

            const unsupportedXmux = {};
            for (const [key, value] of Object.entries(xmux)) {
                if (isSupportedXmuxFieldValue(key, value)) {
                    continue;
                }

                setUnsupportedXhttpField(unsupportedXmux, key, value);
            }

            return compactUnsupportedXhttpValue(unsupportedXmux);
        };

        const collectUnsupportedXhttpExtra = (extra) => {
            if (extra == null) {
                return undefined;
            }

            if (!isPlainObject(extra)) {
                return cloneUnsupportedXhttpValue(extra);
            }

            const unsupportedExtra = {};
            for (const [key, value] of Object.entries(extra)) {
                switch (key) {
                    case 'headers': {
                        const unsupportedHeaders =
                            collectUnsupportedXhttpHeaders(value);
                        if (unsupportedHeaders !== undefined) {
                            unsupportedExtra.headers = unsupportedHeaders;
                        }
                        break;
                    }
                    case 'noGRPCHeader':
                    case 'xPaddingObfsMode':
                        if (value !== true) {
                            setUnsupportedXhttpField(
                                unsupportedExtra,
                                key,
                                value,
                            );
                        }
                        break;
                    case 'xPaddingBytes':
                        if (
                            normalizeXhttpStrictPositiveRangeString(value) ==
                            null
                        ) {
                            setUnsupportedXhttpField(
                                unsupportedExtra,
                                key,
                                value,
                            );
                        }
                        break;
                    case 'xPaddingKey':
                    case 'xPaddingHeader':
                    case 'xPaddingPlacement':
                    case 'xPaddingMethod':
                    case 'uplinkHTTPMethod':
                    case 'sessionIDPlacement':
                    case 'sessionPlacement':
                    case 'sessionIDKey':
                    case 'sessionKey':
                    case 'seqPlacement':
                    case 'seqKey':
                    case 'uplinkDataPlacement':
                    case 'uplinkDataKey':
                        if (typeof value !== 'string') {
                            setUnsupportedXhttpField(
                                unsupportedExtra,
                                key,
                                value,
                            );
                        }
                        break;
                    case 'sessionIDTable':
                        // NOTE: Xray-core and mihomo both validate this field
                        // together with sessionIDLength when the table is
                        // non-empty: the table must stay ASCII, the length
                        // range must stay > 0, and the combined ID space must
                        // remain large enough. We only do local shape checks
                        // here for now, so type-valid values are not
                        // automatically upstream-valid yet.
                        if (typeof value !== 'string') {
                            setUnsupportedXhttpField(
                                unsupportedExtra,
                                key,
                                value,
                            );
                        }
                        break;
                    case 'uplinkChunkSize':
                        if (normalizeXhttpNonNegativeRange(value) == null) {
                            setUnsupportedXhttpField(
                                unsupportedExtra,
                                key,
                                value,
                            );
                        }
                        break;
                    case 'scMaxEachPostBytes':
                        if (
                            normalizeXhttpStrictPositiveRangeString(value) ==
                            null
                        ) {
                            setUnsupportedXhttpField(
                                unsupportedExtra,
                                key,
                                value,
                            );
                        }
                        break;
                    case 'scMinPostsIntervalMs':
                        if (normalizeXhttpPositiveRange(value) == null) {
                            setUnsupportedXhttpField(
                                unsupportedExtra,
                                key,
                                value,
                            );
                        }
                        break;
                    case 'maxReceiveBufferPerStream':
                        if (normalizeXhttpReceiveWindow(value) == null) {
                            setUnsupportedXhttpField(
                                unsupportedExtra,
                                key,
                                value,
                            );
                        }
                        break;
                    case 'sessionIDLength':
                        // NOTE: Xray-core and mihomo treat this as a coupled
                        // session-table/session-length constraint rather than a
                        // standalone positive range. Keeping only the local
                        // range normalization here does not guarantee the pair
                        // will pass upstream validation.
                        if (
                            normalizeXhttpStrictPositiveRangeString(value) ==
                            null
                        ) {
                            setUnsupportedXhttpField(
                                unsupportedExtra,
                                key,
                                value,
                            );
                        }
                        break;
                    case 'xmux': {
                        const unsupportedXmux = collectUnsupportedXmux(value);
                        if (unsupportedXmux !== undefined) {
                            unsupportedExtra.xmux = unsupportedXmux;
                        }
                        break;
                    }
                    default:
                        setUnsupportedXhttpField(unsupportedExtra, key, value);
                        break;
                }
            }

            return compactUnsupportedXhttpValue(unsupportedExtra);
        };

        const collectUnsupportedNestedXhttpSettings = (xhttpSettings) => {
            if (xhttpSettings == null) {
                return undefined;
            }

            if (!isPlainObject(xhttpSettings)) {
                return cloneUnsupportedXhttpValue(xhttpSettings);
            }

            const unsupportedXhttpSettings = {};
            if (
                Object.prototype.hasOwnProperty.call(xhttpSettings, 'path') &&
                !isNotBlank(xhttpSettings.path)
            ) {
                setUnsupportedXhttpField(
                    unsupportedXhttpSettings,
                    'path',
                    xhttpSettings.path,
                );
            }
            if (
                Object.prototype.hasOwnProperty.call(xhttpSettings, 'host') &&
                !isNotBlank(xhttpSettings.host)
            ) {
                setUnsupportedXhttpField(
                    unsupportedXhttpSettings,
                    'host',
                    xhttpSettings.host,
                );
            }

            if (
                Object.prototype.hasOwnProperty.call(xhttpSettings, 'mode') &&
                !isNotBlank(xhttpSettings.mode)
            ) {
                setUnsupportedXhttpField(
                    unsupportedXhttpSettings,
                    'mode',
                    xhttpSettings.mode,
                );
            }

            const inlineExtra = {};
            for (const [key, value] of Object.entries(xhttpSettings)) {
                if (['path', 'host', 'mode', 'extra'].includes(key)) {
                    continue;
                }
                inlineExtra[key] = value;
            }

            const unsupportedInlineExtra =
                collectUnsupportedXhttpExtra(inlineExtra);
            if (isPlainObject(unsupportedInlineExtra)) {
                Object.assign(unsupportedXhttpSettings, unsupportedInlineExtra);
            }

            if (Object.prototype.hasOwnProperty.call(xhttpSettings, 'extra')) {
                const unsupportedExtra = collectUnsupportedXhttpExtra(
                    xhttpSettings.extra,
                );
                if (unsupportedExtra !== undefined) {
                    unsupportedXhttpSettings.extra = unsupportedExtra;
                }
            }

            return compactUnsupportedXhttpValue(unsupportedXhttpSettings);
        };

        const collectUnsupportedDownloadSettings = (downloadSettings) => {
            if (downloadSettings == null) {
                return undefined;
            }

            if (!isPlainObject(downloadSettings)) {
                return cloneUnsupportedXhttpValue(downloadSettings);
            }

            const unsupportedDownloadSettings = {};
            for (const [key, value] of Object.entries(downloadSettings)) {
                switch (key) {
                    case 'address':
                        if (!isNotBlank(value)) {
                            setUnsupportedXhttpField(
                                unsupportedDownloadSettings,
                                key,
                                value,
                            );
                        }
                        break;
                    case 'port':
                        if (
                            normalizeXhttpIntegerValue(value, {
                                allowNegative: false,
                            }) == null
                        ) {
                            setUnsupportedXhttpField(
                                unsupportedDownloadSettings,
                                key,
                                value,
                            );
                        }
                        break;
                    case 'security': {
                        const normalizedSecurity =
                            typeof value === 'string'
                                ? value.toLowerCase()
                                : '';
                        if (!['tls', 'reality'].includes(normalizedSecurity)) {
                            setUnsupportedXhttpField(
                                unsupportedDownloadSettings,
                                key,
                                value,
                            );
                        }
                        break;
                    }
                    case 'tlsSettings': {
                        if (!isPlainObject(value)) {
                            setUnsupportedXhttpField(
                                unsupportedDownloadSettings,
                                key,
                                value,
                            );
                            break;
                        }

                        const unsupportedTlsSettings = {};
                        const hasSupportedEchConfigList =
                            isSupportedXrayEchConfigList(value.echConfigList);
                        for (const [tlsKey, tlsValue] of Object.entries(
                            value,
                        )) {
                            switch (tlsKey) {
                                case 'serverName':
                                case 'fingerprint':
                                    if (!isNotBlank(tlsValue)) {
                                        setUnsupportedXhttpField(
                                            unsupportedTlsSettings,
                                            tlsKey,
                                            tlsValue,
                                        );
                                    }
                                    break;
                                case 'echConfigList':
                                    if (
                                        !isSupportedXrayEchConfigList(tlsValue)
                                    ) {
                                        setUnsupportedXhttpField(
                                            unsupportedTlsSettings,
                                            tlsKey,
                                            tlsValue,
                                        );
                                    }
                                    break;
                                case 'echForceQuery':
                                    if (
                                        !hasSupportedEchConfigList ||
                                        !isSupportedXrayEchForceQuery(tlsValue)
                                    ) {
                                        setUnsupportedXhttpField(
                                            unsupportedTlsSettings,
                                            tlsKey,
                                            tlsValue,
                                        );
                                    }
                                    break;
                                case 'echSockopt':
                                    if (
                                        !hasSupportedEchConfigList ||
                                        !isPlainObject(tlsValue)
                                    ) {
                                        setUnsupportedXhttpField(
                                            unsupportedTlsSettings,
                                            tlsKey,
                                            tlsValue,
                                        );
                                    }
                                    break;
                                case 'alpn':
                                    if (
                                        !(
                                            Array.isArray(tlsValue) &&
                                            tlsValue.length > 0 &&
                                            tlsValue.every(
                                                (item) =>
                                                    typeof item === 'string' &&
                                                    item !== '',
                                            )
                                        )
                                    ) {
                                        setUnsupportedXhttpField(
                                            unsupportedTlsSettings,
                                            tlsKey,
                                            tlsValue,
                                        );
                                    }
                                    break;
                                case 'allowInsecure':
                                    if (tlsValue !== true) {
                                        setUnsupportedXhttpField(
                                            unsupportedTlsSettings,
                                            tlsKey,
                                            tlsValue,
                                        );
                                    }
                                    break;
                                default:
                                    setUnsupportedXhttpField(
                                        unsupportedTlsSettings,
                                        tlsKey,
                                        tlsValue,
                                    );
                                    break;
                            }
                        }

                        const compactedTlsSettings =
                            compactUnsupportedXhttpValue(
                                unsupportedTlsSettings,
                            );
                        if (compactedTlsSettings !== undefined) {
                            unsupportedDownloadSettings.tlsSettings =
                                compactedTlsSettings;
                        }
                        break;
                    }
                    case 'realitySettings': {
                        if (!isPlainObject(value)) {
                            setUnsupportedXhttpField(
                                unsupportedDownloadSettings,
                                key,
                                value,
                            );
                            break;
                        }

                        const unsupportedRealitySettings = {};
                        for (const [realityKey, realityValue] of Object.entries(
                            value,
                        )) {
                            switch (realityKey) {
                                case 'publicKey':
                                case 'shortId':
                                case 'serverName':
                                case 'fingerprint':
                                    if (!isNotBlank(realityValue)) {
                                        setUnsupportedXhttpField(
                                            unsupportedRealitySettings,
                                            realityKey,
                                            realityValue,
                                        );
                                    }
                                    break;
                                default:
                                    setUnsupportedXhttpField(
                                        unsupportedRealitySettings,
                                        realityKey,
                                        realityValue,
                                    );
                                    break;
                            }
                        }

                        const compactedRealitySettings =
                            compactUnsupportedXhttpValue(
                                unsupportedRealitySettings,
                            );
                        if (compactedRealitySettings !== undefined) {
                            unsupportedDownloadSettings.realitySettings =
                                compactedRealitySettings;
                        }
                        break;
                    }
                    case 'xhttpSettings': {
                        const unsupportedXhttpSettings =
                            collectUnsupportedNestedXhttpSettings(value);
                        if (unsupportedXhttpSettings !== undefined) {
                            unsupportedDownloadSettings.xhttpSettings =
                                unsupportedXhttpSettings;
                        }
                        break;
                    }
                    case 'network': {
                        const normalizedNetwork =
                            typeof value === 'string'
                                ? value.toLowerCase()
                                : '';
                        if (
                            normalizedNetwork !== 'xhttp' &&
                            normalizedNetwork !== 'splithttp'
                        ) {
                            setUnsupportedXhttpField(
                                unsupportedDownloadSettings,
                                key,
                                value,
                            );
                        }
                        break;
                    }
                    default:
                        setUnsupportedXhttpField(
                            unsupportedDownloadSettings,
                            key,
                            value,
                        );
                        break;
                }
            }

            return compactUnsupportedXhttpValue(unsupportedDownloadSettings);
        };

        const collectUnsupportedRootXhttpExtra = (
            extra,
            { parsedDownloadSettings } = {},
        ) => {
            if (!isPlainObject(extra)) {
                return undefined;
            }

            const {
                downloadSettings: rawDownloadSettings,
                ...rootInlineExtra
            } = extra;

            const unsupportedExtra =
                collectUnsupportedXhttpExtra(rootInlineExtra) || {};

            if (
                Object.prototype.hasOwnProperty.call(extra, 'downloadSettings')
            ) {
                const unsupportedDownloadSettings =
                    collectUnsupportedDownloadSettings(rawDownloadSettings);
                if (unsupportedDownloadSettings !== undefined) {
                    unsupportedExtra.downloadSettings =
                        unsupportedDownloadSettings;
                }
            }

            return compactUnsupportedXhttpValue(unsupportedExtra);
        };

        const applyXhttpExtraFields = (target, extra) => {
            if (!isPlainObject(target) || !isPlainObject(extra)) {
                return;
            }

            const parsedHeaders = toStringHeaderMap(extra.headers);
            if (parsedHeaders) {
                const headers = { ...(target.headers || {}) };
                for (const [key, value] of Object.entries(parsedHeaders)) {
                    if (/^host$/i.test(key)) {
                        if (
                            !Object.prototype.hasOwnProperty.call(
                                headers,
                                'Host',
                            ) &&
                            !Object.prototype.hasOwnProperty.call(
                                headers,
                                'host',
                            )
                        ) {
                            headers.Host = value;
                        }
                        continue;
                    }
                    headers[key] = value;
                }
                if (Object.keys(headers).length > 0) {
                    target.headers = headers;
                }
            }

            if (extra.noGRPCHeader === true) {
                target['no-grpc-header'] = true;
            }
            const xPaddingBytes = normalizeXhttpStrictPositiveRangeString(
                extra.xPaddingBytes,
            );
            if (xPaddingBytes != null) {
                target['x-padding-bytes'] = xPaddingBytes;
            }
            if (extra.xPaddingObfsMode === true) {
                target['x-padding-obfs-mode'] = true;
            }
            if (isNotBlank(extra.xPaddingKey)) {
                target['x-padding-key'] = extra.xPaddingKey;
            }
            if (isNotBlank(extra.xPaddingHeader)) {
                target['x-padding-header'] = extra.xPaddingHeader;
            }
            if (isNotBlank(extra.xPaddingPlacement)) {
                target['x-padding-placement'] = extra.xPaddingPlacement;
            }
            if (isNotBlank(extra.xPaddingMethod)) {
                target['x-padding-method'] = extra.xPaddingMethod;
            }
            if (isNotBlank(extra.uplinkHTTPMethod)) {
                target['uplink-http-method'] = extra.uplinkHTTPMethod;
            }
            if (isNotBlank(extra.sessionIDPlacement)) {
                target['session-placement'] = extra.sessionIDPlacement;
            } else if (isNotBlank(extra.sessionPlacement)) {
                target['session-placement'] = extra.sessionPlacement;
            }
            if (isNotBlank(extra.sessionIDKey)) {
                target['session-key'] = extra.sessionIDKey;
            } else if (isNotBlank(extra.sessionKey)) {
                target['session-key'] = extra.sessionKey;
            }
            if (typeof extra.sessionIDTable === 'string') {
                target['session-table'] = extra.sessionIDTable;
            }

            const sessionIDLength = normalizeXhttpStrictPositiveRangeString(
                extra.sessionIDLength,
            );
            if (sessionIDLength != null) {
                target['session-length'] = sessionIDLength;
            }

            if (isNotBlank(extra.seqPlacement)) {
                target['seq-placement'] = extra.seqPlacement;
            }
            if (isNotBlank(extra.seqKey)) {
                target['seq-key'] = extra.seqKey;
            }
            if (isNotBlank(extra.uplinkDataPlacement)) {
                target['uplink-data-placement'] = extra.uplinkDataPlacement;
            }
            if (isNotBlank(extra.uplinkDataKey)) {
                target['uplink-data-key'] = extra.uplinkDataKey;
            }

            const uplinkChunkSize = normalizeXhttpNonNegativeRange(
                extra.uplinkChunkSize,
            );
            if (uplinkChunkSize != null) {
                target['uplink-chunk-size'] = uplinkChunkSize;
            }

            const scMaxEachPostBytes = normalizeXhttpStrictPositiveRangeValue(
                extra.scMaxEachPostBytes,
            );
            if (scMaxEachPostBytes != null) {
                target['sc-max-each-post-bytes'] = scMaxEachPostBytes;
            }

            const scMinPostsIntervalMs = normalizeXhttpPositiveRange(
                extra.scMinPostsIntervalMs,
            );
            if (scMinPostsIntervalMs != null) {
                target['sc-min-posts-interval-ms'] = scMinPostsIntervalMs;
            }

            const receiveWindow = normalizeXhttpReceiveWindow(
                extra.maxReceiveBufferPerStream,
            );
            if (receiveWindow != null) {
                target['max-receive-buffer-per-stream'] = receiveWindow;
            }

            const reuseSettings = mapXmuxToReuseSettings(extra.xmux);
            if (reuseSettings) {
                target['reuse-settings'] = reuseSettings;
            }
        };

        const parseDownloadSettings = (downloadSettings) => {
            if (!isPlainObject(downloadSettings)) {
                return undefined;
            }

            const parsedDownloadSettings = {};
            const downloadNetwork =
                typeof downloadSettings.network === 'string'
                    ? downloadSettings.network.toLowerCase()
                    : '';
            if (
                downloadNetwork === 'xhttp' ||
                downloadNetwork === 'splithttp'
            ) {
                parsedDownloadSettings.network = 'xhttp';
            }
            if (isNotBlank(downloadSettings.address)) {
                parsedDownloadSettings.server = downloadSettings.address;
            }

            const parsedPort = normalizeXhttpIntegerValue(
                downloadSettings.port,
                {
                    allowNegative: false,
                },
            );
            if (parsedPort != null) {
                parsedDownloadSettings.port = parsedPort;
            }

            const downloadSecurity =
                typeof downloadSettings.security === 'string'
                    ? downloadSettings.security.toLowerCase()
                    : '';
            if (downloadSecurity === 'tls' || downloadSecurity === 'reality') {
                parsedDownloadSettings.tls = true;
            }

            if (isPlainObject(downloadSettings.tlsSettings)) {
                if (isNotBlank(downloadSettings.tlsSettings.serverName)) {
                    parsedDownloadSettings.servername =
                        downloadSettings.tlsSettings.serverName;
                }
                if (isNotBlank(downloadSettings.tlsSettings.fingerprint)) {
                    parsedDownloadSettings['client-fingerprint'] =
                        downloadSettings.tlsSettings.fingerprint;
                }
                if (
                    Array.isArray(downloadSettings.tlsSettings.alpn) &&
                    downloadSettings.tlsSettings.alpn.length > 0 &&
                    downloadSettings.tlsSettings.alpn.every(
                        (item) => typeof item === 'string' && item !== '',
                    )
                ) {
                    parsedDownloadSettings.alpn =
                        downloadSettings.tlsSettings.alpn;
                }
                if (downloadSettings.tlsSettings.allowInsecure === true) {
                    parsedDownloadSettings['skip-cert-verify'] = true;
                }
                const echOpts = buildMihomoEchOptsFromXrayFields({
                    echConfigList: downloadSettings.tlsSettings.echConfigList,
                    echForceQuery: downloadSettings.tlsSettings.echForceQuery,
                    echSockopt: downloadSettings.tlsSettings.echSockopt,
                });
                if (echOpts) {
                    parsedDownloadSettings['ech-opts'] = echOpts;
                }
            }

            let realityOpts;
            if (isPlainObject(downloadSettings.realitySettings)) {
                realityOpts = {};
                if (isNotBlank(downloadSettings.realitySettings.publicKey)) {
                    realityOpts['public-key'] =
                        downloadSettings.realitySettings.publicKey;
                }
                if (isNotBlank(downloadSettings.realitySettings.shortId)) {
                    realityOpts['short-id'] =
                        downloadSettings.realitySettings.shortId;
                }
                if (isNotBlank(downloadSettings.realitySettings.serverName)) {
                    parsedDownloadSettings.servername =
                        downloadSettings.realitySettings.serverName;
                }
                if (isNotBlank(downloadSettings.realitySettings.fingerprint)) {
                    parsedDownloadSettings['client-fingerprint'] =
                        downloadSettings.realitySettings.fingerprint;
                }
            }
            if (downloadSecurity === 'reality') {
                // Keep an explicit empty reality marker so the producer can
                // route invalid nested Reality configs through the shared
                // "missing public-key" export rejection path.
                parsedDownloadSettings['reality-opts'] = realityOpts || {};
            } else if (realityOpts && Object.keys(realityOpts).length > 0) {
                parsedDownloadSettings['reality-opts'] = realityOpts;
            }

            if (isPlainObject(downloadSettings.xhttpSettings)) {
                if (isNotBlank(downloadSettings.xhttpSettings.path)) {
                    parsedDownloadSettings.path =
                        downloadSettings.xhttpSettings.path;
                }
                if (isNotBlank(downloadSettings.xhttpSettings.host)) {
                    parsedDownloadSettings.host =
                        downloadSettings.xhttpSettings.host;
                }
                if (isNotBlank(downloadSettings.xhttpSettings.mode)) {
                    parsedDownloadSettings.mode =
                        downloadSettings.xhttpSettings.mode;
                }
                applyXhttpExtraFields(
                    parsedDownloadSettings,
                    downloadSettings.xhttpSettings,
                );
                if (isPlainObject(downloadSettings.xhttpSettings.extra)) {
                    applyXhttpExtraFields(
                        parsedDownloadSettings,
                        downloadSettings.xhttpSettings.extra,
                    );
                }
            }

            return Object.keys(parsedDownloadSettings).length > 0
                ? parsedDownloadSettings
                : undefined;
        };

        line = line.split(`${protocol}://`)[1];
        let parsed = /^(.*?)@(.*?):(\d+)\/?(\?(.*?))?(?:#(.*?))?$/.exec(line);
        const hasBase64Address = !parsed;
        if (hasBase64Address) {
            // eslint-disable-next-line no-unused-vars
            let [_, base64, other] = /^(.*?)(\?.*?$)/.exec(line);
            line = `${Base64.decode(base64)}${other}`;
            parsed = /^(.*?)@(.*?):(\d+)\/?(\?(.*?))?(?:#(.*?))?$/.exec(line);
        }
        // eslint-disable-next-line no-unused-vars
        let [__, uuid, server, port, ___, addons = '', name] = parsed;
        if (hasBase64Address) {
            uuid = uuid.replace(/^.*?:/g, '');
        }

        port = parseInt(`${port}`, 10);
        uuid = decodeURIComponent(uuid);
        if (name != null) {
            name = decodeURIComponent(name);
        }

        const proxy = {
            type: protocol,
            name,
            server,
            port,
            uuid,
            udp: true,
        };
        const params = {};
        for (const addon of addons.split('&')) {
            if (addon) {
                const [key, ...value] = addon.split('=');
                params[key] = decodeURIComponent(value.join('='));
            }
        }

        proxy.name =
            name ??
            params.remarks ??
            params.remark ??
            `${protocol === 'vmess' ? 'VMess' : 'VLESS'} ${server}:${port}`;

        const legacyTLS = /TRUE|1/i.test(params.tls);
        proxy.tls = params.security && params.security !== 'none';
        if (legacyTLS && (hasBase64Address || params.security == null)) {
            proxy.tls = true;
        }
        if (
            params.pbk ||
            (hasBase64Address && legacyTLS && params.security == null)
        ) {
            params.security = 'reality';
        }
        proxy.sni = params.sni || params.peer;
        proxy.flow = params.flow;
        if (!proxy.flow && params.xtls) {
            // "none" is undefined
            const flow = [undefined, 'xtls-rprx-direct', 'xtls-rprx-vision'][
                params.xtls
            ];
            if (flow) {
                proxy.flow = flow;
            }
        }
        proxy['client-fingerprint'] =
            params.fp ?? params['client-fingerprint'] ?? params.fingerprint;
        proxy.alpn = params.alpn ? params.alpn.split(',') : undefined;
        proxy['skip-cert-verify'] =
            /(TRUE)|1/i.test(params.allowInsecure) ||
            (protocol === 'vless' &&
                params.allowInsecure == null &&
                params.insecure === '1');
        proxy._echConfigList = getIfPresent(params.ech);
        const echOpts = buildMihomoEchOptsFromXrayFields({
            echConfigList: params.ech,
        });
        if (echOpts) {
            proxy['ech-opts'] = echOpts;
        }
        proxy['tls-fingerprint'] = getIfPresent(params.pcs);
        proxy._vcn = params.vcn
            ?.split(',')
            .map((name) => name.trim())
            .filter(Boolean);
        proxy['name-cert-verify'] = proxy._vcn?.[0];
        proxy._h2 = /(TRUE)|1/i.test(params.h2);

        switch (`${params.packetEncoding || ''}`.trim().toLowerCase()) {
            case 'none':
                proxy['packet-encoding'] = '';
                break;
            case 'packet':
                proxy['packet-encoding'] = 'packetaddr';
                break;
            default:
                proxy['packet-encoding'] = 'xudp';
                break;
        }

        if (['reality'].includes(params.security)) {
            const opts = {};
            if (params.pbk) {
                opts['public-key'] = params.pbk;
                const mlkem = params['support-x25519mlkem768'];
                if (['1', 't', 'T', 'true', 'TRUE', 'True'].includes(mlkem)) {
                    opts['support-x25519mlkem768'] = true;
                }
            }
            if (params.sid) {
                opts['short-id'] = params.sid;
            }
            if (params.spx) {
                opts['_spider-x'] = params.spx;
            }
            if (Object.keys(opts).length > 0) {
                // proxy[`${params.security}-opts`] = opts;
                proxy[`${params.security}-opts`] = opts;
            }
        }
        let httpupgrade = false;
        proxy.network = params.type || 'tcp';
        if (proxy.network === 'tcp' && params.headerType === 'http') {
            proxy.network = 'http';
        } else if (proxy.network === 'http') {
            proxy.network = 'h2';
        } else if (proxy.network === 'httpupgrade') {
            proxy.network = 'ws';
            httpupgrade = true;
        }
        const legacyObfs = !params.type && params.obfs;
        if (legacyObfs) {
            proxy.network = legacyObfs;
            if (['none'].includes(proxy.network)) {
                proxy.network = 'tcp';
            }
        }
        if (['websocket'].includes(proxy.network)) {
            proxy.network = 'ws';
        } else if (protocol === 'vless' && proxy.network === 'splithttp') {
            proxy.network = 'xhttp';
        }

        if (proxy.network && !['tcp', 'none'].includes(proxy.network)) {
            const opts = {};
            let pathEarlyData = '';
            const host = params.host ?? params.obfsParam;
            if (host) {
                if (params.obfsParam) {
                    try {
                        const parsed = JSON.parse(host);
                        opts.headers = parsed;
                    } catch (e) {
                        opts.headers = { Host: host };
                    }
                } else {
                    opts.headers = { Host: host };
                }
                if (['xhttp'].includes(proxy.network) && opts.headers?.Host) {
                    opts.host = opts.headers.Host;
                    delete opts.headers.Host;
                    if (Object.keys(opts.headers).length === 0) {
                        delete opts.headers;
                    }
                }
                const h2Host = opts.headers?.Host ?? opts.headers?.host;
                if (['h2'].includes(proxy.network) && h2Host) {
                    opts.host = splitURIHostList(h2Host);
                    delete opts.headers.Host;
                    delete opts.headers.host;
                    if (Object.keys(opts.headers).length === 0) {
                        delete opts.headers;
                    }
                }
            }
            if (params.serviceName) {
                opts[`${proxy.network}-service-name`] = params.serviceName;
            } else if ((hasBase64Address || legacyObfs) && params.path) {
                if (!['ws', 'http', 'h2', 'xhttp'].includes(proxy.network)) {
                    opts[`${proxy.network}-service-name`] = params.path;
                    delete params.path;
                }
            }
            if (params.path) {
                let transportPath = params.path;
                if (proxy.network === 'ws') {
                    const extracted = extractEarlyDataFromPath(transportPath);
                    transportPath = extracted.path;
                    pathEarlyData = extracted.ed;
                }
                opts.path = transportPath;
            } else if (proxy.network === 'h2') {
                opts.path = '/';
            }
            if (proxy.network === 'http' && params.method) {
                opts.method = params.method;
            }
            // https://github.com/XTLS/Xray-core/issues/91
            if (['grpc'].includes(proxy.network)) {
                opts['_grpc-type'] = params.mode || 'gun';
                if (params.authority) {
                    opts['_grpc-authority'] = params.authority;
                }
            }
            if (httpupgrade) {
                opts['v2ray-http-upgrade'] = true;
            }
            const earlyDataRaw = pathEarlyData || params.ed;
            if (earlyDataRaw) {
                const maxEarlyData = parseEarlyDataSize(earlyDataRaw);
                if (httpupgrade) {
                    opts['v2ray-http-upgrade-fast-open'] = true;
                    opts['_v2ray-http-upgrade-ed'] = `${earlyDataRaw}`;
                } else if (proxy.network === 'ws') {
                    opts['max-early-data'] = maxEarlyData;
                    opts['early-data-header-name'] =
                        params.eh || 'Sec-WebSocket-Protocol';
                }
            }
            if (params.eh && (proxy.network === 'ws' || httpupgrade)) {
                opts['early-data-header-name'] = params.eh;
            }
            if (Object.keys(opts).length > 0) {
                proxy[`${proxy.network}-opts`] = opts;
            }
            if (proxy.network === 'kcp') {
                // mKCP 种子。省略时不使用种子，但不可以为空字符串。建议 mKCP 用户使用 seed。
                if (params.seed) {
                    proxy.seed = params.seed;
                }
                // mKCP 的伪装头部类型。当前可选值有 none / srtp / utp / wechat-video / dtls / wireguard。省略时默认值为 none，即不使用伪装头部，但不可以为空字符串。
                proxy.headerType = params.headerType || 'none';
            }
            if (params.extra && !['xhttp'].includes(proxy.network)) {
                proxy._extra = params.extra;
            }
            if (['xhttp'].includes(proxy.network)) {
                let extra = {};
                let invalidRawExtra;
                try {
                    extra = params.extra ? JSON.parse(params.extra) : {};
                } catch (e) {
                    $.error(
                        `Failed to parse extra field as JSON: ${params.extra}`,
                    );
                    invalidRawExtra = params.extra;
                }
                const xhttpOpts = {
                    ...(proxy[`${proxy.network}-opts`] || {}),
                };
                if (params.mode) {
                    xhttpOpts.mode = params.mode;
                }
                applyXhttpExtraFields(xhttpOpts, extra);
                const downloadSettings = parseDownloadSettings(
                    extra?.downloadSettings,
                );
                if (downloadSettings) {
                    xhttpOpts['download-settings'] = downloadSettings;
                }
                if (Object.keys(xhttpOpts).length > 0) {
                    proxy[`${proxy.network}-opts`] = xhttpOpts;
                }
                if (invalidRawExtra != null) {
                    // Keep the raw invalid extra string so URI exports can
                    // round-trip it verbatim even though Mihomo cannot model it.
                    proxy._extra = invalidRawExtra;
                }

                // IMPORTANT: for VLESS xhttp we only keep URI extra fields that
                // Mihomo does not model structurally in `_extra_unsupported`.
                // Supported fields must round-trip through the structured node
                // so later edits are reflected on export, while unsupported
                // fields still survive VLESS URI -> node -> VLESS URI flows.
                const unsupportedExtra = collectUnsupportedRootXhttpExtra(
                    extra,
                    {
                        parsedDownloadSettings: downloadSettings,
                    },
                );
                if (unsupportedExtra) {
                    proxy._extra_unsupported = unsupportedExtra;
                }
            } else if (params.mode) {
                proxy._mode = params.mode;
            }
        }
        if (protocol === 'vmess') {
            proxy.cipher = normalizeVmessSecurity(params.encryption);
            proxy.alterId = 0;
            delete proxy.flow;
        } else if (params.encryption) {
            proxy.encryption = params.encryption;
        }
        if (params.pqv) {
            proxy._pqv = params.pqv;
        }
        if (params.fm) {
            try {
                const finalmask = JSON.parse(params.fm);
                proxy._finalmask = isPlainObject(finalmask)
                    ? finalmask
                    : params.fm;
            } catch (e) {
                proxy._finalmask = params.fm;
            }
        }

        return proxy;
    };
    return { name, test, parse };
}
function URI_AnyTLS() {
    const name = 'URI AnyTLS Parser';
    const test = (line) => {
        return /^anytls:\/\//.test(line);
    };
    const parse = (line) => {
        const parsed = URI_VLESS().parse(line.replace('anytls', 'vless'));
        // 偷个懒
        line = line.split(/anytls:\/\//)[1];
        // eslint-disable-next-line no-unused-vars
        let [__, password, server, port, addons = '', name] =
            /^(.*?)@(.*?)(?::(\d+))?\/?(?:\?(.*?))?(?:#(.*?))?$/.exec(line);
        port = parseInt(`${port}`, 10);
        if (isNaN(port)) {
            port = 443;
        }
        password = decodeURIComponent(password);
        if (name != null) {
            name = decodeURIComponent(name);
        }
        name = name ?? `AnyTLS ${server}:${port}`;

        const proxy = {
            ...parsed,
            uuid: undefined,
            type: 'anytls',
            name,
            server,
            port,
            password,
        };

        for (const addon of addons.split('&')) {
            if (addon) {
                let [key, value] = addon.split('=');
                key = key.replace(/_/g, '-');
                value = decodeURIComponent(value);
                if (['alpn'].includes(key)) {
                    proxy[key] = value ? value.split(',') : undefined;
                } else if (['insecure'].includes(key)) {
                    proxy['skip-cert-verify'] = /(TRUE)|1/i.test(value);
                } else if (['udp'].includes(key)) {
                    proxy[key] = /(TRUE)|1/i.test(value);
                } else if (!Object.keys(proxy).includes(key)) {
                    proxy[key] = value;
                }
            }
        }
        if (['tcp'].includes(proxy.network) && !proxy['reality-opts']) {
            delete proxy.network;
            delete proxy.security;
        }
        return proxy;
    };
    return { name, test, parse };
}
function URI_Mieru() {
    const name = 'URI Mieru Parser';
    const test = (line) => /^mierus:\/\//i.test(line);
    const parse = (line) => {
        const { content, fragment } = splitURIFragment(line);
        const match =
            /^mierus:\/\/([^:@/?]+):([^@/?]+)@(\[[^\]]+\]|[^:/?@\s]+)\/?\?(.+)$/i.exec(
                content,
            );
        if (!match) throw new Error('Invalid Mieru URI');
        const [, username, password, server, query] = match;

        const params = new Map();
        for (const part of query.split('&')) {
            const { key, value } = splitQueryPart(part);
            if (!params.has(key)) params.set(key, []);
            params.get(key).push(value);
        }
        const ports = params.get('port') || [];
        const protocols =
            params.get('protocol') ?? params.get('transport') ?? [];
        if (ports.length === 0 || ports.length !== protocols.length) {
            throw new Error('Mieru URI requires matching ports and protocols');
        }

        const baseName = fragment || params.get('profile')?.[0] || server;
        const proxy = {
            type: 'mieru',
            server,
            username: decodeURIComponent(username),
            password: decodeURIComponent(password),
        };
        // shortcut: 只映射 mihomo 支持的字段，需要保留完整 Mieru profile 时再透传 MTU。
        for (const key of [
            'multiplexing',
            'handshake-mode',
            'traffic-pattern',
        ]) {
            const value = params.get(key)?.[0];
            if (value) proxy[key] = value;
        }

        return ports.map((port, index) => {
            const transport = protocols[index].toUpperCase();
            const [, first, last = first] =
                /^(\d+)(?:-(\d+))?$/.exec(port) || [];
            const start = Number(first);
            const end = Number(last);
            if (
                !(1 <= start && start <= end && end <= 65535) ||
                (transport !== 'TCP' && transport !== 'UDP')
            ) {
                throw new Error('Invalid Mieru port binding');
            }
            const binding = {
                ...proxy,
                name:
                    ports.length === 1
                        ? baseName
                        : `${baseName}:${port}/${transport}`,
                transport,
            };
            if (port.includes('-')) binding['port-range'] = port;
            else binding.port = start;
            return binding;
        });
    };
    return { name, test, parse };
}
function URI_Hysteria2() {
    const name = 'URI Hysteria2 Parser';
    const test = (line) => {
        return /^(hysteria2|hy2):\/\//.test(line);
    };
    const parse = (line) => {
        line = line.split(/(hysteria2|hy2):\/\//)[2];
        // 端口跳跃有两种写法:
        // 1. 服务器的地址和可选端口。如果省略端口，则默认为 443。
        // 端口部分支持 端口跳跃 的「多端口地址格式」。
        // https://hysteria.network/zh/docs/advanced/Port-Hopping
        // 2. 参数 mport
        let ports;
        /* eslint-disable no-unused-vars */
        let [
            __,
            password,
            server,
            ___,
            port,
            ____,
            _____,
            ______,
            _______,
            ________,
            addons = '',
            name,
        ] = /^(.*?)@(.*?)(:((\d+(-\d+)?)([,;]\d+(-\d+)?)*))?\/?(\?(.*?))?(?:#(.*?))?$/.exec(
            line,
        );

        /* eslint-enable no-unused-vars */
        if (/^\d+$/.test(port)) {
            port = parseInt(`${port}`, 10);
            if (isNaN(port)) {
                port = 443;
            }
        } else if (port) {
            ports = port;
            port = getRandomPort(ports);
        } else {
            port = 443;
        }

        password = decodeURIComponent(password);
        if (name != null) {
            name = decodeURIComponent(name);
        }
        name = name ?? `Hysteria2 ${server}:${port}`;

        const proxy = {
            type: 'hysteria2',
            name,
            server,
            port,
            ports,
            password,
        };

        const params = {};
        for (const addon of addons.split('&')) {
            if (addon) {
                const [key, valueRaw] = addon.split('=');
                let value = valueRaw;
                value = decodeURIComponent(valueRaw);
                params[key] = value;
            }
        }

        proxy.sni = params.sni;
        if (!proxy.sni && params.peer) {
            proxy.sni = params.peer;
        }
        if (params.obfs && params.obfs !== 'none') {
            proxy.obfs = params.obfs;
        }
        if (params.mport) {
            proxy.ports = params.mport;
        }
        proxy['obfs-password'] = params['obfs-password'];
        proxy['skip-cert-verify'] = /(TRUE)|1/i.test(params.insecure);
        proxy.tfo = /(TRUE)|1/i.test(params.fastopen);
        proxy['tls-fingerprint'] = params.pinSHA256;
        let hop_interval = params['hop-interval'] || params['hop_interval'];

        if (hop_interval != null) {
            proxy['hop-interval'] = hop_interval;
        }
        let keepalive = params['keepalive'];

        if (/^\d+$/.test(keepalive)) {
            proxy['keepalive'] = parseInt(`${keepalive}`, 10);
        }
        if (params.upmbps) {
            proxy.up = params.upmbps;
        }
        if (params.downmbps) {
            proxy.down = params.downmbps;
        }
        const echOpts = buildMihomoEchOptsFromXrayFields({
            echConfigList: params.ech,
        });
        if (echOpts) {
            proxy['ech-opts'] = echOpts;
        }

        return proxy;
    };
    return { name, test, parse };
}
function URI_Hysteria() {
    const name = 'URI Hysteria Parser';
    const test = (line) => {
        return /^(hysteria|hy):\/\//.test(line);
    };
    const parse = (line) => {
        line = line.split(/(hysteria|hy):\/\//)[2];
        // eslint-disable-next-line no-unused-vars
        let [__, server, ___, port, ____, addons = '', name] =
            /^(.*?)(:(\d+))?\/?(\?(.*?))?(?:#(.*?))?$/.exec(line);
        port = parseInt(`${port}`, 10);
        if (isNaN(port)) {
            port = 443;
        }
        if (name != null) {
            name = decodeURIComponent(name);
        }
        name = name ?? `Hysteria ${server}:${port}`;

        const proxy = {
            type: 'hysteria',
            name,
            server,
            port,
        };
        const params = {};
        for (const addon of addons.split('&')) {
            if (addon) {
                let [key, value] = addon.split('=');
                key = key.replace(/_/, '-');
                value = decodeURIComponent(value);
                if (['alpn'].includes(key)) {
                    proxy[key] = value ? value.split(',') : undefined;
                } else if (['insecure'].includes(key)) {
                    proxy['skip-cert-verify'] = /(TRUE)|1/i.test(value);
                } else if (['auth'].includes(key)) {
                    proxy['auth-str'] = value;
                } else if (['mport'].includes(key)) {
                    proxy['ports'] = value;
                } else if (['obfsParam'].includes(key)) {
                    proxy['obfs'] = value;
                } else if (['upmbps'].includes(key)) {
                    proxy['up'] = value;
                } else if (['downmbps'].includes(key)) {
                    proxy['down'] = value;
                } else if (['obfs'].includes(key)) {
                    // obfs: Obfuscation mode (optional, empty or "xplus")
                    proxy['_obfs'] = value || '';
                } else if (['fast-open', 'peer'].includes(key)) {
                    params[key] = value;
                } else if (!Object.keys(proxy).includes(key)) {
                    proxy[key] = value;
                }
            }
        }

        if (!proxy.sni && params.peer) {
            proxy.sni = params.peer;
        }
        if (!proxy['fast-open'] && params.fastopen) {
            proxy['fast-open'] = true;
        }
        if (!proxy.protocol) {
            // protocol: protocol to use ("udp", "wechat-video", "faketcp") (optional, default: "udp")
            proxy.protocol = 'udp';
        }

        return proxy;
    };
    return { name, test, parse };
}
function URI_TUIC() {
    const name = 'URI TUIC Parser';
    const test = (line) => {
        return /^tuic:\/\//.test(line);
    };
    const parse = (line) => {
        line = line.split(/tuic:\/\//)[1];
        // eslint-disable-next-line no-unused-vars
        let [__, auth, server, port, addons = '', name] =
            /^(.*?)@(.*?)(?::(\d+))?\/?(?:\?(.*?))?(?:#(.*?))?$/.exec(line);
        auth = decodeURIComponent(auth);
        let [uuid, ...passwordParts] = auth.split(':');
        let password = passwordParts.join(':');
        port = parseInt(`${port}`, 10);
        if (isNaN(port)) {
            port = 443;
        }
        password = decodeURIComponent(password);
        if (name != null) {
            name = decodeURIComponent(name);
        }
        name = name ?? `TUIC ${server}:${port}`;

        const proxy = {
            type: 'tuic',
            name,
            server,
            port,
            password,
            uuid,
        };

        for (const addon of addons.split('&')) {
            if (addon) {
                let [key, value] = addon.split('=');
                key = key.replace(/_/g, '-');
                value = decodeURIComponent(value);
                if (['alpn'].includes(key)) {
                    proxy[key] = value ? value.split(',') : undefined;
                } else if (['allow-insecure', 'insecure'].includes(key)) {
                    proxy['skip-cert-verify'] = /(TRUE)|1/i.test(value);
                } else if (['fast-open'].includes(key)) {
                    proxy.tfo = true;
                } else if (['disable-sni', 'reduce-rtt'].includes(key)) {
                    proxy[key] = /(TRUE)|1/i.test(value);
                } else if (key === 'congestion-control') {
                    proxy['congestion-controller'] = value;
                    delete proxy[key];
                } else if (!Object.keys(proxy).includes(key)) {
                    proxy[key] = value;
                }
            }
        }

        return proxy;
    };
    return { name, test, parse };
}
function URI_WireGuard() {
    const name = 'URI WireGuard Parser';
    const test = (line) => {
        return /^(wireguard|wg):\/\//.test(line);
    };
    const parse = (line) => {
        line = line.split(/(wireguard|wg):\/\//)[2];
        /* eslint-disable no-unused-vars */
        let [
            __,
            ___,
            privateKey,
            server,
            ____,
            port,
            _____,
            addons = '',
            name,
        ] = /^((.*?)@)?(.*?)(:(\d+))?\/?(\?(.*?))?(?:#(.*?))?$/.exec(line);
        /* eslint-enable no-unused-vars */

        port = parseInt(`${port}`, 10);
        if (isNaN(port)) {
            port = 51820;
        }
        privateKey = decodeURIComponent(privateKey);
        if (name != null) {
            name = decodeURIComponent(name);
        }
        name = name ?? `WireGuard ${server}:${port}`;
        const proxy = {
            type: 'wireguard',
            name,
            server,
            port,
            'private-key': privateKey,
            udp: true,
        };
        for (const addon of addons.split('&')) {
            if (addon) {
                const equalIndex = addon.indexOf('=');
                let key;
                let value;
                if (equalIndex === -1) {
                    key = addon;
                    value = '';
                } else {
                    key = addon.slice(0, equalIndex);
                    value = addon.slice(equalIndex + 1);
                }
                key = key.replace(/_/, '-');
                value = decodeURIComponent(value);
                if (['reserved'].includes(key)) {
                    const parsed = value
                        .split(',')
                        .map((i) => parseInt(i.trim(), 10))
                        .filter((i) => Number.isInteger(i));
                    if (parsed.length === 3) {
                        proxy[key] = parsed;
                    }
                } else if (['address', 'ip'].includes(key)) {
                    value.split(',').map((i) => {
                        const parsed = parseWireGuardURIAddressValue(i);
                        if (!parsed) return;
                        if (parsed.family === 'ipv4') {
                            proxy.ip = parsed.address;
                            if (typeof parsed.cidr !== 'undefined') {
                                proxy['ip-cidr'] = parsed.cidr;
                            }
                        } else if (parsed.family === 'ipv6') {
                            proxy.ipv6 = parsed.address;
                            if (typeof parsed.cidr !== 'undefined') {
                                proxy['ipv6-cidr'] = parsed.cidr;
                            }
                        }
                    });
                } else if (['mtu'].includes(key)) {
                    const parsed = parseInt(value.trim(), 10);
                    if (Number.isInteger(parsed)) {
                        proxy[key] = parsed;
                    }
                } else if (/publickey/i.test(key)) {
                    proxy['public-key'] = value;
                } else if (/privatekey/i.test(key)) {
                    proxy['private-key'] = value;
                } else if (/^presharedkey$/i.test(key)) {
                    proxy['preshared-key'] = value;
                } else if (['udp'].includes(key)) {
                    proxy[key] = /(TRUE)|1/i.test(value);
                } else if (![...Object.keys(proxy), 'flag'].includes(key)) {
                    proxy[key] = value;
                }
            }
        }

        return proxy;
    };
    return { name, test, parse };
}

// Trojan URI format
function URI_Trojan() {
    const name = 'URI Trojan Parser';
    const test = (line) => {
        return /^trojan:\/\//.test(line);
    };

    const parse = (line) => {
        // Split off the name first: with a "#name" but no query string, the port
        // check below would not see the port and would append ":443" to the name.
        let [newLine, name] = line.split(/#(.+)/, 2);
        const matched = /^(trojan:\/\/.*?@.*?)(:(\d+))?\/?(\?.*?)?$/.exec(
            newLine,
        );
        const port = matched?.[2];
        if (!port) {
            newLine = newLine.replace(matched[1], `${matched[1]}:443`);
        }
        const parser = getTrojanURIParser();
        const proxy = parser.parse(newLine);
        if (isNotBlank(name)) {
            try {
                proxy.name = decodeURIComponent(name);
            } catch (e) {
                console.log(e);
            }
        }
        return proxy;
    };
    return { name, test, parse };
}

function Clash_All() {
    const name = 'Clash Parser';
    const test = (line) => {
        let proxy;
        try {
            proxy = JSON5.parse(line);
        } catch (e) {
            proxy = YAML.parse(line);
        }
        return !!proxy?.type;
    };
    const parse = (line) => {
        let proxy;
        try {
            proxy = JSON5.parse(line);
        } catch (e) {
            proxy = YAML.parse(line);
        }
        if (
            ![
                'zerotier',
                'shadowquic',
                'gost-relay',
                'openvpn',
                'tailscale',
                'easytier',
                'tsubasa',
                'trusttunnel',
                'h2-connect',
                'naive',
                'anytls',
                'mieru',
                'masque',
                'masque-surge',
                'sudoku',
                'juicity',
                'ss',
                'ssr',
                'vmess',
                'socks5',
                'http',
                'snell',
                'trojan',
                'tuic',
                'vless',
                'hysteria',
                'hysteria2',
                'wireguard',
                'ssh',
                'direct',
            ].includes(proxy.type)
        ) {
            throw new Error(
                `Clash does not support proxy with type: ${proxy.type}`,
            );
        }

        // handle vmess sni
        if (['vmess', 'vless'].includes(proxy.type) && proxy.servername) {
            proxy.sni = proxy.servername;
            delete proxy.servername;
        }
        if (proxy['server-cert-fingerprint']) {
            proxy['tls-fingerprint'] = proxy['server-cert-fingerprint'];
        }
        if (proxy.fingerprint) {
            proxy['tls-fingerprint'] = proxy.fingerprint;
        }
        if (proxy['dialer-proxy']) {
            proxy['underlying-proxy'] = proxy['dialer-proxy'];
        }

        if (proxy['benchmark-url']) {
            proxy['test-url'] = proxy['benchmark-url'];
        }
        if (proxy['benchmark-timeout']) {
            proxy['test-timeout'] = proxy['benchmark-timeout'];
        }
        if (proxy.type === 'vmess') {
            proxy.cipher = normalizeVmessSecurity(proxy.cipher);
        }
        // mihomo 只有 VLESS 有 XHTTP, Clash 订阅里的 VMess XHTTP (如 Egern 的写法)
        // 按同样的规则读: 下行继承节点本身, 明文缺省走 h2c (Xray 写法明文是 HTTP/1.1)
        if (
            ['vless', 'vmess'].includes(proxy.type) &&
            proxy.network === 'xhttp'
        ) {
            proxy._mihomo_xhttp = true;
            if (isPlainObject(proxy['xhttp-opts']?.['download-settings'])) {
                proxy._mihomo_xhttp_download = true;
            }
        }

        return proxy;
    };
    return { name, test, parse };
}

function QX_SS() {
    const name = 'QX SS Parser';
    const test = (line) => {
        return (
            /^shadowsocks\s*=/.test(line.split(',')[0].trim()) &&
            line.indexOf('ssr-protocol') === -1
        );
    };
    const parse = (line) => {
        const parser = getQXParser();
        return parser.parse(line);
    };
    return { name, test, parse };
}

function QX_SSR() {
    const name = 'QX SSR Parser';
    const test = (line) => {
        return (
            /^shadowsocks\s*=/.test(line.split(',')[0].trim()) &&
            line.indexOf('ssr-protocol') !== -1
        );
    };
    const parse = (line) => getQXParser().parse(line);
    return { name, test, parse };
}

function QX_VMess() {
    const name = 'QX VMess Parser';
    const test = (line) => {
        return /^vmess\s*=/.test(line.split(',')[0].trim());
    };
    const parse = (line) => getQXParser().parse(line);
    return { name, test, parse };
}

function QX_VLESS() {
    const name = 'QX VLESS Parser';
    const test = (line) => {
        return /^vless\s*=/.test(line.split(',')[0].trim());
    };
    const parse = (line) => getQXParser().parse(line);
    return { name, test, parse };
}

function QX_AnyTLS() {
    const name = 'QX AnyTLS Parser';
    const test = (line) => {
        return /^anytls\s*=/.test(line.split(',')[0].trim());
    };
    const parse = (line) => getQXParser().parse(line);
    return { name, test, parse };
}

function QX_Mieru() {
    const name = 'QX Mieru Parser';
    const test = (line) => /^mieru\s*=/.test(line);
    const parse = (line) => getQXParser().parse(line);
    return { name, test, parse };
}

function QX_Hysteria2() {
    const name = 'QX Hysteria2 Parser';
    const test = (line) => /^hysteria2\s*=/.test(line);
    const parse = (line) => getQXParser().parse(line);
    return { name, test, parse };
}

function QX_Trojan() {
    const name = 'QX Trojan Parser';
    const test = (line) => {
        return /^trojan\s*=/.test(line.split(',')[0].trim());
    };
    const parse = (line) => getQXParser().parse(line);
    return { name, test, parse };
}

function QX_Http() {
    const name = 'QX HTTP Parser';
    const test = (line) => {
        return /^http\s*=/.test(line.split(',')[0].trim());
    };
    const parse = (line) => getQXParser().parse(line);
    return { name, test, parse };
}

function QX_Socks5() {
    const name = 'QX Socks5 Parser';
    const test = (line) => {
        return /^socks5\s*=/.test(line.split(',')[0].trim());
    };
    const parse = (line) => getQXParser().parse(line);
    return { name, test, parse };
}

function Loon_SS() {
    const name = 'Loon SS Parser';
    const test = (line) => {
        return (
            line.split(',')[0].split('=')[1].trim().toLowerCase() ===
            'shadowsocks'
        );
    };
    const parse = (line) => getLoonParser().parse(line);
    return { name, test, parse };
}

function Loon_SSR() {
    const name = 'Loon SSR Parser';
    const test = (line) => {
        return (
            line.split(',')[0].split('=')[1].trim().toLowerCase() ===
            'shadowsocksr'
        );
    };
    const parse = (line) => getLoonParser().parse(line);
    return { name, test, parse };
}

const LOON_VMESS = /^[^=,]*=\s*vmess\s*,[^,]*,[^,]*,[^,]*,\s*"/i;

function Loon_VMess() {
    const name = 'Loon VMess Parser';
    const test = (line) => LOON_VMESS.test(line);
    const parse = (line) => getLoonParser().parse(line);
    return { name, test, parse };
}

function Loon_Vless() {
    const name = 'Loon Vless Parser';
    const test = (line) => {
        return /^.*=\s*vless/i.test(line.split(',')[0]);
    };
    const parse = (line) => getLoonParser().parse(line);
    return { name, test, parse };
}

function Loon_Trojan() {
    const name = 'Loon Trojan Parser';
    const test = (line) => {
        return /^.*=\s*trojan/i.test(line.split(',')[0]);
    };

    const parse = (line) => getLoonParser().parse(line);
    return { name, test, parse };
}
function Loon_AnyTLS() {
    const name = 'Loon AnyTLS Parser';
    const test = (line) => {
        return /^.*=\s*anytls/i.test(line.split(',')[0]);
    };

    const parse = (line) => getLoonParser().parse(line);
    return { name, test, parse };
}
function Loon_Hysteria2() {
    const name = 'Loon Hysteria2 Parser';
    const test = (line) => {
        return /^.*=\s*Hysteria2/i.test(line.split(',')[0]);
    };

    const parse = (line) => getLoonParser().parse(line);
    return { name, test, parse };
}

function Loon_Http() {
    const name = 'Loon HTTP Parser';
    const test = (line) => {
        return /^.*=\s*http/i.test(line.split(',')[0]);
    };

    const parse = (line) => getLoonParser().parse(line);
    return { name, test, parse };
}
function Loon_Socks5() {
    const name = 'Loon SOCKS5 Parser';
    const test = (line) => {
        return /^.*=\s*socks5/i.test(line.split(',')[0]);
    };

    const parse = (line) => getLoonParser().parse(line);
    return { name, test, parse };
}

function Loon_Tailscale() {
    const name = 'Loon Tailscale Parser';
    const test = (line) => /^[^=,]*=\s*tailscale\s*(?:,|$)/i.test(line);
    const parse = (line) => getLoonParser().parse(line);
    return { name, test, parse };
}

function Loon_Mieru() {
    const name = 'Loon Mieru Parser';
    const test = (line) => /^[^=,]*=\s*mieru\s*,/i.test(line);
    const parse = (line) => getLoonParser().parse(line);
    return { name, test, parse };
}

function Loon_WireGuard() {
    const name = 'Loon WireGuard Parser';
    const test = (line) => {
        return /^.*=\s*wireguard/i.test(line.split(',')[0]);
    };

    const parse = (line) => {
        const name = line.match(
            /(^.*?)\s*?=\s*?wireguard\s*?,.+?\s*?=\s*?.+?/i,
        )?.[1];
        line = line.replace(name, '').replace(/^\s*?=\s*?wireguard\s*/i, '');
        let peers = line.match(
            /,\s*?peers\s*?=\s*?\[\s*?\{\s*?(.+?)\s*?\}\s*?\]/i,
        )?.[1];
        let serverPort = peers.match(
            /(,|^)\s*?endpoint\s*?=\s*?"?(.+?):(\d+)"?\s*?(,|$)/i,
        );
        let server = serverPort?.[2];
        let port = parseInt(serverPort?.[3], 10);
        let mtu = line.match(/(,|^)\s*?mtu\s*?=\s*?"?(\d+?)"?\s*?(,|$)/i)?.[2];
        if (mtu) {
            mtu = parseInt(mtu, 10);
        }
        let keepalive = line.match(
            /(,|^)\s*?keepalive\s*?=\s*?"?(\d+?)"?\s*?(,|$)/i,
        )?.[2];
        if (keepalive) {
            keepalive = parseInt(keepalive, 10);
        }
        let reserved = peers.match(
            /(,|^)\s*?reserved\s*?=\s*?"?(\[\s*?.+?\s*?\])"?\s*?(,|$)/i,
        )?.[2];
        if (reserved) {
            reserved = JSON.parse(reserved);
        }

        let dns;
        const serverDns = line.match(
            /(?:^|,)\s*server-dns\s*=\s*(?:"([^"]*)"|([^"]*?))(?=\s*(?:,\s*[\w-]+\s*=|$))/i,
        );
        let dnsv4 = line.match(/(,|^)\s*?dns\s*?=\s*?"?(.+?)"?\s*?(,|$)/i)?.[2];
        let dnsv6 = line.match(
            /(,|^)\s*?dnsv6\s*?=\s*?"?(.+?)"?\s*?(,|$)/i,
        )?.[2];
        if (dnsv4 || dnsv6) {
            dns = [];
            if (dnsv4) {
                dns.push(dnsv4);
            }
            if (dnsv6) {
                dns.push(dnsv6);
            }
        }
        let allowedIps = peers
            .match(/(,|^)\s*?allowed-ips\s*?=\s*?"(.+?)"\s*?(,|$)/i)?.[2]
            ?.split(',')
            .map((i) => i.trim());
        let preSharedKey = peers.match(
            /(,|^)\s*?preshared-key\s*?=\s*?"?(.+?)"?\s*?(,|$)/i,
        )?.[2];
        let ip = line.match(
            /(,|^)\s*?interface-ip\s*?=\s*?"?(.+?)"?\s*?(,|$)/i,
        )?.[2];
        let ipv6 = line.match(
            /(,|^)\s*?interface-ipv6\s*?=\s*?"?(.+?)"?\s*?(,|$)/i,
        )?.[2];
        let publicKey = peers.match(
            /(,|^)\s*?public-key\s*?=\s*?"?(.+?)"?\s*?(,|$)/i,
        )?.[2];
        // https://github.com/MetaCubeX/mihomo/blob/0404e35be8736b695eae018a08debb175c1f96e6/docs/config.yaml#L717
        const proxy = {
            type: 'wireguard',
            name,
            server,
            port,
            ip,
            ipv6,
            'private-key': line.match(
                /(,|^)\s*?private-key\s*?=\s*?"?(.+?)"?\s*?(,|$)/i,
            )?.[2],
            'public-key': publicKey,
            mtu,
            keepalive,
            reserved,
            'allowed-ips': allowedIps,
            'preshared-key': preSharedKey,
            dns,
            'server-dns': (serverDns?.[1] ?? serverDns?.[2])
                ?.split(',')
                .map((item) => item.trim())
                .filter(Boolean),
            udp: true,
            peers: [
                {
                    server,
                    port,
                    ip,
                    ipv6,
                    'public-key': publicKey,
                    'pre-shared-key': preSharedKey,
                    'allowed-ips': allowedIps,
                    reserved,
                },
            ],
        };

        // Only read top-level options, skipping peers and commas in quoted values.
        const fields = line.replace(peers, '').match(/(?:[^",]+|"[^"]*")+/g);
        for (const field of fields) {
            const option = field.match(
                /^\s*(interface|allow-other-interface)\s*=\s*(.*)$/i,
            );
            if (!option) continue;
            const [, key, raw] = option;
            const value = raw.trim().replace(/^"(.*)"$/, '$1');
            setLoonInterfaceOption(proxy, key.toLowerCase(), value);
        }
        if (Array.isArray(proxy.dns) && proxy.dns.length > 0) {
            proxy['remote-dns-resolve'] = true;
        }
        return proxy;
    };
    return { name, test, parse };
}

function Surge_Direct() {
    const name = 'Surge Direct Parser';
    const test = (line) => /^[^=,]*=\s*direct\s*$/i.test(line.split(',')[0]);
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}
function Surge_AnyTLS() {
    const name = 'Surge AnyTLS Parser';
    const test = (line) => {
        return /^.*=\s*anytls/.test(line.split(',')[0]);
    };
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}
function Surge_TrustTunnel() {
    const name = 'Surge TrustTunnel Parser';
    const test = (line) => {
        return /^.*=\s*trust-tunnel/.test(line.split(',')[0]);
    };
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}
function Surge_Masque() {
    const name = 'Surge MASQUE Parser';
    const test = (line) => {
        return /^.*=\s*masque/.test(line.split(',')[0]);
    };
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}
function Surge_H2Connect() {
    const name = 'Surge HTTP/2 CONNECT Parser';
    const test = (line) => {
        return /^.*=\s*h2-connect/.test(line.split(',')[0]);
    };
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}
function Surge_SSH() {
    const name = 'Surge SSH Parser';
    const test = (line) => {
        return /^.*=\s*ssh/.test(line.split(',')[0]);
    };
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}
function Surge_SS() {
    const name = 'Surge SS Parser';
    const test = (line) => {
        return /^.*=\s*ss/.test(line.split(',')[0]);
    };
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}

function Surge_VMess() {
    const name = 'Surge VMess Parser';
    const test = (line) => {
        return (
            /^.*=\s*vmess/.test(line.split(',')[0]) &&
            line.indexOf('username') !== -1 &&
            !LOON_VMESS.test(line)
        );
    };
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}

function Surge_VLESS() {
    const name = 'Surge VLESS Parser';
    const test = (line) =>
        /^.*=\s*vless\s*$/.test(line.split(',')[0]) &&
        /,\s*username\s*=/.test(line);
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}

function Surge_Trojan() {
    const name = 'Surge Trojan Parser';
    const test = (line) => {
        return (
            /^.*=\s*trojan/.test(line.split(',')[0]) &&
            !/^[^=,]*=\s*trojan\s*,[^,]*,[^,]*,\s*"/.test(line)
        );
    };
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}

const LOON_ONLY_OPTIONS =
    /(^|,)\s*(fast-open|over-tls|tls-name|ip-mode|tls-cert-sha256|tls-pubkey-sha256|server-dns)\s*=/i;

function Surge_Http() {
    const name = 'Surge HTTP Parser';
    const test = (line) => {
        return (
            /^.*=\s*https?/.test(line.split(',')[0]) &&
            !LOON_ONLY_OPTIONS.test(line)
        );
    };
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}

function Surge_Socks5() {
    const name = 'Surge Socks5 Parser';
    const test = (line) => {
        return (
            /^.*=\s*socks5(-tls)?/.test(line.split(',')[0]) &&
            !LOON_ONLY_OPTIONS.test(line)
        );
    };
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}

function Surge_External() {
    const name = 'Surge External Parser';
    const test = (line) => {
        return /^.*=\s*external/.test(line.split(',')[0]);
    };
    const parse = (line) => {
        const proxy = getSurgeParser().parse(line);
        proxy.addresses = proxy.addresses
            .map((ip) => ip.trim().replace(/^\[/, '').replace(/\]$/, ''))
            .filter(isIP);
        return proxy;
    };
    return { name, test, parse };
}

function Snell() {
    const name = 'Snell Parser';
    const test = (line) => /^[^=,]*=\s*(?:snell|opensnell)\s*,/i.test(line);
    const parse = (line) => {
        const fields = line.match(/(?:[^",]+|"(?:\\.|[^"\\])*")+/g).slice(3);
        const loonOption =
            /^(?:(?:udp|obfs-name|ip-mode|server-dns)\s*=|block-quic\s*=\s*(?:true|false)$)/;
        const isLoon =
            fields[0]?.trim().startsWith('"') ||
            fields.some((field) => loonOption.test(field.trim()));
        const proxy = (isLoon ? getLoonParser() : getSurgeParser()).parse(line);
        if (proxy.mode && !SNELL_V6_MODES.includes(proxy.mode)) {
            if (proxy.version === 6) {
                $.error(`Unsupported Snell v6 mode for proxy ${proxy.name}`);
                return [];
            }
            delete proxy.mode;
        }
        return proxy;
    };
    return { name, test, parse };
}

function Surge_Tuic() {
    const name = 'Surge Tuic Parser';
    const test = (line) => {
        return /^.*=\s*tuic(-v5)?/.test(line.split(',')[0]);
    };
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}
function Surge_WireGuard() {
    const name = 'Surge WireGuard Parser';
    const test = (line) => {
        return /^.*=\s*wireguard/.test(line.split(',')[0]);
    };
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}

function Surge_Hysteria2() {
    const name = 'Surge Hysteria2 Parser';
    const test = (line) => {
        return (
            /^.*=\s*hysteria2/.test(line.split(',')[0]) &&
            !/^[^=,]*=\s*hysteria2\s*,[^,]*,[^,]*,\s*"/.test(line)
        );
    };
    const parse = (line) => getSurgeParser().parse(line);
    return { name, test, parse };
}

function isIP(ip) {
    return isIPv4(ip) || isIPv6(ip);
}

export default [
    URI_PROXY(),
    URI_Naive(),
    URI_SOCKS(),
    URI_SS(),
    URI_SSR(),
    URI_VMess(),
    URI_VLESS(),
    URI_TUIC(),
    URI_WireGuard(),
    URI_Hysteria(),
    URI_Hysteria2(),
    URI_Trojan(),
    URI_AnyTLS(),
    URI_Mieru(),
    Clash_All(),
    Surge_Direct(),
    Surge_AnyTLS(),
    Surge_TrustTunnel(),
    Surge_Masque(),
    Surge_H2Connect(),
    Surge_SSH(),
    Surge_SS(),
    Surge_VMess(),
    Surge_VLESS(),
    Surge_Trojan(),
    Surge_Http(),
    Snell(),
    Surge_Tuic(),
    Surge_WireGuard(),
    Surge_Hysteria2(),
    Surge_Socks5(),
    Surge_External(),
    Loon_SS(),
    Loon_SSR(),
    Loon_VMess(),
    Loon_Vless(),
    Loon_Hysteria2(),
    Loon_Trojan(),
    Loon_AnyTLS(),
    Loon_Http(),
    Loon_Socks5(),
    Loon_WireGuard(),
    Loon_Tailscale(),
    Loon_Mieru(),
    QX_SS(),
    QX_SSR(),
    QX_VMess(),
    QX_VLESS(),
    QX_AnyTLS(),
    QX_Mieru(),
    QX_Hysteria2(),
    QX_Trojan(),
    QX_Http(),
    QX_Socks5(),
];
