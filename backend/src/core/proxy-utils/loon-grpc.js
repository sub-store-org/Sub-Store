import { isNotBlank } from '@/utils';
import { parseSafeIntegerValue } from './transport-path';

export const LOON_TROJAN_GRPC_H2C = Symbol('Loon Trojan gRPC h2c');

export function getLoonGrpcSettings(
    proxy,
    alpn,
    muxMaxStreams = proxy._loon_grpc_mux_max_streams,
) {
    const mode = proxy['grpc-opts']?.['_grpc-type'];
    if (mode != null && !['gun', 'multi'].includes(mode)) {
        throw new Error('Loon grpc-mode must be gun or multi');
    }
    if (alpn && alpn !== 'h2') {
        throw new Error('Loon gRPC alpn must be h2');
    }

    const reality = proxy['reality-opts'];
    const tls = proxy.tls ?? (Boolean(reality) || proxy.type === 'trojan');
    if (
        reality &&
        (!isNotBlank(reality['public-key']) ||
            !isNotBlank(proxy.sni) ||
            ![true, 'true'].includes(tls))
    ) {
        throw new Error('Loon gRPC REALITY requires a public-key, sni and TLS');
    }

    let maxStreams;
    if (muxMaxStreams != null) {
        maxStreams = parseSafeIntegerValue(muxMaxStreams);
        if (maxStreams == null || maxStreams < 1 || maxStreams > 16) {
            throw new Error('Loon grpc-mux-max-streams must be 1–16');
        }
    }
    return { tls, maxStreams };
}
