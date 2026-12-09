import { expect } from 'chai';
import { describe, it } from 'mocha';

import $ from '@/core/app';
import { ProxyUtils } from '@/core/proxy-utils';
import {
    UUID,
    expectSubset,
    loadProducedJson,
    loadProducedYaml,
    produceExternal,
    produceInternal,
} from './helpers';

function captureWarns(fn) {
    const originalWarn = $.warn;
    const warnings = [];
    $.warn = (message) => warnings.push(message);
    try {
        const result = fn();
        return { result, warnings };
    } finally {
        $.warn = originalWarn;
    }
}

function captureErrors(fn) {
    const originalError = $.error;
    const errors = [];
    $.error = (message) => errors.push(message);
    try {
        const result = fn();
        return { result, errors };
    } finally {
        $.error = originalError;
    }
}

const EGERN_OPT_IN = { 'include-unsupported-proxy': true };

describe('Proxy structured producers', function () {
    it('filters unsupported Clash proxies by default and normalizes vmess ws early data', function () {
        const proxies = [
            {
                type: 'vmess',
                name: 'Clash VMess',
                server: 'vmess.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'chacha20',
                aead: true,
                tls: true,
                sni: 'sni.example.com',
                network: 'ws',
                'ws-opts': {
                    path: '/ws?a=1&ed=2048&b=2',
                    headers: {
                        Host: 'cdn.example.com',
                    },
                },
            },
            {
                type: 'vless',
                name: 'Clash Reality',
                server: 'vless.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                flow: 'xtls-rprx-vision',
                'reality-opts': {
                    'public-key': 'pubkey',
                    'short-id': '08',
                },
            },
        ];

        const internal = produceInternal('Clash', proxies);
        const external = loadProducedYaml('Clash', proxies);

        expect(internal).to.have.length(1);
        expect(external.proxies).to.have.length(1);
        expectSubset(internal[0], {
            type: 'vmess',
            name: 'Clash VMess',
            cipher: 'auto',
            alterId: 0,
            servername: 'sni.example.com',
            'ws-opts': {
                path: '/ws?a=1&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
                'early-data-header-name': 'Sec-WebSocket-Protocol',
                'max-early-data': 2048,
            },
        });
    });

    it('normalizes Loon tls-profile before emitting Mihomo client fingerprints', function () {
        for (const [profile, fingerprint] of [
            ['safari-ios18', 'ios'],
            ['safari-ios-26', 'ios'],
            ['chrome147', 'chrome'],
        ]) {
            const [proxy] = ProxyUtils.parse(
                `Loon ${profile}=vmess,loon-${profile}.example.com,443,auto,"${UUID}",over-tls=true,tls-profile=${profile},alterId=0`,
            );
            const output = loadProducedYaml('Mihomo', proxy);
            const internal = produceInternal('Mihomo', proxy);

            expect(proxy._loon_tls_profile).to.equal(profile);
            expect(proxy['client-fingerprint']).to.equal(fingerprint);
            expect(output.proxies[0]['client-fingerprint']).to.equal(
                fingerprint,
            );
            expect(output.proxies[0]).to.not.have.property('_loon_tls_profile');
            expect(internal[0]._loon_tls_profile).to.equal(profile);
            expect(produceExternal('Loon', internal)).to.include(
                `tls-profile=${profile}`,
            );
        }
    });

    it('defaults omitted UDP to true while preserving explicit disablement', function () {
        const [enabled, disabled] = ProxyUtils.parse(
            'Surge AnyTLS=anytls,anytls.example.com,443,password=secret\nanytls=anytls.example.com:443,password=secret,udp-relay=false,tag=QX AnyTLS No UDP',
        );

        expect(enabled.udp).to.equal(true);
        const output = loadProducedYaml('Mihomo', [enabled, disabled]).proxies;
        expect(
            output.find((proxy) => proxy.name === enabled.name).udp,
        ).to.equal(true);
        expect(
            output.find((proxy) => proxy.name === disabled.name).udp,
        ).to.equal(false);
    });

    it('normalizes VMess security values for documented target platforms', function () {
        const invalidSecurityProxy = {
            type: 'vmess',
            name: 'VMess Invalid Security',
            server: 'vmess-invalid.example.com',
            port: 443,
            uuid: UUID,
            cipher: 'aes-128-ctr',
            alterId: 0,
        };
        const chachaProxy = {
            ...invalidSecurityProxy,
            name: 'VMess Chacha Security',
            cipher: 'chacha20-poly1305',
        };
        const legacyChachaAliasProxy = {
            ...invalidSecurityProxy,
            name: 'VMess Chacha Alias Security',
            cipher: 'chacha20-ietf-poly1305',
        };
        const noneSecurityProxy = {
            ...invalidSecurityProxy,
            name: 'VMess None Security',
            cipher: 'none',
        };
        const zeroSecurityProxy = {
            ...invalidSecurityProxy,
            name: 'VMess Zero Security',
            cipher: 'zero',
        };
        const getEgernVmess = (items, name) =>
            items.find((item) => item.vmess?.name === name)?.vmess;

        expectSubset(
            getEgernVmess(
                produceInternal('Egern', invalidSecurityProxy),
                'VMess Invalid Security',
            ),
            {
                security: 'auto',
            },
        );
        expectSubset(
            getEgernVmess(
                loadProducedYaml('Egern', invalidSecurityProxy).proxies,
                'VMess Invalid Security',
            ),
            {
                security: 'auto',
            },
        );

        expect(produceExternal('Loon', invalidSecurityProxy)).to.include(
            ',auto,"',
        );
        expect(produceExternal('Loon', chachaProxy)).to.include(
            ',chacha20-ietf-poly1305,"',
        );

        expect(produceExternal('Surge', invalidSecurityProxy)).to.not.include(
            'encrypt-method=',
        );
        expect(produceExternal('Surge', chachaProxy)).to.include(
            ',encrypt-method=chacha20-ietf-poly1305',
        );

        expect(produceExternal('QX', invalidSecurityProxy)).to.include(
            'method=chacha20-poly1305',
        );
        expect(produceExternal('QX', legacyChachaAliasProxy)).to.include(
            'method=chacha20-poly1305',
        );
        expect(produceExternal('QX', noneSecurityProxy)).to.include(
            'method=none',
        );

        for (const platform of ['Clash', 'Stash']) {
            expect(
                loadProducedYaml(platform, invalidSecurityProxy).proxies[0]
                    .cipher,
            ).to.equal('auto');
            expect(
                loadProducedYaml(platform, legacyChachaAliasProxy).proxies[0]
                    .cipher,
            ).to.equal('chacha20-poly1305');
            expect(
                loadProducedYaml(platform, noneSecurityProxy).proxies[0].cipher,
            ).to.equal('none');
            expect(
                loadProducedYaml(platform, zeroSecurityProxy).proxies[0].cipher,
            ).to.equal('auto');
        }

        expect(
            loadProducedYaml('Mihomo', invalidSecurityProxy).proxies[0].cipher,
        ).to.equal('auto');
        expect(
            loadProducedYaml('Mihomo', legacyChachaAliasProxy).proxies[0]
                .cipher,
        ).to.equal('chacha20-poly1305');
        expect(
            loadProducedYaml('Mihomo', zeroSecurityProxy).proxies[0].cipher,
        ).to.equal('zero');
        expect(
            loadProducedYaml('Shadowrocket', invalidSecurityProxy).proxies[0]
                .cipher,
        ).to.equal('auto');
        expect(
            loadProducedYaml('Shadowrocket', legacyChachaAliasProxy).proxies[0]
                .cipher,
        ).to.equal('chacha20-poly1305');
        expect(
            loadProducedYaml('Shadowrocket', zeroSecurityProxy).proxies[0]
                .cipher,
        ).to.equal('zero');

        expect(
            loadProducedJson('sing-box', invalidSecurityProxy).outbounds[0]
                .security,
        ).to.equal('auto');
        expect(
            loadProducedJson('sing-box', legacyChachaAliasProxy).outbounds[0]
                .security,
        ).to.equal('chacha20-poly1305');
    });

    it('keeps unsupported Clash proxies when include-unsupported-proxy is enabled', function () {
        const internal = produceInternal(
            'Clash',
            {
                type: 'vless',
                name: 'Clash Reality',
                server: 'vless.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                flow: 'xtls-rprx-vision',
                'reality-opts': {
                    'public-key': 'pubkey',
                    'short-id': '08',
                },
            },
            { 'include-unsupported-proxy': true },
        );

        expect(internal).to.have.length(1);
        expectSubset(internal[0], {
            type: 'vless',
            name: 'Clash Reality',
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
        });
    });

    it('keeps only websocket shadowsocks v2ray-plugin modes for Mihomo and Stash by default', function () {
        const buildProxy = (name, mode) => ({
            type: 'ss',
            name,
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'v2ray-plugin',
            'plugin-opts': {
                mode,
                host: 'cdn.example.com',
                path: '/socket',
                tls: true,
            },
        });

        const proxies = [
            buildProxy('WS', 'websocket'),
            buildProxy('QUIC', 'quic'),
        ];

        for (const platform of ['Mihomo', 'Stash']) {
            const internal = produceInternal(platform, proxies);
            const external = loadProducedYaml(platform, proxies, {
                'include-unsupported-proxy': true,
            });

            expect(internal, platform).to.have.length(1);
            expect(internal[0].name, platform).to.equal('WS');
            expect(
                external.proxies.map((proxy) => proxy.name),
                platform,
            ).to.deep.equal(['WS', 'QUIC']);
        }
    });

    it('keeps Snell versions 1 through 6 for Mihomo and Stash', function () {
        const proxies = [1, 2, 3, 4, 5, 6, 7].map((version) => ({
            type: 'snell',
            name: `Snell ${version}`,
            server: 'snell.example.com',
            port: 44046,
            psk: 'snell-test-psk',
            version,
            udp: true,
        }));

        const expectedVersions = [1, 2, 3, 4, 5, 6];
        for (const platform of ['Mihomo', 'Stash']) {
            const internal = produceInternal(
                platform,
                proxies.map((proxy) => ({ ...proxy })),
            );
            const external = loadProducedYaml(
                platform,
                proxies.map((proxy) => ({ ...proxy })),
            );

            expect(
                internal.map((proxy) => proxy.version),
                platform,
            ).to.deep.equal(expectedVersions);
            expect(
                external.proxies.map((proxy) => proxy.version),
                platform,
            ).to.deep.equal(expectedVersions);
            expect(
                internal.find((proxy) => proxy.version === 1),
                platform,
            ).to.not.have.property('udp');
            expect(
                internal.find((proxy) => proxy.version === 2),
                platform,
            ).to.not.have.property('udp');
            for (const version of expectedVersions.filter((v) => v >= 3)) {
                expect(
                    internal.find((proxy) => proxy.version === version).udp,
                    platform,
                ).to.equal(true);
            }
        }
    });

    it('round-trips Mihomo Snell v6 modes and obfs options', function () {
        const configs = [
            {},
            {
                mode: 'default',
                'obfs-opts': {
                    mode: 'shadow-tls',
                    host: 'mask.example.com',
                    password: 'shadow-pass',
                    version: 3,
                    alpn: [],
                    'name-cert-verify': 'cert.example.com',
                    'skip-cert-verify': false,
                },
            },
            {
                mode: 'unshaped',
                'obfs-opts': {
                    mode: 'restls',
                    host: 'mask.example.com',
                    password: 'restls-pass',
                    'version-hint': 'tls13',
                },
            },
            {
                mode: 'unsafe-raw',
                'obfs-opts': {
                    mode: 'jls',
                    host: 'mask.example.com',
                    username: 'test-user',
                    password: 'jls-pass',
                },
            },
        ].map((config, index) => ({
            type: 'snell',
            name: `Snell v6 ${index}`,
            server: 'snell.example.com',
            port: 44046,
            version: 6,
            psk: '测试密码',
            udp: index % 2 === 0,
            reuse: index % 2 !== 0,
            ...config,
        }));
        const proxies = ProxyUtils.parse(
            ProxyUtils.yaml.safeDump({ proxies: configs }),
        );

        expect(loadProducedYaml('Mihomo', proxies).proxies).to.deep.equal(
            configs,
        );
    });

    it('filters invalid Mihomo Snell v6 settings and removes mode from older versions', function () {
        const proxies = [
            { mode: 'unknown' },
            { 'obfs-opts': { mode: 'http' } },
            { 'obfs-opts': { mode: 'tls' } },
            { psk: 'x'.repeat(11) },
            { psk: 'x'.repeat(256) },
            { psk: 'x'.repeat(255) },
            { version: 5 },
        ].map((config, index) => ({
            type: 'snell',
            name: `Snell ${index}`,
            server: 'snell.example.com',
            port: 44046,
            version: '6',
            mode: 'unshaped',
            psk: 'snell-test-psk',
            ...config,
        }));
        const { result } = captureErrors(() =>
            produceInternal('Mihomo', proxies),
        );

        expect(
            result.map(({ name, version, mode }) => [name, version, mode]),
        ).to.deep.equal([
            ['Snell 5', 6, 'unshaped'],
            ['Snell 6', 5, undefined],
        ]);
    });

    it('validates legacy Mihomo Snell options and handles the default version', function () {
        const proxies = [
            { name: 'default', 'obfs-opts': { mode: 'http' } },
            { name: 'zero', version: 0, 'obfs-opts': { mode: 'tls' } },
            { name: 'v5', version: ' 5 ', 'obfs-opts': { mode: 'http' } },
            {
                name: 'invalid obfs',
                version: 5,
                'obfs-opts': { mode: 'unknown' },
            },
            { name: 'invalid obfs options', version: 4, 'obfs-opts': 'http' },
            { name: 'missing PSK', version: 3, psk: undefined },
        ].map((config) => ({
            type: 'snell',
            server: 'snell.example.com',
            port: 44046,
            psk: 'short',
            udp: true,
            ...config,
        }));

        const { result } = captureErrors(() =>
            loadProducedYaml('Mihomo', proxies),
        );
        expect(
            result.proxies.map(({ name, version, udp }) => [
                name,
                version,
                udp,
            ]),
        ).to.deep.equal([
            ['default', undefined, undefined],
            ['zero', 0, undefined],
            ['v5', 5, true],
        ]);
    });

    it('keeps supported Snell in sing-box by default', function () {
        const proxy = {
            type: 'snell',
            name: 'sing-box Snell',
            server: 'snell.example.com',
            port: 44046,
            psk: 'secret',
            version: 5,
            _userkey: 'user-secret',
            udp: false,
            tfo: true,
            'fast-open': true,
            reuse: true,
            'dialer-proxy': 'proxy-out',
            'ip-version': 'v4-only',
            _dns_server: 'dns-out',
            _domain_resolver: {
                client_subnet: '1.2.3.0/24',
            },
            'obfs-opts': {
                mode: 'tls',
                host: 'obfs.example.com',
                path: '/ignored-by-sing-box',
            },
        };

        const { result: internal, errors } = captureErrors(() =>
            produceInternal('sing-box', proxy),
        );
        const external = loadProducedJson('sing-box', proxy);

        expect(errors).to.deep.equal([]);
        expect(internal).to.have.length(1);
        expectSubset(internal[0], {
            tag: 'sing-box Snell',
            type: 'snell',
            server: 'snell.example.com',
            server_port: 44046,
            psk: 'secret',
            version: 4,
            userkey: 'user-secret',
            reuse: true,
            network: 'tcp',
            obfs_mode: 'tls',
            obfs_host: 'obfs.example.com',
            tcp_fast_open: true,
            udp_fragment: true,
            detour: 'proxy-out',
            domain_resolver: {
                server: 'dns-out',
                strategy: 'ipv4_only',
                client_subnet: '1.2.3.0/24',
            },
        });
        expect(internal[0]).to.not.have.property('obfs_uri');
        expectSubset(external.outbounds[0], internal[0]);
    });

    it('keeps sing-box supported Snell versions by default and maps v5 to v4', function () {
        const proxies = [1, 4, 5, 6, '4x'].map((version) => ({
            type: 'snell',
            name: `sing-box Snell ${version}`,
            server: 'snell.example.com',
            port: 44046,
            psk: 'secret',
            version,
            mode: 'unshaped',
            'quic-proxy-mode': true,
            udp: true,
            reuse: true,
            'obfs-opts': {
                mode: 'http',
                host: 'obfs.example.com',
            },
        }));

        const { result, errors } = captureErrors(() =>
            produceInternal('sing-box', proxies),
        );

        expect(result.map((proxy) => proxy.version)).to.deep.equal([4, 4, 6]);
        expect(result[1].tag).to.equal('sing-box Snell 5');
        expect(result[2].mode).to.equal('unshaped');
        expect(result[2]).to.not.have.property('quic_proxy_mode');
        expect(result[2]).to.not.have.property('obfs_mode');
        expect(errors).to.have.length(2);
        expect(errors[0]).to.include(
            'Platform sing-box does not support snell version 1',
        );
        expect(errors[1]).to.include(
            'Platform sing-box does not support snell version 4x',
        );
    });

    it('keeps legacy Snell versions when include-unsupported-proxy is enabled', function () {
        const proxies = [1, 2, 3, 4, 5, 6, '4x'].map((version) => ({
            type: 'snell',
            name: `sing-box Snell ${version}`,
            server: 'snell.example.com',
            port: 44046,
            psk: 'secret',
            version,
            _userkey: `user-${version}`,
            'quic-proxy-mode': version === 6 ? false : true,
            udp: true,
            reuse: true,
        }));

        const { result, errors } = captureErrors(() =>
            produceInternal('sing-box', proxies, {
                'include-unsupported-proxy': true,
            }),
        );

        expect(result.map((proxy) => proxy.version)).to.deep.equal([
            1, 2, 3, 4, 5, 6,
        ]);
        expect(
            result.find((proxy) => proxy.version === 1),
        ).to.not.have.property('network');
        expect(
            result.find((proxy) => proxy.version === 3),
        ).to.not.have.property('reuse');
        expect(result.find((proxy) => proxy.version === 4).reuse).to.equal(
            true,
        );
        expect(result.find((proxy) => proxy.version === 5).userkey).to.equal(
            'user-5',
        );
        expect(
            result.find((proxy) => proxy.version === 5),
        ).to.not.have.property('quic_proxy_mode');
        expect(
            result.find((proxy) => proxy.version === 6).quic_proxy_mode,
        ).to.equal(undefined);
        expect(errors).to.have.length(1);
        expect(errors[0]).to.include(
            'Platform sing-box does not support snell version 4x',
        );
    });

    it('exports parsed Surge Snell lines to sing-box Snell outbounds', function () {
        const [proxy] = ProxyUtils.parse(
            'Surge Snell = snell,surge-snell.example.com,443,psk=secret,version=5,obfs=http,obfs-host=obfs.example.com,obfs-uri=/snell,reuse=true,tfo=true,udp-relay=false,underlying-proxy=proxy-out',
        );

        const output = loadProducedJson('sing-box', proxy, {
            'include-unsupported-proxy': true,
        });

        expectSubset(output.outbounds[0], {
            tag: 'Surge Snell',
            type: 'snell',
            server: 'surge-snell.example.com',
            server_port: 443,
            psk: 'secret',
            version: 5,
            reuse: true,
            network: 'tcp',
            obfs_mode: 'http',
            obfs_host: 'obfs.example.com',
            tcp_fast_open: true,
            detour: 'proxy-out',
        });
        expect(output.outbounds[0]).to.not.have.property('obfs_uri');
    });

    it('exports Snell shadow-tls plugin form to sing-box chained outbounds', function () {
        const output = loadProducedJson(
            'sing-box',
            {
                type: 'snell',
                name: 'sing-box Snell ShadowTLS',
                server: 'snell.example.com',
                port: 44046,
                psk: 'secret',
                version: 4,
                udp: false,
                tfo: true,
                'fast-open': true,
                reuse: true,
                'dialer-proxy': 'proxy-out',
                'ip-version': 'v6-only',
                _dns_server: 'dns-out',
                plugin: 'shadow-tls',
                'plugin-opts': {
                    host: 'mask.example.com',
                    password: 'shadow-pass',
                    version: 3,
                },
                'obfs-opts': {
                    mode: 'http',
                    host: 'obfs.example.com',
                },
            },
            { 'include-unsupported-proxy': true },
        );

        expect(output.outbounds).to.have.length(2);
        expectSubset(output.outbounds[0], {
            tag: 'sing-box Snell ShadowTLS',
            type: 'snell',
            psk: 'secret',
            version: 4,
            reuse: true,
            network: 'tcp',
            obfs_mode: 'http',
            obfs_host: 'obfs.example.com',
            detour: 'sing-box Snell ShadowTLS_shadowtls',
        });
        expect(output.outbounds[0]).to.not.have.property('server');
        expect(output.outbounds[0]).to.not.have.property('server_port');
        expect(output.outbounds[0]).to.not.have.property('tcp_fast_open');
        expectSubset(output.outbounds[1], {
            tag: 'sing-box Snell ShadowTLS_shadowtls',
            type: 'shadowtls',
            server: 'snell.example.com',
            server_port: 44046,
            version: 3,
            password: 'shadow-pass',
            udp_fragment: true,
            tcp_fast_open: true,
            detour: 'proxy-out',
            tls: {
                enabled: true,
                server_name: 'mask.example.com',
            },
            domain_resolver: {
                server: 'dns-out',
                strategy: 'ipv6_only',
            },
        });
        expect(output.outbounds[1].tls).to.not.have.property('utls');
    });

    it('exports parsed Surge Snell shadow-tls lines to sing-box chained outbounds', function () {
        const [proxy] = ProxyUtils.parse(
            'Surge Snell ShadowTLS = snell,surge-snell.example.com,443,psk=secret,version=5,reuse=true,tfo=true,udp-relay=false,underlying-proxy=proxy-out,shadow-tls-password=shadow-pass,shadow-tls-sni=mask.example.com,shadow-tls-version=3',
        );

        const output = loadProducedJson('sing-box', proxy, {
            'include-unsupported-proxy': true,
        });

        expectSubset(output.outbounds[0], {
            tag: 'Surge Snell ShadowTLS',
            type: 'snell',
            psk: 'secret',
            version: 5,
            reuse: true,
            network: 'tcp',
            detour: 'Surge Snell ShadowTLS_shadowtls',
        });
        expectSubset(output.outbounds[1], {
            tag: 'Surge Snell ShadowTLS_shadowtls',
            type: 'shadowtls',
            server: 'surge-snell.example.com',
            server_port: 443,
            version: 3,
            password: 'shadow-pass',
            detour: 'proxy-out',
            tls: {
                server_name: 'mask.example.com',
            },
        });
    });

    it('exports parsed Surge Snell shadow-tls ALPN lines to sing-box chained outbounds', function () {
        const [proxy] = ProxyUtils.parse(
            'Surge Snell ShadowTLS ALPN = snell,surge-snell.example.com,443,psk=secret,version=5,alpn="h2,http/1.1",shadow-tls-password=shadow-pass,shadow-tls-sni=mask.example.com,shadow-tls-version=3',
        );

        const output = loadProducedJson('sing-box', proxy, {
            'include-unsupported-proxy': true,
        });

        expectSubset(output.outbounds[1], {
            tag: 'Surge Snell ShadowTLS ALPN_shadowtls',
            type: 'shadowtls',
            tls: {
                server_name: 'mask.example.com',
                alpn: ['h2', 'http/1.1'],
            },
        });
    });

    it('emits Mihomo Snell shadow-tls as obfs-opts mode shadow-tls', function () {
        const proxy = {
            type: 'snell',
            name: 'Mihomo Snell ShadowTLS',
            server: 'mihomo-snell.example.com',
            port: 443,
            psk: 'secret',
            version: 4,
            udp: false,
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: 'mask.example.com',
                password: 'shadow-pass',
                version: 2,
                alpn: ['h2', 'http/1.1'],
            },
        };

        const internal = produceInternal('Mihomo', proxy);
        const external = loadProducedYaml('Mihomo', proxy);

        expectSubset(internal[0], {
            type: 'snell',
            name: 'Mihomo Snell ShadowTLS',
            server: 'mihomo-snell.example.com',
            port: 443,
            psk: 'secret',
            version: 4,
            'obfs-opts': {
                mode: 'shadow-tls',
                host: 'mask.example.com',
                password: 'shadow-pass',
                version: 2,
                alpn: ['h2', 'http/1.1'],
            },
        });
        expect(internal[0]).to.not.have.property('plugin');
        expect(internal[0]).to.not.have.property('plugin-opts');
        expectSubset(external.proxies[0], {
            type: 'snell',
            name: 'Mihomo Snell ShadowTLS',
            'obfs-opts': {
                mode: 'shadow-tls',
                host: 'mask.example.com',
                password: 'shadow-pass',
                version: 2,
                alpn: ['h2', 'http/1.1'],
            },
        });
        expect(external.proxies[0]).to.not.have.property('plugin');
        expect(external.proxies[0]).to.not.have.property('plugin-opts');
    });

    it('normalizes and restores protocol-specific ShadowTLS fields', function () {
        const proxies = ProxyUtils.parse(`proxies:
  - name: VMess ShadowTLS
    type: vmess
    server: vmess.example.com
    port: 443
    uuid: ${UUID}
    cipher: auto
    tls: true
    servername: vmess-mask.example.com
    alpn: [h2, http/1.1]
    shadow-tls-opts: { password: vmess-shadow, version: 3 }
  - name: VLESS ShadowTLS
    type: vless
    server: vless.example.com
    port: 443
    uuid: ${UUID}
    tls: true
    servername: vless-mask.example.com
    alpn: [h2, http/1.1]
    shadow-tls-opts: { password: vless-shadow, version: 3 }
  - name: Trojan ShadowTLS
    type: trojan
    server: trojan.example.com
    port: 443
    password: secret
    sni: trojan-mask.example.com
    alpn: [h2, http/1.1]
    shadow-tls-opts: { password: trojan-shadow, version: 3 }
  - name: AnyTLS ShadowTLS
    type: anytls
    server: anytls.example.com
    port: 443
    password: secret
    sni: anytls-mask.example.com
    alpn: [h2, http/1.1]
    shadow-tls-opts: { password: anytls-shadow, version: 3 }`);

        for (const proxy of proxies) {
            expectSubset(proxy, {
                plugin: 'shadow-tls',
                'plugin-opts': {
                    host: `${proxy.type}-mask.example.com`,
                    password: `${proxy.type}-shadow`,
                    version: 3,
                    alpn: ['h2', 'http/1.1'],
                },
            });
            expect(proxy).to.not.have.property('shadow-tls-opts');
            expect(proxy).to.not.have.property('alpn');
        }

        for (const platform of ['Mihomo', 'Shadowrocket']) {
            const output = loadProducedYaml(platform, proxies).proxies;

            expect(output).to.have.length(4);
            for (const proxy of output) {
                expectSubset(proxy, {
                    'shadow-tls-opts': {
                        password: `${proxy.type}-shadow`,
                        version: 3,
                    },
                    alpn: ['h2', 'http/1.1'],
                });
                expect(proxy).to.not.have.property('plugin');
                expect(proxy).to.not.have.property('plugin-opts');
                if (['vmess', 'vless'].includes(proxy.type)) {
                    expect(proxy.servername).to.equal(
                        `${proxy.type}-mask.example.com`,
                    );
                    expect(proxy.tls).to.equal(true);
                } else {
                    expect(proxy.sni).to.equal(
                        `${proxy.type}-mask.example.com`,
                    );
                }
            }
        }
    });

    it('preserves explicitly disabled root ShadowTLS', function () {
        const proxies = ProxyUtils.parse(
            JSON.stringify({
                proxies: ['vmess', 'vless'].map((type) => ({
                    name: `${type} ShadowTLS Disabled`,
                    type,
                    server: `${type}.example.com`,
                    port: 443,
                    uuid: UUID,
                    ...(type === 'vmess' ? { cipher: 'auto' } : {}),
                    tls: false,
                    'shadow-tls-opts': {},
                })),
            }),
        );

        for (const platform of ['Mihomo', 'Shadowrocket']) {
            const output = loadProducedYaml(platform, proxies).proxies;

            for (const proxy of output) {
                expect(proxy.tls).to.equal(false);
                expect(proxy['shadow-tls-opts']).to.deep.equal({});
            }
        }
    });

    it('normalizes and restores VLESS XHTTP download ShadowTLS states', function () {
        const proxies = ProxyUtils.parse(`proxies:
  - name: XHTTP ShadowTLS Override
    type: vless
    server: upload.example.com
    port: 443
    uuid: ${UUID}
    tls: true
    servername: upload-mask.example.com
    network: xhttp
    shadow-tls-opts: { password: upload-pass, version: 3 }
    xhttp-opts:
      mode: stream-up
      download-settings:
        tls: true
        servername: download-mask.example.com
        alpn: [h2]
        shadow-tls-opts: { password: download-pass, version: 2 }
  - name: XHTTP ShadowTLS Inherit
    type: vless
    server: upload.example.com
    port: 443
    uuid: ${UUID}
    tls: true
    servername: upload-mask.example.com
    network: xhttp
    shadow-tls-opts: { password: upload-pass, version: 3 }
    xhttp-opts:
      mode: stream-up
      download-settings: { tls: true }
  - name: XHTTP ShadowTLS Disable
    type: vless
    server: upload.example.com
    port: 443
    uuid: ${UUID}
    tls: true
    servername: upload-mask.example.com
    network: xhttp
    shadow-tls-opts: { password: upload-pass, version: 3 }
    xhttp-opts:
      mode: stream-up
      download-settings: { tls: false, shadow-tls-opts: {} }`);
        const byName = Object.fromEntries(
            proxies.map((proxy) => [proxy.name, proxy]),
        );
        const override =
            byName['XHTTP ShadowTLS Override']['xhttp-opts'][
                'download-settings'
            ];
        expectSubset(override, {
            servername: 'download-mask.example.com',
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: 'download-mask.example.com',
                password: 'download-pass',
                version: 2,
                alpn: ['h2'],
            },
        });
        expect(override).to.not.have.property('shadow-tls-opts');
        expect(override).to.not.have.property('alpn');

        const inherit =
            byName['XHTTP ShadowTLS Inherit']['xhttp-opts'][
                'download-settings'
            ];
        expect(inherit).to.not.have.property('plugin');
        expect(inherit).to.not.have.property('shadow-tls-opts');

        const disabled =
            byName['XHTTP ShadowTLS Disable']['xhttp-opts'][
                'download-settings'
            ];
        expect(disabled.plugin).to.equal('shadow-tls');
        expect(disabled.tls).to.equal(false);

        for (const platform of ['Mihomo', 'Shadowrocket']) {
            const output = Object.fromEntries(
                loadProducedYaml(platform, proxies).proxies.map((proxy) => [
                    proxy.name,
                    proxy,
                ]),
            );
            const outputOverride =
                output['XHTTP ShadowTLS Override']['xhttp-opts'][
                    'download-settings'
                ];
            expectSubset(outputOverride, {
                tls: true,
                servername: 'download-mask.example.com',
                alpn: ['h2'],
                'shadow-tls-opts': {
                    password: 'download-pass',
                    version: 2,
                },
            });
            expect(outputOverride).to.not.have.property('plugin');
            expect(
                output['XHTTP ShadowTLS Inherit']['xhttp-opts'][
                    'download-settings'
                ],
            ).to.not.have.property('shadow-tls-opts');
            const outputDisabled =
                output['XHTTP ShadowTLS Disable']['xhttp-opts'][
                    'download-settings'
                ];
            expect(outputDisabled.tls).to.equal(false);
            expect(outputDisabled['shadow-tls-opts']).to.deep.equal({});
            expect(outputDisabled).to.not.have.property('plugin');
        }
    });

    it('keeps default and filters unsupported VLESS XHTTP download ShadowTLS versions for Mihomo', function () {
        const proxies = ProxyUtils.parse(`proxies:
  - name: XHTTP ShadowTLS Default Version
    type: vless
    server: upload.example.com
    port: 443
    uuid: ${UUID}
    network: xhttp
    xhttp-opts:
      mode: stream-up
      download-settings:
        tls: true
        shadow-tls-opts: { password: download-pass, version: 0 }
  - name: XHTTP ShadowTLS Invalid Version
    type: vless
    server: upload.example.com
    port: 443
    uuid: ${UUID}
    network: xhttp
    xhttp-opts:
      mode: stream-up
      download-settings:
        tls: true
        shadow-tls-opts: { password: download-pass, version: 4 }`);

        const output = loadProducedYaml('Mihomo', proxies).proxies;

        expect(output.map((proxy) => proxy.name)).to.deep.equal([
            'XHTTP ShadowTLS Default Version',
        ]);
        expect(
            output[0]['xhttp-opts']['download-settings']['shadow-tls-opts']
                .version,
        ).to.equal(0);
    });

    it('filters Mihomo Snell shadow-tls when obfs also exists', function () {
        const proxy = {
            type: 'snell',
            name: 'Mihomo Snell ShadowTLS With Obfs',
            server: 'mihomo-snell.example.com',
            port: 443,
            psk: 'secret',
            version: 4,
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: 'mask.example.com',
                password: 'shadow-pass',
                version: 2,
            },
            'obfs-opts': {
                mode: 'http',
                host: 'obfs.example.com',
            },
        };

        const { result: internal, errors } = captureErrors(() =>
            produceInternal('Mihomo', proxy),
        );
        const { result: external, errors: externalErrors } = captureErrors(() =>
            loadProducedYaml('Mihomo', proxy),
        );

        expect(errors).to.deep.equal([
            'Platform Mihomo does not support Snell shadow-tls with obfs for proxy Mihomo Snell ShadowTLS With Obfs. Proxy has been filtered.',
        ]);
        expect(externalErrors).to.deep.equal(errors);
        expect(internal).to.have.length(0);
        expect(external).to.deep.equal({ proxies: null });
    });

    it('exports Mihomo-style Snell obfs shadow-tls objects to sing-box chained outbounds', function () {
        const [proxy] = ProxyUtils.parse(`proxies:
  - name: Mihomo Snell ShadowTLS
    type: snell
    server: mihomo-snell.example.com
    port: 443
    psk: secret
    version: 4
    udp: false
    obfs-opts:
      mode: shadow-tls
      host: mask.example.com
      password: shadow-pass
      version: 2
      alpn:
        - h2
        - http/1.1`);

        const output = loadProducedJson('sing-box', proxy, {
            'include-unsupported-proxy': true,
        });

        expectSubset(output.outbounds[0], {
            tag: 'Mihomo Snell ShadowTLS',
            type: 'snell',
            psk: 'secret',
            version: 4,
            network: 'tcp',
            detour: 'Mihomo Snell ShadowTLS_shadowtls',
        });
        expectSubset(output.outbounds[1], {
            tag: 'Mihomo Snell ShadowTLS_shadowtls',
            type: 'shadowtls',
            server: 'mihomo-snell.example.com',
            server_port: 443,
            version: 2,
            password: 'shadow-pass',
            tls: {
                server_name: 'mask.example.com',
                alpn: ['h2', 'http/1.1'],
            },
        });
    });

    it('exports Shadowsocks shadow-tls plugin TLS options to sing-box', function () {
        const [proxy] = ProxyUtils.parse(`proxies:
  - name: SS ShadowTLS ALPN
    type: ss
    server: ss.example.com
    port: 443
    cipher: chacha20-ietf-poly1305
    password: password
    plugin: shadow-tls
    client-fingerprint: chrome
    skip-cert-verify: true
    name-cert-verify: verify.example.com
    plugin-opts:
      host: cloud.tencent.com
      password: shadow_tls_password
      version: 2
      alpn:
        - h2
        - http/1.1`);

        const output = loadProducedJson('sing-box', proxy, {
            'include-unsupported-proxy': true,
        });

        expect(output.outbounds).to.have.length(2);
        expectSubset(output.outbounds[0], {
            tag: 'SS ShadowTLS ALPN',
            type: 'shadowsocks',
            method: 'chacha20-ietf-poly1305',
            password: 'password',
            detour: 'SS ShadowTLS ALPN_shadowtls',
        });
        expectSubset(output.outbounds[1], {
            tag: 'SS ShadowTLS ALPN_shadowtls',
            type: 'shadowtls',
            server: 'ss.example.com',
            server_port: 443,
            version: 2,
            password: 'shadow_tls_password',
            tls: {
                enabled: true,
                server_name: 'cloud.tencent.com',
                insecure: true,
                certificate_server_name: 'verify.example.com',
                alpn: ['h2', 'http/1.1'],
                utls: {
                    enabled: true,
                    fingerprint: 'chrome',
                },
            },
        });
    });

    it('exports stream protocols with ShadowTLS as sing-box chained outbounds', function () {
        const proxies = [
            {
                type: 'vmess',
                uuid: UUID,
                cipher: 'auto',
                tls: true,
            },
            {
                type: 'vless',
                uuid: UUID,
                tls: true,
            },
            {
                type: 'trojan',
                password: 'secret',
            },
        ].map((proxy) => ({
            ...proxy,
            name: `${proxy.type} ShadowTLS`,
            server: `${proxy.type}.example.com`,
            port: 443,
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: `${proxy.type}-mask.example.com`,
                password: `${proxy.type}-shadow`,
                version: 3,
                alpn: ['h2', 'http/1.1'],
            },
        }));

        const output = loadProducedJson('sing-box', proxies, {
            'include-unsupported-proxy': true,
        });

        expect(output.outbounds).to.have.length(6);
        expect(output.outbounds.map((item) => item.tag)).to.deep.equal(
            proxies.flatMap((proxy) => [proxy.name, `${proxy.name}_shadowtls`]),
        );
        for (const proxy of proxies) {
            const outbound = output.outbounds.find(
                (item) => item.tag === proxy.name,
            );
            const shadowtls = output.outbounds.find(
                (item) => item.tag === `${proxy.name}_shadowtls`,
            );

            expectSubset(outbound, {
                type: proxy.type,
                server: proxy.server,
                server_port: proxy.port,
                detour: `${proxy.name}_shadowtls`,
            });
            expect(outbound).to.not.have.property('tls');
            expectSubset(shadowtls, {
                type: 'shadowtls',
                server: proxy.server,
                server_port: proxy.port,
                version: 3,
                password: `${proxy.type}-shadow`,
                tls: {
                    enabled: true,
                    server_name: `${proxy.type}-mask.example.com`,
                    alpn: ['h2', 'http/1.1'],
                },
            });
        }
    });

    it('preserves stream transports on sing-box ShadowTLS chains', function () {
        const proxies = [
            {
                type: 'vmess',
                uuid: UUID,
                cipher: 'auto',
                network: 'ws',
                'ws-opts': {
                    path: '/ws',
                    headers: { Host: 'ws-target.example.com' },
                },
            },
            {
                type: 'vless',
                uuid: UUID,
                network: 'http',
                'http-opts': {
                    path: ['/http'],
                    headers: { Host: ['http-target.example.com'] },
                },
            },
            {
                type: 'trojan',
                password: 'secret',
                network: 'grpc',
                'grpc-opts': { 'grpc-service-name': 'trojan-service' },
            },
        ].map((proxy) => ({
            ...proxy,
            name: `${proxy.type} ShadowTLS Transport`,
            server: `${proxy.type}-transport.example.com`,
            port: 443,
            tls: true,
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: `${proxy.type}-mask.example.com`,
                password: 'shadow-password',
                version: 2,
            },
        }));

        const output = loadProducedJson('sing-box', proxies);
        const findOutbound = (type) =>
            output.outbounds.find(
                (item) => item.tag === `${type} ShadowTLS Transport`,
            );

        expectSubset(findOutbound('vmess'), {
            server: 'vmess-transport.example.com',
            server_port: 443,
            transport: {
                type: 'ws',
                path: '/ws',
                headers: { Host: 'ws-target.example.com' },
            },
        });
        expectSubset(findOutbound('vless'), {
            server: 'vless-transport.example.com',
            server_port: 443,
            transport: {
                type: 'http',
                path: '/http',
                host: 'http-target.example.com',
            },
        });
        expectSubset(findOutbound('trojan'), {
            server: 'trojan-transport.example.com',
            server_port: 443,
            transport: {
                type: 'grpc',
                service_name: 'trojan-service',
            },
        });
    });

    describe('Loon Trojan gRPC exports', function () {
        const input = [
            'Trojan TLS=Trojan,tls.example.com,443,"secret",transport=grpc,grpc-service-name=secure,sni=sni.example.com',
            'Trojan h2c=Trojan,h2c.example.com,8080,"secret",transport=grpc,grpc-service-name=plain,over-tls=false',
        ].join('\n');

        for (const target of ['Clash', 'Mihomo']) {
            it(`filters h2c and keeps TLS in ${target} by default`, function () {
                const proxies = ProxyUtils.parse(input);
                const { result, errors } = captureErrors(() =>
                    loadProducedYaml(target, proxies),
                );
                expect(result.proxies).to.have.length(1);
                expectSubset(result.proxies[0], {
                    name: 'Trojan TLS',
                    type: 'trojan',
                    network: 'grpc',
                    sni: 'sni.example.com',
                    'grpc-opts': { 'grpc-service-name': 'secure' },
                });
                expect(result.proxies[0]).not.to.have.property('tls');
                expect(errors).to.have.length(1);
                expect(errors[0]).to.include('Trojan gRPC over h2c');
                expect(errors[0]).to.include('Trojan h2c');
            });

            it(`exports h2c with tls false when unsupported ${target} proxies are included`, function () {
                const proxies = ProxyUtils.parse(input);
                const { result, errors } = captureErrors(() =>
                    loadProducedYaml(target, proxies, {
                        'include-unsupported-proxy': true,
                    }),
                );
                expect(result.proxies).to.have.length(2);
                expectSubset(result.proxies[1], {
                    name: 'Trojan h2c',
                    type: 'trojan',
                    network: 'grpc',
                    tls: false,
                    'grpc-opts': { 'grpc-service-name': 'plain' },
                });
                expect(errors).to.be.empty;
            });
        }

        it('preserves h2c and TLS in sing-box', function () {
            const { outbounds } = loadProducedJson(
                'sing-box',
                ProxyUtils.parse(input),
            );
            expect(outbounds).to.have.length(2);
            const [secure, cleartext] = outbounds;
            expectSubset(secure, {
                tag: 'Trojan TLS',
                type: 'trojan',
                tls: { enabled: true, server_name: 'sni.example.com' },
                transport: { type: 'grpc', service_name: 'secure' },
            });
            expectSubset(cleartext, {
                tag: 'Trojan h2c',
                type: 'trojan',
                transport: { type: 'grpc', service_name: 'plain' },
            });
            expect(cleartext).not.to.have.property('tls');
        });
    });

    it('normalizes active stream ShadowTLS versions without enabling empty configs', function () {
        const proxies = [
            {
                type: 'vmess',
                name: 'VMess ShadowTLS Default Version',
                uuid: UUID,
                cipher: 'auto',
                'plugin-opts': {
                    host: 'vmess-mask.example.com',
                    password: 'shadow-password',
                },
            },
            {
                type: 'vless',
                name: 'VLESS ShadowTLS Zero Version',
                uuid: UUID,
                'plugin-opts': {
                    host: 'vless-mask.example.com',
                    password: 'shadow-password',
                    version: 0,
                },
            },
            {
                type: 'trojan',
                name: 'Trojan ShadowTLS String Version',
                password: 'secret',
                'plugin-opts': {
                    host: 'trojan-mask.example.com',
                    password: 'shadow-password',
                    version: '1',
                },
            },
            {
                type: 'vmess',
                name: 'VMess ShadowTLS Host Only',
                uuid: UUID,
                cipher: 'auto',
                'plugin-opts': { host: 'host-only.example.com' },
            },
            {
                type: 'vless',
                name: 'VLESS ShadowTLS Empty Zero',
                uuid: UUID,
                'plugin-opts': {
                    host: 'empty-zero.example.com',
                    password: '',
                    version: 0,
                },
            },
        ].map((proxy) => ({
            ...proxy,
            server: `${proxy.type}-version.example.com`,
            port: 443,
            tls: true,
            plugin: 'shadow-tls',
        }));

        const output = loadProducedJson('sing-box', proxies);
        const findOutbound = (tag) =>
            output.outbounds.find((item) => item.tag === tag);

        expect(
            findOutbound('VMess ShadowTLS Default Version_shadowtls').version,
        ).to.equal(2);
        expect(
            findOutbound('VLESS ShadowTLS Zero Version_shadowtls').version,
        ).to.equal(2);
        expect(
            findOutbound('Trojan ShadowTLS String Version_shadowtls').version,
        ).to.equal(1);
        for (const tag of [
            'VMess ShadowTLS Host Only',
            'VLESS ShadowTLS Empty Zero',
        ]) {
            expect(findOutbound(tag)).to.not.have.property('detour');
            expect(findOutbound(`${tag}_shadowtls`)).to.equal(undefined);
        }
    });

    it('filters invalid stream ShadowTLS versions atomically', function () {
        const cases = [
            ['vmess', 'fractional', 1.5],
            ['vless', 'out of range', 4],
            ['trojan', 'non numeric', 'latest'],
        ];
        const proxies = cases.map(([type, label, version]) => ({
            type,
            name: `${type} ShadowTLS ${label}`,
            server: `${type}-invalid.example.com`,
            port: 443,
            uuid: UUID,
            cipher: 'auto',
            password: 'secret',
            tls: true,
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: `${type}-mask.example.com`,
                password: 'shadow-password',
                version,
            },
        }));

        const { result, errors } = captureErrors(() =>
            loadProducedJson('sing-box', proxies),
        );

        expect(result.outbounds).to.deep.equal([]);
        expect(errors).to.deep.equal(
            cases.map(
                ([type, label, version]) =>
                    `Platform sing-box does not support shadow-tls version ${version} for proxy ${type} ShadowTLS ${label}`,
            ),
        );
    });

    it('filters unsupported stream ShadowTLS chains atomically', function () {
        const proxies = [
            {
                type: 'vmess',
                name: 'VMess ShadowTLS H2',
                network: 'h2',
            },
            {
                type: 'vless',
                name: 'VLESS ShadowTLS H2',
                network: 'h2',
            },
            {
                type: 'vless',
                name: 'VLESS ShadowTLS Vision',
                flow: 'xtls-rprx-vision',
            },
            {
                type: 'vless',
                name: 'VLESS ShadowTLS Reality',
                'reality-opts': {
                    'public-key': 'fake-public-key',
                    'short-id': '01',
                },
            },
        ].map((proxy) => ({
            ...proxy,
            server: `${proxy.type}-unsupported.example.com`,
            port: 443,
            uuid: UUID,
            cipher: 'auto',
            tls: true,
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: `${proxy.type}-mask.example.com`,
                password: 'shadow-password',
                version: 2,
            },
        }));

        const { result, errors } = captureErrors(() =>
            loadProducedJson('sing-box', proxies),
        );

        expect(result.outbounds).to.deep.equal([]);
        expect(errors).to.deep.equal([
            'Platform sing-box cannot chain ShadowTLS with network h2 for proxy VMess ShadowTLS H2',
            'Platform sing-box cannot chain ShadowTLS with network h2 for proxy VLESS ShadowTLS H2',
            'Platform sing-box cannot chain ShadowTLS with flow xtls-rprx-vision for proxy VLESS ShadowTLS Vision',
            'Platform sing-box cannot chain ShadowTLS with Reality for proxy VLESS ShadowTLS Reality',
        ]);
    });

    it('does not silently drop ShadowTLS from sing-box AnyTLS output', function () {
        const proxy = {
            type: 'anytls',
            name: 'AnyTLS ShadowTLS',
            server: 'anytls.example.com',
            port: 443,
            password: 'secret',
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: 'anytls-mask.example.com',
                password: 'anytls-shadow',
                version: 3,
            },
        };

        const { result, errors } = captureErrors(() =>
            loadProducedJson('sing-box', proxy, {
                'include-unsupported-proxy': true,
            }),
        );

        expect(result.outbounds).to.deep.equal([]);
        expect(errors).to.deep.equal([
            'Platform sing-box cannot replace AnyTLS TLS with ShadowTLS',
        ]);
    });

    it('does not emit sing-box ShadowTLS uTLS without client fingerprint', function () {
        const [proxy] = ProxyUtils.parse(`proxies:
  - name: SS ShadowTLS No Fingerprint
    type: ss
    server: ss.example.com
    port: 443
    cipher: 2022-blake3-aes-128-gcm
    password: password
    udp-over-tcp: true
    udp-over-tcp-version: 2
    plugin: shadow-tls
    plugin-opts:
      host: gateway.icloud.com
      password: shadow_tls_password
      version: 3`);

        const output = loadProducedJson('sing-box', proxy);
        const shadowtls = output.outbounds.find(
            (item) => item.tag === 'SS ShadowTLS No Fingerprint_shadowtls',
        );

        expectSubset(shadowtls, {
            tls: {
                enabled: true,
                server_name: 'gateway.icloud.com',
            },
        });
        expect(shadowtls.tls).to.not.have.property('utls');
    });

    it('omits unsupported sing-box ShadowTLS uTLS fingerprints', function () {
        const [proxy] = ProxyUtils.parse(`proxies:
  - name: SS ShadowTLS Unsupported Fingerprint
    type: ss
    server: ss.example.com
    port: 443
    cipher: chacha20-ietf-poly1305
    password: password
    plugin: shadow-tls
    client-fingerprint: chrome120
    plugin-opts:
      host: cloud.tencent.com
      password: shadow_tls_password
      version: 2`);

        const output = loadProducedJson('sing-box', proxy);
        const shadowtls = output.outbounds.find(
            (item) =>
                item.tag === 'SS ShadowTLS Unsupported Fingerprint_shadowtls',
        );

        expectSubset(shadowtls, {
            tls: {
                enabled: true,
                server_name: 'cloud.tencent.com',
            },
        });
        expect(shadowtls.tls).to.not.have.property('utls');
    });

    it('keeps supported shadow-tls versions and protocols for Mihomo', function () {
        const buildShadowTlsProxy = (name, version) => ({
            type: 'ss',
            name,
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: 'mask.example.com',
                password: 'shadow-pass',
                version,
            },
        });
        const proxies = [
            buildShadowTlsProxy('SS ShadowTLS Invalid Version 0', 0),
            buildShadowTlsProxy('ShadowTLS 1', 1),
            {
                type: 'ss',
                name: 'ShadowTLS 2',
                server: 'ss.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password: 'secret',
                plugin: 'shadow-tls',
                'plugin-opts': {
                    host: 'mask.example.com',
                    password: 'shadow-pass',
                    version: 2,
                },
            },
            buildShadowTlsProxy('ShadowTLS 3', 3),
            buildShadowTlsProxy('ShadowTLS 4', 4),
            {
                type: 'vmess',
                name: 'VMess ShadowTLS Default Version',
                server: 'vmess.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                plugin: 'shadow-tls',
                'plugin-opts': {
                    host: 'mask.example.com',
                    password: 'shadow-pass',
                    version: 0,
                },
            },
            {
                type: 'vmess',
                name: 'VMess ShadowTLS Invalid Version',
                server: 'vmess.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                plugin: 'shadow-tls',
                'plugin-opts': {
                    host: 'mask.example.com',
                    password: 'shadow-pass',
                    version: 4,
                },
            },
        ];

        const internal = produceInternal('Mihomo', proxies);
        const external = loadProducedYaml('Mihomo', proxies);

        expect(internal.map((proxy) => proxy.name)).to.deep.equal([
            'ShadowTLS 1',
            'ShadowTLS 2',
            'ShadowTLS 3',
            'VMess ShadowTLS Default Version',
        ]);
        expect(
            internal
                .filter((proxy) => proxy.type === 'ss')
                .map((proxy) => proxy['plugin-opts'].version),
        ).to.deep.equal([1, 2, 3]);
        expect(external.proxies.map((proxy) => proxy.name)).to.deep.equal([
            'ShadowTLS 1',
            'ShadowTLS 2',
            'ShadowTLS 3',
            'VMess ShadowTLS Default Version',
        ]);
        expect(
            external.proxies.find((proxy) => proxy.type === 'vmess')[
                'shadow-tls-opts'
            ].version,
        ).to.equal(0);
    });

    it('keeps only supported shadowsocks v2ray-plugin modes for Shadowrocket by default', function () {
        const buildProxy = (name, mode) => ({
            type: 'ss',
            name,
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'v2ray-plugin',
            'plugin-opts': {
                mode,
                host: 'cdn.example.com',
                path: '/socket',
                tls: true,
            },
        });

        const proxies = [
            buildProxy('WS', 'websocket'),
            buildProxy('QUIC', 'quic'),
            buildProxy('HTTP2', 'http2'),
            buildProxy('MKCP', 'mkcp'),
            buildProxy('GRPC', 'grpc'),
            buildProxy('TLS', 'tls'),
        ];

        const internal = produceInternal('Shadowrocket', proxies);
        const external = loadProducedYaml('Shadowrocket', proxies, {
            'include-unsupported-proxy': true,
        });

        expect(internal.map((proxy) => proxy.name)).to.deep.equal([
            'WS',
            'QUIC',
            'HTTP2',
            'MKCP',
            'GRPC',
        ]);
        expect(external.proxies.map((proxy) => proxy.name)).to.deep.equal([
            'WS',
            'QUIC',
            'HTTP2',
            'MKCP',
            'GRPC',
            'TLS',
        ]);
    });

    it('adds Clash.Meta reality defaults and preserves websocket early data', function () {
        const proxy = {
            type: 'vless',
            name: 'Reality',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            flow: 'xtls-rprx-vision',
            network: 'ws',
            'ws-opts': {
                path: '/ws?a=1&ed=2048&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
            },
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
        };

        const internal = produceInternal('ClashMeta', proxy)[0];
        const external = loadProducedYaml('ClashMeta', proxy);

        expectSubset(internal, {
            type: 'vless',
            name: 'Reality',
            'client-fingerprint': 'chrome',
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
            'ws-opts': {
                path: '/ws?a=1&b=2',
                'early-data-header-name': 'Sec-WebSocket-Protocol',
                'max-early-data': 2048,
            },
        });
        expectSubset(external.proxies[0], {
            type: 'vless',
            name: 'Reality',
            'client-fingerprint': 'chrome',
        });
    });

    it('normalizes websocket early data query params for Stash and Shadowrocket', function () {
        const proxy = {
            type: 'vmess',
            name: 'WS Early Query',
            server: 'vmess.example.com',
            port: 443,
            uuid: UUID,
            cipher: 'auto',
            alterId: 0,
            network: 'ws',
            'ws-opts': {
                path: '/ws?a=1&ed=2048&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
            },
        };

        for (const platform of ['Stash', 'Shadowrocket']) {
            const internal = produceInternal(platform, proxy)[0];
            expectSubset(internal, {
                name: 'WS Early Query',
                'ws-opts': {
                    path: '/ws?a=1&b=2',
                    'early-data-header-name': 'Sec-WebSocket-Protocol',
                    'max-early-data': 2048,
                },
            });
        }
    });

    it('leaves unsafe websocket early data query params untouched', function () {
        const proxy = {
            type: 'vmess',
            name: 'WS Unsafe Early Query',
            server: 'vmess.example.com',
            port: 443,
            uuid: UUID,
            cipher: 'auto',
            alterId: 0,
            network: 'ws',
            'ws-opts': {
                path: '/ws?a=1&ed=999999999999999999999&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
            },
        };

        const wsOpts = produceInternal('Clash', proxy)[0]['ws-opts'];

        expect(wsOpts.path).to.equal('/ws?a=1&ed=999999999999999999999&b=2');
        expect(wsOpts).to.not.have.property('early-data-header-name');
        expect(wsOpts).to.not.have.property('max-early-data');
    });

    it('keeps explicit websocket early data fields over stale path query values', function () {
        const proxy = {
            type: 'vmess',
            name: 'WS Explicit Early Fields',
            server: 'vmess.example.com',
            port: 443,
            uuid: UUID,
            cipher: 'auto',
            alterId: 0,
            network: 'ws',
            'ws-opts': {
                path: '/ws?a=1&ed=2048&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
                'max-early-data': 4096,
                'early-data-header-name': 'X-Data',
            },
        };

        for (const platform of [
            'Clash',
            'ClashMeta',
            'Stash',
            'Shadowrocket',
        ]) {
            const wsOpts = loadProducedYaml(platform, proxy).proxies[0][
                'ws-opts'
            ];

            expect(wsOpts.path, platform).to.equal('/ws?a=1&b=2');
            expect(wsOpts['max-early-data'], platform).to.equal(4096);
            expect(wsOpts['early-data-header-name'], platform).to.equal(
                'X-Data',
            );
        }
    });

    it('normalizes httpupgrade path early data as httpupgrade metadata', function () {
        const proxy = {
            type: 'vmess',
            name: 'HTTPUpgrade Early Query',
            server: 'vmess.example.com',
            port: 443,
            uuid: UUID,
            cipher: 'auto',
            alterId: 0,
            network: 'ws',
            'ws-opts': {
                path: '/upgrade?a=1&ed=2048&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
                'v2ray-http-upgrade': true,
            },
        };

        for (const platform of [
            'Clash',
            'ClashMeta',
            'Stash',
            'Shadowrocket',
        ]) {
            const wsOpts = produceInternal(platform, proxy, {
                'include-unsupported-proxy': true,
            })[0]['ws-opts'];

            expect(wsOpts.path).to.equal('/upgrade?a=1&b=2');
            expect(wsOpts['v2ray-http-upgrade']).to.equal(true);
            expect(wsOpts['v2ray-http-upgrade-fast-open']).to.equal(true);
            expect(wsOpts['_v2ray-http-upgrade-ed']).to.equal('2048');
            expect(wsOpts).to.not.have.property('early-data-header-name');
            expect(wsOpts).to.not.have.property('max-early-data');

            const externalWsOpts = loadProducedYaml(platform, proxy, {
                'include-unsupported-proxy': true,
            }).proxies[0]['ws-opts'];
            expect(externalWsOpts.path).to.equal('/upgrade?a=1&b=2');
            expect(externalWsOpts['v2ray-http-upgrade-fast-open']).to.equal(
                true,
            );
            expect(externalWsOpts).to.not.have.property(
                '_v2ray-http-upgrade-ed',
            );
        }
    });

    it('keeps explicit httpupgrade early data over stale path query values', function () {
        const proxy = {
            type: 'vmess',
            name: 'HTTPUpgrade Explicit Early',
            server: 'vmess.example.com',
            port: 443,
            uuid: UUID,
            cipher: 'auto',
            alterId: 0,
            network: 'ws',
            'ws-opts': {
                path: '/upgrade?a=1&ed=1024&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
                'v2ray-http-upgrade': true,
                'v2ray-http-upgrade-fast-open': true,
                '_v2ray-http-upgrade-ed': '4096',
            },
        };

        for (const platform of [
            'Clash',
            'ClashMeta',
            'Stash',
            'Shadowrocket',
        ]) {
            const wsOpts = produceInternal(platform, proxy, {
                'include-unsupported-proxy': true,
            })[0]['ws-opts'];

            expect(wsOpts.path, platform).to.equal('/upgrade?a=1&b=2');
            expect(wsOpts['_v2ray-http-upgrade-ed'], platform).to.equal('4096');
        }
    });

    it('does not emit websocket early data fields for httpupgrade transports', function () {
        const directProxy = {
            type: 'vmess',
            name: 'HTTPUpgrade Legacy Fields',
            server: 'vmess.example.com',
            port: 443,
            uuid: UUID,
            cipher: 'auto',
            alterId: 0,
            network: 'ws',
            'ws-opts': {
                path: '/upgrade',
                headers: {
                    Host: 'cdn.example.com',
                },
                'v2ray-http-upgrade': true,
                'v2ray-http-upgrade-fast-open': true,
                'max-early-data': 1024,
                'early-data-header-name': 'X-Upgrade',
            },
        };
        const directProxyWithoutPath = {
            type: 'vmess',
            name: 'HTTPUpgrade Legacy Fields Without Path',
            server: 'vmess.example.com',
            port: 443,
            uuid: UUID,
            cipher: 'auto',
            alterId: 0,
            network: 'ws',
            'ws-opts': {
                headers: {
                    Host: 'cdn.example.com',
                },
                'v2ray-http-upgrade': true,
                'v2ray-http-upgrade-fast-open': true,
                'max-early-data': 2048,
                'early-data-header-name': 'X-Upgrade',
            },
        };
        const parsedVlessProxy = ProxyUtils.parse(
            `vless://${UUID}@vless-upgrade.example.com:443?type=httpupgrade&host=upgrade.example.com&path=%2Fupgrade&ed=1024&eh=X-Upgrade#VLESS%20Upgrade`,
        )[0];

        for (const proxy of [
            directProxy,
            directProxyWithoutPath,
            parsedVlessProxy,
        ]) {
            for (const platform of [
                'Clash',
                'ClashMeta',
                'Stash',
                'Shadowrocket',
            ]) {
                const externalWsOpts = loadProducedYaml(platform, proxy, {
                    'include-unsupported-proxy': true,
                }).proxies[0]['ws-opts'];

                expect(externalWsOpts['v2ray-http-upgrade']).to.equal(true);
                expect(externalWsOpts).to.not.have.property(
                    'early-data-header-name',
                );
                expect(externalWsOpts).to.not.have.property('max-early-data');
                expect(externalWsOpts).to.not.have.property(
                    '_v2ray-http-upgrade-ed',
                );
            }
        }
    });

    it('emits Mihomo VLESS xhttp proxies and preserves xhttp options', function () {
        const proxy = {
            type: 'vless',
            name: 'XHTTP',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                headers: {
                    Host: 'cdn.example.com',
                },
                mode: 'stream-up',
                'no-grpc-header': true,
                'x-padding-bytes': '64-128',
                'sc-min-posts-interval-ms': 300,
                'session-table': 'Base62',
                'session-length': '16-32',
            },
        };

        const internal = produceInternal('Mihomo', proxy);
        const external = loadProducedYaml('Mihomo', proxy);

        expect(internal).to.have.length(1);
        expect(external.proxies).to.have.length(1);
        expectSubset(internal[0], {
            type: 'vless',
            name: 'XHTTP',
            network: 'xhttp',
            servername: 'sni.example.com',
            'xhttp-opts': {
                path: '/xhttp',
                headers: {
                    Host: 'cdn.example.com',
                },
                mode: 'stream-up',
                'no-grpc-header': true,
                'x-padding-bytes': '64-128',
                'sc-min-posts-interval-ms': 300,
                'session-table': 'Base62',
                'session-length': '16-32',
            },
        });
        expectSubset(external.proxies[0], {
            type: 'vless',
            name: 'XHTTP',
            network: 'xhttp',
            servername: 'sni.example.com',
            'xhttp-opts': {
                'sc-min-posts-interval-ms': 300,
                'session-table': 'Base62',
                'session-length': '16-32',
            },
        });
    });

    it('warns when Mihomo ECH sidecar DNS fields are exported', function () {
        const proxy = {
            type: 'vless',
            name: 'Mihomo ECH DNS',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            'ech-opts': {
                enable: true,
                _dns: 'https://1.1.1.1/dns-query',
                'query-server-name': 'ech.example.com',
            },
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    'ech-opts': {
                        enable: true,
                        _dns: 'https://dns.example.com/dns-query',
                        'query-server-name': 'download-ech.example.com',
                    },
                },
            },
        };

        const { result: external, warnings } = captureWarns(() =>
            loadProducedYaml('Mihomo', proxy),
        );

        expect(external.proxies).to.have.length(1);
        expect(warnings).to.have.length(2);
        expect(warnings[0]).to.include(
            'mihomo 不支持在 ech-opts 中配置 ECH DNS',
        );
        expect(warnings[0]).to.include(
            'dns["nameserver-policy"]["ech.example.com"] = ["https://1.1.1.1/dns-query"]',
        );
        expect(warnings[1]).to.include(
            'dns["nameserver-policy"]["download-ech.example.com"] = ["https://dns.example.com/dns-query"]',
        );
    });

    it('emits Mihomo VLESS xhttp download settings with scMinPostsIntervalMs', function () {
        const proxy = {
            type: 'vless',
            name: 'XHTTP Download',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                headers: {
                    Host: 'cdn.example.com',
                },
                mode: 'stream-up',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    servername: 'download-sni.example.com',
                    path: '/download',
                    host: 'download-host.example.com',
                    'sc-min-posts-interval-ms': 300,
                    'session-table': 'Base62',
                    'session-length': '8-12',
                    'reuse-settings': {
                        'max-connections': '8',
                        'h-max-reusable-secs': '900',
                    },
                },
            },
        };

        const internal = produceInternal('Mihomo', proxy);
        const external = loadProducedYaml('Mihomo', proxy);

        expect(internal).to.have.length(1);
        expect(external.proxies).to.have.length(1);
        expectSubset(internal[0], {
            type: 'vless',
            name: 'XHTTP Download',
            network: 'xhttp',
            servername: 'sni.example.com',
            'xhttp-opts': {
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    servername: 'download-sni.example.com',
                    path: '/download',
                    host: 'download-host.example.com',
                    'sc-min-posts-interval-ms': 300,
                    'session-table': 'Base62',
                    'session-length': '8-12',
                    'reuse-settings': {
                        'max-connections': '8',
                        'h-max-reusable-secs': '900',
                    },
                },
            },
        });
        expectSubset(external.proxies[0], {
            type: 'vless',
            name: 'XHTTP Download',
            network: 'xhttp',
            servername: 'sni.example.com',
            'xhttp-opts': {
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    servername: 'download-sni.example.com',
                    path: '/download',
                    host: 'download-host.example.com',
                    'sc-min-posts-interval-ms': 300,
                    'session-table': 'Base62',
                    'session-length': '8-12',
                    'reuse-settings': {
                        'max-connections': '8',
                        'h-max-reusable-secs': '900',
                    },
                },
            },
        });
    });

    it('skips Mihomo VLESS xhttp stream-one proxies when download-settings are present', function () {
        const proxy = {
            type: 'vless',
            name: 'XHTTP Stream One Download',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                headers: {
                    Host: 'cdn.example.com',
                },
                mode: 'stream-one',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    path: '/download',
                },
            },
        };

        const internal = produceInternal('Mihomo', proxy);
        const external = ProxyUtils.produce([proxy], 'Mihomo', 'external');

        expect(internal).to.have.length(0);
        expect(external.trim()).to.equal('proxies:');
    });

    it('keeps VLESS xhttp proxy when download-settings reality-opts has empty public-key and main reality is valid', function () {
        // 上行（主代理）有合法 reality-opts，下行（download-settings）用
        // reality-opts: { public-key: '' } 取消继承上行 Reality，合法配置。
        const proxy = {
            type: 'vless',
            name: 'XHTTP Reality Cancel',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    servername: 'download-sni.example.com',
                    'reality-opts': { 'public-key': '' },
                },
            },
        };

        const internal = produceInternal('Mihomo', proxy);
        expect(internal).to.have.length(1);
        expect(internal[0].name).to.equal('XHTTP Reality Cancel');
    });

    it('filters out VLESS xhttp proxy when download-settings reality-opts is empty object (broken URI) even with valid main reality', function () {
        // 下行 download-settings.reality-opts 为 {} (没有 public-key 字段)，
        // 代表 URI 里声明了 security=reality 但 pbk 缺失，属于残缺配置，应过滤。
        const proxy = {
            type: 'vless',
            name: 'XHTTP Broken Reality',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    'reality-opts': {},
                },
            },
        };

        const internal = produceInternal('Mihomo', proxy);
        expect(internal).to.have.length(0);
    });

    it('filters out VLESS xhttp proxy when download-settings reality-opts has empty public-key and main has no valid reality', function () {
        // 下行 download-settings 有 reality-opts: { public-key: '' }，
        // 但上行主代理本身没有合法 Reality，属于无效配置，应被过滤。
        const proxy = {
            type: 'vless',
            name: 'XHTTP Invalid Reality',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    'reality-opts': { 'public-key': '' },
                },
            },
        };

        const internal = produceInternal('Mihomo', proxy);
        expect(internal).to.have.length(0);
    });

    it('filters out VLESS proxy when main reality-opts has empty public-key', function () {
        // 主代理 reality-opts.public-key 为空，无论下行如何，都应被过滤。
        const proxy = {
            type: 'vless',
            name: 'Reality Empty Key',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'tcp',
            'reality-opts': { 'public-key': '' },
        };

        const internal = produceInternal('Mihomo', proxy);
        expect(internal).to.have.length(0);
    });

    it('does not let include-unsupported-proxy bypass malformed VLESS Reality validation', function () {
        const proxy = {
            type: 'vless',
            name: 'Reality Empty Key',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'tcp',
            'reality-opts': { 'public-key': '' },
        };

        const { result, errors } = captureErrors(() =>
            produceInternal('Mihomo', proxy, {
                'include-unsupported-proxy': true,
            }),
        );

        expect(result).to.have.length(0);
        expect(errors).to.have.length(1);
        expect(errors[0]).to.include(
            'Skipping VLESS Reality proxy Reality Empty Key: empty reality-opts.public-key',
        );
    });

    it('normalizes Stash TUIC defaults and external yaml wrapper', function () {
        const proxy = {
            type: 'tuic',
            name: 'TUIC',
            server: 'tuic.example.com',
            port: 443,
            uuid: UUID,
            password: 'secret',
            tfo: true,
            alpn: [],
        };

        const internal = produceInternal('Stash', proxy)[0];
        const external = loadProducedYaml('Stash', proxy);

        expectSubset(internal, {
            type: 'tuic',
            name: 'TUIC',
            alpn: ['h3'],
            'fast-open': true,
            version: 5,
        });
        expectSubset(external.proxies[0], {
            type: 'tuic',
            name: 'TUIC',
            alpn: ['h3'],
            'fast-open': true,
            version: 5,
        });
    });

    it('emits Stash VLESS TCP REALITY proxies without validating flow values', function () {
        const proxy = {
            type: 'vless',
            name: 'Stash Reality Custom Flow',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'tcp',
            flow: 'xtls-rprx-unknown',
            sni: 'sni.example.com',
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
        };

        const internal = produceInternal('Stash', proxy);
        const external = loadProducedYaml('Stash', proxy);

        expect(internal).to.have.length(1);
        expect(external.proxies).to.have.length(1);
        expectSubset(internal[0], {
            type: 'vless',
            name: 'Stash Reality Custom Flow',
            network: 'tcp',
            flow: 'xtls-rprx-unknown',
            sni: 'sni.example.com',
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
        });
        expectSubset(external.proxies[0], {
            type: 'vless',
            name: 'Stash Reality Custom Flow',
            network: 'tcp',
            flow: 'xtls-rprx-unknown',
            sni: 'sni.example.com',
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
        });
    });

    it('keeps default-tcp Stash VLESS REALITY proxies when network is omitted', function () {
        const proxy = {
            type: 'vless',
            name: 'Implicit TCP Reality',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
        };

        const internal = produceInternal('Stash', proxy);
        const external = loadProducedYaml('Stash', proxy);

        expect(internal).to.have.length(1);
        expect(external.proxies).to.have.length(1);
        expectSubset(internal[0], {
            type: 'vless',
            name: 'Implicit TCP Reality',
            sni: 'sni.example.com',
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
        });
        expect(external.proxies[0]).to.not.have.property('network');
    });

    it('keeps Stash VLESS TCP REALITY proxies when URI input omits flow', function () {
        const proxies = ProxyUtils.parse(
            `vless://${UUID}@vless.example.com:443?type=tcp&security=reality&sni=sni.example.com&pbk=pubkey&sid=08#No%20Flow`,
        );

        const internal = produceInternal('Stash', proxies);
        const external = loadProducedYaml('Stash', proxies);

        expect(internal).to.have.length(1);
        expect(external.proxies).to.have.length(1);
        expect(internal[0]).to.not.have.property('flow');
        expectSubset(internal[0], {
            type: 'vless',
            name: 'No Flow',
            network: 'tcp',
            sni: 'sni.example.com',
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
        });
        expectSubset(external.proxies[0], {
            type: 'vless',
            name: 'No Flow',
            network: 'tcp',
            sni: 'sni.example.com',
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
        });
    });

    it('keeps Stash VLESS TCP and XHTTP Reality nodes and VLESS Encryption', function () {
        const xhttpOpts = {
            host: 'cdn.example.com',
            path: '/xhttp',
            mode: 'auto',
            'reuse-settings': {
                'max-concurrency': '16-32',
                'h-max-request-times': '600-900',
                'h-max-reusable-secs': '1800-3000',
            },
        };
        const xhttpJson = JSON.stringify({
            type: 'vless',
            name: 'XHTTP JSON',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            servername: 'sni.example.com',
            encryption: 'none',
            network: 'xhttp',
            'xhttp-opts': xhttpOpts,
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
        });
        const extra = encodeURIComponent(
            JSON.stringify({ mode: 'auto', xPaddingBytes: '100-1000' }),
        );
        const xhttpUri =
            `vless://${UUID}@vless-xhttp.example.com:443?type=xhttp&encryption=none&path=%2Ftestxhttp&host=&mode=auto` +
            `&x_padding_bytes=100-1000&extra=${extra}&security=reality&support-x25519mlkem768=true` +
            '&pbk=pubkey&fp=chrome&sni=sni.example.com&sid=11&spx=%2Ftest#XHTTP%20URI';
        const proxies = [
            {
                type: 'vless',
                name: 'Supported Reality',
                server: 'vless.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                network: 'tcp',
                'reality-opts': {
                    'public-key': 'pubkey',
                    'short-id': '08',
                },
            },
            {
                type: 'vless',
                name: 'Custom Flow',
                server: 'unsupported-flow.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                network: 'tcp',
                flow: 'xtls-rprx-unknown',
                'reality-opts': {
                    'public-key': 'pubkey',
                    'short-id': '08',
                },
            },
            {
                type: 'vless',
                name: 'Reality WS',
                server: 'vless-ws.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                network: 'ws',
                'ws-opts': {
                    path: '/ws',
                    headers: {
                        Host: 'cdn.example.com',
                    },
                },
                'reality-opts': {
                    'public-key': 'pubkey',
                    'short-id': '08',
                },
            },
            ...ProxyUtils.parse(`${xhttpJson}\n${xhttpUri}`),
            {
                type: 'vless',
                name: 'Encrypted VLESS',
                server: 'encrypted.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                network: 'tcp',
                encryption: 'aes-128-gcm',
                'reality-opts': {
                    'public-key': 'pubkey',
                    'short-id': '08',
                },
            },
        ];

        const internal = produceInternal('Stash', proxies);
        const external = loadProducedYaml('Stash', proxies);

        const names = [
            'Supported Reality',
            'Custom Flow',
            'Reality WS',
            'XHTTP JSON',
            'XHTTP URI',
            'Encrypted VLESS',
        ];
        for (const output of [internal, external.proxies]) {
            expect(output.map((proxy) => proxy.name)).to.deep.equal(names);
            expectSubset(output[3], {
                network: 'xhttp',
                tls: true,
                sni: 'sni.example.com',
                'xhttp-opts': xhttpOpts,
                'reality-opts': { 'public-key': 'pubkey', 'short-id': '08' },
            });
            expectSubset(output[4], {
                network: 'xhttp',
                tls: true,
                sni: 'sni.example.com',
                'client-fingerprint': 'chrome',
                'xhttp-opts': {
                    path: '/testxhttp',
                    mode: 'auto',
                    'x-padding-bytes': '100-1000',
                },
                'reality-opts': {
                    'public-key': 'pubkey',
                    'short-id': '11',
                    'support-x25519mlkem768': true,
                },
            });
        }
        expectSubset(internal[0], {
            type: 'vless',
            name: 'Supported Reality',
        });
        expectSubset(internal[1], {
            type: 'vless',
            name: 'Custom Flow',
            flow: 'xtls-rprx-unknown',
        });
        expectSubset(internal[5], {
            type: 'vless',
            name: 'Encrypted VLESS',
            encryption: 'aes-128-gcm',
        });
        expectSubset(external.proxies[0], {
            type: 'vless',
            name: 'Supported Reality',
        });
        expectSubset(external.proxies[1], {
            type: 'vless',
            name: 'Custom Flow',
            flow: 'xtls-rprx-unknown',
        });
        expectSubset(external.proxies[5], {
            type: 'vless',
            name: 'Encrypted VLESS',
            encryption: 'aes-128-gcm',
        });
    });

    it('keeps shadow-tls plugin objects for Shadowrocket', function () {
        const proxy = {
            type: 'ss',
            name: 'ShadowTLS SS',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: 'mask.example.com',
                password: 'shadow-pass',
                version: 3,
            },
            'skip-cert-verify': true,
        };

        const internal = produceInternal('Shadowrocket', proxy)[0];
        const external = loadProducedYaml('Shadowrocket', proxy);

        expectSubset(internal, {
            type: 'ss',
            name: 'ShadowTLS SS',
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: 'mask.example.com',
                password: 'shadow-pass',
                version: 3,
            },
        });
        expectSubset(external.proxies[0], {
            type: 'ss',
            plugin: 'shadow-tls',
        });
    });

    it('emits Snell shadow-tls as obfs-opts mode shadow-tls for Shadowrocket', function () {
        const proxy = {
            type: 'snell',
            name: 'Shadowrocket Snell ShadowTLS',
            server: 'snell.example.com',
            port: 44046,
            psk: 'secret',
            version: 4,
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: 'mask.example.com',
                password: 'shadow-pass',
                version: 2,
                alpn: ['h2', 'http/1.1'],
            },
        };

        const internal = produceInternal('Shadowrocket', proxy)[0];
        const external = loadProducedYaml('Shadowrocket', proxy);

        expectSubset(internal, {
            type: 'snell',
            name: 'Shadowrocket Snell ShadowTLS',
            'obfs-opts': {
                mode: 'shadow-tls',
                host: 'mask.example.com',
                password: 'shadow-pass',
                version: 2,
                alpn: ['h2', 'http/1.1'],
            },
        });
        expect(internal).to.not.have.property('plugin');
        expect(internal).to.not.have.property('plugin-opts');
        expectSubset(external.proxies[0], {
            type: 'snell',
            'obfs-opts': {
                mode: 'shadow-tls',
                host: 'mask.example.com',
                password: 'shadow-pass',
                version: 2,
                alpn: ['h2', 'http/1.1'],
            },
        });
    });

    it('filters Shadowrocket Snell shadow-tls when obfs also exists', function () {
        const proxy = {
            type: 'snell',
            name: 'Shadowrocket Snell ShadowTLS With Obfs',
            server: 'snell.example.com',
            port: 44046,
            psk: 'secret',
            version: 4,
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: 'mask.example.com',
                password: 'shadow-pass',
                version: 2,
            },
            'obfs-opts': {
                mode: 'http',
                host: 'obfs.example.com',
            },
        };

        const { result: internal, errors } = captureErrors(() =>
            produceInternal('Shadowrocket', proxy),
        );
        const { result: external, errors: externalErrors } = captureErrors(() =>
            loadProducedYaml('Shadowrocket', proxy),
        );

        expect(errors).to.deep.equal([
            'Platform Shadowrocket does not support Snell shadow-tls with obfs for proxy Shadowrocket Snell ShadowTLS With Obfs. Proxy has been filtered.',
        ]);
        expect(externalErrors).to.deep.equal(errors);
        expect(internal).to.have.length(0);
        expect(external).to.deep.equal({ proxies: null });
    });

    it('maps canonical shadowsocks tls fields into Shadowrocket structured output', function () {
        const proxy = {
            type: 'ss',
            name: 'Shadowrocket SS TLS',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
            sni: 'a.com',
            'skip-cert-verify': true,
        };

        const internal = produceInternal('Shadowrocket', proxy)[0];
        const external = loadProducedYaml('Shadowrocket', proxy);

        expectSubset(internal, {
            type: 'ss',
            name: 'Shadowrocket SS TLS',
            tls: true,
            servername: 'a.com',
            'skip-cert-verify': true,
        });
        // expect(internal).to.not.have.property('sni');
        expectSubset(external.proxies[0], {
            type: 'ss',
            name: 'Shadowrocket SS TLS',
            tls: true,
            servername: 'a.com',
            'skip-cert-verify': true,
        });
        // expect(external.proxies[0]).to.not.have.property('sni');
    });

    it('keeps canonical shadowsocks tls nodes without servername in Shadowrocket output when sni is absent', function () {
        const proxy = {
            type: 'ss',
            name: 'Shadowrocket SS TLS No Host',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
        };

        const internal = produceInternal('Shadowrocket', proxy)[0];
        const external = loadProducedYaml('Shadowrocket', proxy);

        expectSubset(internal, {
            type: 'ss',
            name: 'Shadowrocket SS TLS No Host',
            tls: true,
        });
        expect(internal).to.not.have.property('sni');
        expect(internal).to.not.have.property('servername');
        expectSubset(external.proxies[0], {
            type: 'ss',
            name: 'Shadowrocket SS TLS No Host',
            tls: true,
        });
        expect(external.proxies[0]).to.not.have.property('sni');
        expect(external.proxies[0]).to.not.have.property('servername');
    });

    it('maps canonical shadowsocks tcp tls fields into Shadowrocket structured output', function () {
        const proxy = {
            type: 'ss',
            name: 'Shadowrocket SS TLS TCP',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
            sni: 'a.com',
            network: 'tcp',
        };

        const internal = produceInternal('Shadowrocket', proxy)[0];
        const external = loadProducedYaml('Shadowrocket', proxy);

        expectSubset(internal, {
            type: 'ss',
            name: 'Shadowrocket SS TLS TCP',
            tls: true,
            network: 'tcp',
            servername: 'a.com',
        });
        // expect(internal).to.not.have.property('sni');
        expectSubset(external.proxies[0], {
            type: 'ss',
            name: 'Shadowrocket SS TLS TCP',
            tls: true,
            network: 'tcp',
            servername: 'a.com',
        });
        // expect(external.proxies[0]).to.not.have.property('sni');
    });

    it('maps IP version aliases into Egern internal and YAML output', function () {
        const cases = [
            ['dual', 'dual_stack'],
            ['ipv4', 'v4_only'],
            ['ipv6', 'v6_only'],
            ['v4-only', 'v4_only'],
            ['v6-only', 'v6_only'],
            ['ipv4-prefer', 'v4_prefer'],
            ['ipv6-prefer', 'v6_prefer'],
            ['prefer-v4', 'v4_prefer'],
            ['prefer-v6', 'v6_prefer'],
            ['dual_stack', 'dual_stack'],
            ['v4_only', 'v4_only'],
            ['v6_only', 'v6_only'],
            ['v4_prefer', 'v4_prefer'],
            ['v6_prefer', 'v6_prefer'],
            [undefined, undefined],
            [null, undefined],
            ['', undefined],
        ];
        const proxies = cases.map(([ipVersion], index) => ({
            type: 'ss',
            name: `Egern IP Version ${index}`,
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            'ip-version': ipVersion,
        }));

        for (const output of [
            produceInternal('Egern', proxies),
            loadProducedYaml('Egern', proxies).proxies,
            loadProducedYaml('Egern', proxies, { prettyYaml: true }).proxies,
        ]) {
            expect(output).to.have.length(cases.length);
            output.forEach(({ shadowsocks }, index) => {
                const expected = cases[index][1];
                if (expected === undefined) {
                    expect(shadowsocks).to.not.have.property('ip_version');
                } else {
                    expect(shadowsocks).to.have.property(
                        'ip_version',
                        expected,
                    );
                }
                expect(shadowsocks).to.not.have.property('ip-version');
            });
        }
    });

    it('maps shadowsocks shadow-tls plugin objects into Egern nested structures', function () {
        const proxy = {
            type: 'ss',
            name: 'ShadowTLS SS',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: 'mask.example.com',
                password: 'shadow-pass',
                version: 3,
            },
        };

        const internal = produceInternal('Egern', proxy)[0];
        const external = loadProducedYaml('Egern', proxy);

        expectSubset(internal, {
            shadowsocks: {
                name: 'ShadowTLS SS',
                method: 'aes-128-gcm',
                server: 'ss.example.com',
                port: 8388,
                password: 'secret',
                shadow_tls: {
                    password: 'shadow-pass',
                    sni: 'mask.example.com',
                },
            },
        });
        expectSubset(external.proxies[0], {
            shadowsocks: {
                name: 'ShadowTLS SS',
            },
        });
    });

    it('emits Egern shadowsocksr nodes with plugin params and shadow-tls', function () {
        const proxies = [
            {
                type: 'ssr',
                name: 'Egern SSR Full',
                server: 'ssr.example.com',
                port: 8388,
                cipher: 'AES-128-CFB',
                password: 'secret',
                protocol: 'auth_aes128_md5',
                'protocol-param': '64:Xxxxx',
                obfs: 'tls1.2_ticket_auth',
                'obfs-param': 'www.bing.com',
                udp: true,
                tfo: true,
                'block-quic': 'on',
                'udp-port': 8389,
                plugin: 'shadow-tls',
                'plugin-opts': {
                    host: 'mask.example.com',
                    password: 'shadow-pass',
                    version: 3,
                },
            },
            {
                type: 'ssr',
                name: 'Egern SSR Min',
                server: 'ssr2.example.com',
                port: 443,
                cipher: 'plain',
                password: 'secret',
            },
        ];

        const internal = produceInternal('Egern', proxies);
        const external = loadProducedYaml('Egern', proxies);

        for (const output of [internal, external.proxies]) {
            expect(output).to.have.length(2);
            expectSubset(output[0], {
                shadowsocksr: {
                    name: 'Egern SSR Full',
                    server: 'ssr.example.com',
                    port: 8388,
                    method: 'aes-128-cfb',
                    password: 'secret',
                    protocol: 'auth_aes128_md5',
                    protocol_param: '64:Xxxxx',
                    obfs: 'tls1.2_ticket_auth',
                    obfs_param: 'www.bing.com',
                    tfo: true,
                    udp_relay: true,
                    block_quic: true,
                    udp_port: 8389,
                    shadow_tls: {
                        password: 'shadow-pass',
                        sni: 'mask.example.com',
                    },
                },
            });
            // 空加密统一写成 none；protocol / obfs 留空交给 Egern 补 origin / plain
            expectSubset(output[1], {
                shadowsocksr: {
                    name: 'Egern SSR Min',
                    method: 'none',
                },
            });
        }
        expect(external.proxies[1].shadowsocksr).to.not.have.property(
            'protocol',
        );
        expect(external.proxies[1].shadowsocksr).to.not.have.property('obfs');
    });

    it('skips Egern shadowsocksr with unsupported cipher or plugins', function () {
        const proxies = [
            {
                type: 'ssr',
                name: 'SSR AEAD',
                server: 'ssr.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password: 'secret',
            },
            {
                type: 'ssr',
                name: 'SSR Unknown Protocol',
                server: 'ssr.example.com',
                port: 8388,
                cipher: 'aes-128-cfb',
                password: 'secret',
                protocol: 'auth_chain_c',
            },
            {
                type: 'ssr',
                name: 'SSR Unknown Obfs',
                server: 'ssr.example.com',
                port: 8388,
                cipher: 'aes-128-cfb',
                password: 'secret',
                obfs: 'tls1.0_session_auth',
            },
            {
                type: 'ssr',
                name: 'SSR Healthy',
                server: 'ssr.example.com',
                port: 8388,
                cipher: 'chacha20-ietf',
                password: 'secret',
                protocol: 'auth_chain_a',
                obfs: 'http_simple',
            },
        ];

        const internal = produceInternal('Egern', proxies);
        const external = loadProducedYaml('Egern', proxies);

        for (const output of [internal, external.proxies]) {
            expect(output).to.have.length(1);
            expectSubset(output[0], {
                shadowsocksr: {
                    name: 'SSR Healthy',
                    method: 'chacha20-ietf',
                    protocol: 'auth_chain_a',
                    obfs: 'http_simple',
                },
            });
        }
    });

    it('emits Egern SSH nodes with auth, host keys, flags, and shadow-tls', function () {
        const proxies = [
            {
                type: 'ssh',
                name: 'Egern SSH Plugin',
                server: 'ssh.example.com',
                port: 443,
                username: 'user',
                password: 'pass',
                'private-key': 'ssh-key',
                'host-key': ['ssh-ed25519 AAAATEST'],
                tfo: true,
                'block-quic': 'off',
                plugin: 'shadow-tls',
                'plugin-opts': {
                    host: 'mask.example.com',
                    password: 'shadow-pass',
                    version: 3,
                },
            },
            {
                type: 'ss',
                name: 'Healthy SS',
                server: 'ss.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password: 'secret',
            },
        ];
        const getProxy = (items, type, name) =>
            items.find((item) => item[type]?.name === name)?.[type];

        const internal = produceInternal('Egern', proxies);
        const external = loadProducedYaml('Egern', proxies);

        for (const output of [internal, external.proxies]) {
            expectSubset(getProxy(output, 'ssh', 'Egern SSH Plugin'), {
                name: 'Egern SSH Plugin',
                server: 'ssh.example.com',
                port: 443,
                username: 'user',
                password: 'pass',
                private_key: 'ssh-key',
                host_keys: ['ssh-ed25519 AAAATEST'],
                tfo: true,
                block_quic: false,
                shadow_tls: {
                    password: 'shadow-pass',
                    sni: 'mask.example.com',
                },
            });
            expectSubset(getProxy(output, 'shadowsocks', 'Healthy SS'), {
                method: 'aes-128-gcm',
                password: 'secret',
            });
        }
    });

    it('skips Egern SSH with unsupported shadow-tls versions', function () {
        const proxies = [
            {
                type: 'ssh',
                name: 'Invalid SSH ShadowTLS',
                server: 'ssh.example.com',
                port: 443,
                username: 'user',
                plugin: 'shadow-tls',
                'plugin-opts': {
                    host: 'mask.example.com',
                    password: 'shadow-pass',
                    version: 2,
                },
            },
            {
                type: 'ss',
                name: 'Healthy SS',
                server: 'ss.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password: 'secret',
            },
        ];

        const { result, errors } = captureErrors(() =>
            produceInternal('Egern', proxies),
        );
        const { result: external, errors: externalErrors } = captureErrors(() =>
            loadProducedYaml('Egern', proxies),
        );

        expect(result).to.have.length(1);
        expect(errors).to.have.length(1);
        expect(errors[0]).to.include('shadow-tls version 2 is not supported');
        expect(externalErrors).to.have.length(1);
        expect(externalErrors[0]).to.include(
            'shadow-tls version 2 is not supported',
        );
        expectSubset(result[0], {
            shadowsocks: {
                name: 'Healthy SS',
            },
        });
        expect(external.proxies).to.have.length(1);
        expectSubset(external.proxies[0], {
            shadowsocks: {
                name: 'Healthy SS',
            },
        });
    });

    it('emits Egern HTTP and HTTPS root headers', function () {
        const proxies = [
            {
                type: 'http',
                name: 'Egern HTTP Headers',
                server: 'http.example.com',
                port: 8080,
                username: 'user',
                password: 'pass',
                headers: {
                    'X-Client': 'Egern',
                    'X-Token': 'abc',
                },
            },
            {
                type: 'http',
                name: 'Egern HTTPS Headers',
                server: 'https.example.com',
                port: 443,
                tls: true,
                sni: 'sni.example.com',
                headers: {
                    'X-Padding': '<random-string(16-32)>',
                },
            },
        ];

        const internal = produceInternal('Egern', proxies);
        const external = loadProducedYaml('Egern', proxies);

        expectSubset(internal[0], {
            http: {
                name: 'Egern HTTP Headers',
                headers: {
                    'X-Client': 'Egern',
                    'X-Token': 'abc',
                },
            },
        });
        expectSubset(internal[1], {
            https: {
                name: 'Egern HTTPS Headers',
                headers: {
                    'X-Padding': '<random-string(16-32)>',
                },
            },
        });
        expectSubset(external.proxies[0], {
            http: {
                headers: {
                    'X-Client': 'Egern',
                    'X-Token': 'abc',
                },
            },
        });
        expectSubset(external.proxies[1], {
            https: {
                headers: {
                    'X-Padding': '<random-string(16-32)>',
                },
            },
        });
    });

    it('emits Egern Hysteria2 bandwidth_up and bandwidth_down with units', function () {
        const cases = [
            [
                'Up Only',
                { up: '50 Mbps' },
                { bandwidth_up: 50, bandwidth_down: 0 },
            ],
            [
                'Up And Down',
                { up: '1 Gbps', down: '512 kbps' },
                { bandwidth_up: 1000, bandwidth_down: '512 kbps' },
            ],
            ['Down Only', { down: 100 }, { bandwidth_down: 100 }],
            [
                'Units',
                { up: '100 KBps', down: '1g' },
                { bandwidth_up: '800 kbps', bandwidth_down: 1000 },
            ],
            ['Invalid', { up: 'fast', down: 0 }, {}],
        ];
        const proxies = cases.map(([name, bandwidth]) => ({
            type: 'hysteria2',
            name: `Egern Hysteria2 ${name}`,
            server: 'hy2.example.com',
            port: 443,
            password: 'secret',
            sni: 'peer.example.com',
            ...bandwidth,
        }));

        const { result: internal, warnings } = captureWarns(() =>
            produceInternal('Egern', proxies, EGERN_OPT_IN),
        );
        const external = loadProducedYaml('Egern', proxies, EGERN_OPT_IN);

        expect(warnings.join('\n')).to.include('up fast');
        for (const output of [internal, external.proxies]) {
            expect(output).to.have.length(cases.length);
            output.forEach(({ hysteria2 }, index) => {
                const [name, , expected] = cases[index];
                expect(hysteria2.name).to.equal(`Egern Hysteria2 ${name}`);
                expect(hysteria2).to.not.have.property('bandwidth');
                for (const key of ['bandwidth_up', 'bandwidth_down']) {
                    if (Object.hasOwn(expected, key)) {
                        expect(hysteria2[key], key).to.equal(expected[key]);
                    } else {
                        expect(hysteria2, key).to.not.have.property(key);
                    }
                }
            });
        }
    });

    it('emits Egern Snell versions 1 through 5', function () {
        const proxies = [1, 2, 3, 4, 5, 6, '4x'].map((version) => ({
            type: 'snell',
            name: `Egern Snell ${version}`,
            server: 'snell.example.com',
            port: 44046,
            psk: 'secret',
            version,
            udp: true,
            reuse: true,
            tfo: true,
            'block-quic': 'on',
            'obfs-opts': {
                mode: 'http',
                host: 'obfs.example.com',
            },
        }));
        const getProxy = (items, name) =>
            items.find((item) => item.snell?.name === name)?.snell;
        const getVersions = (items) => items.map((item) => item.snell.version);

        const internal = produceInternal('Egern', proxies);
        const external = loadProducedYaml('Egern', proxies);

        expect(getVersions(internal)).to.deep.equal([1, 2, 3, 4, 5]);
        expect(getVersions(external.proxies)).to.deep.equal([1, 2, 3, 4, 5]);
        expect(getProxy(internal, 'Egern Snell 1')).to.not.have.property(
            'udp_relay',
        );
        expect(getProxy(internal, 'Egern Snell 2')).to.not.have.property(
            'udp_relay',
        );
        for (const output of [internal, external.proxies]) {
            expectSubset(getProxy(output, 'Egern Snell 5'), {
                name: 'Egern Snell 5',
                server: 'snell.example.com',
                port: 44046,
                psk: 'secret',
                version: 5,
                udp_relay: true,
                reuse: true,
                obfs: 'http',
                obfs_host: 'obfs.example.com',
                tfo: true,
                block_quic: true,
            });
        }
    });

    it('emits Egern Snell shadow-tls variants', function () {
        const proxies = [
            {
                type: 'snell',
                name: 'Egern Snell ShadowTLS',
                server: 'snell-shadowtls.example.com',
                port: 44046,
                psk: 'secret',
                version: 5,
                plugin: 'shadow-tls',
                'plugin-opts': {
                    host: 'mask.example.com',
                    password: 'shadow-pass',
                    version: 3,
                },
            },
            {
                type: 'snell',
                name: 'Egern Snell Plain',
                server: 'snell.example.com',
                port: 44046,
                psk: 'secret',
                version: 5,
            },
        ];

        const internal = produceInternal('Egern', proxies);
        const external = loadProducedYaml('Egern', proxies);

        for (const output of [internal, external.proxies]) {
            expect(output).to.have.length(2);
            expectSubset(output[0], {
                snell: {
                    name: 'Egern Snell ShadowTLS',
                    server: 'snell-shadowtls.example.com',
                    version: 5,
                    shadow_tls: {
                        password: 'shadow-pass',
                        sni: 'mask.example.com',
                    },
                },
            });
            expectSubset(output[1], {
                snell: {
                    name: 'Egern Snell Plain',
                    server: 'snell.example.com',
                    version: 5,
                },
            });
        }
    });

    it('emits Egern SOCKS5 over TLS and root REALITY options', function () {
        const proxies = [
            {
                type: 'socks5',
                name: 'Egern SOCKS5 TLS Reality',
                server: 'socks.example.com',
                port: 1080,
                username: 'user',
                password: 'pass',
                tls: true,
                sni: 'socks-sni.example.com',
                tfo: false,
                udp: true,
                'skip-cert-verify': false,
                'tls-fingerprint': 'SHA256:SOCKS',
                'reality-opts': {
                    'public-key': 'socks-pub',
                    'short-id': '01',
                },
            },
            {
                type: 'https',
                name: 'Egern HTTPS Reality',
                server: 'https.example.com',
                port: 443,
                sni: 'https-sni.example.com',
                'skip-cert-verify': true,
                'reality-opts': {
                    'public-key': 'https-pub',
                    'short-id': '02',
                },
            },
            {
                type: 'trojan',
                name: 'Egern Trojan Reality',
                server: 'trojan.example.com',
                port: 443,
                password: 'secret',
                tfo: false,
                udp: true,
                'skip-cert-verify': false,
                'reality-opts': {
                    'public-key': 'trojan-pub',
                    'short-id': '03',
                },
            },
            {
                type: 'anytls',
                name: 'Egern AnyTLS Reality',
                server: 'anytls.example.com',
                port: 443,
                password: 'secret',
                network: 'tcp',
                'reality-opts': {
                    'public-key': 'anytls-pub',
                    'short-id': '04',
                },
            },
        ];
        const getProxy = (items, type, name) =>
            items.find((item) => item[type]?.name === name)?.[type];

        const internal = produceInternal('Egern', proxies);
        const external = loadProducedYaml('Egern', proxies);

        for (const output of [internal, external.proxies]) {
            expectSubset(
                getProxy(output, 'socks5_tls', 'Egern SOCKS5 TLS Reality'),
                {
                    server: 'socks.example.com',
                    port: 1080,
                    username: 'user',
                    password: 'pass',
                    tfo: false,
                    udp_relay: true,
                    skip_tls_verify: false,
                    fingerprint_sha256: 'SHA256:SOCKS',
                    reality: {
                        public_key: 'socks-pub',
                        short_id: '01',
                    },
                },
            );
            expectSubset(getProxy(output, 'https', 'Egern HTTPS Reality'), {
                skip_tls_verify: true,
                reality: {
                    public_key: 'https-pub',
                    short_id: '02',
                },
            });
            expectSubset(getProxy(output, 'trojan', 'Egern Trojan Reality'), {
                tfo: false,
                udp_relay: true,
                skip_tls_verify: false,
                reality: {
                    public_key: 'trojan-pub',
                    short_id: '03',
                },
            });
            expectSubset(getProxy(output, 'anytls', 'Egern AnyTLS Reality'), {
                reality: {
                    public_key: 'anytls-pub',
                    short_id: '04',
                },
            });
        }
    });

    it('emits Egern VMess and VLESS gRPC Gun transports with REALITY', function () {
        const proxies = [
            {
                type: 'vmess',
                name: 'Egern VMess gRPC Reality',
                server: 'vmess.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'aes-128-gcm',
                alterId: 0,
                tls: true,
                sni: 'vmess-sni.example.com',
                network: 'grpc',
                tfo: false,
                udp: true,
                'skip-cert-verify': true,
                'tls-fingerprint': 'SHA256:GRPC',
                'grpc-opts': {
                    'grpc-service-name': 'vmess-service',
                    '_grpc-type': 'gun',
                },
                'reality-opts': {
                    'public-key': 'vmess-pub',
                    'short-id': '05',
                },
            },
            {
                type: 'vless',
                name: 'Egern VLESS gRPC Reality',
                server: 'vless.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                sni: 'vless-sni.example.com',
                network: 'grpc',
                'grpc-opts': {
                    'grpc-service-name': 'vless-service',
                },
                'reality-opts': {
                    'public-key': 'vless-pub',
                    'short-id': '06',
                },
            },
            {
                type: 'vmess',
                name: 'Egern VMess gRPC Multi',
                server: 'vmess-multi.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                network: 'grpc',
                'grpc-opts': {
                    'grpc-service-name': 'multi-service',
                    '_grpc-type': 'multi',
                },
            },
        ];
        const getProxy = (items, type, name) =>
            items.find((item) => item[type]?.name === name)?.[type];

        const internal = produceInternal('Egern', proxies);
        const external = loadProducedYaml('Egern', proxies);

        for (const output of [internal, external.proxies]) {
            expect(output).to.have.length(2);
            expectSubset(
                getProxy(output, 'vmess', 'Egern VMess gRPC Reality'),
                {
                    user_id: UUID,
                    security: 'aes-128-gcm',
                    legacy: false,
                    tfo: false,
                    udp_relay: true,
                    transport: {
                        grpc: {
                            service_name: 'vmess-service',
                            sni: 'vmess-sni.example.com',
                            skip_tls_verify: true,
                            fingerprint_sha256: 'SHA256:GRPC',
                            reality: {
                                public_key: 'vmess-pub',
                                short_id: '05',
                            },
                        },
                    },
                },
            );
            expectSubset(
                getProxy(output, 'vless', 'Egern VLESS gRPC Reality'),
                {
                    user_id: UUID,
                    transport: {
                        grpc: {
                            service_name: 'vless-service',
                            sni: 'vless-sni.example.com',
                            reality: {
                                public_key: 'vless-pub',
                                short_id: '06',
                            },
                        },
                    },
                },
            );
        }
    });

    it('emits Egern Snell v6 modes, obfs uri, udp port and v1 aes', function () {
        const snell = (name, options) => ({
            type: 'snell',
            name,
            server: 'snell.example.com',
            port: 44046,
            psk: 'secret-psk-123',
            ...options,
        });
        const obfs = (mode, path) => ({
            'obfs-opts': { mode, host: 'obfs.example.com', path },
        });
        const proxies = [
            snell('Egern Snell 6', {
                version: 6,
                mode: 'Unshaped',
                reuse: true,
                udp: true,
                'udp-port': 8443,
            }),
            snell('Egern Snell 6 Default', { version: 6 }),
            snell('Egern Snell 6 Obfs', { version: 6, ...obfs('http') }),
            snell('Egern Snell 6 Bad Mode', { version: 6, mode: 'fast' }),
            snell('Egern Snell 4 TLS', { version: 4, ...obfs('tls') }),
            snell('Egern Snell 3 TLS', { version: 3, ...obfs('tls') }),
            snell('Egern Snell 4 HTTP', {
                version: 4,
                ...obfs('http', '/obfs'),
            }),
            snell('Egern Snell 1 AES', {
                version: 1,
                aes: true,
                mode: 'default',
                udp: true,
                'udp-port': 8443,
            }),
            snell('Egern Snell 5 Mode', { version: 5, mode: 'unshaped' }),
        ];
        const getProxy = (items, name) =>
            items.find((item) => item.snell?.name === name)?.snell;

        const internal = produceInternal('Egern', proxies, EGERN_OPT_IN);
        const external = loadProducedYaml('Egern', proxies, EGERN_OPT_IN);

        for (const output of [internal, external.proxies]) {
            expect(output.map((item) => item.snell.name)).to.deep.equal([
                'Egern Snell 6',
                'Egern Snell 6 Default',
                'Egern Snell 3 TLS',
                'Egern Snell 4 HTTP',
                'Egern Snell 1 AES',
                'Egern Snell 5 Mode',
            ]);
            expectSubset(getProxy(output, 'Egern Snell 6'), {
                version: 6,
                mode: 'unshaped',
                reuse: true,
                udp_relay: true,
                udp_port: 8443,
            });
            expect(getProxy(output, 'Egern Snell 6').obfs).to.equal(undefined);
            expect(
                getProxy(output, 'Egern Snell 6 Default'),
            ).to.not.have.property('mode');
            expectSubset(getProxy(output, 'Egern Snell 3 TLS'), {
                obfs: 'tls',
                obfs_host: 'obfs.example.com',
            });
            expectSubset(getProxy(output, 'Egern Snell 4 HTTP'), {
                obfs: 'http',
                obfs_host: 'obfs.example.com',
                obfs_uri: '/obfs',
            });
            const v1 = getProxy(output, 'Egern Snell 1 AES');
            expect(v1).to.have.property('aes', true);
            for (const key of ['mode', 'udp_relay', 'udp_port']) {
                expect(v1).to.not.have.property(key);
            }
            expect(getProxy(output, 'Egern Snell 5 Mode')).to.not.have.property(
                'mode',
            );
        }
    });

    it('emits Egern HTTPUpgrade transports for VMess, VLESS and Trojan', function () {
        const proxies = [
            {
                type: 'vmess',
                name: 'Egern VMess HTTPUpgrade',
                server: 'vmess.example.com',
                port: 80,
                uuid: UUID,
                cipher: 'auto',
                network: 'ws',
                'ws-opts': {
                    path: '/hu',
                    headers: { Host: 'cdn.example.com' },
                    'v2ray-http-upgrade': true,
                    'v2ray-http-upgrade-fast-open': true,
                },
            },
            {
                type: 'vless',
                name: 'Egern VLESS HTTPUpgrade TLS',
                server: 'vless.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                sni: 'sni.example.com',
                'skip-cert-verify': true,
                'tls-fingerprint': 'SHA256:UPGRADE',
                network: 'ws',
                'ws-opts': {
                    path: '/hu',
                    headers: {
                        Host: 'cdn.example.com',
                        Authorization: 'Bearer token',
                    },
                    'v2ray-http-upgrade': true,
                },
            },
            {
                type: 'vless',
                name: 'Egern VLESS 3x-ui HTTPUpgrade',
                server: 'vless.example.com',
                port: 80,
                uuid: UUID,
                network: 'httpupgrade',
                'http-upgrade-opts': { path: '/up' },
            },
            {
                type: 'trojan',
                name: 'Egern Trojan HTTPUpgrade',
                server: 'trojan.example.com',
                port: 443,
                password: 'secret',
                sni: 'trojan-sni.example.com',
                network: 'ws',
                'ws-opts': {
                    headers: { Host: 'cdn.example.com' },
                    'v2ray-http-upgrade': true,
                },
            },
            {
                type: 'vless',
                name: 'Egern VLESS HTTPUpgrade REALITY',
                server: 'vless.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                network: 'ws',
                'ws-opts': { 'v2ray-http-upgrade': true },
                'reality-opts': { 'public-key': 'pub' },
            },
        ];
        const getProxy = (items, type, name) =>
            items.find((item) => item[type]?.name === name)?.[type];

        const internal = produceInternal('Egern', proxies, EGERN_OPT_IN);
        const external = loadProducedYaml('Egern', proxies, EGERN_OPT_IN);

        for (const output of [internal, external.proxies]) {
            expect(output).to.have.length(4);
            const vmess = getProxy(output, 'vmess', 'Egern VMess HTTPUpgrade');
            expectSubset(vmess.transport, {
                http_upgrade: {
                    path: '/hu',
                    headers: { Host: 'cdn.example.com' },
                },
            });
            expect(vmess.transport.http_upgrade).to.not.have.property(
                'fast_open',
            );
            expectSubset(
                getProxy(output, 'vless', 'Egern VLESS HTTPUpgrade TLS'),
                {
                    transport: {
                        http_upgrade_tls: {
                            path: '/hu',
                            headers: {
                                Host: 'cdn.example.com',
                                Authorization: 'Bearer token',
                            },
                            sni: 'sni.example.com',
                            skip_tls_verify: true,
                            fingerprint_sha256: 'SHA256:UPGRADE',
                        },
                    },
                },
            );
            expectSubset(
                getProxy(output, 'vless', 'Egern VLESS 3x-ui HTTPUpgrade'),
                { transport: { http_upgrade: { path: '/up' } } },
            );
            const trojan = getProxy(
                output,
                'trojan',
                'Egern Trojan HTTPUpgrade',
            );
            expect(trojan.http_upgrade).to.deep.equal({
                path: '/',
                headers: { Host: 'cdn.example.com' },
            });
            expect(trojan.websocket).to.equal(undefined);
        }
    });

    it('emits Egern XHTTP transports for VLESS and VMess', function () {
        const base = {
            server: 'xhttp.example.com',
            port: 443,
            uuid: UUID,
            network: 'xhttp',
        };
        const proxies = [
            {
                ...base,
                type: 'vless',
                name: 'Egern XHTTP TLS',
                tls: true,
                sni: 'sni.example.com',
                alpn: ['h2'],
                'skip-cert-verify': true,
                'tls-fingerprint': 'SHA256:XHTTP',
                'xhttp-opts': {
                    path: '/xhttp',
                    host: 'cdn.example.com',
                    mode: 'stream-up',
                    headers: { 'X-Test': '1' },
                    'no-grpc-header': true,
                    'x-padding-bytes': '100-1000',
                    'x-padding-obfs-mode': true,
                    'x-padding-method': 'tokenish',
                    'sc-max-each-post-bytes': 1000000,
                    'sc-min-posts-interval-ms': '-1',
                    'session-table': 'Base62',
                    'session-length': '16-32',
                    'max-receive-buffer-per-stream': 4194304,
                    'reuse-settings': {
                        'max-connections': '4-8',
                        'h-keep-alive-period': '30',
                    },
                },
            },
            {
                ...base,
                type: 'vless',
                name: 'Egern XHTTP REALITY',
                tls: true,
                sni: 'reality.example.com',
                alpn: ['h3'],
                'tls-fingerprint': 'SHA256:XHTTP',
                'reality-opts': { 'public-key': 'pub', 'short-id': '01' },
                'xhttp-opts': { path: '/r' },
            },
            {
                ...base,
                type: 'vless',
                name: 'Egern XHTTP Plain',
                port: 80,
                'xhttp-opts': { path: '/p', mode: 'packet-up' },
            },
            {
                ...base,
                type: 'vless',
                name: 'Egern XHTTP H3',
                tls: true,
                alpn: ['h3'],
            },
            {
                ...base,
                type: 'vmess',
                name: 'Egern VMess XHTTP',
                cipher: 'auto',
                tls: true,
                'xhttp-opts': { path: '/vm' },
            },
            {
                ...base,
                type: 'vless',
                name: 'Egern XHTTP Plain stream-one',
                port: 80,
                'xhttp-opts': { mode: 'stream-one' },
            },
            {
                ...base,
                type: 'vless',
                name: 'Egern XHTTP Plain HTTP/1.1 stream-up',
                port: 80,
                alpn: ['http/1.1'],
                'xhttp-opts': { mode: 'stream-up' },
            },
            {
                ...base,
                type: 'vless',
                name: 'Egern XHTTP Unknown Mode',
                tls: true,
                'xhttp-opts': { mode: 'fast' },
            },
        ];
        const getXhttp = (items, type, name) =>
            items.find((item) => item[type]?.name === name)?.[type]?.transport
                ?.xhttp;

        const internal = produceInternal('Egern', proxies, EGERN_OPT_IN);
        const external = loadProducedYaml('Egern', proxies, EGERN_OPT_IN);

        for (const output of [internal, external.proxies]) {
            // 写明 HTTP/1.1 的 stream-up 与未知 mode 丢弃
            expect(output).to.have.length(6);
            // 明文没指定 HTTP 版本的 stream-one 走 h2c，与 mihomo 相同
            expect(
                getXhttp(output, 'vless', 'Egern XHTTP Plain stream-one'),
            ).to.deep.equal({
                mode: 'stream-one',
                tls: false,
                alpn: 'h2',
            });
            const tls = getXhttp(output, 'vless', 'Egern XHTTP TLS');
            expectSubset(tls, {
                path: '/xhttp',
                host: 'cdn.example.com',
                mode: 'stream-up',
                headers: { 'X-Test': '1' },
                tls: true,
                sni: 'sni.example.com',
                alpn: 'h2',
                skip_tls_verify: true,
                fingerprint_sha256: 'SHA256:XHTTP',
            });
            expect(tls.extra).to.deep.equal({
                x_padding_bytes: '100-1000',
                x_padding_obfs_mode: true,
                x_padding_method: 'tokenish',
                no_grpc_header: true,
                session_table: 'Base62',
                session_length: '16-32',
                sc_max_each_post_bytes: 1000000,
                sc_min_posts_interval_ms: '-1',
                xmux: { max_connections: '4-8', h_keep_alive_period: 30 },
            });

            const reality = getXhttp(output, 'vless', 'Egern XHTTP REALITY');
            expectSubset(reality, {
                path: '/r',
                tls: true,
                sni: 'reality.example.com',
                reality: { public_key: 'pub', short_id: '01' },
            });
            // REALITY 下总是 HTTP/2，h3 不输出；证书指纹也不用
            expect(reality).to.not.have.property('alpn');
            expect(reality).to.not.have.property('fingerprint_sha256');

            const plain = getXhttp(output, 'vless', 'Egern XHTTP Plain');
            expect(plain).to.deep.equal({
                path: '/p',
                mode: 'packet-up',
                tls: false,
            });
            expectSubset(getXhttp(output, 'vless', 'Egern XHTTP H3'), {
                tls: true,
                sni: 'xhttp.example.com',
                alpn: 'h3',
            });
            expectSubset(getXhttp(output, 'vmess', 'Egern VMess XHTTP'), {
                path: '/vm',
                tls: true,
            });
        }
    });

    it('fills in Egern XHTTP download settings from mihomo and Xray sources', function () {
        const [clash] = ProxyUtils.parse(`proxies:
  - name: XHTTP mihomo
    type: vless
    server: upload.example.com
    port: 443
    uuid: ${UUID}
    network: xhttp
    tls: true
    servername: upload-sni.example.com
    alpn: [h2]
    skip-cert-verify: true
    xhttp-opts:
      path: /xhttp
      host: cdn.example.com
      mode: stream-up
      x-padding-bytes: 100-1000
      reuse-settings: {max-connections: 2}
      download-settings:
        server: download.example.com
        path: /down
        reuse-settings: {max-concurrency: 4}
`);
        const extra = encodeURIComponent(
            JSON.stringify({
                xPaddingBytes: '200-400',
                downloadSettings: {
                    address: 'download.example.com',
                    port: 8443,
                    network: 'xhttp',
                    security: 'tls',
                    tlsSettings: {
                        serverName: 'download-sni.example.com',
                        alpn: ['http/1.1'],
                    },
                    xhttpSettings: {
                        path: '/down',
                        host: 'dl.example.com',
                        extra: {
                            xPaddingBytes: '10-20',
                            xmux: { maxConnections: 1 },
                        },
                    },
                },
            }),
        );
        const [uri] = ProxyUtils.parse(
            `vless://${UUID}@upload.example.com:443?type=xhttp&mode=stream-up&security=reality&pbk=upload-pubkey&sid=ab&sni=upload-sni.example.com&path=%2Fxhttp&extra=${extra}#XHTTP%20Xray`,
        );
        const node = (name, xhttpOpts, options = {}) => ({
            type: 'vless',
            name,
            server: 'upload.example.com',
            port: 443,
            uuid: UUID,
            network: 'xhttp',
            tls: true,
            'reality-opts': { 'public-key': 'upload-pubkey' },
            'xhttp-opts': { mode: 'stream-up', ...xhttpOpts },
            ...options,
        });
        const proxies = [
            clash,
            uri,
            // mihomo 用空 public-key 取消继承上行 REALITY，TLS 仍沿用上行
            node(
                'XHTTP mihomo REALITY Cancelled',
                {
                    'download-settings': {
                        server: 'download.example.com',
                        'reality-opts': { 'public-key': '' },
                    },
                },
                { _mihomo_xhttp_download: true },
            ),
            // Xboard 留空的下行模板：下行沿用上行线路
            node('XHTTP Empty Download Address', {
                'download-settings': { port: 443 },
            }),
            // Xray 写法的下行没有端口，无法连接
            node('XHTTP Download Without Port', {
                'download-settings': { server: 'download.example.com' },
            }),
        ];
        const getXhttp = (items, name) =>
            items.find((item) => item.vless?.name === name)?.vless?.transport
                ?.xhttp;

        const internal = produceInternal('Egern', proxies, EGERN_OPT_IN);
        const external = loadProducedYaml('Egern', proxies, EGERN_OPT_IN);

        for (const output of [internal, external.proxies]) {
            expect(output.map((item) => item.vless.name)).to.deep.equal([
                'XHTTP mihomo',
                'XHTTP Xray',
                'XHTTP mihomo REALITY Cancelled',
                'XHTTP Empty Download Address',
            ]);

            const mihomo = getXhttp(output, 'XHTTP mihomo');
            expectSubset(mihomo.extra, {
                x_padding_bytes: '100-1000',
                xmux: { max_connections: 2 },
            });
            // 未设置的项沿用节点本身，XMUX 由下行自己的替换
            expect(mihomo.extra.download_settings).to.deep.equal({
                address: 'download.example.com',
                port: 443,
                path: '/down',
                host: 'cdn.example.com',
                tls: true,
                sni: 'upload-sni.example.com',
                alpn: 'h2',
                skip_tls_verify: true,
                extra: {
                    x_padding_bytes: '100-1000',
                    xmux: { max_concurrency: 4 },
                },
            });

            const xray = getXhttp(output, 'XHTTP Xray');
            expectSubset(xray, {
                path: '/xhttp',
                mode: 'stream-up',
                reality: { public_key: 'upload-pubkey', short_id: 'ab' },
                extra: { x_padding_bytes: '200-400' },
            });
            // 各项自成一体，不继承上行的 REALITY 与填充
            expect(xray.extra.download_settings).to.deep.equal({
                address: 'download.example.com',
                port: 8443,
                path: '/down',
                host: 'dl.example.com',
                tls: true,
                sni: 'download-sni.example.com',
                alpn: 'http/1.1',
                extra: {
                    x_padding_bytes: '10-20',
                    // 分享链接的 XMUX 解析成字符串区间，Egern 同样接受
                    xmux: { max_connections: '1' },
                },
            });

            const cancelled = getXhttp(output, 'XHTTP mihomo REALITY Cancelled')
                .extra.download_settings;
            expectSubset(cancelled, {
                address: 'download.example.com',
                port: 443,
                tls: true,
            });
            expect(cancelled).to.not.have.property('reality');

            expect(
                getXhttp(output, 'XHTTP Empty Download Address'),
            ).to.not.have.property('extra');
        }
    });

    it('emits Egern VLESS encryption and Vision over any transport with it', function () {
        const key = 'ptjHQxBQxTJ9MWr2cd5qWIflBSACHOevTauCQwa_71U';
        const vless = (name, options) => ({
            type: 'vless',
            name,
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            ...options,
        });
        const proxies = [
            vless('Egern VLESS Encryption WS', {
                encryption: `mlkem768x25519plus.native.0rtt.100-111-1111.75-0-111.${key}`,
                flow: 'xtls-rprx-vision',
                network: 'ws',
                'ws-opts': { path: '/ws' },
            }),
            vless('Egern VLESS Encryption TCP', {
                encryption: `mlkem768x25519plus.xorpub.1rtt.${key}`,
                flow: 'xtls-rprx-vision-udp443',
            }),
            vless('Egern VLESS Vision TLS', {
                encryption: 'none',
                flow: 'xtls-rprx-vision-udp443',
                tls: true,
                sni: 'sni.example.com',
            }),
            vless('Egern VLESS Bad Encryption', {
                encryption: 'aes-128-gcm',
            }),
        ];
        const getProxy = (items, name) =>
            items.find((item) => item.vless?.name === name)?.vless;

        const internal = produceInternal('Egern', proxies, EGERN_OPT_IN);
        const external = loadProducedYaml('Egern', proxies, EGERN_OPT_IN);

        for (const output of [internal, external.proxies]) {
            expect(output).to.have.length(3);
            expectSubset(getProxy(output, 'Egern VLESS Encryption WS'), {
                encryption: `mlkem768x25519plus.native.0rtt.100-111-1111.75-0-111.${key}`,
                flow: 'xtls-rprx-vision',
                transport: { ws: { path: '/ws' } },
            });
            expectSubset(getProxy(output, 'Egern VLESS Encryption TCP'), {
                encryption: `mlkem768x25519plus.xorpub.1rtt.${key}`,
                flow: 'xtls-rprx-vision-udp443',
            });
            const vision = getProxy(output, 'Egern VLESS Vision TLS');
            expectSubset(vision, {
                flow: 'xtls-rprx-vision-udp443',
                transport: { tls: { sni: 'sni.example.com' } },
            });
            expect(vision).to.not.have.property('encryption');
        }
    });

    it('emits Egern 2.22.0 additions only with include-unsupported-proxy', function () {
        const key = 'ptjHQxBQxTJ9MWr2cd5qWIflBSACHOevTauCQwa_71U';
        const proxies = [
            {
                type: 'vless',
                name: 'XHTTP',
                server: 'vless.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                network: 'xhttp',
                'xhttp-opts': { path: '/xhttp' },
            },
            {
                type: 'vmess',
                name: 'HTTPUpgrade',
                server: 'vmess.example.com',
                port: 80,
                uuid: UUID,
                cipher: 'auto',
                network: 'ws',
                'ws-opts': { path: '/hu', 'v2ray-http-upgrade': true },
            },
            {
                type: 'trojan',
                name: 'Trojan HTTPUpgrade',
                server: 'trojan.example.com',
                port: 443,
                password: 'secret',
                network: 'ws',
                'ws-opts': { path: '/hu', 'v2ray-http-upgrade': true },
            },
            {
                type: 'vless',
                name: 'Encryption',
                server: 'vless.example.com',
                port: 443,
                uuid: UUID,
                encryption: `mlkem768x25519plus.native.0rtt.${key}`,
            },
            {
                type: 'vless',
                name: 'Vision udp443',
                server: 'vless.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                flow: 'xtls-rprx-vision-udp443',
            },
            {
                type: 'snell',
                name: 'Snell v6',
                server: 'snell.example.com',
                port: 44046,
                psk: 'secret-psk-123',
                version: 6,
            },
            {
                type: 'snell',
                name: 'Snell v4',
                server: 'snell.example.com',
                port: 44046,
                psk: 'secret',
                version: 4,
                udp: true,
                'udp-port': 8443,
                'obfs-opts': {
                    mode: 'http',
                    host: 'obfs.example.com',
                    path: '/obfs',
                },
            },
            {
                type: 'hysteria2',
                name: 'Hysteria2',
                server: 'hy2.example.com',
                port: 443,
                password: 'secret',
                up: '30 Mbps',
                down: '100 Mbps',
            },
            {
                type: 'vless',
                name: 'WS',
                server: 'vless.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                network: 'ws',
                'ws-opts': { path: '/ws' },
            },
        ];
        const nodes = (output) => output.map((item) => Object.values(item)[0]);
        const getProxy = (output, name) =>
            nodes(output).find((proxy) => proxy.name === name);
        const produce = (opts) => [
            produceInternal('Egern', proxies, opts),
            loadProducedYaml('Egern', proxies, opts).proxies,
        ];

        for (const output of produce({})) {
            expect(nodes(output).map((proxy) => proxy.name)).to.deep.equal([
                'Snell v4',
                'Hysteria2',
                'WS',
            ]);
            const snell = getProxy(output, 'Snell v4');
            expect(snell).to.not.have.property('obfs_uri');
            expect(snell).to.not.have.property('udp_port');
            const hysteria2 = getProxy(output, 'Hysteria2');
            expect(hysteria2).to.have.property('bandwidth', 30);
            expect(hysteria2).to.not.have.property('bandwidth_up');
            expect(hysteria2).to.not.have.property('bandwidth_down');
        }

        for (const output of produce(EGERN_OPT_IN)) {
            expect(nodes(output).map((proxy) => proxy.name)).to.deep.equal(
                proxies.map((proxy) => proxy.name),
            );
            expectSubset(getProxy(output, 'Snell v4'), {
                obfs_uri: '/obfs',
                udp_port: 8443,
            });
            const hysteria2 = getProxy(output, 'Hysteria2');
            expectSubset(hysteria2, {
                bandwidth_up: 30,
                bandwidth_down: 100,
            });
            expect(hysteria2).to.not.have.property('bandwidth');
        }
    });

    it('keeps certificate pins, REALITY cancellation and SNI right on Egern XHTTP downloads', function () {
        const key = 'ptjHQxBQxTJ9MWr2cd5qWIflBSACHOevTauCQwa_71U';
        const pin = 'a'.repeat(64);
        const ownPin = 'b'.repeat(64);
        const node = (name, options) => `  - name: ${name}
    type: vless
    server: upload.example.com
    port: 443
    uuid: ${UUID}
    network: xhttp
    tls: true
${options}`;
        const proxies = ProxyUtils.parse(`proxies:
${node(
    'Pinned',
    `    skip-cert-verify: true
    fingerprint: ${pin}
    xhttp-opts:
      mode: stream-up
      download-settings:
        path: /down`,
)}
${node(
    'Own Pin',
    `    fingerprint: ${pin}
    xhttp-opts:
      mode: stream-up
      download-settings:
        server: download.example.com
        fingerprint: ${ownPin}`,
)}
${node(
    'No SNI',
    `    xhttp-opts:
      mode: stream-up
      download-settings:
        server: download.example.com`,
)}
${node(
    'Explicit SNI',
    `    servername: upload.example.com
    xhttp-opts:
      mode: stream-up
      download-settings:
        server: 192.0.2.10`,
)}
${node(
    'REALITY Cancelled',
    `    servername: www.example.com
    reality-opts: {public-key: ${key}, short-id: ab}
    xhttp-opts:
      mode: stream-up
      download-settings:
        server: download.example.com
        servername: download.example.com
        reality-opts: {public-key: '', short-id: ab}`,
)}
`);
        const getProxy = (output, name) =>
            output
                .map((item) => Object.values(item)[0])
                .find((proxy) => proxy.name === name);
        const download = (output, name) =>
            getProxy(output, name).transport.xhttp.extra.download_settings;

        const internal = produceInternal('Egern', proxies, EGERN_OPT_IN);
        const external = loadProducedYaml('Egern', proxies, EGERN_OPT_IN);

        for (const output of [internal, external.proxies]) {
            expect(output).to.have.length(5);
            // 下行没写指纹时沿用上行的，跳过 CA 校验也仍校验指纹
            expect(download(output, 'Pinned')).to.deep.equal({
                address: 'upload.example.com',
                port: 443,
                path: '/down',
                tls: true,
                skip_tls_verify: true,
                fingerprint_sha256: pin,
            });
            expect(download(output, 'Own Pin').fingerprint_sha256).to.equal(
                ownPin,
            );
            // 解析时自动补出的 sni 不继承，下行用自己的地址
            expect(download(output, 'No SNI')).to.deep.equal({
                address: 'download.example.com',
                port: 443,
                tls: true,
            });
            // 写明的 servername 照常继承
            expect(download(output, 'Explicit SNI').sni).to.equal(
                'upload.example.com',
            );
            // 空 public-key 取消下行的 REALITY，short-id 随之作废
            const cancelled = download(output, 'REALITY Cancelled');
            expect(cancelled).to.deep.equal({
                address: 'download.example.com',
                port: 443,
                tls: true,
                sni: 'download.example.com',
            });
        }
    });

    it('inherits the node on Clash VMess XHTTP downloads as on VLESS', function () {
        const proxies = ProxyUtils.parse(`proxies:
  - name: VMess Split
    type: vmess
    server: upload.example.com
    port: 443
    uuid: ${UUID}
    alterId: 0
    cipher: auto
    tls: true
    servername: upload-sni.example.com
    network: xhttp
    xhttp-opts:
      path: /x
      mode: stream-up
      download-settings:
        server: download.example.com
        port: 8443
`);
        for (const output of [
            produceInternal('Egern', proxies, EGERN_OPT_IN),
            loadProducedYaml('Egern', proxies, EGERN_OPT_IN).proxies,
        ]) {
            // 与 Egern 自己导入 Clash 时相同：下行没写的 TLS、SNI、path 沿用节点本身的
            expect(
                output[0].vmess.transport.xhttp.extra.download_settings,
            ).to.deep.equal({
                address: 'download.example.com',
                port: 8443,
                path: '/x',
                tls: true,
                sni: 'upload-sni.example.com',
            });
        }
    });

    it('drops Egern XHTTP nodes whose REALITY has no public key', function () {
        const key = 'ptjHQxBQxTJ9MWr2cd5qWIflBSACHOevTauCQwa_71U';
        const extra = encodeURIComponent(
            JSON.stringify({
                downloadSettings: {
                    address: 'download.example.com',
                    port: 443,
                    network: 'xhttp',
                    security: 'reality',
                    realitySettings: { shortId: '08' },
                },
            }),
        );
        const proxies = [
            ...ProxyUtils.parse(`proxies:
  - name: VMess Download Short ID Only
    type: vmess
    server: upload.example.com
    port: 443
    uuid: ${UUID}
    alterId: 0
    cipher: auto
    tls: true
    servername: www.example.com
    reality-opts: {public-key: ${key}}
    network: xhttp
    xhttp-opts:
      mode: stream-up
      download-settings:
        server: download.example.com
        reality-opts: {short-id: ab}
  - name: Healthy
    type: ss
    server: ss.example.com
    port: 8388
    cipher: aes-128-gcm
    password: secret
`),
            ...ProxyUtils.parse(
                `vmess://${UUID}@upload.example.com:443?type=xhttp&security=tls&sni=upload.example.com&mode=stream-up&encryption=auto&extra=${extra}#VMess%20Xray%20Download%20Without%20Key`,
            ),
        ];
        expect(proxies).to.have.length(3);

        // 当成普通 TLS 输出会被 REALITY 服务端转给伪装站点，与 Egern 自己导入时一样丢弃
        for (const output of [
            produceInternal('Egern', proxies, EGERN_OPT_IN),
            loadProducedYaml('Egern', proxies, EGERN_OPT_IN).proxies,
        ]) {
            expect(
                output.map((item) => Object.values(item)[0].name),
            ).to.deep.equal(['Healthy']);
        }
    });

    it('carries Surge Snell v6 options to Egern', function () {
        const [snell] = ProxyUtils.parse(
            'Snell v6 = snell, snell.example.com, 44046, psk=secret-psk-12345, version=6, mode=unshaped, udp-port=8443, udp-relay=true',
        );
        for (const output of [
            produceInternal('Egern', snell, EGERN_OPT_IN),
            loadProducedYaml('Egern', snell, EGERN_OPT_IN).proxies,
        ]) {
            expectSubset(output[0], {
                snell: {
                    version: 6,
                    mode: 'unshaped',
                    udp_relay: true,
                    udp_port: 8443,
                },
            });
        }
    });

    it('reads the scMinPostsIntervalMs Sub-Store parks for Egern', function () {
        const link = (name, extra) =>
            `vless://${UUID}@x.example.com:443?type=xhttp&security=tls&sni=x.example.com&path=%2Fx&extra=${encodeURIComponent(
                JSON.stringify(extra),
            )}#${encodeURIComponent(name)}`;
        const proxies = ProxyUtils.parse(
            [
                link('Interval Minus One', { scMinPostsIntervalMs: -1 }),
                link('Interval Range', { scMinPostsIntervalMs: '10-50' }),
            ].join('\n'),
        );

        // Xray 的 scMinPostsIntervalMs 可以从 0 或负数起（-1 即不限速）。Sub-Store 的解析器把
        // 这样的值留在 _extra_unsupported 里，与 Egern 自己导入时一样照用
        for (const output of [
            produceInternal('Egern', proxies, EGERN_OPT_IN),
            loadProducedYaml('Egern', proxies, EGERN_OPT_IN).proxies,
        ]) {
            const xhttp = Object.fromEntries(
                output.map(({ vless }) => [vless.name, vless.transport.xhttp]),
            );
            expect(xhttp['Interval Minus One'].extra).to.deep.equal({
                sc_min_posts_interval_ms: -1,
            });
            expect(xhttp['Interval Range'].extra).to.deep.equal({
                sc_min_posts_interval_ms: '10-50',
            });
        }
    });

    it('speaks h2c on Clash plaintext XHTTP nodes as mihomo does', function () {
        const proxies = [
            ...ProxyUtils.parse(`proxies:
  - name: Plain Auto
    type: vless
    server: plain.example.com
    port: 80
    uuid: ${UUID}
    network: xhttp
    tls: false
    xhttp-opts: {path: /x, mode: auto}
  - name: Plain Split
    type: vmess
    server: plain.example.com
    port: 80
    uuid: ${UUID}
    alterId: 0
    cipher: auto
    network: xhttp
    alpn: [h2, http/1.1]
    xhttp-opts:
      path: /x
      mode: packet-up
      download-settings: {server: download.example.com, port: 8080}
  - name: Plain HTTP/1.1
    type: vless
    server: plain.example.com
    port: 80
    uuid: ${UUID}
    network: xhttp
    alpn: [http/1.1]
    xhttp-opts: {path: /x, mode: packet-up}
  - name: TLS
    type: vless
    server: tls.example.com
    port: 443
    uuid: ${UUID}
    network: xhttp
    tls: true
    xhttp-opts: {path: /x, mode: auto}
`),
            ...ProxyUtils.parse(
                `vless://${UUID}@plain.example.com:80?type=xhttp&security=none&path=%2Fx&mode=auto#Plain%20Link`,
            ),
        ];
        const getXhttp = (output, name) =>
            Object.values(
                output.find((item) => Object.values(item)[0].name === name),
            )[0].transport.xhttp;

        for (const output of [
            produceInternal('Egern', proxies, EGERN_OPT_IN),
            loadProducedYaml('Egern', proxies, EGERN_OPT_IN).proxies,
        ]) {
            // mihomo 与 Egern 自己导入 Clash 时，明文只有 alpn 恰为 http/1.1 才走 HTTP/1.1，
            // 其余走 h2c，下行也是
            expect(getXhttp(output, 'Plain Auto').alpn).to.equal('h2');
            const split = getXhttp(output, 'Plain Split');
            expect(split.alpn).to.equal('h2');
            expect(split.extra.download_settings).to.deep.equal({
                address: 'download.example.com',
                port: 8080,
                path: '/x',
                tls: false,
                alpn: 'h2',
            });
            expect(getXhttp(output, 'Plain HTTP/1.1').alpn).to.equal(
                'http/1.1',
            );
            // TLS 下 HTTP/2 本是缺省；分享链接按 Xray，明文缺省 HTTP/1.1
            expect(getXhttp(output, 'TLS')).to.not.have.property('alpn');
            expect(getXhttp(output, 'Plain Link')).to.not.have.property('alpn');
        }
    });

    it('emits Egern fingerprint_sha256 for supported TLS proxy types and transports', function () {
        const fingerprint = 'SHA256:FINGERPRINT';
        const proxies = [
            {
                type: 'http',
                name: 'Egern HTTPS Fingerprint',
                server: 'https.example.com',
                port: 443,
                tls: true,
                sni: 'sni.example.com',
                'tls-fingerprint': fingerprint,
            },
            {
                type: 'https',
                name: 'Egern Direct HTTPS Fingerprint',
                server: 'direct-https.example.com',
                port: 443,
                sni: 'direct-sni.example.com',
                'tls-fingerprint': fingerprint,
            },
            {
                type: 'trojan',
                name: 'Egern Trojan Fingerprint',
                server: 'trojan.example.com',
                port: 443,
                password: 'secret',
                'tls-fingerprint': fingerprint,
            },
            {
                type: 'anytls',
                name: 'Egern AnyTLS Fingerprint',
                server: 'anytls.example.com',
                port: 443,
                password: 'secret',
                'tls-fingerprint': fingerprint,
            },
            {
                type: 'hysteria2',
                name: 'Egern Hysteria2 Fingerprint',
                server: 'hy2.example.com',
                port: 443,
                password: 'secret',
                'tls-fingerprint': fingerprint,
            },
            {
                type: 'tuic',
                name: 'Egern TUIC Fingerprint',
                server: 'tuic.example.com',
                port: 443,
                uuid: UUID,
                password: 'secret',
                'tls-fingerprint': fingerprint,
            },
            {
                type: 'vmess',
                name: 'Egern VMess H2 Fingerprint',
                server: 'vmess-h2.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                tls: true,
                network: 'h2',
                sni: 'vmess-h2.example.com',
                'h2-opts': {
                    path: '/h2',
                    host: ['h2.example.com'],
                    headers: {
                        Host: 'fallback-h2.example.com',
                        b: 'a,b',
                    },
                },
                'tls-fingerprint': fingerprint,
            },
            {
                type: 'vmess',
                name: 'Egern VMess TLS Fingerprint',
                server: 'vmess-tls.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                tls: true,
                network: 'tcp',
                sni: 'vmess-tls.example.com',
                'tls-fingerprint': fingerprint,
            },
            {
                type: 'vmess',
                name: 'Egern VMess WSS Fingerprint',
                server: 'vmess-wss.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                tls: true,
                network: 'ws',
                sni: 'vmess-wss.example.com',
                'ws-opts': {
                    path: '/ws',
                    headers: {
                        Host: 'cdn.example.com',
                    },
                },
                'tls-fingerprint': fingerprint,
            },
            {
                type: 'vless',
                name: 'Egern VLESS H2 Fingerprint',
                server: 'vless-h2.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                network: 'h2',
                sni: 'vless-h2.example.com',
                'h2-opts': {
                    path: '/h2',
                    host: ['h2.example.com'],
                    headers: {
                        Host: 'fallback-h2.example.com',
                        b: 'a,b',
                    },
                },
                'tls-fingerprint': fingerprint,
            },
            {
                type: 'vless',
                name: 'Egern VLESS TLS Fingerprint',
                server: 'vless-tls.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                network: 'tcp',
                sni: 'vless-tls.example.com',
                'tls-fingerprint': fingerprint,
            },
            {
                type: 'vless',
                name: 'Egern VLESS WSS Fingerprint',
                server: 'vless-wss.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                network: 'ws',
                sni: 'vless-wss.example.com',
                'ws-opts': {
                    path: '/ws',
                    headers: {
                        Host: 'cdn.example.com',
                    },
                },
                'tls-fingerprint': fingerprint,
            },
        ];
        const getProxy = (items, type, name) =>
            items.find((item) => item[type]?.name === name)?.[type];

        const internal = produceInternal('Egern', proxies);
        const external = loadProducedYaml('Egern', proxies);

        for (const output of [internal, external.proxies]) {
            for (const [type, name] of [
                ['https', 'Egern HTTPS Fingerprint'],
                ['https', 'Egern Direct HTTPS Fingerprint'],
                ['trojan', 'Egern Trojan Fingerprint'],
                ['anytls', 'Egern AnyTLS Fingerprint'],
                ['hysteria2', 'Egern Hysteria2 Fingerprint'],
                ['tuic', 'Egern TUIC Fingerprint'],
            ]) {
                const producedProxy = getProxy(output, type, name);
                expectSubset(producedProxy, {
                    fingerprint_sha256: fingerprint,
                });
                expect(producedProxy).to.not.have.property('tls-fingerprint');
            }

            for (const [type, name, transport] of [
                ['vmess', 'Egern VMess H2 Fingerprint', 'http2'],
                ['vmess', 'Egern VMess TLS Fingerprint', 'tls'],
                ['vmess', 'Egern VMess WSS Fingerprint', 'wss'],
                ['vless', 'Egern VLESS H2 Fingerprint', 'http2'],
                ['vless', 'Egern VLESS TLS Fingerprint', 'tls'],
                ['vless', 'Egern VLESS WSS Fingerprint', 'wss'],
            ]) {
                const producedProxy = getProxy(output, type, name);
                expectSubset(producedProxy, {
                    transport: {
                        [transport]: {
                            fingerprint_sha256: fingerprint,
                        },
                    },
                });
                expect(producedProxy).to.not.have.property('tls-fingerprint');
            }

            expectSubset(
                getProxy(output, 'vmess', 'Egern VMess H2 Fingerprint'),
                {
                    transport: {
                        http2: {
                            headers: {
                                Host: 'h2.example.com',
                                b: 'a,b',
                            },
                            sni: 'vmess-h2.example.com',
                        },
                    },
                },
            );
            expectSubset(
                getProxy(output, 'vless', 'Egern VLESS H2 Fingerprint'),
                {
                    transport: {
                        http2: {
                            headers: {
                                Host: 'h2.example.com',
                                b: 'a,b',
                            },
                            sni: 'vless-h2.example.com',
                        },
                    },
                },
            );
        }
    });

    it('omits Egern fingerprint_sha256 for blank fingerprints and non-TLS transports', function () {
        const proxies = [
            {
                type: 'http',
                name: 'Egern HTTP Plain Fingerprint',
                server: 'http.example.com',
                port: 8080,
                'tls-fingerprint': 'SHA256:FINGERPRINT',
            },
            {
                type: 'https',
                name: 'Egern HTTPS Blank Fingerprint',
                server: 'https.example.com',
                port: 443,
                'tls-fingerprint': '   ',
            },
            {
                type: 'vmess',
                name: 'Egern VMess HTTP1 Fingerprint',
                server: 'vmess-http.example.com',
                port: 80,
                uuid: UUID,
                cipher: 'auto',
                network: 'http',
                'tls-fingerprint': 'SHA256:FINGERPRINT',
            },
            {
                type: 'vmess',
                name: 'Egern VMess WS Fingerprint',
                server: 'vmess-ws.example.com',
                port: 80,
                uuid: UUID,
                cipher: 'auto',
                network: 'ws',
                'ws-opts': {
                    path: '/ws',
                },
                'tls-fingerprint': 'SHA256:FINGERPRINT',
            },
            {
                type: 'vmess',
                name: 'Egern VMess TCP Fingerprint',
                server: 'vmess-tcp.example.com',
                port: 80,
                uuid: UUID,
                cipher: 'auto',
                network: 'tcp',
                'tls-fingerprint': 'SHA256:FINGERPRINT',
            },
            {
                type: 'vless',
                name: 'Egern VLESS HTTP1 Fingerprint',
                server: 'vless-http.example.com',
                port: 80,
                uuid: UUID,
                network: 'http',
                'tls-fingerprint': 'SHA256:FINGERPRINT',
            },
            {
                type: 'vless',
                name: 'Egern VLESS WS Fingerprint',
                server: 'vless-ws.example.com',
                port: 80,
                uuid: UUID,
                network: 'ws',
                'ws-opts': {
                    path: '/ws',
                },
                'tls-fingerprint': 'SHA256:FINGERPRINT',
            },
            {
                type: 'vless',
                name: 'Egern VLESS TCP Fingerprint',
                server: 'vless-tcp.example.com',
                port: 80,
                uuid: UUID,
                network: 'tcp',
                'tls-fingerprint': 'SHA256:FINGERPRINT',
            },
        ];
        const findByName = (items, name) =>
            Object.values(
                items.find((item) =>
                    Object.values(item).some((proxy) => proxy?.name === name),
                ),
            )[0];
        const expectNoFingerprint = (proxy) => {
            expect(proxy).to.not.have.property('fingerprint_sha256');
            expect(proxy).to.not.have.property('tls-fingerprint');
            if (proxy.transport) {
                for (const transport of Object.values(proxy.transport)) {
                    expect(transport).to.not.have.property(
                        'fingerprint_sha256',
                    );
                }
            }
        };

        const internal = produceInternal('Egern', proxies);
        const external = loadProducedYaml('Egern', proxies);

        for (const output of [internal, external.proxies]) {
            for (const proxy of proxies) {
                expectNoFingerprint(findByName(output, proxy.name));
            }
        }
    });

    it('trims Egern fingerprint_sha256 values', function () {
        const external = loadProducedYaml('Egern', {
            type: 'https',
            name: 'Egern HTTPS Trimmed Fingerprint',
            server: 'https.example.com',
            port: 443,
            'tls-fingerprint': '  SHA256:FINGERPRINT  ',
        });

        expect(external.proxies[0].https.fingerprint_sha256).to.equal(
            'SHA256:FINGERPRINT',
        );
    });

    it('keeps Mihomo h2 headers while lifting Host into h2-opts host', function () {
        const input = `proxies:
  - name: vmess-h2
    type: vmess
    server: server
    port: 443
    uuid: ${UUID}
    alterId: 32
    cipher: auto
    network: h2
    tls: true
    fingerprint: xxxx
    h2-opts:
      host:
        - http.example.com
        - http-alt.example.com
      headers:
        Host: v2ray.com
        b: a
      path:
`;
        const [proxy] = ProxyUtils.parse(input);
        const external = loadProducedYaml('Mihomo', [proxy]);
        const h2Opts = external.proxies[0]['h2-opts'];

        expect(h2Opts).to.deep.equal({
            host: ['http.example.com', 'http-alt.example.com'],
            headers: {
                b: 'a',
            },
            path: '/',
        });
        expect(external.proxies[0].servername).to.equal('http.example.com');
        expect(h2Opts.headers).to.not.have.property('Host');
        expect(h2Opts.headers).to.not.have.property('host');
    });

    it('keeps h2 Host arrays when lifting legacy headers into h2-opts host', function () {
        const proxy = {
            type: 'vmess',
            name: 'VMess H2 Legacy Host Array',
            server: 'server',
            port: 443,
            uuid: UUID,
            alterId: 0,
            cipher: 'auto',
            tls: true,
            network: 'h2',
            'h2-opts': {
                path: '/',
                headers: {
                    Host: ['cdn.example.com', 'alt.example.com'],
                    'User-Agent': 'curl/7.77.0',
                },
            },
        };

        for (const platform of ['Clash', 'Mihomo', 'Stash', 'Shadowrocket']) {
            const external = loadProducedYaml(platform, proxy);
            const h2Opts = external.proxies[0]['h2-opts'];

            expect(h2Opts).to.deep.equal({
                host: ['cdn.example.com', 'alt.example.com'],
                headers: {
                    'User-Agent': 'curl/7.77.0',
                },
                path: '/',
            });
            expect(h2Opts.headers).to.not.have.property('Host');
            expect(h2Opts.headers).to.not.have.property('host');
        }
    });

    it('keeps Mihomo HTTP headers and filters unsupported h2-connect/trusttunnel header variants', function () {
        const { result, errors } = captureErrors(() =>
            produceInternal('Mihomo', [
                {
                    type: 'http',
                    name: 'Mihomo HTTPS Headers',
                    server: 'https.example.com',
                    port: 443,
                    tls: true,
                    headers: {
                        'X-Token': 'abc',
                    },
                },
                {
                    type: 'h2-connect',
                    name: 'Mihomo H2 Headers',
                    server: 'h2.example.com',
                    port: 443,
                    headers: {
                        'X-Padding': '<random-string(16)>',
                    },
                },
                {
                    type: 'trusttunnel',
                    name: 'Mihomo Trust Headers',
                    server: 'trust.example.com',
                    port: 443,
                    headers: {
                        'X-Client': 'Surge',
                    },
                },
            ]),
        );

        expect(result).to.have.length(1);
        expectSubset(result[0], {
            type: 'http',
            name: 'Mihomo HTTPS Headers',
            headers: {
                'X-Token': 'abc',
            },
        });
        expect(errors).to.have.length(2);
        expect(errors[0]).to.include(
            'Target platform Mihomo does not support headers for HTTP/2 CONNECT proxy Mihomo H2 Headers',
        );
        expect(errors[1]).to.include(
            'Target platform Mihomo does not support headers for TrustTunnel proxy Mihomo Trust Headers',
        );
    });

    it('keeps Mihomo h2-connect/trusttunnel header variants when include-unsupported-proxy is enabled', function () {
        const { result, errors } = captureErrors(() =>
            produceInternal(
                'Mihomo',
                [
                    {
                        type: 'h2-connect',
                        name: 'Mihomo H2 Headers',
                        server: 'h2.example.com',
                        port: 443,
                        headers: {
                            'X-Padding': '<random-string(16)>',
                        },
                    },
                    {
                        type: 'trusttunnel',
                        name: 'Mihomo Trust Headers',
                        server: 'trust.example.com',
                        port: 443,
                        headers: {
                            'X-Client': 'Surge',
                        },
                    },
                ],
                { 'include-unsupported-proxy': true },
            ),
        );

        expect(result).to.have.length(2);
        expectSubset(result[0], {
            type: 'h2-connect',
            name: 'Mihomo H2 Headers',
            headers: {
                'X-Padding': '<random-string(16)>',
            },
        });
        expectSubset(result[1], {
            type: 'trusttunnel',
            name: 'Mihomo Trust Headers',
            headers: {
                'X-Client': 'Surge',
            },
        });
        expect(errors).to.have.length(0);
    });

    it('distinguishes sing-box SSH private key content from paths', function () {
        const privateKey =
            '-----BEGIN OPENSSH PRIVATE KEY-----\ntest-key-data\n-----END OPENSSH PRIVATE KEY-----';
        const encryptedKey =
            '-----BEGIN ENCRYPTED PRIVATE KEY-----\ntest-key-data\n-----END ENCRYPTED PRIVATE KEY-----';
        for (const [options, expected] of [
            [{ 'private-key': privateKey }, { private_key: privateKey }],
            [{ 'private-key': encryptedKey }, { private_key: encryptedKey }],
            [{ 'private-key': './id_rsa' }, { private_key_path: './id_rsa' }],
            [
                { 'private-key': '/keys/id_ed25519' },
                { private_key_path: '/keys/id_ed25519' },
            ],
            [{ privateKey }, { private_key: privateKey }],
            [{ privateKey: './id_rsa' }, { private_key_path: './id_rsa' }],
            [
                { 'private-key': privateKey, privateKey: './id_rsa' },
                { private_key: privateKey },
            ],
            [
                { 'private-key': './id_rsa', privateKey },
                { private_key_path: './id_rsa' },
            ],
            [
                { 'private-key': '', privateKey: './id_rsa' },
                { private_key_path: './id_rsa' },
            ],
            [{ 'private-key': '' }, {}],
            [{}, {}],
        ]) {
            const output = loadProducedJson('sing-box', {
                type: 'ssh',
                name: 'SSH',
                server: 'ssh.example.com',
                port: 22,
                username: 'user',
                'private-key-passphrase': 'test-passphrase',
                ...options,
            });

            expect(output.outbounds).to.deep.equal([
                {
                    type: 'ssh',
                    tag: 'SSH',
                    server: 'ssh.example.com',
                    server_port: 22,
                    user: 'user',
                    private_key_passphrase: 'test-passphrase',
                    ...expected,
                },
            ]);
        }
    });

    it('preserves supported HTTP root headers for sing-box and JSON outputs', function () {
        const buildProxy = (name) => ({
            type: 'http',
            name,
            server: 'http.example.com',
            port: 8080,
            username: 'user',
            password: 'pass',
            headers: {
                'X-Token': 'abc',
            },
        });

        const singBoxInternal = produceInternal(
            'sing-box',
            buildProxy('sing-box HTTP Headers'),
        );
        const singBoxExternal = loadProducedJson(
            'sing-box',
            buildProxy('sing-box HTTP Headers'),
        );
        const jsonExternal = loadProducedJson(
            'JSON',
            buildProxy('JSON HTTP Headers'),
        );

        expect(singBoxInternal).to.have.length(1);
        expectSubset(singBoxInternal[0], {
            type: 'http',
            tag: 'sing-box HTTP Headers',
            headers: {
                'X-Token': 'abc',
            },
        });
        expectSubset(singBoxExternal.outbounds[0], {
            type: 'http',
            tag: 'sing-box HTTP Headers',
            headers: {
                'X-Token': 'abc',
            },
        });
        expectSubset(jsonExternal[0], {
            type: 'http',
            name: 'JSON HTTP Headers',
            headers: {
                'X-Token': 'abc',
            },
        });
    });

    it('maps shadowsocks obfs plugin fields into Egern nested structures', function () {
        const proxy = {
            type: 'ss',
            name: 'Egern SS Obfs TLS',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'obfs',
            'plugin-opts': {
                mode: 'tls',
                host: 'legacy.example.com',
                path: '/legacy',
            },
        };

        const internal = produceInternal('Egern', proxy)[0];
        const external = loadProducedYaml('Egern', proxy);

        expectSubset(internal, {
            shadowsocks: {
                name: 'Egern SS Obfs TLS',
                method: 'aes-128-gcm',
                server: 'ss.example.com',
                port: 8388,
                password: 'secret',
                obfs: 'tls',
                obfs_host: 'legacy.example.com',
                obfs_uri: '/legacy',
            },
        });
        expectSubset(external.proxies[0], {
            shadowsocks: {
                name: 'Egern SS Obfs TLS',
                obfs: 'tls',
                obfs_host: 'legacy.example.com',
                obfs_uri: '/legacy',
            },
        });
    });

    it('preserves numeric v2ray-plugin mux values across non-Mihomo Clash-family YAML producers', function () {
        const buildProxy = (name, mux) => ({
            type: 'ss',
            name,
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            'skip-cert-verify': false,
            plugin: 'v2ray-plugin',
            'plugin-opts': {
                mode: 'websocket',
                host: 'cdn.example.com',
                path: '/socket',
                tls: true,
                'skip-cert-verify': true,
                mux,
            },
        });

        for (const platform of ['Clash', 'Shadowrocket', 'Stash']) {
            const internal = produceInternal(platform, [
                buildProxy(`${platform} Mux On`, 1),
                buildProxy(`${platform} Mux Off`, 0),
            ]);

            expect(internal, platform).to.have.length(2);
            expectSubset(internal[0], {
                name: `${platform} Mux On`,
                'plugin-opts': {
                    tls: true,
                    'skip-cert-verify': true,
                    mux: 1,
                },
            });
            expectSubset(internal[1], {
                name: `${platform} Mux Off`,
                'plugin-opts': {
                    tls: true,
                    'skip-cert-verify': true,
                    mux: 0,
                },
            });
        }
    });

    it('normalizes plugin mux values to booleans for Mihomo-compatible YAML producers', function () {
        const buildProxy = (name, mux) => ({
            type: 'ss',
            name,
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'v2ray-plugin',
            'plugin-opts': {
                mode: 'websocket',
                host: 'cdn.example.com',
                path: '/socket',
                tls: true,
                mux,
            },
        });
        const cases = [
            ['Number On', 1, true],
            ['Number Off', 0, false],
            ['Boolean On', true, true],
            ['Boolean Off', false, false],
            ['String True', ' TRUE ', true],
            ['String False', ' false ', false],
            ['String One', '1', true],
            ['String Zero', '0', false],
        ];
        const proxies = cases.map(([name, mux]) =>
            buildProxy(`Mihomo ${name}`, mux),
        );

        for (const platform of ['Mihomo', 'ClashMeta']) {
            const internal = produceInternal(platform, proxies);
            const external = loadProducedYaml(platform, proxies);

            expect(internal, platform).to.have.length(cases.length);
            expect(external.proxies, platform).to.have.length(cases.length);

            cases.forEach(([name, , expected], index) => {
                expect(
                    internal[index]['plugin-opts'].mux,
                    `${platform} internal ${name}`,
                ).to.equal(expected);
                expect(
                    external.proxies[index]['plugin-opts'].mux,
                    `${platform} external ${name}`,
                ).to.equal(expected);
            });
        }
    });

    it('preserves Mihomo shadowsocks gost-plugin options with boolean mux', function () {
        const proxy = {
            type: 'ss',
            name: 'Mihomo Gost Plugin',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'gost-plugin',
            'plugin-opts': {
                mode: 'websocket',
                tls: true,
                fingerprint: 'SHA256:TEST',
                certificate: 'inline-test-client-cert',
                'private-key': 'inline-test-client-key',
                'skip-cert-verify': true,
                host: 'cdn.example.com',
                path: '/socket',
                mux: 1,
                headers: {
                    custom: 'value',
                },
            },
        };

        const internal = produceInternal('Mihomo', proxy);
        const external = loadProducedYaml('Mihomo', proxy);
        const expected = {
            type: 'ss',
            name: 'Mihomo Gost Plugin',
            plugin: 'gost-plugin',
            'plugin-opts': {
                mode: 'websocket',
                tls: true,
                fingerprint: 'SHA256:TEST',
                certificate: 'inline-test-client-cert',
                'private-key': 'inline-test-client-key',
                'skip-cert-verify': true,
                host: 'cdn.example.com',
                path: '/socket',
                mux: true,
                headers: {
                    custom: 'value',
                },
            },
        };

        expect(internal).to.have.length(1);
        expectSubset(internal[0], expected);
        expectSubset(external.proxies[0], expected);
    });

    it('keeps legacy single-line proxy output by default for Clash-style YAML producers', function () {
        const proxy = {
            type: 'ss',
            name: 'Legacy YAML',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
        };

        for (const platform of [
            'Clash',
            'ClashMeta',
            'Shadowrocket',
            'Stash',
            'Egern',
        ]) {
            const output = produceExternal(platform, proxy);

            expect(output, platform).to.match(/\n {2}- \{/);
        }
    });

    it('emits pretty yaml for Clash-style YAML producers when prettyYaml is enabled', function () {
        const proxy = {
            type: 'ss',
            name: 'Real YAML',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
        };

        for (const platform of [
            'Clash',
            'ClashMeta',
            'Shadowrocket',
            'Stash',
            'Egern',
        ]) {
            const output = produceExternal(platform, proxy, {
                prettyYaml: true,
            });
            const external = loadProducedYaml(platform, proxy, {
                prettyYaml: true,
            });

            expect(output, platform).to.not.match(/\n {2}- \{/);
            expect(external.proxies, platform).to.have.length(1);

            if (platform === 'Egern') {
                expectSubset(external.proxies[0], {
                    shadowsocks: {
                        name: 'Real YAML',
                    },
                });
            } else {
                expectSubset(external.proxies[0], {
                    type: 'ss',
                    name: 'Real YAML',
                });
            }
        }
    });

    it('emits WireGuard interface CIDR suffixes for Mihomo and Shadowrocket outputs', function () {
        const proxies = [
            {
                type: 'wireguard',
                name: 'WG Explicit CIDR',
                server: 'wg-explicit.example.com',
                port: 51820,
                'private-key': 'private-key-1',
                'public-key': 'public-key-1',
                ip: '10.0.0.2',
                ipv6: 'fd00::2',
                'ip-cidr': 24,
                'ipv6-cidr': 64,
            },
            {
                type: 'wireguard',
                name: 'WG Default CIDR',
                server: 'wg-default.example.com',
                port: 51820,
                'private-key': 'private-key-2',
                'public-key': 'public-key-2',
                ip: '10.0.0.3',
                ipv6: 'fd00::3',
            },
        ];

        for (const platform of ['Mihomo', 'Shadowrocket']) {
            const output = loadProducedYaml(platform, proxies);
            const explicit = output.proxies.find(
                (proxy) => proxy.name === 'WG Explicit CIDR',
            );
            const defaults = output.proxies.find(
                (proxy) => proxy.name === 'WG Default CIDR',
            );

            expectSubset(explicit, {
                ip: '10.0.0.2/24',
                ipv6: 'fd00::2/64',
            });
            expectSubset(defaults, {
                ip: '10.0.0.3/32',
                ipv6: 'fd00::3/128',
            });
            expect(explicit).to.not.have.property('ip-cidr');
            expect(explicit).to.not.have.property('ipv6-cidr');
            expect(defaults).to.not.have.property('ip-cidr');
            expect(defaults).to.not.have.property('ipv6-cidr');
        }
    });

    it('emits WireGuard address CIDR suffixes for sing-box exports', function () {
        const output = loadProducedJson('sing-box', [
            {
                type: 'wireguard',
                name: 'Sing-box WG Explicit CIDR',
                server: 'wg-explicit.example.com',
                port: 51820,
                system: true,
                _name: 'wg-test',
                _listen_port: '51821',
                _on_demand: true,
                _udp_mapping: 'address_dependent',
                _udp_filtering: 'address_and_port_dependent',
                _udp_nat_max: '8192',
                'private-key': 'private-key-1',
                'public-key': 'public-key-1',
                ip: '10.0.0.2',
                ipv6: 'fd00::2',
                'ip-cidr': 24,
                'ipv6-cidr': 64,
            },
            {
                type: 'wireguard',
                name: 'Sing-box WG Default CIDR',
                server: 'wg-default.example.com',
                port: 51820,
                'private-key': 'private-key-2',
                'public-key': 'public-key-2',
                ip: '10.0.0.3',
                ipv6: 'fd00::3',
            },
        ]);

        const explicit = output.endpoints.find(
            (endpoint) => endpoint.tag === 'Sing-box WG Explicit CIDR',
        );
        const defaults = output.endpoints.find(
            (endpoint) => endpoint.tag === 'Sing-box WG Default CIDR',
        );

        expectSubset(explicit, {
            type: 'wireguard',
            tag: 'Sing-box WG Explicit CIDR',
            system: true,
            name: 'wg-test',
            listen_port: 51821,
            on_demand: true,
            udp_mapping: 'address_dependent',
            udp_filtering: 'address_and_port_dependent',
            udp_nat_max: 8192,
            address: ['10.0.0.2/24', 'fd00::2/64'],
        });
        expectSubset(defaults, {
            type: 'wireguard',
            address: ['10.0.0.3/32', 'fd00::3/128'],
        });
        expect(defaults).to.not.have.any.keys(
            'name',
            'listen_port',
            'on_demand',
            'udp_mapping',
            'udp_filtering',
            'udp_nat_max',
        );
    });

    it('keeps top-level WireGuard allowed-ips in sing-box peers', function () {
        const output = loadProducedJson('sing-box', [
            {
                type: 'wireguard',
                name: 'Sing-box WG Short Allowed IPs',
                server: 'wg-short.example.com',
                port: 51820,
                'private-key': 'private-key-1',
                'public-key': 'public-key-1',
                ip: '10.0.0.2',
                'allowed-ips': ['10.0.0.0/24'],
            },
            {
                type: 'wireguard',
                name: 'Sing-box WG String Allowed IPs',
                server: 'wg-string.example.com',
                port: 51820,
                'private-key': 'private-key-2',
                'public-key': 'public-key-2',
                ip: '10.0.0.3',
                'allowed-ips': '10.0.0.0/24, 192.168.1.0/24',
            },
            {
                type: 'wireguard',
                name: 'Sing-box WG Peer Allowed IPs',
                server: 'wg-peer.example.com',
                port: 51820,
                'private-key': 'private-key-3',
                ip: '10.0.0.4',
                'allowed-ips': ['10.0.0.0/24'],
                peers: [
                    {
                        server: 'wg-peer.example.com',
                        port: 51820,
                        'public-key': 'public-key-3',
                        'allowed-ips': ['172.16.0.0/16'],
                    },
                ],
            },
        ]);

        const byTag = (tag) =>
            output.endpoints.find((endpoint) => endpoint.tag === tag);

        expect(
            byTag('Sing-box WG Short Allowed IPs').peers[0].allowed_ips,
        ).to.deep.equal(['10.0.0.0/24']);
        expect(
            byTag('Sing-box WG String Allowed IPs').peers[0].allowed_ips,
        ).to.deep.equal(['10.0.0.0/24', '192.168.1.0/24']);
        expect(
            byTag('Sing-box WG Peer Allowed IPs').peers[0].allowed_ips,
        ).to.deep.equal(['172.16.0.0/16']);
    });

    it('gates sing-box MASQUE endpoints on includeUnsupportedProxy', function () {
        const proxies = ProxyUtils.parse(
            [
                'Surge MASQUE = masque,masque.example.com,443,username=user,password=secret,sni=sni.example.com,server-cert-verify-name=sni.example.com,underlying-proxy=Upstream',
                JSON.stringify({
                    type: 'masque',
                    name: 'MASQUE HTTP/2',
                    server: 'masque.example.com',
                    port: 443,
                    network: 'h2',
                    path: '/tunnel/{target}/{ipproto}/',
                    headers: { 'X-Test': ['one', 'two'] },
                    'advertise-routes': '192.0.2.0/24',
                    system: false,
                    _on_demand: false,
                    _udp_nat_max: 0,
                    _keep_alive_period: '30s',
                    _initial_packet_size: 1350,
                }),
                'Upstream = http,upstream.example.com,8080',
            ].join('\n'),
        );
        const opts = { 'include-unsupported-proxy': true };
        const { endpoints, outbounds } = loadProducedJson(
            'sing-box',
            proxies,
            opts,
        );
        expect(outbounds.map((proxy) => proxy.tag)).to.deep.equal(['Upstream']);
        expect(endpoints).to.have.length(2);
        expectSubset(endpoints[0], {
            type: 'masque-client',
            tag: 'Surge MASQUE',
            server: 'masque.example.com',
            server_port: 443,
            username: 'user',
            password: 'secret',
            detour: 'Upstream',
            tls: {
                enabled: true,
                server_name: 'sni.example.com',
                insecure: false,
            },
        });
        expect(endpoints[0].tls).to.not.have.property(
            'certificate_server_name',
        );
        expectSubset(endpoints[1], {
            type: 'masque-client',
            tag: 'MASQUE HTTP/2',
            version: 2,
            path: '/tunnel/{target}/{ipproto}/',
            headers: { 'X-Test': ['one', 'two'] },
            advertise_routes: ['192.0.2.0/24'],
            system: false,
            on_demand: false,
            udp_nat_max: 0,
            keep_alive_period: '30s',
        });
        expect(endpoints[1]).to.not.have.property('initial_packet_size');
        expect(
            JSON.parse(
                JSON.stringify(produceInternal('sing-box', proxies, opts)),
            ),
        ).to.deep.equal([...endpoints, ...outbounds]);

        for (const disabled of [{}, { 'include-unsupported-proxy': false }]) {
            const { result } = captureErrors(() =>
                loadProducedJson('sing-box', proxies, disabled),
            );
            expect(result).to.deep.equal({ endpoints: [], outbounds });
        }
    });

    it('uses the MASQUE HTTP version when exporting transport options', function () {
        const proxies = [0, 1, 3].map((version) => ({
            type: 'masque',
            name: `MASQUE ${version}`,
            server: 'masque.example.com',
            port: 443,
            _version: `${version}`,
            _disable_version_fallback: true,
            _idle_timeout: '1m',
            _initial_packet_size: '1350',
            _disable_path_mtu_discovery: false,
            'client-fingerprint': 'chrome',
        }));
        const { endpoints } = loadProducedJson('sing-box', proxies, {
            'include-unsupported-proxy': true,
        });
        expect(endpoints.map((endpoint) => endpoint.version)).to.deep.equal([
            0, 1, 3,
        ]);
        for (const endpoint of [endpoints[0], endpoints[2]]) {
            expectSubset(endpoint, {
                disable_version_fallback: true,
                idle_timeout: '1m',
                initial_packet_size: 1350,
                disable_path_mtu_discovery: false,
            });
            expect(endpoint.tls).to.not.have.property('utls');
        }
        expect(endpoints[1]).to.not.have.any.keys(
            'idle_timeout',
            'initial_packet_size',
            'disable_path_mtu_discovery',
        );
        expect(endpoints[1].tls.utls).to.deep.equal({
            enabled: true,
            fingerprint: 'chrome',
        });
    });

    it('skips MASQUE inputs incompatible with sing-box CONNECT-IP', function () {
        const proxy = {
            type: 'masque',
            name: 'MASQUE',
            server: 'masque.example.com',
            port: 443,
        };
        const proxies = [
            { ...proxy, network: 'h3-l4proxy' },
            {
                ...proxy,
                'private-key': 'example-key',
                'public-key': 'example-key',
            },
            { ...proxy, 'keystore-client-cert': 'existing-entry' },
            {
                ...proxy,
                sni: 'sni.example.com',
                'name-cert-verify': 'verify.example.com',
            },
            { ...proxy, _version: '4' },
            { ...proxy, port: '443x' },
        ];
        const { result, errors } = captureErrors(() =>
            loadProducedJson('sing-box', proxies, {
                'include-unsupported-proxy': true,
            }),
        );
        expect(result).to.deep.equal({ endpoints: [], outbounds: [] });
        expect(errors).to.have.length(proxies.length);
    });

    it('emits Tailscale endpoint fields for sing-box exports', function () {
        const output = loadProducedJson('sing-box', {
            type: 'tailscale',
            name: 'Mihomo TS',
            _listen_port: '41641',
            _taildrop_directory: './taildrop',
            _on_demand: true,
            'state-dir': './mihomo-ts',
            'auth-key': 'tskey-auth-test',
            'control-url': 'https://headscale.example.com',
            ephemeral: true,
            hostname: 'sub-store',
            udp: true,
            'accept-routes': true,
            'exit-node': '100.64.0.1',
            'exit-node-allow-lan-access': true,
            'dialer-proxy': 'proxy-out',
            'udp-timeout': '30s',
        });

        const mihomo = output.endpoints.find(
            (endpoint) => endpoint.tag === 'Mihomo TS',
        );

        expectSubset(mihomo, {
            type: 'tailscale',
            listen_port: 41641,
            taildrop_directory: './taildrop',
            on_demand: true,
            state_directory: './mihomo-ts',
            auth_key: 'tskey-auth-test',
            control_url: 'https://headscale.example.com',
            ephemeral: true,
            hostname: 'sub-store',
            accept_routes: true,
            exit_node: '100.64.0.1',
            exit_node_allow_lan_access: true,
            detour: 'proxy-out',
            udp_timeout: '30s',
        });
        expect(mihomo).to.not.have.property('udp');
    });

    it('preserves false and zero in sing-box endpoint options without leaking protocol fields', function () {
        const { endpoints } = loadProducedJson(
            'sing-box',
            ['wireguard', 'tailscale'].map((type) => ({
                type,
                name: type,
                server: 'wg.example.com',
                port: 51820,
                ip: '10.0.0.2',
                'private-key': 'private-key',
                'public-key': 'public-key',
                _name: 'wg-test',
                _listen_port: 0,
                _on_demand: false,
                _udp_mapping: 'endpoint_independent',
                _udp_filtering: 'endpoint_independent',
                _udp_nat_max: 0,
                _taildrop_directory: './taildrop',
            })),
        );

        expect(endpoints).to.have.length(2);
        for (const endpoint of endpoints) {
            expectSubset(endpoint, { listen_port: 0, on_demand: false });
            expect(
                Object.keys(endpoint).some((key) => key.startsWith('_')),
            ).to.equal(false);
        }
        expectSubset(endpoints[0], {
            name: 'wg-test',
            udp_mapping: 'endpoint_independent',
            udp_filtering: 'endpoint_independent',
            udp_nat_max: 0,
        });
        expect(endpoints[0]).to.not.have.property('taildrop_directory');
        expect(endpoints[1].taildrop_directory).to.equal('./taildrop');
        expect(endpoints[1]).to.not.have.any.keys(
            'name',
            'udp_mapping',
            'udp_filtering',
            'udp_nat_max',
        );
    });

    it('validates optional sing-box endpoint values and integer bounds', function () {
        for (const [value, listenPort, udpNatMax] of [
            [undefined, undefined, undefined],
            [null, undefined, undefined],
            ['0', 0, 0],
            [65535, 65535, 65535],
            [65536, undefined, 65536],
            ['4294967295', undefined, 4294967295],
            [4294967296, undefined, undefined],
            [-1, undefined, undefined],
            [1.5, undefined, undefined],
            ['51820x', undefined, undefined],
            [true, undefined, undefined],
        ]) {
            const { endpoints } = loadProducedJson(
                'sing-box',
                ['wireguard', 'tailscale'].map((type) => ({
                    type,
                    name: type,
                    server: 'wg.example.com',
                    port: 51820,
                    ip: '10.0.0.2',
                    'private-key': 'private-key',
                    'public-key': 'public-key',
                    _listen_port: value,
                    _udp_nat_max: value,
                    _on_demand: 'false',
                    _name: 123,
                    _taildrop_directory: true,
                    _udp_mapping: 'invalid',
                    _udp_filtering: 'invalid',
                })),
            );

            expect(endpoints).to.have.length(2);
            for (const endpoint of endpoints) {
                expect(endpoint.listen_port).to.equal(listenPort);
                expect(endpoint).to.not.have.any.keys(
                    'on_demand',
                    'name',
                    'taildrop_directory',
                    'udp_mapping',
                    'udp_filtering',
                );
            }
            expect(endpoints[0].udp_nat_max).to.equal(udpNatMax);
            expect(endpoints[1]).to.not.have.property('udp_nat_max');
        }
    });

    it('does not mix Tailscale control_http_client with legacy sing-box dialer fields', function () {
        const output = loadProducedJson('sing-box', {
            type: 'tailscale',
            name: 'Tailscale Control Client',
            'control-http-client': {
                detour: 'control-out',
            },
            'dialer-proxy': 'legacy-out',
        });

        const tailscale = output.endpoints.find(
            (endpoint) => endpoint.tag === 'Tailscale Control Client',
        );

        expect(tailscale.control_http_client).to.deep.equal({
            detour: 'control-out',
        });
        expect(tailscale).to.not.have.property('detour');
    });

    it('emits boolean ssh_server for sing-box Tailscale endpoints', function () {
        const output = loadProducedJson('sing-box', {
            type: 'tailscale',
            name: 'Tailscale SSH Boolean',
            'ssh-server': true,
        });

        const tailscale = output.endpoints.find(
            (endpoint) => endpoint.tag === 'Tailscale SSH Boolean',
        );

        expect(tailscale.ssh_server).to.equal(true);
    });

    it('emits object ssh_server for sing-box Tailscale endpoints', function () {
        const output = loadProducedJson('sing-box', {
            type: 'tailscale',
            name: 'Tailscale SSH Object',
            'ssh-server': {
                enabled: false,
                'disable-pty': true,
                'disable-sftp': true,
                'disable-forwarding': true,
            },
        });

        const tailscale = output.endpoints.find(
            (endpoint) => endpoint.tag === 'Tailscale SSH Object',
        );

        expect(tailscale.ssh_server).to.deep.equal({
            enabled: false,
            disable_pty: true,
            disable_sftp: true,
            disable_forwarding: true,
        });
    });

    it('does not emit gecko packet sizes for sing-box when using default values', function () {
        const output = loadProducedJson('sing-box', {
            type: 'hysteria2',
            name: 'Gecko Default Sizes',
            server: 'hy2.example.com',
            port: 443,
            password: 'secret',
            obfs: 'gecko',
            'obfs-password': 'mask',
        });

        const hysteria2 = output.outbounds.find(
            (outbound) => outbound.tag === 'Gecko Default Sizes',
        );

        expectSubset(hysteria2, {
            type: 'hysteria2',
            obfs: {
                type: 'gecko',
                password: 'mask',
            },
        });
        expect(hysteria2.obfs).to.not.have.property('min_packet_size');
        expect(hysteria2.obfs).to.not.have.property('max_packet_size');
    });

    it('emits a single gecko packet size for sing-box and relies on the other default', function () {
        const minOnlyOutput = loadProducedJson('sing-box', {
            type: 'hysteria2',
            name: 'Gecko Min Only',
            server: 'hy2.example.com',
            port: 443,
            password: 'secret',
            obfs: 'gecko',
            'obfs-password': 'mask',
            'obfs-min-packet-size': 600,
        });
        const maxOnlyOutput = loadProducedJson('sing-box', {
            type: 'hysteria2',
            name: 'Gecko Max Only',
            server: 'hy2.example.com',
            port: 443,
            password: 'secret',
            obfs: 'gecko',
            'obfs-password': 'mask',
            'obfs-max-packet-size': 1300,
        });

        const minOnly = minOnlyOutput.outbounds.find(
            (outbound) => outbound.tag === 'Gecko Min Only',
        );
        const maxOnly = maxOnlyOutput.outbounds.find(
            (outbound) => outbound.tag === 'Gecko Max Only',
        );

        expectSubset(minOnly, {
            obfs: {
                type: 'gecko',
                password: 'mask',
                min_packet_size: 600,
            },
        });
        expect(minOnly.obfs).to.not.have.property('max_packet_size');

        expectSubset(maxOnly, {
            obfs: {
                type: 'gecko',
                password: 'mask',
                max_packet_size: 1300,
            },
        });
        expect(maxOnly.obfs).to.not.have.property('min_packet_size');
    });

    it('does not emit invalid gecko packet sizes for sing-box', function () {
        const { result, errors } = captureErrors(() =>
            produceInternal('sing-box', [
                {
                    type: 'hysteria2',
                    name: 'Gecko Invalid Decimal',
                    server: 'hy2.example.com',
                    port: 443,
                    password: 'secret',
                    obfs: 'gecko',
                    'obfs-password': 'mask',
                    'obfs-min-packet-size': '600.5',
                },
                {
                    type: 'hysteria2',
                    name: 'Gecko Invalid Range',
                    server: 'hy2.example.com',
                    port: 443,
                    password: 'secret',
                    obfs: 'gecko',
                    'obfs-password': 'mask',
                    'obfs-min-packet-size': 1300,
                },
            ]),
        );

        expect(errors).to.have.length(2);
        expect(errors[0]).to.include('Gecko Invalid Decimal');
        expect(errors[1]).to.include('Gecko Invalid Range');
        for (const hysteria2 of result) {
            expect(hysteria2.obfs).to.deep.equal({
                type: 'gecko',
                password: 'mask',
            });
        }
    });

    it('clamps oversized gecko max packet size for sing-box and logs a warning', function () {
        const { result, warnings } = captureWarns(() =>
            produceInternal('sing-box', {
                type: 'hysteria2',
                name: 'Gecko Oversized Max',
                server: 'hy2.example.com',
                port: 443,
                password: 'secret',
                obfs: 'gecko',
                'obfs-password': 'mask',
                'obfs-min-packet-size': 1024,
                'obfs-max-packet-size': 4096,
            }),
        );

        expect(warnings).to.have.length(1);
        expect(warnings[0]).to.include('Gecko Oversized Max');
        expect(warnings[0]).to.include('clamped to 2048');
        expectSubset(result[0], {
            obfs: {
                type: 'gecko',
                password: 'mask',
                min_packet_size: 1024,
                max_packet_size: 2048,
            },
        });
    });

    it('converts certificate fingerprints to Base64 for sing-box TLS outbounds', function () {
        const fingerprint =
            'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
        const sha256 = '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=';
        const colonFingerprint = fingerprint.match(/.{2}/g).join(':');
        const proxies = [
            'http',
            'vmess',
            'vless',
            'trojan',
            'naive',
            'hysteria',
            'hysteria2',
            'tuic',
            'anytls',
        ].map((type, index) => ({
            type,
            name: `${type} Pinned`,
            server: 'proxy.example.com',
            port: 443,
            password: 'secret',
            uuid: UUID,
            cipher: 'auto',
            alterId: 0,
            tls: true,
            'tls-fingerprint': [
                fingerprint,
                fingerprint.toUpperCase(),
                `  ${colonFingerprint.toUpperCase()}  `,
            ][index % 3],
        }));
        proxies.push({
            type: 'ss',
            name: 'ShadowTLS Pinned',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'shadow-tls',
            'plugin-opts': {
                host: 'mask.example.com',
                password: 'shadow-secret',
                version: 3,
            },
            fingerprint: colonFingerprint,
        });
        const { result, warnings } = captureWarns(() =>
            produceInternal('sing-box', proxies),
        );

        expect(warnings).to.be.empty;
        for (const output of [
            result,
            loadProducedJson('sing-box', proxies).outbounds,
        ]) {
            expect(output).to.have.length(proxies.length + 1);
            for (const outbound of output) {
                if (outbound.type === 'shadowsocks') continue;
                expect(outbound.tls.certificate_sha256).to.deep.equal([sha256]);
                expect(outbound.tls).to.not.have.property(
                    'certificate_public_key_sha256',
                );
            }
        }
    });

    it('prefers explicit certificate hashes and preserves existing TLS verification for sing-box', function () {
        const sha256 = '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=';
        const proxy = {
            type: 'vless',
            name: 'VLESS Pinned',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            'tls-fingerprint': 'invalid',
        };

        for (const override of [
            [sha256],
            [sha256, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='],
            sha256,
            [],
        ]) {
            const output = loadProducedJson('sing-box', {
                ...proxy,
                _certificate_sha256: override,
            });
            expect(output.outbounds).to.have.length(1);
            expect(output.outbounds[0].tls.certificate_sha256).to.deep.equal(
                override,
            );
        }

        for (const options of [
            { _certificate: ['certificate'] },
            { _certificate_path: 'certificate.pem' },
            { _certificate_public_key_sha256: [sha256] },
            { 'reality-opts': { 'public-key': 'pubkey', 'short-id': '08' } },
            { tls: false },
        ]) {
            const [output] = produceInternal('sing-box', {
                ...proxy,
                ...options,
            });
            expect(output).to.be.an('object');
            expect(output.tls || {}).to.not.have.property('certificate_sha256');
        }
    });

    it('shares certificate settings and empty-array handling between sing-box TLS and ShadowTLS', function () {
        const sha256 = '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=';
        const base = {
            name: 'Shared Certificate Settings',
            server: 'proxy.example.com',
            port: 443,
            password: 'secret',
            'skip-cert-verify': true,
            'tls-fingerprint':
                'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        };
        for (const protocol of [
            { type: 'trojan' },
            {
                type: 'ss',
                cipher: 'aes-128-gcm',
                plugin: 'shadow-tls',
                'plugin-opts': {
                    host: 'mask.example.com',
                    password: 'shadow-secret',
                    version: 3,
                },
            },
        ]) {
            for (const [options, expected] of [
                [
                    { _certificate: [] },
                    { certificate: [], certificate_sha256: [sha256] },
                ],
                [
                    { _certificate_public_key_sha256: [] },
                    {
                        certificate_public_key_sha256: [],
                        certificate_sha256: [sha256],
                    },
                ],
                [{ ca: 'ca.pem' }, { certificate_path: 'ca.pem' }],
                [{ ca_str: 'certificate' }, { certificate: ['certificate'] }],
                [{ 'ca-str': 'certificate' }, { certificate: ['certificate'] }],
                [
                    { _certificate: ['certificate'] },
                    { certificate: ['certificate'] },
                ],
                [
                    { _certificate_path: 'ca.pem' },
                    { certificate_path: 'ca.pem' },
                ],
                [
                    { _certificate_public_key_sha256: [sha256] },
                    { certificate_public_key_sha256: [sha256] },
                ],
                [
                    {
                        'ca-str': 'default certificate',
                        _certificate: ['override certificate'],
                    },
                    { certificate: ['override certificate'] },
                ],
                [
                    { ca: 'default.pem', _certificate_path: 'override.pem' },
                    { certificate_path: 'override.pem' },
                ],
                [{ _certificate_sha256: [] }, { certificate_sha256: [] }],
                [
                    {
                        _certificate_sha256:
                            'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                    },
                    {
                        certificate_sha256:
                            'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                    },
                ],
                [
                    {
                        _certificate_sha256: [sha256],
                        _certificate_public_key_sha256: [sha256],
                    },
                    {
                        certificate_sha256: [sha256],
                        certificate_public_key_sha256: [sha256],
                    },
                ],
            ]) {
                const { outbounds } = loadProducedJson('sing-box', {
                    ...base,
                    ...protocol,
                    ...options,
                });
                expect(outbounds).to.have.length(
                    protocol.type === 'ss' ? 2 : 1,
                );
                const tls = outbounds[outbounds.length - 1].tls;
                expectSubset(tls, { insecure: true, ...expected });
                if (expected.certificate_sha256 === undefined) {
                    expect(tls).to.not.have.property('certificate_sha256');
                }
            }
        }
    });

    it('omits certificate hashes ignored by sing-box Reality and warns about manual pins', function () {
        const sha256 = '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=';
        for (const [options, warningCount] of [
            [{ _certificate_sha256: [sha256] }, 1],
            [{ _certificate_public_key_sha256: [sha256] }, 1],
            [
                {
                    _certificate_sha256: sha256,
                    _certificate_public_key_sha256: [sha256],
                },
                1,
            ],
            [
                { _certificate_sha256: [], _certificate_public_key_sha256: [] },
                0,
            ],
        ]) {
            const { result, warnings } = captureWarns(() =>
                loadProducedJson('sing-box', {
                    type: 'vless',
                    name: 'Reality Manual Pin',
                    server: 'vless.example.com',
                    port: 443,
                    uuid: UUID,
                    tls: true,
                    'tls-fingerprint': 'invalid',
                    'reality-opts': {
                        'public-key': 'pubkey',
                        'short-id': '08',
                    },
                    ...options,
                }),
            );
            expect(result.outbounds).to.have.length(1);
            expect(result.outbounds[0].tls.reality.enabled).to.equal(true);
            expect(result.outbounds[0].tls).to.not.have.property(
                'certificate_sha256',
            );
            expect(result.outbounds[0].tls).to.not.have.property(
                'certificate_public_key_sha256',
            );
            expect(warnings).to.have.length(warningCount);
            if (warningCount)
                expect(warnings[0]).to.include('ignored by Reality');
        }
    });

    it('filters conflicting CA and certificate hashes for sing-box TLS and ShadowTLS', function () {
        const sha256 = '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=';
        for (const type of ['trojan', 'ss']) {
            for (const certificate of [
                { _certificate: ['certificate'] },
                { _certificate_path: 'ca.pem' },
            ]) {
                for (const hash of [
                    { _certificate_sha256: [sha256] },
                    { _certificate_public_key_sha256: [sha256] },
                ]) {
                    const { result, errors } = captureErrors(() =>
                        loadProducedJson('sing-box', {
                            type,
                            name: 'Conflicting Certificate Settings',
                            server: 'proxy.example.com',
                            port: 443,
                            password: 'secret',
                            cipher: 'aes-128-gcm',
                            ...(type === 'ss'
                                ? {
                                      plugin: 'shadow-tls',
                                      'plugin-opts': {
                                          host: 'mask.example.com',
                                          password: 'shadow-secret',
                                          version: 3,
                                      },
                                  }
                                : {}),
                            ...certificate,
                            ...hash,
                        }),
                    );
                    expect(result.outbounds).to.be.empty;
                    expect(errors).to.have.length(1);
                    expect(errors[0]).to.include(
                        'conflicts with certificate or certificate_path',
                    );
                }
            }
        }
    });

    it('filters invalid certificate fingerprints instead of exporting unpinned sing-box proxies', function () {
        const invalid = ['a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), '   '];
        const { result, errors } = captureErrors(() =>
            produceInternal(
                'sing-box',
                invalid.map((fingerprint, index) => ({
                    type: 'trojan',
                    name: `Invalid Fingerprint ${index}`,
                    server: 'trojan.example.com',
                    port: 443,
                    password: 'secret',
                    'skip-cert-verify': true,
                    'tls-fingerprint': fingerprint,
                })),
            ),
        );

        expect(result).to.be.empty;
        expect(errors).to.have.length(invalid.length);
        for (const error of errors) {
            expect(error).to.include('invalid SHA-256 certificate fingerprint');
        }
    });

    it('emits WireGuard interface CIDR suffixes for Egern exports', function () {
        const proxies = [
            {
                type: 'wireguard',
                name: 'Egern WG Explicit CIDR',
                server: 'wg-explicit.example.com',
                port: 51820,
                'private-key': 'private-key-1',
                'public-key': 'public-key-1',
                ip: '10.0.0.2',
                ipv6: 'fd00::2',
                'ip-cidr': 24,
                'ipv6-cidr': 64,
            },
            {
                type: 'wireguard',
                name: 'Egern WG Default CIDR',
                server: 'wg-default.example.com',
                port: 51820,
                'private-key': 'private-key-2',
                'public-key': 'public-key-2',
                ip: '10.0.0.3',
                ipv6: 'fd00::3',
            },
        ];

        const internal = produceInternal('Egern', proxies);
        const external = loadProducedYaml('Egern', proxies);

        const explicitInternal = internal.find(
            (proxy) => proxy.wireguard?.name === 'Egern WG Explicit CIDR',
        );
        const defaultsInternal = internal.find(
            (proxy) => proxy.wireguard?.name === 'Egern WG Default CIDR',
        );
        const explicitExternal = external.proxies.find(
            (proxy) => proxy.wireguard?.name === 'Egern WG Explicit CIDR',
        );
        const defaultsExternal = external.proxies.find(
            (proxy) => proxy.wireguard?.name === 'Egern WG Default CIDR',
        );

        for (const proxy of [
            explicitInternal,
            defaultsInternal,
            explicitExternal,
            defaultsExternal,
        ]) {
            expect(proxy.wireguard).to.not.have.property('ip-cidr');
            expect(proxy.wireguard).to.not.have.property('ipv6-cidr');
        }

        expectSubset(explicitInternal, {
            wireguard: {
                local_ipv4: '10.0.0.2/24',
                local_ipv6: 'fd00::2/64',
            },
        });
        expectSubset(defaultsInternal, {
            wireguard: {
                local_ipv4: '10.0.0.3/32',
                local_ipv6: 'fd00::3/128',
            },
        });
        expectSubset(explicitExternal, {
            wireguard: {
                local_ipv4: '10.0.0.2/24',
                local_ipv6: 'fd00::2/64',
            },
        });
        expectSubset(defaultsExternal, {
            wireguard: {
                local_ipv4: '10.0.0.3/32',
                local_ipv6: 'fd00::3/128',
            },
        });
    });

    it('filters canonical shadowsocks over-tls nodes for unsupported client targets by default', function () {
        const proxy = {
            type: 'ss',
            name: 'Unsupported SS TLS',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
            sni: 'a.com',
        };

        for (const platform of [
            'Clash',
            'ClashMeta',
            'Mihomo',
            'Stash',
            'Loon',
            'Surge',
            'SurgeMac',
            'Surfboard',
            'Egern',
            'sing-box',
            'URI',
            'V2Ray',
        ]) {
            expect(produceInternal(platform, proxy), platform).to.have.length(
                0,
            );
        }

        expect(ProxyUtils.produce([proxy], 'Clash', 'external')).to.equal(
            'proxies:\n',
        );
        expect(ProxyUtils.produce([proxy], 'Loon', 'external')).to.equal('');
        expect(ProxyUtils.produce([proxy], 'URI', 'external')).to.equal('');
        expect(produceInternal('QX', proxy), 'QX').to.have.length(1);
        expect(
            produceInternal('Shadowrocket', proxy),
            'Shadowrocket',
        ).to.have.length(1);
    });

    it('keeps canonical shadowsocks over-tls nodes when include-unsupported-proxy is enabled for Clash', function () {
        const proxy = {
            type: 'ss',
            name: 'Clash SS TLS',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
            sni: 'a.com',
        };

        const internal = produceInternal('Clash', proxy, {
            'include-unsupported-proxy': true,
        });

        expect(internal).to.have.length(1);
        expectSubset(internal[0], {
            type: 'ss',
            name: 'Clash SS TLS',
            tls: true,
            sni: 'a.com',
        });
    });

    it('still treats canonical shadowsocks tls nodes without sni as unsupported for disallowed targets', function () {
        const proxy = {
            type: 'ss',
            name: 'Unsupported SS TLS No Host',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
        };

        expect(produceInternal('Clash', proxy)).to.have.length(0);
        expect(produceExternal('Clash', proxy)).to.equal('proxies:\n');
    });

    it('still treats canonical shadowsocks tcp tls nodes as unsupported for disallowed targets', function () {
        const proxy = {
            type: 'ss',
            name: 'Unsupported SS TLS TCP',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
            sni: 'a.com',
            network: 'tcp',
        };

        expect(produceInternal('Clash', proxy)).to.have.length(0);
        expect(ProxyUtils.produce([proxy], 'URI', 'external')).to.equal('');
    });

    it('skips invalid Egern nodes and keeps the rest of the subscription', function () {
        const proxies = [
            {
                type: 'vless',
                name: 'Invalid VLESS',
                server: 'invalid.example.com',
                port: 443,
                uuid: UUID,
                encryption: 'aes-128-gcm',
            },
            {
                type: 'ss',
                name: 'Healthy SS',
                server: 'ss.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password: 'secret',
            },
        ];

        const internal = produceInternal('Egern', proxies);
        const external = loadProducedYaml('Egern', proxies);

        expect(internal).to.have.length(1);
        expect(external.proxies).to.have.length(1);
        expectSubset(internal[0], {
            shadowsocks: {
                name: 'Healthy SS',
                method: 'aes-128-gcm',
            },
        });
        expectSubset(external.proxies[0], {
            shadowsocks: {
                name: 'Healthy SS',
            },
        });
    });

    it('skips Egern shadowsocks proxies with unsupported plugins and keeps the rest of the subscription', function () {
        const proxies = [
            {
                type: 'ss',
                name: 'Invalid SS Plugin',
                server: 'invalid.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password: 'secret',
                plugin: 'v2ray-plugin',
                'plugin-opts': {
                    mode: 'websocket',
                    host: 'cdn.example.com',
                    path: '/socket',
                    tls: true,
                },
            },
            {
                type: 'ss',
                name: 'Healthy SS',
                server: 'ss.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password: 'secret',
            },
        ];

        const internal = produceInternal('Egern', proxies);
        const external = loadProducedYaml('Egern', proxies);

        expect(internal).to.have.length(1);
        expect(external.proxies).to.have.length(1);
        expectSubset(internal[0], {
            shadowsocks: {
                name: 'Healthy SS',
                method: 'aes-128-gcm',
            },
        });
        expectSubset(external.proxies[0], {
            shadowsocks: {
                name: 'Healthy SS',
            },
        });
    });

    it('keeps numeric v2ray-plugin mux state in sing-box plugin opts', function () {
        const buildProxy = (name, mux) => ({
            type: 'ss',
            name,
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'v2ray-plugin',
            'plugin-opts': {
                mode: 'websocket',
                host: 'cdn.example.com',
                path: '/socket',
                tls: true,
                mux,
            },
        });

        const output = loadProducedJson('sing-box', [
            buildProxy('Sing-box Mux On', 1),
            buildProxy('Sing-box Mux Off', 0),
        ]);
        const muxOn = output.outbounds.find(
            (outbound) => outbound.tag === 'Sing-box Mux On',
        );
        const muxOff = output.outbounds.find(
            (outbound) => outbound.tag === 'Sing-box Mux Off',
        );

        expect(output.outbounds).to.have.length(2);
        expectSubset(muxOn, {
            tag: 'Sing-box Mux On',
            type: 'shadowsocks',
            plugin: 'v2ray-plugin',
            multiplex: {
                enabled: true,
            },
        });
        expect(muxOn.plugin_opts).to.include('mux=1');

        expectSubset(muxOff, {
            tag: 'Sing-box Mux Off',
            type: 'shadowsocks',
            plugin: 'v2ray-plugin',
        });
        expect(muxOff).to.not.have.property('multiplex');
        expect(muxOff.plugin_opts).to.include('mux=0');
    });

    it('normalizes boolean v2ray-plugin mux state in sing-box plugin opts', function () {
        const buildProxy = (name, mux) => ({
            type: 'ss',
            name,
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'v2ray-plugin',
            'plugin-opts': {
                mode: 'websocket',
                host: 'cdn.example.com',
                path: '/socket',
                tls: true,
                mux,
            },
        });

        const output = loadProducedJson('sing-box', [
            buildProxy('Sing-box Boolean Mux On', true),
            buildProxy('Sing-box Boolean Mux Off', false),
        ]);
        const muxOn = output.outbounds.find(
            (outbound) => outbound.tag === 'Sing-box Boolean Mux On',
        );
        const muxOff = output.outbounds.find(
            (outbound) => outbound.tag === 'Sing-box Boolean Mux Off',
        );

        expectSubset(muxOn, {
            tag: 'Sing-box Boolean Mux On',
            type: 'shadowsocks',
            plugin: 'v2ray-plugin',
            multiplex: {
                enabled: true,
            },
        });
        expect(muxOn.plugin_opts).to.include('mux=1');

        expectSubset(muxOff, {
            tag: 'Sing-box Boolean Mux Off',
            type: 'shadowsocks',
            plugin: 'v2ray-plugin',
        });
        expect(muxOff).to.not.have.property('multiplex');
        expect(muxOff.plugin_opts).to.include('mux=0');
    });

    it('round-trips Clash-style boolean v2ray-plugin mux flags into sing-box exports', function () {
        const proxies = ProxyUtils.parse(`proxies:
  - name: Clash Boolean Mux On
    type: ss
    server: ss.example.com
    port: 8388
    cipher: aes-128-gcm
    password: secret
    plugin: v2ray-plugin
    plugin-opts:
      mode: websocket
      host: cdn.example.com
      path: /socket
      tls: true
      mux: true
  - name: Clash Boolean Mux Off
    type: ss
    server: ss.example.com
    port: 8388
    cipher: aes-128-gcm
    password: secret
    plugin: v2ray-plugin
    plugin-opts:
      mode: websocket
      host: cdn.example.com
      path: /socket
      tls: true
      mux: false
`);

        const output = loadProducedJson('sing-box', proxies);
        const muxOn = output.outbounds.find(
            (outbound) => outbound.tag === 'Clash Boolean Mux On',
        );
        const muxOff = output.outbounds.find(
            (outbound) => outbound.tag === 'Clash Boolean Mux Off',
        );

        expectSubset(muxOn, {
            tag: 'Clash Boolean Mux On',
            type: 'shadowsocks',
            plugin: 'v2ray-plugin',
            multiplex: {
                enabled: true,
            },
        });
        expect(muxOn.plugin_opts).to.include('mux=1');

        expectSubset(muxOff, {
            tag: 'Clash Boolean Mux Off',
            type: 'shadowsocks',
            plugin: 'v2ray-plugin',
        });
        expect(muxOff).to.not.have.property('multiplex');
        expect(muxOff.plugin_opts).to.include('mux=0');
    });

    it('round-trips Clash-style string boolean v2ray-plugin mux flags into sing-box exports', function () {
        const proxies = ProxyUtils.parse(`proxies:
  - name: Clash String Mux On
    type: ss
    server: ss.example.com
    port: 8388
    cipher: aes-128-gcm
    password: secret
    plugin: v2ray-plugin
    plugin-opts:
      mode: websocket
      host: cdn.example.com
      path: /socket
      tls: true
      mux: ' TRUE '
  - name: Clash String Mux Off
    type: ss
    server: ss.example.com
    port: 8388
    cipher: aes-128-gcm
    password: secret
    plugin: v2ray-plugin
    plugin-opts:
      mode: websocket
      host: cdn.example.com
      path: /socket
      tls: true
      mux: ' false '
`);

        const output = loadProducedJson('sing-box', proxies);
        const muxOn = output.outbounds.find(
            (outbound) => outbound.tag === 'Clash String Mux On',
        );
        const muxOff = output.outbounds.find(
            (outbound) => outbound.tag === 'Clash String Mux Off',
        );

        expectSubset(muxOn, {
            tag: 'Clash String Mux On',
            type: 'shadowsocks',
            plugin: 'v2ray-plugin',
            multiplex: {
                enabled: true,
            },
        });
        expect(muxOn.plugin_opts).to.include('mux=1');

        expectSubset(muxOff, {
            tag: 'Clash String Mux Off',
            type: 'shadowsocks',
            plugin: 'v2ray-plugin',
        });
        expect(muxOff).to.not.have.property('multiplex');
        expect(muxOff.plugin_opts).to.include('mux=0');
    });

    it('treats string v2ray-plugin mux values from legacy JSON payloads as disabled in sing-box exports', function () {
        const legacy = 'YWVzLTEyOC1nY206c2VjcmV0QHNzLmV4YW1wbGUuY29tOjgzODg=';
        const plugin =
            'eyJtb2RlIjoid2Vic29ja2V0IiwiaG9zdCI6ImNkbi5leGFtcGxlLmNvbSIsInBhdGgiOiIvc29ja2V0IiwidGxzIjp0cnVlLCJtdXgiOiIwIn0=';

        const proxies = ProxyUtils.parse(
            `ss://${legacy}?v2ray-plugin=${plugin}#Legacy%20JSON%20Mux%20Off`,
        );
        const output = loadProducedJson('sing-box', proxies);
        const outbound = output.outbounds.find(
            (item) => item.tag === 'Legacy JSON Mux Off',
        );

        expectSubset(outbound, {
            tag: 'Legacy JSON Mux Off',
            type: 'shadowsocks',
            plugin: 'v2ray-plugin',
        });
        expect(outbound).to.not.have.property('multiplex');
        expect(outbound.plugin_opts).to.include('mux=0');
    });

    it('maps mihomo udp capability flags to sing-box network only when disabling UDP', function () {
        const output = loadProducedJson('sing-box', [
            {
                type: 'ss',
                name: 'SS UDP On',
                server: 'ss-on.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password: 'secret',
                udp: true,
            },
            {
                type: 'ss',
                name: 'SS UDP Off',
                server: 'ss-off.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password: 'secret',
                udp: false,
            },
            {
                type: 'ss',
                name: 'SS Network Override',
                server: 'ss-override.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password: 'secret',
                udp: false,
                _network: 'udp',
            },
        ]);

        const udpOn = output.outbounds.find((item) => item.tag === 'SS UDP On');
        const udpOff = output.outbounds.find(
            (item) => item.tag === 'SS UDP Off',
        );
        const networkOverride = output.outbounds.find(
            (item) => item.tag === 'SS Network Override',
        );

        expect(udpOn).to.not.have.property('network');
        expect(udpOff).to.have.property('network', 'tcp');
        expect(networkOverride).to.have.property('network', 'udp');
    });

    it('does not emit sing-box network for protocols without sing-box network options', function () {
        const output = loadProducedJson('sing-box', [
            {
                type: 'anytls',
                name: 'AnyTLS No Network',
                server: 'anytls.example.com',
                port: 443,
                password: 'secret',
                udp: false,
                _network: 'udp',
            },
            {
                type: 'tailscale',
                name: 'Tailscale No Network',
                udp: false,
                _network: 'udp',
            },
            {
                type: 'wireguard',
                name: 'WireGuard No Network',
                server: 'wg.example.com',
                port: 51820,
                'private-key': 'private-key',
                'public-key': 'public-key',
                ip: '10.0.0.2',
                udp: false,
                _network: 'udp',
            },
        ]);

        const anytls = output.outbounds.find(
            (item) => item.tag === 'AnyTLS No Network',
        );
        const tailscale = output.endpoints.find(
            (item) => item.tag === 'Tailscale No Network',
        );
        const wireguard = output.endpoints.find(
            (item) => item.tag === 'WireGuard No Network',
        );

        expect(anytls).to.not.have.property('network');
        expect(tailscale).to.not.have.property('network');
        expect(wireguard).to.not.have.property('network');
    });

    it('emits sing-box outbounds with reality tls and websocket transport', function () {
        const output = loadProducedJson('sing-box', {
            type: 'vless',
            name: 'Reality',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            flow: 'xtls-rprx-vision',
            network: 'ws',
            'ws-opts': {
                path: '/ws?a=1&ed=2048&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
            },
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
            },
        });

        expect(output.outbounds).to.have.length(1);
        expect(output.endpoints).to.have.length(0);
        expectSubset(output.outbounds[0], {
            tag: 'Reality',
            type: 'vless',
            server: 'vless.example.com',
            server_port: 443,
            flow: 'xtls-rprx-vision',
            tls: {
                enabled: true,
                server_name: 'vless.example.com',
                reality: {
                    enabled: true,
                    public_key: 'pubkey',
                    short_id: '08',
                },
                utls: {
                    enabled: true,
                    fingerprint: 'chrome',
                },
            },
            transport: {
                type: 'ws',
                path: '/ws?a=1&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
                early_data_header_name: 'Sec-WebSocket-Protocol',
                max_early_data: 2048,
            },
        });
    });

    it('emits sing-box certificate_server_name only with unsupported proxies enabled', function () {
        const proxy = {
            type: 'vless',
            name: 'Certificate Server Name',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            'name-cert-verify': 'verify.example.com',
        };

        const supported = loadProducedJson('sing-box', proxy).outbounds[0];
        const unsupported = loadProducedJson('sing-box', proxy, {
            'include-unsupported-proxy': true,
        }).outbounds[0];

        expect(supported.tls).to.not.have.property('certificate_server_name');
        expect(unsupported.tls.certificate_server_name).to.equal(
            'verify.example.com',
        );
    });

    it('validates sing-box uTLS fingerprints for regular TLS and Reality outbounds', function () {
        const output = loadProducedJson('sing-box', [
            {
                type: 'vmess',
                name: 'VMess Supported Fingerprint',
                server: 'vmess-supported.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                alterId: 0,
                tls: true,
                'client-fingerprint': 'chrome',
            },
            {
                type: 'vmess',
                name: 'VMess Unsupported Fingerprint',
                server: 'vmess-unsupported.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                alterId: 0,
                tls: true,
                'client-fingerprint': 'chrome120',
            },
            {
                type: 'vless',
                name: 'Reality Unsupported Fingerprint',
                server: 'reality-unsupported.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                flow: 'xtls-rprx-vision',
                'client-fingerprint': 'chrome120',
                'reality-opts': {
                    'public-key': 'pubkey',
                    'short-id': '08',
                },
            },
        ]);

        const supported = output.outbounds.find(
            (item) => item.tag === 'VMess Supported Fingerprint',
        );
        const unsupported = output.outbounds.find(
            (item) => item.tag === 'VMess Unsupported Fingerprint',
        );
        const reality = output.outbounds.find(
            (item) => item.tag === 'Reality Unsupported Fingerprint',
        );

        expectSubset(supported, {
            tls: {
                utls: {
                    enabled: true,
                    fingerprint: 'chrome',
                },
            },
        });
        expect(unsupported.tls).to.not.have.property('utls');
        expectSubset(reality, {
            tls: {
                reality: {
                    enabled: true,
                    public_key: 'pubkey',
                    short_id: '08',
                },
                utls: {
                    enabled: true,
                },
            },
        });
        expect(reality.tls.utls).to.not.have.property('fingerprint');
    });

    it('emits sing-box VMess and VLESS packet protocol options', function () {
        const output = loadProducedJson('sing-box', [
            {
                type: 'vmess',
                name: 'VMess Packet Options',
                server: 'vmess-packet.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                alterId: 0,
                'packet-encoding': 'packetaddr',
                'global-padding': true,
                'authenticated-length': false,
            },
            {
                type: 'vless',
                name: 'VLESS Packet Options',
                server: 'vless-packet.example.com',
                port: 443,
                uuid: UUID,
                'packet-encoding': 'packetaddr',
                'global-padding': true,
                'authenticated-length': false,
            },
            {
                type: 'vmess',
                name: 'VMess XUDP Packet Options',
                server: 'vmess-xudp-packet.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                alterId: 0,
                'packet-encoding': ' XUDP ',
                'global-padding': false,
                'authenticated-length': true,
            },
            {
                type: 'vless',
                name: 'VLESS XUDP Packet Options',
                server: 'vless-xudp-packet.example.com',
                port: 443,
                uuid: UUID,
                'packet-encoding': 'xudp',
                'global-padding': false,
                'authenticated-length': true,
            },
            {
                type: 'vmess',
                name: 'VMess Invalid Packet Encoding',
                server: 'vmess-invalid-packet.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                alterId: 0,
                xudp: true,
                'packet-encoding': 'invalid',
                'global-padding': 'yes',
                'authenticated-length': 1,
            },
            {
                type: 'vless',
                name: 'VLESS Invalid Packet Encoding',
                server: 'vless-invalid-packet.example.com',
                port: 443,
                uuid: UUID,
                xudp: true,
                'packet-encoding': 'invalid',
                'global-padding': 'yes',
                'authenticated-length': 1,
            },
            {
                type: 'vmess',
                name: 'VMess Empty Packet',
                server: 'vmess-empty.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                alterId: 0,
                xudp: true,
                'packet-encoding': '',
            },
            {
                type: 'vless',
                name: 'VLESS Empty Packet',
                server: 'vless-empty.example.com',
                port: 443,
                uuid: UUID,
                xudp: true,
                'packet-encoding': '',
            },
            {
                type: 'vmess',
                name: 'VMess Legacy XUDP',
                server: 'vmess-xudp.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                alterId: 0,
                xudp: true,
            },
            {
                type: 'vless',
                name: 'VLESS Legacy XUDP',
                server: 'vless-xudp.example.com',
                port: 443,
                uuid: UUID,
                xudp: true,
            },
            {
                type: 'vmess',
                name: 'VMess Legacy Packet Addr',
                server: 'vmess-packet-addr.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                alterId: 0,
                'packet-addr': true,
            },
            {
                type: 'vless',
                name: 'VLESS Legacy Packet Addr',
                server: 'vless-packet-addr.example.com',
                port: 443,
                uuid: UUID,
                'packet-addr': true,
            },
            {
                type: 'vmess',
                name: 'VMess Legacy XUDP Packet Addr',
                server: 'vmess-xudp-packet-addr.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                alterId: 0,
                xudp: true,
                'packet-addr': true,
            },
            {
                type: 'vless',
                name: 'VLESS Legacy XUDP Packet Addr',
                server: 'vless-xudp-packet-addr.example.com',
                port: 443,
                uuid: UUID,
                xudp: true,
                'packet-addr': true,
            },
        ]);
        const findOutbound = (tag) =>
            output.outbounds.find((item) => item.tag === tag);

        expectSubset(findOutbound('VMess Packet Options'), {
            packet_encoding: 'packetaddr',
            global_padding: true,
            authenticated_length: false,
        });
        expectSubset(findOutbound('VLESS Packet Options'), {
            packet_encoding: 'packetaddr',
        });
        expect(findOutbound('VLESS Packet Options')).to.not.have.property(
            'global_padding',
        );
        expect(findOutbound('VLESS Packet Options')).to.not.have.property(
            'authenticated_length',
        );
        expectSubset(findOutbound('VMess XUDP Packet Options'), {
            packet_encoding: 'xudp',
            global_padding: false,
            authenticated_length: true,
        });
        expectSubset(findOutbound('VLESS XUDP Packet Options'), {
            packet_encoding: 'xudp',
        });
        expect(findOutbound('VLESS XUDP Packet Options')).to.not.have.property(
            'global_padding',
        );
        expect(findOutbound('VLESS XUDP Packet Options')).to.not.have.property(
            'authenticated_length',
        );
        for (const tag of ['VMess Empty Packet', 'VLESS Empty Packet']) {
            expectSubset(findOutbound(tag), {
                packet_encoding: '',
            });
            expect(findOutbound(tag)).to.not.have.property('global_padding');
            expect(findOutbound(tag)).to.not.have.property(
                'authenticated_length',
            );
        }
        expect(
            findOutbound('VMess Invalid Packet Encoding'),
        ).to.not.have.property('packet_encoding');
        expectSubset(findOutbound('VMess Invalid Packet Encoding'), {
            global_padding: true,
            authenticated_length: true,
        });
        expect(
            findOutbound('VLESS Invalid Packet Encoding'),
        ).to.not.have.property('packet_encoding');
        expect(
            findOutbound('VLESS Invalid Packet Encoding'),
        ).to.not.have.property('global_padding');
        expect(
            findOutbound('VLESS Invalid Packet Encoding'),
        ).to.not.have.property('authenticated_length');
        expectSubset(findOutbound('VMess Legacy XUDP'), {
            packet_encoding: 'xudp',
        });
        expectSubset(findOutbound('VLESS Legacy XUDP'), {
            packet_encoding: 'xudp',
        });
        expectSubset(findOutbound('VMess Legacy Packet Addr'), {
            packet_encoding: 'packetaddr',
        });
        expectSubset(findOutbound('VLESS Legacy Packet Addr'), {
            packet_encoding: 'packetaddr',
        });
        expectSubset(findOutbound('VMess Legacy XUDP Packet Addr'), {
            packet_encoding: 'xudp',
        });
        expectSubset(findOutbound('VLESS Legacy XUDP Packet Addr'), {
            packet_encoding: 'xudp',
        });
    });

    it('emits sing-box httpupgrade transport without websocket early data fields', function () {
        const output = loadProducedJson('sing-box', {
            type: 'vless',
            name: 'Upgrade',
            server: 'vless-upgrade.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/upgrade?a=1&ed=2048&b=2',
                headers: {
                    Host: 'upgrade.example.com',
                },
                'v2ray-http-upgrade': true,
            },
        });

        expect(output.outbounds).to.have.length(1);
        expectSubset(output.outbounds[0], {
            tag: 'Upgrade',
            type: 'vless',
            transport: {
                type: 'httpupgrade',
                path: '/upgrade?a=1&b=2',
                host: 'upgrade.example.com',
            },
        });
        expect(output.outbounds[0].transport).to.not.have.property(
            'early_data_header_name',
        );
        expect(output.outbounds[0].transport).to.not.have.property(
            'max_early_data',
        );
    });

    it('normalizes sing-box ech PEM config strings with escaped newlines', function () {
        const output = loadProducedJson('sing-box', {
            type: 'vless',
            name: 'ECH PEM',
            server: 'ech.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            'ech-opts': {
                enable: true,
                config: [
                    '-----BEGIN ECH CONFIGS-----\\nZWNoLWNvbmZpZw==\\n-----END ECH CONFIGS-----',
                ],
            },
        });

        expectSubset(output.outbounds[0], {
            tag: 'ECH PEM',
            tls: {
                enabled: true,
                server_name: 'ech.example.com',
                ech: {
                    enabled: true,
                    config: [
                        '-----BEGIN ECH CONFIGS-----',
                        'ZWNoLWNvbmZpZw==',
                        '-----END ECH CONFIGS-----',
                    ],
                },
            },
        });
    });

    it('omits xhttp proxies from sing-box exports', function () {
        const output = loadProducedJson('sing-box', {
            type: 'vless',
            name: 'XHTTP',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                headers: {
                    Host: 'cdn.example.com',
                },
                mode: 'stream-up',
            },
        });

        expect(output.outbounds).to.have.length(0);
        expect(output.endpoints).to.have.length(0);
    });

    it('stringifies JSON producer outputs as plain arrays', function () {
        const proxy = {
            type: 'http',
            name: 'JSON HTTP',
            server: 'http.example.com',
            port: 8080,
            username: 'user',
            password: 'pass',
        };

        const internal = produceInternal('JSON', proxy);
        const external = loadProducedJson('JSON', proxy);

        expect(internal).to.have.length(1);
        expectSubset(internal[0], {
            type: 'http',
            name: 'JSON HTTP',
        });
        expect(external).to.have.length(1);
        expectSubset(external[0], {
            type: 'http',
            name: 'JSON HTTP',
        });
    });

    for (const [description, reality] of [
        ['Reality inheritance', {}],
        [
            'an explicit empty Reality public key',
            { 'reality-opts': { 'public-key': '' } },
        ],
        [
            'an explicit Reality public key',
            {
                'reality-opts': {
                    'public-key': 'download-pubkey',
                    'short-id': 'cd',
                },
            },
        ],
    ]) {
        it(`preserves ${description} for the download in Mihomo XHTTP YAML`, function () {
            const downloadSettings = {
                server: 'download.example.com',
                port: 8443,
                tls: true,
                path: '/download',
                ...reality,
            };
            const parsed = ProxyUtils.parse(`proxies:
  - name: XHTTP Reality
    type: vless
    server: upload.example.com
    port: 443
    uuid: ${UUID}
    network: xhttp
    tls: true
    reality-opts: {public-key: upload-pubkey, short-id: ab}
    xhttp-opts:
      path: /xhttp
      mode: stream-up
      download-settings: ${JSON.stringify(downloadSettings)}
`);
            const { proxies } = loadProducedYaml('Mihomo', parsed);

            expect(proxies).to.have.length(1);
            expect(proxies[0]['xhttp-opts']['download-settings']).to.deep.equal(
                downloadSettings,
            );
            expect(proxies[0]).to.not.have.property('_mihomo_xhttp_download');
        });
    }

    it('disables inherited Reality in Mihomo when a VLESS XHTTP URI specifies download TLS', function () {
        const extra = encodeURIComponent(
            JSON.stringify({
                downloadSettings: {
                    address: 'download.example.com',
                    port: 8443,
                    security: 'tls',
                    xhttpSettings: { path: '/download' },
                },
            }),
        );
        const parsed = ProxyUtils.parse(
            `vless://${UUID}@upload.example.com:443?type=xhttp&mode=stream-up&security=reality&pbk=upload-pubkey&sid=ab&extra=${extra}#XHTTP%20Reality`,
        );
        const { proxies } = loadProducedYaml('Mihomo', parsed);

        expect(proxies).to.have.length(1);
        expect(proxies[0]['xhttp-opts']['download-settings']).to.deep.equal({
            server: 'download.example.com',
            port: 8443,
            tls: true,
            path: '/download',
            'reality-opts': { 'public-key': '' },
        });
    });

    it('blocks Mihomo xhttp reality-opts inheritance when upload has reality-opts but download does not', function () {
        const proxy = {
            type: 'vless',
            name: 'XHTTP Reality No Download Reality',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'reality-opts': {
                'public-key': 'upload-pubkey',
                'short-id': 'ab',
            },
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    path: '/download',
                },
            },
        };

        const internal = produceInternal('Mihomo', proxy);
        const external = loadProducedYaml('Mihomo', proxy);

        expect(internal).to.have.length(1);
        expectSubset(internal[0], {
            'xhttp-opts': {
                'download-settings': {
                    'reality-opts': { 'public-key': '' },
                },
            },
        });
        expectSubset(external.proxies[0], {
            'xhttp-opts': {
                'download-settings': {
                    'reality-opts': { 'public-key': '' },
                },
            },
        });
    });

    it('does not inject reality-opts blocker when download-settings already has reality-opts', function () {
        const proxy = {
            type: 'vless',
            name: 'XHTTP Reality Both',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'reality-opts': {
                'public-key': 'upload-pubkey',
                'short-id': 'ab',
            },
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    path: '/download',
                    'reality-opts': {
                        'public-key': 'download-pubkey',
                        'short-id': 'cd',
                    },
                },
            },
        };

        const internal = produceInternal('Mihomo', proxy);

        expect(internal).to.have.length(1);
        expectSubset(internal[0], {
            'xhttp-opts': {
                'download-settings': {
                    'reality-opts': {
                        'public-key': 'download-pubkey',
                        'short-id': 'cd',
                    },
                },
            },
        });
    });

    it('does not inject reality-opts blocker when upload has no reality-opts', function () {
        const proxy = {
            type: 'vless',
            name: 'XHTTP No Reality',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    path: '/download',
                },
            },
        };

        const internal = produceInternal('Mihomo', proxy);

        expect(internal).to.have.length(1);
        const ds = internal[0]['xhttp-opts']['download-settings'];
        expect(ds).to.not.have.property('reality-opts');
    });
});
