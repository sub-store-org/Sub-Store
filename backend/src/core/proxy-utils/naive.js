import { isPlainObject } from '@/utils';

export function getNaiveProtocol(proxy) {
    const protocol = String(proxy.protocol ?? '')
        .trim()
        .toLowerCase();
    if (protocol) return protocol;
    return [true, 1, '1', 'true', 'on'].includes(proxy.quic) ? 'quic' : 'https';
}

// Mihomo splits CONNECT headers on CRLF. sing-box uses the first value of a list.
export function formatNaiveHeaders(headers) {
    if (typeof headers === 'string') return headers.replace(/\r?\n/g, '\r\n');
    if (!isPlainObject(headers)) return;
    const lines = [];
    for (const [name, values] of Object.entries(headers)) {
        const value = Array.isArray(values) ? values[0] : values;
        if (
            !name ||
            /[:\r\n]/.test(name) ||
            value == null ||
            /[\r\n]/.test(value)
        )
            continue;
        lines.push(`${name}: ${value}`);
    }
    return lines.join('\r\n');
}

export function parseNaiveHeaders(headers) {
    if (isPlainObject(headers)) return headers;
    if (typeof headers !== 'string') return;
    const entries = new Map();
    for (const line of headers.split(/\r?\n/)) {
        const separator = line.indexOf(':');
        if (separator < 1) continue;
        const name = line.slice(0, separator).trim();
        if (!name) continue;
        // Mihomo replaces duplicate header values case-insensitively.
        entries.set(name.toLowerCase(), [
            name,
            line.slice(separator + 1).trim(),
        ]);
    }
    if (entries.size) return Object.fromEntries(entries.values());
}
