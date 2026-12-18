import { Buffer } from 'buffer';

export const SNELL_V6_MODES = ['default', 'unshaped', 'unsafe-raw'];

export function normalizeSnellV6Mode(mode) {
    if (mode == null || `${mode}`.trim() === '') return undefined;

    const normalized = `${mode}`.trim().toLowerCase();
    if (!SNELL_V6_MODES.includes(normalized)) {
        throw new Error(`Snell mode ${mode} is not supported`);
    }
    return normalized;
}

export function isValidSnellV6Psk(psk) {
    if (typeof psk !== 'string' && !Number.isFinite(psk)) return false;
    const length = Buffer.byteLength(String(psk), 'utf8');
    return length >= 12 && length <= 255;
}
