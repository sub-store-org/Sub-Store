import { Base64 } from 'js-base64';
import { Buffer } from 'buffer';
import rs from '@/utils/rs';
import YAML from '@/utils/yaml';
import download, { downloadFile } from '@/utils/download';
import {
    decryptArmorIfPresent,
    derivePublicKey,
    encryptArmor,
} from '@/utils/age';
import {
    isIPv4,
    isIPv6,
    isValidPortNumber,
    isValidUUID,
    isNotBlank,
    ipAddress,
    getRandomPort,
    numberToString,
} from '@/utils';
import PROXY_PROCESSORS, {
    ApplyProcessor,
    ApplyResponseTransformer,
    isResponseTransformerType,
} from './processors';
import PROXY_PREPROCESSORS from './preprocessors';
import PROXY_PRODUCERS from './producers';
import PROXY_PARSERS from './parsers';
import { LOON_TROJAN_GRPC_H2C } from './loon-grpc';
import { getNaiveProtocol } from './naive';
import $ from '@/core/app';
import { FILES_KEY, MODULES_KEY } from '@/constants';
import { findByName } from '@/utils/database';
import { produceArtifact } from '@/restful/sync';
import { getFlag, removeFlag, getISO, MMDB } from '@/utils/geo';
import getFs from '@/runtime/fs';
import Gist from '@/utils/gist';
import {
    isShadowsocksOverTls,
    normalizeWireGuardInterface,
    parseUdpFlag,
    supportsTrustTunnelClientRandomOptions,
} from './producers/utils';
import { doh } from '@/utils/dns';
import JSON5 from 'json5';
import { hex_md5 } from '@/vendor/md5';
import SurgeMac_Producer from './producers/surgemac';

const ageUtils = {
    encrypt: encryptArmor,
    decrypt: decryptArmorIfPresent,
    derivePublicKey,
};

function preprocess(raw) {
    for (const processor of PROXY_PREPROCESSORS) {
        try {
            const match = processor.test(raw);
            if (match) {
                $.info(`Pre-processor [${processor.name}] activated`);
                return processor.parse(raw, false, match);
            }
        } catch (e) {
            $.error(`Parser [${processor.name}] failed\n Reason: ${e}`);
        }
    }
    return raw;
}

function parse(raw) {
    raw = preprocess(raw);
    // parse
    const lines = raw.split('\n');
    const proxies = [];
    const appendParsed = (parsed) => {
        for (const proxy of Array.isArray(parsed) ? parsed : [parsed]) {
            proxies.push(lastParse(proxy));
        }
    };
    let lastParser;

    for (let line of lines) {
        line = line.trim();
        if (line.length === 0) continue; // skip empty line
        let success = false;

        // try to parse with last used parser
        if (lastParser) {
            const [proxy, error] = tryParse(lastParser, line);
            if (!error) {
                appendParsed(proxy);
                success = true;
            }
        }

        if (!success) {
            // search for a new parser
            for (const parser of PROXY_PARSERS) {
                const [proxy, error] = tryParse(parser, line);
                if (!error) {
                    appendParsed(proxy);
                    lastParser = parser;
                    success = true;
                    $.info(`${parser.name} is activated`);
                    break;
                }
            }
        }

        if (!success) {
            $.error(`Failed to parse line: ${line}`);
        }
    }
    return proxies.filter((proxy) => {
        if (['vless', 'vmess'].includes(proxy.type)) {
            const isProxyUUIDValid = isValidUUID(proxy.uuid);
            if (!isProxyUUIDValid) {
                $.warn(`UUID may be invalid: ${proxy.name} ${proxy.uuid}`);
            }
            // return isProxyUUIDValid;
        } else if (['hysteria2'].includes(proxy.type)) {
            if (proxy.obfs && !proxy['obfs-password']) {
                $.error(
                    `Proxy ${proxy.name} has obfs ${proxy.obfs} but missing obfs-password`,
                );
                return false;
            }
        }
        return true;
    });
}

function shouldSkipByContext(item, context) {
    const control = context.process;
    if (!control || typeof control !== 'object') return false;

    const { type, customNames } = control;
    if (!Array.isArray(customNames)) return false;

    const matched =
        item.customName != null && customNames.includes(item.customName);

    if (type === 'disable') return matched;
    if (type === 'enable') return !matched;
    return false;
}

async function processFn(
    proxies,
    operators = [],
    targetPlatform,
    source,
    $options,
    raw,
    executionContext = {},
) {
    let context = {};
    if (raw !== undefined) {
        context.raw =
            Array.isArray(raw) || (raw !== null && typeof raw === 'object')
                ? raw
                : [raw];
    }
    for (const item of operators) {
        if (isResponseTransformerType(item.type)) {
            $.log(
                `Skipping response transformer during proxy/file processing: "${
                    item.type
                }" with arguments:\n >>> ${
                    JSON.stringify(item.args, null, 2) || 'None'
                }`,
            );
            continue;
        }
        if (shouldSkipByContext(item, context)) {
            $.info(
                `Skipping context-controlled operator: "${
                    item.type
                }" with customName "${item.customName || ''}"`,
            );
            continue;
        }
        if (item.disabled) {
            $.log(
                `Skipping disabled operator: "${
                    item.type
                }" with arguments:\n >>> ${
                    JSON.stringify(item.args, null, 2) || 'None'
                }`,
            );
            continue;
        }
        // process script
        let script;
        let $arguments = {};
        if (item.type.indexOf('Script') !== -1) {
            ({ script, $arguments } = await loadScriptItem(
                item,
                executionContext,
            ));
        }

        if (!PROXY_PROCESSORS[item.type]) {
            $.error(`Unknown operator: "${item.type}"`);
            continue;
        }

        $.log(
            `Applying "${item.type}" with arguments:\n >>> ${
                JSON.stringify(item.args, null, 2) || 'None'
            }`,
        );
        let processor;
        if (item.type.indexOf('Script') !== -1) {
            processor = PROXY_PROCESSORS[item.type](
                script,
                targetPlatform,
                $arguments,
                source,
                $options,
                context,
            );
        } else {
            processor = PROXY_PROCESSORS[item.type](
                item.args || {},
                executionContext,
            );
        }
        proxies = await ApplyProcessor(processor, proxies);
    }
    return proxies;
}

async function processResponseFn(
    response,
    operators = [],
    targetPlatform,
    source,
    $options,
    executionContext = {},
) {
    let context = {};
    let output = normalizeResponse(response);
    for (const item of operators) {
        if (!isResponseTransformerType(item.type)) continue;
        if (shouldSkipByContext(item, context)) {
            $.info(
                `Skipping context-controlled response transformer: "${
                    item.type
                }" with customName "${item.customName || ''}"`,
            );
            continue;
        }
        if (item.disabled) {
            $.log(
                `Skipping disabled response transformer: "${
                    item.type
                }" with arguments:\n >>> ${
                    JSON.stringify(item.args, null, 2) || 'None'
                }`,
            );
            continue;
        }

        const { script, $arguments } = await loadScriptItem(
            item,
            executionContext,
        );
        $.log(
            `Applying "${item.type}" with arguments:\n >>> ${
                JSON.stringify(item.args, null, 2) || 'None'
            }`,
        );
        const transformer = PROXY_PROCESSORS[item.type](
            script,
            targetPlatform,
            $arguments,
            source,
            $options,
            context,
        );
        output = normalizeResponse(
            await ApplyResponseTransformer(transformer, output),
        );
    }
    return output;
}

async function loadScriptItem(item, executionContext = {}) {
    if (
        $.env.isNode &&
        !eval('process.env.SUB_STORE_FRONTEND_BACKEND_PATH')?.startsWith('/') &&
        !eval('process.env.SUB_STORE_BACKEND_CUSTOM_NAME')
    ) {
        const message =
            'Node.js 环境下，脚本操作、脚本过滤和修改响应必须设置 SUB_STORE_FRONTEND_BACKEND_PATH 才能生效；若不想改变当前 path，可设置 SUB_STORE_FRONTEND_BACKEND_PATH=/';
        $.error(message);
        throw new Error(message);
    }

    let script;
    let $arguments = {};
    const { mode, content } = item.args || {};
    if (mode === 'link') {
        let url = content || '';
        // extract link arguments
        const rawArgs = url.split('#');
        if (rawArgs.length > 1) {
            try {
                // 支持 `#${encodeURIComponent(JSON.stringify({arg1: "1"}))}`
                $arguments = JSON.parse(decodeURIComponent(rawArgs[1]));
            } catch (e) {
                for (const pair of rawArgs[1].split('&')) {
                    const key = pair.split('=')[0];
                    const value = pair.split('=')[1];
                    // 部分兼容之前的逻辑 const value = pair.split('=')[1] || true;
                    $arguments[key] =
                        value == null || value === ''
                            ? true
                            : decodeURIComponent(value);
                }
            }
        }
        url = `${url.split('#')[0]}${
            rawArgs[2]
                ? `#${rawArgs[2]}`
                : $arguments?.noCache != null || $arguments?.insecure != null
                ? `#${rawArgs[1]}`
                : ''
        }`;
        const downloadUrlMatch = url
            .split('#')[0]
            .match(/^\/api\/(file|module)\/(.+)/);
        if (downloadUrlMatch) {
            let type = '';
            try {
                type = downloadUrlMatch?.[1];
                let name = downloadUrlMatch?.[2];
                if (name == null) {
                    throw new Error(`本地 ${type} URL 无效: ${url}`);
                }
                name = decodeURIComponent(name);
                const key = type === 'module' ? MODULES_KEY : FILES_KEY;
                const localItem = findByName($.read(key), name);
                if (!localItem) {
                    throw new Error(`找不到 ${type}: ${name}`);
                }

                if (type === 'module') {
                    script = localItem.content;
                } else {
                    script = await produceArtifact({
                        type: 'file',
                        name,
                        noFlow: executionContext.noFlow,
                    });
                }
            } catch (err) {
                $.error(
                    `Error when loading ${type}: ${item.args.content}.\n Reason: ${err}`,
                );
                throw new Error(`无法加载 ${type}: ${url}`);
            }
        } else if (url?.startsWith('/')) {
            try {
                const fs = getFs();
                script = fs.readFileSync(url.split('#')[0], 'utf8');
                // $.info(`Script loaded: >>>\n ${script}`);
            } catch (err) {
                $.error(
                    `Error when reading local script: ${item.args.content}.\n Reason: ${err}`,
                );
                throw new Error(`无法从该路径读取脚本文件: ${url}`);
            }
        } else {
            // if this is a remote script, download it
            try {
                script = await download(
                    url,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    { noFlow: executionContext.noFlow },
                );
                // $.info(`Script loaded: >>>\n ${script}`);
            } catch (err) {
                $.error(
                    `Error when downloading remote script: ${item.args.content}.\n Reason: ${err}`,
                );
                throw new Error(`无法下载脚本: ${url}`);
            }
        }
    } else {
        script = content;
        $arguments = item.args?.arguments || {};
    }
    return { script, $arguments };
}

function normalizeResponse(response = {}) {
    let headers = response.header || response.headers || {};
    if (!headers || typeof headers !== 'object') headers = {};
    const normalized = {
        status: response.status || response.statusCode || 200,
        body: Object.prototype.hasOwnProperty.call(response, 'body')
            ? response.body
            : '',
    };
    Object.defineProperty(normalized, 'headers', {
        enumerable: true,
        get() {
            return headers;
        },
        set(value) {
            headers = value && typeof value === 'object' ? value : {};
        },
    });
    Object.defineProperty(normalized, 'header', {
        enumerable: true,
        get() {
            return headers;
        },
        set(value) {
            headers = value && typeof value === 'object' ? value : {};
        },
    });
    return normalized;
}

function sanitizeSurgeProxyName(name) {
    return name
        .replace(/[=,]/g, '')
        .replace(/(^|\s)(?:[#;]|\/\/)+/g, '$1')
        .trim();
}

function produce(proxies, targetPlatform, type, opts = {}) {
    const producer = PROXY_PRODUCERS[targetPlatform];
    if (!producer) {
        throw new Error(`Target platform: ${targetPlatform} is not supported!`);
    }

    const normalizedTarget = String(targetPlatform).toLowerCase();
    const isStashTarget = normalizedTarget === 'stash';
    const isSurgeStyleTarget = ['surge', 'surgemac', 'surfboard'].includes(
        normalizedTarget,
    );

    // filter unsupported proxies
    proxies = proxies.filter((proxy) => {
        if (!supportsTrustTunnelClientRandomOptions(proxy, targetPlatform)) {
            return false;
        }
        const includeUnsupportedProxy = opts['include-unsupported-proxy'];

        // 检查代理是否支持目标平台
        if (
            !includeUnsupportedProxy &&
            proxy.supported &&
            proxy.supported[targetPlatform] === false
        ) {
            return false;
        }

        if (
            !includeUnsupportedProxy &&
            hasRootProxyHeaders(proxy) &&
            isRootHeaderSensitiveProxy(proxy) &&
            !supportsRootProxyHeaders(proxy, targetPlatform)
        ) {
            $.error(
                `Target platform ${targetPlatform} does not support headers for ${getRootHeaderProxyLabel(
                    proxy,
                )} proxy ${
                    proxy.name || `${proxy.server}:${proxy.port}`
                }. Proxy has been filtered.`,
            );
            return false;
        }

        if (
            !includeUnsupportedProxy &&
            isShadowsocksOverTls(proxy) &&
            !['qx', 'quantumultx', 'shadowrocket'].includes(normalizedTarget)
        ) {
            return false;
        }

        // 对于 vless 和 vmess 代理,需要额外验证 UUID
        if (['vless', 'vmess'].includes(proxy.type)) {
            const isProxyUUIDValid = isValidUUID(proxy.uuid);
            if (!isProxyUUIDValid)
                $.warn(`UUID may be invalid: ${proxy.name} ${proxy.uuid}`);
            // return isProxyUUIDValid;
            const isVlessType = proxy.type === 'vless';
            const realityChecks = isVlessType
                ? [
                      ['reality-opts', proxy['reality-opts']],
                      [
                          'xhttp download-settings reality-opts',
                          proxy['xhttp-opts']?.['download-settings']?.[
                              'reality-opts'
                          ],
                      ],
                  ]
                : [];
            for (const [realityLabel, realityOpts] of realityChecks) {
                if (realityOpts && !isNotBlank(realityOpts['public-key'])) {
                    // When the main proxy (上行) uses Reality with a valid
                    // public-key, an explicit empty-string public-key in xhttp
                    // download-settings reality-opts (下行) is intentional:
                    // it explicitly cancels Reality inheritance for the
                    // download stream. This is a legitimate Mihomo config.
                    // Distinguish from reality-opts:{} (missing public-key
                    // entirely) which represents a broken/incomplete Reality
                    // config parsed from a malformed URI and should still be
                    // rejected.
                    if (
                        realityLabel ===
                            'xhttp download-settings reality-opts' &&
                        isNotBlank(proxy['reality-opts']?.['public-key']) &&
                        realityOpts['public-key'] === ''
                    ) {
                        continue;
                    }
                    // Intentional: a VLESS Reality node without public-key is
                    // not a valid Mihomo export or regenerated share link. We
                    // keep the marker while parsing so callers can inspect the
                    // broken config, then stop export here instead of silently
                    // emitting invalid Reality output.
                    $.error(
                        `Skipping VLESS Reality proxy ${proxy.name}: empty ${realityLabel}.public-key`,
                    );
                    return false;
                }
            }

            const xhttpOpts = proxy['xhttp-opts'];
            if (
                isVlessType &&
                proxy.network === 'xhttp' &&
                xhttpOpts?.mode === 'stream-one' &&
                xhttpOpts['download-settings']
            ) {
                // Match Mihomo's outbound validation: xhttp download-settings
                // require split transports, so stream-one is rejected instead
                // of emitting a config/share link that Mihomo will not accept.
                $.error(
                    `Skipping VLESS xhttp proxy ${proxy.name}: mode "stream-one" cannot be used with download-settings`,
                );
                return false;
            }
        }

        return true;
    });

    proxies = proxies.map((proxy) => {
        // Preserve the source options when scripts export the same Naive node twice.
        if (proxy.type === 'naive') proxy = { ...proxy };
        proxy._resolved = proxy.resolved;

        if (isSurgeStyleTarget && typeof proxy.name === 'string') {
            proxy.name = sanitizeSurgeProxyName(proxy.name);
        }
        if (!isNotBlank(proxy.name)) {
            proxy.name = `${proxy.type} ${proxy.server}:${proxy.port}`;
        }
        if (proxy['disable-sni']) {
            if (
                ['surge', 'surgemac', 'shadowrocket'].includes(
                    normalizedTarget,
                ) ||
                (normalizedTarget === 'surfboard' &&
                    ['h2-connect', 'vless'].includes(proxy.type))
            ) {
                proxy.sni = 'off';
            } else if (
                !['tuic'].includes(proxy.type) &&
                !['sing-box', 'singbox'].includes(normalizedTarget)
            ) {
                // 目前 Sub-Store 里 sing-box 是靠 mihomo 转一次的. 会用到 disable-sni 转成 disable_sni. 是支持的
                // 其他客户端行为可能不一致. mihomo 可设置为 ip, 此时会不发 sni
                $.error(
                    `Target platform ${targetPlatform} does not support sni off. As a workaround for mihomo, proxy ${proxy.name} sni will be set to IP instead`,
                );
                proxy.sni = isIP(proxy.server) ? proxy.server : '127.0.0.1';
                // proxy['skip-cert-verify'] = true;
                // delete proxy['tls-fingerprint'];
            }
        }

        // 处理 端口跳跃
        if (proxy.ports) {
            proxy.ports = String(proxy.ports);
            if (
                !['meta', 'clashmeta', 'clash.meta', 'mihomo'].includes(
                    normalizedTarget,
                )
            ) {
                proxy.ports = proxy.ports.replace(/\//g, ',');
            }
            if (!proxy.port) {
                const allPorts =
                    isStashTarget && ['*', 'all'].includes(proxy.ports);
                proxy.port = getRandomPort(allPorts ? '1-65535' : proxy.ports);
            }
        }
        if (proxy.type === 'wireguard') {
            normalizeWireGuardInterface(proxy);
        }

        return proxy;
    });

    $.log(`Producing proxies for target: ${targetPlatform}`);
    if (typeof producer.type === 'undefined' || producer.type === 'SINGLE') {
        let list = proxies
            .map((proxy) => {
                try {
                    return producer.produce(proxy, type, opts);
                } catch (err) {
                    $.error(
                        `Cannot produce proxy: ${proxy.name}\nReason: ${err}`,
                    );
                    return '';
                }
            })
            .filter((line) => line.length > 0);
        if (opts._merged && opts.localPort >= 1) {
            list.push(
                SurgeMac_Producer().produce(
                    {
                        name:
                            sanitizeSurgeProxyName(
                                String(opts._merged.name ?? ''),
                            ) || 'mihomo merged',
                        type: 'external',
                        udp: true,
                        exec: opts._merged.exec,
                        'local-port': opts.localPort,
                        args: [
                            '-config',
                            Base64.encode(
                                JSON.stringify({
                                    ...opts._merged.config,
                                    ...(opts._merged.configOverride || {}),
                                    'mixed-port': opts.localPort,
                                }),
                            ),
                        ],
                        addresses: [],
                    },
                    type,
                    opts,
                ),
            );
        }
        list = type === 'internal' ? list : list.join('\n');
        if (
            targetPlatform.startsWith('Surge') &&
            proxies.length > 0 &&
            proxies.every((p) => p.type === 'wireguard')
        ) {
            list = `#!name=${proxies[0]?._subName}
#!desc=${proxies[0]?._desc ?? ''}
#!category=${proxies[0]?._category ?? ''}
${list}`;
        }
        return list;
    } else if (producer.type === 'ALL') {
        return producer.produce(proxies, type, opts);
    }
}

function hasRootProxyHeaders(proxy) {
    return (
        proxy?.headers &&
        typeof proxy.headers === 'object' &&
        Object.keys(proxy.headers).length > 0
    );
}

function isRootHeaderSensitiveProxy(proxy) {
    return ['http', 'h2-connect', 'trusttunnel'].includes(proxy?.type);
}

function supportsRootProxyHeaders(proxy, targetPlatform) {
    const normalizedTarget = `${targetPlatform}`.toLowerCase();

    if (normalizedTarget.startsWith('surge')) {
        return ['http', 'h2-connect', 'trusttunnel'].includes(proxy.type);
    }

    if (normalizedTarget === 'surfboard') {
        return proxy.type === 'h2-connect';
    }

    if (['egern', 'stash'].includes(normalizedTarget)) {
        return proxy.type === 'http';
    }

    if (
        ['clashmeta', 'clash.meta', 'meta', 'mihomo'].includes(normalizedTarget)
    ) {
        return proxy.type === 'http';
    }

    if (['singbox', 'sing-box'].includes(normalizedTarget)) {
        return proxy.type === 'http';
    }

    if (normalizedTarget === 'json') {
        return ['http', 'h2-connect', 'trusttunnel'].includes(proxy.type);
    }

    return false;
}

function getRootHeaderProxyLabel(proxy) {
    if (proxy.type === 'http') {
        return proxy.tls ? 'HTTPS' : 'HTTP';
    }

    if (proxy.type === 'h2-connect') {
        return 'HTTP/2 CONNECT';
    }

    if (proxy.type === 'trusttunnel') {
        return 'TrustTunnel';
    }

    return proxy.type;
}

export const ProxyUtils = {
    parse,
    process: processFn,
    processResponse: processResponseFn,
    produce,
    age: ageUtils,
    ipAddress,
    getRandomPort,
    isIPv4,
    isIPv6,
    isIP,
    yaml: YAML,
    getFlag,
    removeFlag,
    getISO,
    MMDB,
    Gist,
    download,
    downloadFile,
    isValidUUID,
    doh,
    Buffer,
    Base64,
    JSON5,
    hex_md5,
};

function tryParse(parser, line) {
    if (!safeMatch(parser, line)) return [null, new Error('Parser mismatch')];
    try {
        const proxy = parser.parse(line);
        return [proxy, null];
    } catch (err) {
        return [null, err];
    }
}

function safeMatch(parser, line) {
    try {
        return parser.test(line);
    } catch (err) {
        return false;
    }
}

function formatTransportPath(path) {
    if (typeof path === 'string' || typeof path === 'number') {
        path = String(path).trim();

        if (path === '') {
            return '/';
        } else if (!path.startsWith('/')) {
            return '/' + path;
        }
    }
    return path;
}

function lastParse(proxy) {
    // normalize keys to lowercase for all -opts keys and their subkeys
    // 通常来说够用了, 在重构之前暂不考虑引入更复杂的逻辑
    const hasOwn = (value, key) =>
        Object.prototype.hasOwnProperty.call(value, key);
    const normalizeOpts = (value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        for (const key of Object.keys(value)) {
            const normalizedKey = key.toLowerCase();
            if (key !== normalizedKey) {
                if (!hasOwn(value, normalizedKey)) {
                    value[normalizedKey] = value[key];
                }
                delete value[key];
            }
        }
    };
    for (const key of Object.keys(proxy)) {
        const normalizedKey = key.toLowerCase();
        if (!normalizedKey.endsWith('-opts')) continue;
        if (key !== normalizedKey) {
            if (!hasOwn(proxy, normalizedKey)) {
                proxy[normalizedKey] = proxy[key];
            }
            delete proxy[key];
        }
        normalizeOpts(proxy[normalizedKey]);
    }
    const inferLoonRealityMlkem = (endpoint) => {
        const realityOpts = endpoint?.['reality-opts'];
        if (
            isNotBlank(realityOpts?.['public-key']) &&
            !hasOwn(realityOpts, 'support-x25519mlkem768') &&
            ['safari-ios-26', 'chrome147'].includes(
                `${endpoint._loon_tls_profile || ''}`.trim(),
            )
        ) {
            realityOpts['support-x25519mlkem768'] = true;
        }
    };
    inferLoonRealityMlkem(proxy);
    if (proxy.network === 'xhttp') {
        inferLoonRealityMlkem(proxy['xhttp-opts']?.['download-settings']);
    }
    // CONNECT-UDP and NaiveProxy UDP over TCP are opt-in.
    if (proxy.type === 'naive') {
        if (proxy.udp != null) proxy.udp = parseUdpFlag(proxy.udp);
    } else if (proxy.type !== 'h2-connect' || proxy.udp != null) {
        proxy.udp = ![false, 0, '0', 'false', 'off'].includes(
            typeof proxy.udp === 'string' ? proxy.udp.toLowerCase() : proxy.udp,
        );
    }
    if (typeof proxy.cipher === 'string') {
        proxy.cipher = proxy.cipher.toLowerCase();
    }
    if (typeof proxy.password === 'number') {
        proxy.password = numberToString(proxy.password);
    }
    if (proxy['hop-interval'] != null) {
        const hopInterval = `${proxy['hop-interval']}`.trim();
        const hopIntervalRangeMatch = hopInterval.match(/^(\d+)\s*-\s*(\d+)$/);

        if (hopIntervalRangeMatch) {
            const hopIntervalMin = parseInt(hopIntervalRangeMatch[1], 10);
            const hopIntervalMax = parseInt(hopIntervalRangeMatch[2], 10);

            if (hopIntervalMin > 0 && hopIntervalMin <= hopIntervalMax) {
                // 暂时只在统一收口阶段拆分 mihomo 的 hop-interval 区间写法，
                // 不对其他客户端做进一步转换，等 mihomo / sing-box 新版覆盖率上来后再统一处理。
                proxy['hop-interval'] = hopIntervalMin;
                proxy['hop-interval-max'] = hopIntervalMax;
            } else {
                delete proxy['hop-interval'];
                delete proxy['hop-interval-max'];
            }
        } else if (/^\d+$/.test(hopInterval)) {
            const parsedHopInterval = parseInt(hopInterval, 10);

            if (parsedHopInterval > 0) {
                proxy['hop-interval'] = parsedHopInterval;
                delete proxy['hop-interval-max'];
            } else {
                delete proxy['hop-interval'];
                delete proxy['hop-interval-max'];
            }
        } else {
            delete proxy['hop-interval'];
            delete proxy['hop-interval-max'];
        }
    }
    if (
        ['ss'].includes(proxy.type) &&
        proxy.cipher === 'none' &&
        !proxy.password
    ) {
        // https://github.com/MetaCubeX/mihomo/issues/1677
        proxy.password = '';
    }
    if (proxy.interface) {
        proxy['interface-name'] = proxy.interface;
        delete proxy.interface;
    }
    if (isValidPortNumber(proxy.port)) {
        proxy.port = parseInt(proxy.port, 10);
    }
    if (proxy.server) {
        proxy.server = `${proxy.server}`
            .trim()
            .replace(/^\[/, '')
            .replace(/\]$/, '');
    }
    if (
        ['vmess', 'vless', 'trojan', 'anytls'].includes(proxy.type) &&
        proxy['shadow-tls-opts']
    ) {
        proxy.plugin = 'shadow-tls';
        proxy['plugin-opts'] = {
            host: proxy.sni,
            password: proxy['shadow-tls-opts'].password,
            version: proxy['shadow-tls-opts'].version,
        };
        delete proxy['shadow-tls-opts'];
    }
    if (
        proxy.type === 'snell' &&
        proxy['obfs-opts']?.mode === 'shadow-tls' &&
        !proxy.plugin
    ) {
        proxy.plugin = 'shadow-tls';
        proxy['plugin-opts'] = { ...proxy['obfs-opts'] };
        delete proxy['plugin-opts'].mode;
        delete proxy['obfs-opts'];
    }
    if (proxy.plugin === 'shadow-tls' && proxy['plugin-opts']) {
        if (proxy.alpn && !proxy['plugin-opts'].alpn) {
            proxy['plugin-opts'].alpn = proxy.alpn;
        }
        delete proxy.alpn;
    }
    const xhttpDownloadSettings =
        proxy.type === 'vless' && proxy.network === 'xhttp'
            ? proxy['xhttp-opts']?.['download-settings']
            : undefined;
    if (xhttpDownloadSettings?.['shadow-tls-opts']) {
        xhttpDownloadSettings.plugin = 'shadow-tls';
        xhttpDownloadSettings['plugin-opts'] = {
            host: xhttpDownloadSettings.servername,
            password: xhttpDownloadSettings['shadow-tls-opts'].password,
            version: xhttpDownloadSettings['shadow-tls-opts'].version,
        };
        delete xhttpDownloadSettings['shadow-tls-opts'];
    }
    if (
        xhttpDownloadSettings?.plugin === 'shadow-tls' &&
        xhttpDownloadSettings['plugin-opts']
    ) {
        if (
            xhttpDownloadSettings.alpn &&
            !xhttpDownloadSettings['plugin-opts'].alpn
        ) {
            xhttpDownloadSettings['plugin-opts'].alpn =
                xhttpDownloadSettings.alpn;
        }
        delete xhttpDownloadSettings.alpn;
    }
    if (proxy.network === 'ws') {
        if (!proxy['ws-opts'] && (proxy['ws-path'] || proxy['ws-headers'])) {
            proxy['ws-opts'] = {};
            if (proxy['ws-path']) {
                proxy['ws-opts'].path = proxy['ws-path'];
            }
            if (proxy['ws-headers']) {
                proxy['ws-opts'].headers = proxy['ws-headers'];
            }
        }
        delete proxy['ws-path'];
        delete proxy['ws-headers'];
    }

    const transportPath = proxy[`${proxy.network}-opts`]?.path;

    if (Array.isArray(transportPath)) {
        proxy[`${proxy.network}-opts`].path = transportPath.map((item) =>
            formatTransportPath(item),
        );
    } else if (transportPath != null) {
        proxy[`${proxy.network}-opts`].path =
            formatTransportPath(transportPath);
    }

    // network 逻辑有点乱了 可能还牵扯到别的逻辑 以后再优化...
    // 以 mihomo 为准的话, 其实应该是
    // network¶
    // 传输层，支持 ws/grpc，不配置或配置其他值则为 tcp
    if (proxy.type === 'trojan') {
        proxy.network = proxy.network || 'tcp';
    }
    // network¶
    // 传输层，支持 ws/http/h2/grpc，不配置或配置其他值则为 tcp
    if (['vmess'].includes(proxy.type)) {
        proxy.network = proxy.network || 'tcp';

        proxy.cipher = proxy.cipher || 'none';
        proxy.alterId = proxy.alterId || 0;
    }
    // network¶
    // 传输层，支持 ws/http/h2/grpc，不配置或配置其他值则为 tcp
    if (['vless'].includes(proxy.type)) {
        proxy.network = proxy.network || 'tcp';
    }
    if (
        ['vmess', 'vless'].includes(proxy.type) &&
        proxy['packet-encoding'] == null
    ) {
        if (proxy.xudp) {
            proxy['packet-encoding'] = 'xudp';
        } else if (proxy['packet-addr']) {
            proxy['packet-encoding'] = 'packetaddr';
        }
    }
    if (proxy.type === 'naive') {
        proxy.tls = getNaiveProtocol(proxy) !== 'http';
    } else if (
        [
            'trojan',
            'tuic',
            'hysteria',
            'hysteria2',
            'juicity',
            'anytls',
            'trusttunnel',
            'h2-connect',
            'masque',
            'shadowquic',
        ].includes(proxy.type)
    ) {
        proxy.tls = !proxy[LOON_TROJAN_GRPC_H2C];
        delete proxy[LOON_TROJAN_GRPC_H2C];
    }
    if (proxy.network) {
        let transportHost = proxy[`${proxy.network}-opts`]?.headers?.Host;
        let transporthost = proxy[`${proxy.network}-opts`]?.headers?.host;
        if (proxy.network !== 'h2' && transporthost && !transportHost) {
            proxy[`${proxy.network}-opts`].headers.Host = transporthost;
            delete proxy[`${proxy.network}-opts`].headers.host;
        }
    }
    if (proxy.network === 'h2') {
        const h2Opts = proxy['h2-opts'];
        const host =
            h2Opts?.host ?? h2Opts?.headers?.host ?? h2Opts?.headers?.Host;
        const path = h2Opts?.path;
        if (host) {
            h2Opts.host = Array.isArray(host) ? host : [host];
        }
        if (h2Opts?.headers) {
            delete h2Opts.headers.host;
            delete h2Opts.headers.Host;
            if (Object.keys(h2Opts.headers).length === 0) {
                delete h2Opts.headers;
            }
        }
        if (Array.isArray(path)) {
            h2Opts.path = path[0];
        }
    }

    // 非 tls, 有 ws/http 传输层, 使用域名的节点, 将设置传输层 Host 防止之后域名解析后丢失域名(不覆盖现有的 Host)
    if (
        !proxy.tls &&
        ['ws', 'http'].includes(proxy.network) &&
        !proxy[`${proxy.network}-opts`]?.headers?.Host &&
        !isIP(proxy.server)
    ) {
        proxy[`${proxy.network}-opts`] = proxy[`${proxy.network}-opts`] || {};
        proxy[`${proxy.network}-opts`].headers =
            proxy[`${proxy.network}-opts`].headers || {};
        proxy[`${proxy.network}-opts`].headers.Host =
            ['vmess', 'vless'].includes(proxy.type) && proxy.network === 'http'
                ? [proxy.server]
                : proxy.server;
    }
    // 统一将 VMess 和 VLESS 的 http 传输层的 path 和 Host 处理为数组
    if (['vmess', 'vless'].includes(proxy.type) && proxy.network === 'http') {
        let transportPath = proxy[`${proxy.network}-opts`]?.path;
        let transportHost = proxy[`${proxy.network}-opts`]?.headers?.Host;
        if (transportHost && !Array.isArray(transportHost)) {
            proxy[`${proxy.network}-opts`].headers.Host = [transportHost];
        }
        if (transportPath && !Array.isArray(transportPath)) {
            proxy[`${proxy.network}-opts`].path = [transportPath];
        }
    }
    // 允许设置 sni 为空字符串且为防止影响其他逻辑, 这里先改成这样判断
    // 本质上是为了防止本来应该使用 server 作为 sni 的情况下, 若之后进行了域名解析, 导致 server 变成 ip 丢失了 sni
    // 为了兼容性, 暂时先这么改
    if (proxy.tls && !proxy.sni && proxy.sni !== '') {
        // 传输层若有设置就使用
        if (proxy.network) {
            let transportHost =
                proxy.network === 'h2'
                    ? proxy['h2-opts']?.host
                    : proxy[`${proxy.network}-opts`]?.headers?.Host;
            transportHost = Array.isArray(transportHost)
                ? transportHost[0]
                : transportHost;
            if (transportHost) {
                proxy.sni = transportHost;
            }
        }
        // 不区分是不是域名, 总之如果到这里还没 sni, 可以设置域名 server 为 sni
        if (!proxy.sni && !isIP(proxy.server)) {
            proxy.sni = proxy.server;
        }
        // mihomo 写法的 XHTTP 下行 (download-settings) 只继承节点上写明的 servername,
        // 记下这里自动补的 sni, 输出下行时不把它当成写明的
        if (proxy.sni && proxy._mihomo_xhttp_download === true) {
            proxy._auto_sni = proxy.sni;
        }
    }
    // if (['hysteria', 'hysteria2', 'tuic'].includes(proxy.type)) {
    if (proxy.ports) {
        proxy.ports = String(proxy.ports).replace(/[;/]/g, ',');
    } else {
        delete proxy.ports;
    }
    // }
    if (
        ['hysteria2'].includes(proxy.type) &&
        proxy.obfs &&
        !['salamander', 'gecko'].includes(proxy.obfs) &&
        !proxy['obfs-password']
    ) {
        proxy['obfs-password'] = proxy.obfs;
        proxy.obfs = 'salamander';
    }
    if (
        ['hysteria2'].includes(proxy.type) &&
        !proxy['obfs-password'] &&
        proxy['obfs_password']
    ) {
        proxy['obfs-password'] = proxy['obfs_password'];
        delete proxy['obfs_password'];
    }
    if (['vless'].includes(proxy.type)) {
        // 删除 reality-opts: {}
        if (
            proxy['reality-opts'] &&
            Object.keys(proxy['reality-opts']).length === 0
        ) {
            delete proxy['reality-opts'];
        }
        // 删除 grpc-opts: {}
        if (
            proxy['grpc-opts'] &&
            Object.keys(proxy['grpc-opts']).length === 0
        ) {
            delete proxy['grpc-opts'];
        }
        // 非 reality, 空 flow 没有意义
        if (
            (!proxy['reality-opts'] && !proxy.flow) ||
            ['null', null].includes(proxy.flow)
        ) {
            delete proxy.flow;
        }
        if (['http'].includes(proxy.network)) {
            let transportPath = proxy[`${proxy.network}-opts`]?.path;
            if (!transportPath) {
                if (!proxy[`${proxy.network}-opts`]) {
                    proxy[`${proxy.network}-opts`] = {};
                }
                proxy[`${proxy.network}-opts`].path = ['/'];
            }
        }
    }

    if (typeof proxy.name !== 'string') {
        if (/^\d+$/.test(proxy.name)) {
            proxy.name = `${proxy.name}`;
        } else {
            try {
                if (proxy.name?.data) {
                    proxy.name = Buffer.from(proxy.name.data).toString('utf8');
                } else {
                    proxy.name = Buffer.from(proxy.name).toString('utf8');
                }
            } catch (e) {
                $.error(`proxy.name decode failed\nReason: ${e}`);
                proxy.name = `${proxy.type} ${proxy.server}:${proxy.port}`;
            }
        }
    }
    if (
        ['ws', 'http', 'h2'].includes(proxy.network) &&
        !['masque'].includes(proxy.type)
    ) {
        if (
            ['ws', 'h2'].includes(proxy.network) &&
            !proxy[`${proxy.network}-opts`]?.path
        ) {
            proxy[`${proxy.network}-opts`] =
                proxy[`${proxy.network}-opts`] || {};
            proxy[`${proxy.network}-opts`].path = '/';
        } else if (
            proxy.network === 'http' &&
            (!Array.isArray(proxy[`${proxy.network}-opts`]?.path) ||
                proxy[`${proxy.network}-opts`]?.path.every((i) => !i))
        ) {
            proxy[`${proxy.network}-opts`] =
                proxy[`${proxy.network}-opts`] || {};
            proxy[`${proxy.network}-opts`].path = ['/'];
        }
    }
    if (['anytls'].includes(proxy.type) && proxy['disable-reuse']) {
        proxy.reuse = false;
    }
    if (['', 'off'].includes(proxy.sni)) {
        proxy['disable-sni'] = true;
    }
    let caStr = proxy['ca_str'];
    if (proxy['ca-str']) {
        caStr = proxy['ca-str'];
    } else if (caStr) {
        delete proxy['ca_str'];
        proxy['ca-str'] = caStr;
    }
    try {
        if ($.env.isNode && !caStr && proxy['_ca']) {
            caStr = $.node.fs.readFileSync(proxy['_ca'], {
                encoding: 'utf8',
            });
        }
    } catch (e) {
        $.error(`Read ca file failed\nReason: ${e}`);
    }
    if (!proxy['tls-fingerprint'] && caStr) {
        proxy['tls-fingerprint'] = rs.generateFingerprint(caStr);
    }
    if (['tuic'].includes(proxy.type)) {
        proxy.alpn = Array.isArray(proxy.alpn)
            ? proxy.alpn
            : [proxy.alpn || 'h3'];
        proxy['congestion-controller'] =
            proxy['congestion-controller'] || 'cubic';
        proxy['udp-relay-mode'] = proxy['udp-relay-mode'] || 'native';
    }
    if (['wireguard'].includes(proxy.type)) {
        if (Array.isArray(proxy.peers) && proxy.peers.length > 0) {
            const validPeer =
                proxy.peers.find((peer) => peer.ip && peer.ipv6) ||
                proxy.peers.find((peer) => peer.ip || peer.ipv6);
            if (validPeer) {
                if (!proxy.ip) {
                    proxy.ip = proxy.peers[0]?.ip;
                }
                if (!proxy.ipv6) {
                    proxy.ipv6 = proxy.peers[0]?.ipv6;
                }
            }
        }
        normalizeWireGuardInterface(proxy);
    }
    return proxy;
}

function isIP(ip) {
    return isIPv4(ip) || isIPv6(ip);
}
