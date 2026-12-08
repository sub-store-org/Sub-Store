export function getUserAgentFromHeaders(headers) {
    const keys = Object.keys(headers);
    let UA = '';
    let ua = '';
    let accept = '';
    for (let k of keys) {
        const lower = k.toLowerCase();
        if (lower === 'user-agent') {
            UA = headers[k];
            ua = UA.toLowerCase();
        } else if (lower === 'accept') {
            accept = headers[k];
        }
    }
    return { UA, ua, accept };
}

export function getPlatformFromUserAgent({ ua, UA, accept }) {
    if (UA.indexOf('Quantumult%20X') !== -1) {
        return 'QX';
    } else if (ua.indexOf('egern') !== -1) {
        return 'Egern';
    } else if (UA.indexOf('Surfboard') !== -1) {
        return 'Surfboard';
    } else if (UA.indexOf('Surge Mac') !== -1) {
        return 'SurgeMac';
    } else if (UA.indexOf('Surge') !== -1) {
        return 'Surge';
    } else if (UA.indexOf('Decar') !== -1 || UA.indexOf('Loon') !== -1) {
        return 'Loon';
    } else if (UA.indexOf('Shadowrocket') !== -1) {
        return 'Shadowrocket';
    } else if (UA.indexOf('Stash') !== -1) {
        return 'Stash';
    } else if (
        ua === 'meta' ||
        (ua.indexOf('clash') !== -1 && ua.indexOf('meta') !== -1) ||
        ua.indexOf('clash-verge') !== -1 ||
        ua.indexOf('flclash') !== -1
    ) {
        return 'ClashMeta';
    } else if (ua.indexOf('clash') !== -1) {
        return 'Clash';
    } else if (ua.indexOf('v2ray') !== -1) {
        return 'V2Ray';
    } else if (ua.indexOf('sing-box') !== -1 || ua.indexOf('singbox') !== -1) {
        return 'sing-box';
    } else if (accept.indexOf('application/json') === 0) {
        return 'JSON';
    } else {
        return 'V2Ray';
    }
}

export function getPlatformFromHeaders(headers) {
    const { UA, ua, accept } = getUserAgentFromHeaders(headers);
    return getPlatformFromUserAgent({ ua, UA, accept });
}

// Egern 的 User-Agent：egern/2.22.0 (iOS 26.1; Build/802)，macOS 版格式相同
export function getEgernVersionFromUserAgent(userAgent) {
    if (typeof userAgent !== 'string') return undefined;

    const version = /\begern\/(\d+)\.(\d+)(?:\.(\d+))?/i.exec(userAgent);
    if (!version) return undefined;

    const build = /\bbuild\/(\d+)/i.exec(userAgent);
    return {
        version: [1, 2, 3].map((index) => parseInt(version[index] ?? '0', 10)),
        build: build ? parseInt(build[1], 10) : undefined,
    };
}

// 请求来自不低于 version（[主, 次, 修订]）build 构建的 Egern：先比版本号，同一版本再比构建号
export function isEgernUserAgentAtLeast(userAgent, version, build) {
    const client = getEgernVersionFromUserAgent(userAgent);
    if (!client) return false;

    const actual = [...client.version, client.build ?? 0];
    const expected = [...version, build];
    for (let index = 0; index < expected.length; index++) {
        if (actual[index] !== expected[index]) {
            return actual[index] > expected[index];
        }
    }
    return true;
}
