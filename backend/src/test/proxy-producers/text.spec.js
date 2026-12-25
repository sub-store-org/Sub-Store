import { expect } from 'chai';
import { Base64 } from 'js-base64';
import { describe, it } from 'mocha';

import $ from '@/core/app';
import { ProxyUtils } from '@/core/proxy-utils';
import Loon_Producer from '@/core/proxy-utils/producers/loon';
import QX_Producer from '@/core/proxy-utils/producers/qx';
import {
    expectSubset,
    loadProducedYaml,
    produceExternal,
    produceInternal,
    UUID,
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

describe('Proxy text producers', function () {
    it('round-trips documented Surge common policy parameters', function () {
        const testUrl =
            'https://check.example.com/status?list=one,port-hopping=3000';
        const parameters = [
            'interface = "en1"',
            'allow-other-interface="false"',
            'dns-follow-interface="true"',
            'no-error-alert = false',
            'ip-version = prefer-v6 ',
            'hybrid="off"',
            'tfo="false"',
            'tos="0x88"',
            'ecn="auto"',
            'block-quic=adaptive',
            `test-url="${testUrl}"`,
            'test-timeout="0.75"',
            'test-udp=check.example.com@192.0.2.53',
            'underlying-proxy="Entry Group"',
        ].join(',');
        const expected = {
            'interface-name': 'en1',
            'allow-other-interface': false,
            'dns-follow-interface': true,
            'no-error-alert': 'false',
            'ip-version': 'prefer-v6',
            hybrid: 'off',
            tfo: false,
            tos: 136,
            ecn: 'auto',
            'block-quic': 'adaptive',
            'test-url': testUrl,
            'test-timeout': 0.75,
            'test-udp': 'check.example.com@192.0.2.53',
            'underlying-proxy': 'Entry Group',
        };

        for (const policy of [
            'ss,example.com,443,encrypt-method=aes-128-gcm,password=secret',
            'socks5,example.com,1080',
            'socks5-tls,example.com,443',
            'h2-connect,example.com,443',
            `vless,example.com,443,username=${UUID}`,
            'hysteria2,example.com,443,password=secret',
            'external,exec="/usr/bin/ssh",local-port=1080,args="-o",args="Option=a,b",args="say \\"test\\""',
        ]) {
            const [proxy] = ProxyUtils.parse(`Proxy=${policy},${parameters}`);
            expectSubset(proxy, expected, policy);
            expect(proxy).to.not.have.property('ports');
            const targets =
                proxy.type === 'external'
                    ? ['SurgeMac']
                    : ['Surge', 'SurgeMac'];
            for (const target of targets) {
                const output = produceExternal(target, proxy);
                expect(output).to.include(`,test-url="${testUrl}"`);
                const [roundTripped] = ProxyUtils.parse(output);
                expectSubset(roundTripped, expected, target);
                if (proxy.type === 'external') {
                    expect(roundTripped.args).to.deep.equal([
                        '-o',
                        'Option=a,b',
                        'say \\"test\\"',
                    ]);
                }
            }
        }
    });

    it('applies Surge common parameters to Direct aliases', function () {
        const proxyOnly = {
            'no-error-alert': true,
            ecn: true,
            'underlying-proxy': 'Entry',
        };
        const [proxy] = ProxyUtils.parse(
            'Alias=direct,interface=en1,dns-follow-interface=false,test-url=https://check.example.com,ecn=true',
        );
        expectSubset(proxy, {
            type: 'direct',
            'interface-name': 'en1',
            'dns-follow-interface': false,
            'test-url': 'https://check.example.com',
        });
        expect(proxy).to.not.have.property('ecn');

        for (const target of ['Surge', 'SurgeMac']) {
            const output = produceExternal(target, { ...proxy, ...proxyOnly });
            expect(output).to.equal(
                'Alias=direct,test-url=https://check.example.com,interface=en1,dns-follow-interface=false',
            );
        }
    });

    it('rejects Surge port hopping with an underlying proxy and out-of-range TOS', function () {
        const proxies = ProxyUtils.parse(
            [
                'Hysteria=hysteria2,example.com,443,password=secret,port-hopping=443,2000-2005,underlying-proxy=Entry',
                `TUIC=tuic-v5,example.com,443,uuid=${UUID},password=secret,port-hopping="443;2000-2005",underlying-proxy=Entry`,
                "MASQUE=masque,example.com,443,password=secret,port-hopping='443;2000-2005',underlying-proxy=Entry",
                'TOS=ss,example.com,443,encrypt-method=aes-128-gcm,password=secret,tos=0x100',
            ].join('\n'),
        );
        expect(proxies.slice(0, 3).map(({ ports }) => ports)).to.deep.equal(
            Array(3).fill('443,2000-2005'),
        );
        for (const target of ['Surge', 'SurgeMac']) {
            const { result, errors } = captureErrors(() =>
                ProxyUtils.produce(proxies, target, 'external'),
            );
            expect(result).to.equal('');
            expect(errors).to.have.length(4);
            for (const error of errors.slice(0, 3)) {
                expect(error).to.include(
                    'port-hopping cannot be combined with underlying-proxy',
                );
            }
            expect(errors[3]).to.include(
                'tos must be an integer between 0 and 255',
            );
        }
    });

    it('round-trips Surge ECN modes and converts them to Loon booleans', function () {
        for (const [input, mode, loonEcn] of [
            ['auto', 'auto', undefined],
            ['on', 'on', true],
            ['off', 'off', false],
            ['true', true, true],
            ['false', false, false],
        ]) {
            const proxies = ProxyUtils.parse(
                `TCP=ss,example.com,443,encrypt-method=aes-128-gcm,password=secret,ecn=${input} ,tfo=true\n` +
                    `QUIC=hysteria2,example.com,443,password=secret,ecn=${input}`,
            );
            expect(proxies.map((proxy) => proxy.ecn)).to.deep.equal([
                mode,
                mode,
            ]);
            expect(proxies[0].tfo).to.equal(true);

            for (const target of ['Surge', 'SurgeMac']) {
                const output = produceExternal(target, proxies);
                expect(
                    ProxyUtils.parse(output).map((proxy) => proxy.ecn),
                ).to.deep.equal([mode, mode]);
            }

            const [tcp, quic] = produceExternal('Loon', proxies).split('\n');
            expect(tcp).not.to.include(',ecn=');
            if (loonEcn === undefined) {
                expect(quic).not.to.include(',ecn=');
            } else {
                expect(quic).to.include(`,ecn=${loonEcn}`);
            }
            const mihomo = produceInternal('Mihomo', proxies);
            expect(mihomo).to.have.lengthOf(2);
            for (const proxy of mihomo) {
                expect(proxy).not.to.have.property('ecn');
            }
        }
    });

    it('applies ECN quick settings to TCP proxies and accepts saved toggles', async function () {
        const raw =
            'TCP=ss,example.com,443,encrypt-method=aes-128-gcm,password=secret,ecn=off';
        for (const [ecn, expected] of [
            ['DEFAULT', 'off'],
            ['auto', 'auto'],
            ['on', 'on'],
            ['off', 'off'],
            ['ENABLED', true],
            ['DISABLED', false],
        ]) {
            const [proxy] = await ProxyUtils.process(
                ProxyUtils.parse(raw),
                [{ type: 'Quick Setting Operator', args: { ecn } }],
                'Surge',
            );
            expect(produceExternal('Surge', proxy)).to.include(
                `,ecn=${expected}`,
            );
        }
    });

    it('decodes and preserves Quantumult X tls-alpn forms', function () {
        for (const tlsAlpn of [
            '02683208687474702f312e31',
            '02:68:32:08:68:74:74:70:2f:31:2e:31',
        ]) {
            const raw = `vless=example.com:443,method=none,password=${UUID},obfs=over-tls,tls-alpn=${tlsAlpn},tag=QX ALPN`;
            const [proxy] = ProxyUtils.parse(raw);

            expect(proxy.alpn).to.deep.equal(['h2', 'http/1.1']);
            proxy.alpn = ['h3'];
            const output = ProxyUtils.produce([proxy], 'QX', 'external');
            expect(output).to.include(`tls-alpn=${tlsAlpn}`);
            expect(output).not.to.include('tls-alpn=026833');
        }
    });

    it('round-trips ALPN and TLS session options for every Quantumult X TLS protocol', function () {
        const credentials = {
            ss: { cipher: 'aes-128-gcm', password: 'secret' },
            trojan: { password: 'secret' },
            vmess: { cipher: 'none', uuid: UUID },
            vless: { uuid: UUID },
            anytls: { password: 'secret' },
            mieru: { username: 'user', password: 'secret' },
            hysteria2: { password: 'secret' },
            http: {},
            socks5: {},
        };

        for (const [type, fields] of Object.entries(credentials)) {
            const alpn = type === 'hysteria2' ? ['h3'] : ['h2', 'http/1.1'];
            const tlsAlpn =
                type === 'hysteria2' ? '026833' : '02683208687474702f312e31';
            const output = produceExternal('QX', {
                type,
                name: type,
                server: 'example.com',
                port: 443,
                tls: true,
                alpn,
                'tls-no-session-ticket': true,
                'tls-no-session-reuse': false,
                ...fields,
            });

            expectSubset(
                ProxyUtils.parse(output)[0],
                {
                    type,
                    alpn,
                    'tls-alpn': tlsAlpn,
                    'tls-no-session-ticket': true,
                    'tls-no-session-reuse': false,
                },
                type,
            );
        }
    });

    it('round-trips TLS options for Quantumult X Shadowsocks WSS', function () {
        const raw =
            'shadowsocks=example.com:443,method=aes-128-gcm,password=secret,obfs=wss,tls-alpn=026832,tls-no-session-ticket=true,tls-no-session-reuse=false,udp-relay=true,tag=SS WSS';

        expect(produceExternal('QX', ProxyUtils.parse(raw))).to.equal(raw);
    });

    it('uses name-cert-verify as Quantumult X tls-verification', function () {
        const output = produceExternal('QX', {
            type: 'vless',
            name: 'VLESS',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            'skip-cert-verify': true,
            'name-cert-verify': 'verify.example.com',
        });

        expect(output).to.include('tls-verification=verify.example.com');
    });

    it('produces Quantumult X shadowsocks over-tls lines from canonical tls nodes', function () {
        const output = produceExternal('QX', {
            type: 'ss',
            name: 'QX SS Over TLS',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
            sni: 'a.com',
            'skip-cert-verify': true,
        });

        expect(output).to.equal(
            'shadowsocks=ss.example.com:443,method=aes-128-gcm,password=secret,obfs=over-tls,obfs-host=a.com,tls-verification=false,tag=QX SS Over TLS',
        );
    });

    it('produces Quantumult X shadowsocks over-tls lines without obfs-host when sni is absent', function () {
        const output = produceExternal('QX', {
            type: 'ss',
            name: 'QX SS Over TLS No Host',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
        });

        expect(output).to.equal(
            'shadowsocks=ss.example.com:443,method=aes-128-gcm,password=secret,obfs=over-tls,tag=QX SS Over TLS No Host',
        );
    });

    it('produces Quantumult X shadowsocks over-tls lines for canonical tcp tls nodes', function () {
        const output = produceExternal('QX', {
            type: 'ss',
            name: 'QX SS Over TLS TCP',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
            sni: 'a.com',
            network: 'tcp',
        });

        expect(output).to.equal(
            'shadowsocks=ss.example.com:443,method=aes-128-gcm,password=secret,obfs=over-tls,obfs-host=a.com,tag=QX SS Over TLS TCP',
        );
    });

    it('preserves Quantumult X obfs-host after Shadowrocket rewrites ss tls sni to servername', function () {
        const proxy = {
            type: 'ss',
            name: 'QX SS Over TLS Re-emit',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
            sni: 'a.com',
        };

        ProxyUtils.produce([proxy], 'Shadowrocket', 'internal');
        const output = ProxyUtils.produce([proxy], 'QX', 'external');

        expect(output).to.equal(
            'shadowsocks=ss.example.com:443,method=aes-128-gcm,password=secret,obfs=over-tls,obfs-host=a.com,tag=QX SS Over TLS Re-emit',
        );
    });

    it('keeps legacy Quantumult X shadowsocks obfs tls output unchanged', function () {
        const output = produceExternal('QX', {
            type: 'ss',
            name: 'QX SS Obfs TLS',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'obfs',
            'plugin-opts': {
                mode: 'tls',
                host: 'legacy.example.com',
            },
        });

        expect(output).to.equal(
            'shadowsocks=ss.example.com:8388,method=aes-128-gcm,password=secret,obfs=tls,obfs-host=legacy.example.com,tag=QX SS Obfs TLS',
        );
    });

    it('preserves Quantumult X shadowsocks http token output', function () {
        const output = produceExternal('QX', {
            type: 'ss',
            name: 'QX SS HTTP',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            _qx_obfs_http: 'http',
            plugin: 'obfs',
            'plugin-opts': {
                mode: 'http',
                host: 'plain.example.com',
                path: '/plain',
            },
        });

        expect(output).to.equal(
            'shadowsocks=ss.example.com:8388,method=aes-128-gcm,password=secret,obfs=http,obfs-host=plain.example.com,obfs-uri=/plain,tag=QX SS HTTP',
        );
    });

    // QX examples contain the upstream "vemss-http" typo; keep emitting it
    // when the parsed source token was preserved in _qx_obfs_http.
    it('preserves Quantumult X shadowsocks vemss-http alias output', function () {
        const output = produceExternal('QX', {
            type: 'ss',
            name: 'QX SS VMess HTTP',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            _qx_obfs_http: 'vemss-http',
            plugin: 'obfs',
            'plugin-opts': {
                mode: 'http',
                host: 'legacy.example.com',
                path: '/resource',
            },
        });

        expect(output).to.equal(
            'shadowsocks=ss.example.com:8388,method=aes-128-gcm,password=secret,obfs=vemss-http,obfs-host=legacy.example.com,obfs-uri=/resource,tag=QX SS VMess HTTP',
        );
    });

    it('preserves Quantumult X shadowsocks shadowsocks-http token output', function () {
        const output = produceExternal('QX', {
            type: 'ss',
            name: 'QX SS Shadowsocks HTTP',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            _qx_obfs_http: 'shadowsocks-http',
            plugin: 'obfs',
            'plugin-opts': {
                mode: 'http',
                host: 'shadow.example.com',
                path: '/shadow',
            },
        });

        expect(output).to.equal(
            'shadowsocks=ss.example.com:8388,method=aes-128-gcm,password=secret,obfs=shadowsocks-http,obfs-host=shadow.example.com,obfs-uri=/shadow,tag=QX SS Shadowsocks HTTP',
        );
    });

    it('preserves Quantumult X vmess http token output', function () {
        const output = produceExternal('QX', {
            type: 'vmess',
            name: 'QX VMess HTTP',
            server: 'vmess.example.com',
            port: 80,
            cipher: 'none',
            uuid: UUID,
            _qx_obfs_http: 'http',
            network: 'http',
            'http-opts': {
                path: '/http',
                headers: {
                    Host: 'plain.example.com',
                },
            },
        });

        expect(output).to.equal(
            `vmess=vmess.example.com:80,method=none,password=${UUID},obfs=http,obfs-uri=/http,obfs-host=plain.example.com,aead=false,tag=QX VMess HTTP`,
        );
    });

    // QX examples contain the upstream "vemss-http" typo; keep emitting it
    // when the parsed source token was preserved in _qx_obfs_http.
    it('preserves Quantumult X vmess vemss-http alias output', function () {
        const output = produceExternal('QX', {
            type: 'vmess',
            name: 'QX VMess VMess HTTP',
            server: 'vmess.example.com',
            port: 80,
            cipher: 'none',
            uuid: UUID,
            _qx_obfs_http: 'vemss-http',
            network: 'http',
            'http-opts': {
                path: '/vemss',
                headers: {
                    Host: 'vemss.example.com',
                },
            },
        });

        expect(output).to.equal(
            `vmess=vmess.example.com:80,method=none,password=${UUID},obfs=vemss-http,obfs-uri=/vemss,obfs-host=vemss.example.com,aead=false,tag=QX VMess VMess HTTP`,
        );
    });

    it('preserves Quantumult X vmess shadowsocks-http alias output', function () {
        const output = produceExternal('QX', {
            type: 'vmess',
            name: 'QX VMess Shadowsocks HTTP',
            server: 'vmess.example.com',
            port: 80,
            cipher: 'none',
            uuid: UUID,
            _qx_obfs_http: 'shadowsocks-http',
            network: 'http',
            'http-opts': {
                path: '/resource/file',
                headers: {
                    Host: 'cdn.example.com',
                },
            },
        });

        expect(output).to.equal(
            `vmess=vmess.example.com:80,method=none,password=${UUID},obfs=shadowsocks-http,obfs-uri=/resource/file,obfs-host=cdn.example.com,aead=false,tag=QX VMess Shadowsocks HTTP`,
        );
    });

    it('preserves Quantumult X vless vmess-http token output', function () {
        const output = produceExternal('QX', {
            type: 'vless',
            name: 'QX VLESS HTTP',
            server: 'vless.example.com',
            port: 80,
            uuid: UUID,
            _qx_obfs_http: 'vmess-http',
            network: 'http',
            'http-opts': {
                path: '/vless-http',
                headers: {
                    Host: 'vless.example.com',
                },
            },
        });

        expect(output).to.equal(
            `vless=vless.example.com:80,method=none,password=${UUID},obfs=vmess-http,obfs-uri=/vless-http,obfs-host=vless.example.com,tag=QX VLESS HTTP`,
        );
    });

    it('produces Quantumult X VLESS reality websocket lines', function () {
        const output = produceExternal('QX', {
            type: 'vless',
            name: 'QX Reality',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            flow: 'xtls-rprx-vision',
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
        });

        expect(output).to.equal(
            `vless=vless.example.com:443,method=none,password=${UUID},obfs=wss,obfs-uri=/ws,obfs-host=cdn.example.com,tls-host=sni.example.com,vless-flow=xtls-rprx-vision,tag=QX Reality,reality-base64-pubkey=pubkey,reality-hex-shortid=08`,
        );
    });

    it('produces Quantumult X AnyTLS standard tls lines', function () {
        const output = produceExternal('QX', {
            type: 'anytls',
            name: 'anytls-standard-tls-01',
            server: 'example.com',
            port: 443,
            password: 'pwd',
            tls: true,
            sni: 'apple.com',
            udp: true,
        });

        expect(output).to.equal(
            'anytls=example.com:443,password=pwd,over-tls=true,tls-host=apple.com,udp-relay=true,tag=anytls-standard-tls-01',
        );
    });

    it('produces Quantumult X AnyTLS reality tls lines', function () {
        const output = produceExternal('QX', {
            type: 'anytls',
            name: 'anytls-reality-tls-01',
            server: 'example.com',
            port: 443,
            password: 'pwd',
            tls: true,
            sni: 'apple.com',
            udp: true,
            'reality-opts': {
                'public-key': 'k4Uxez0sjl8bKaZH2Vgi8-WDFshML51QkxKFLWFIONk',
                'short-id': '0123456789abcdef',
            },
        });

        expect(output).to.equal(
            'anytls=example.com:443,password=pwd,over-tls=true,tls-host=apple.com,udp-relay=true,tag=anytls-reality-tls-01,reality-base64-pubkey=k4Uxez0sjl8bKaZH2Vgi8-WDFshML51QkxKFLWFIONk,reality-hex-shortid=0123456789abcdef',
        );
    });

    it('produces Quantumult X AnyTLS lines and keeps only supported fields', function () {
        const output = produceExternal('QX', {
            type: 'anytls',
            name: 'QX AnyTLS Supported Fields',
            server: 'anytls.example.com',
            port: 443,
            password: 'secret',
            tls: true,
            sni: 'sni.example.com',
            udp: true,
            tfo: true,
            'skip-cert-verify': true,
            'test-url': 'https://check.example.com',
            'idle-session-timeout': 30,
            'max-stream-count': 16,
        });

        expect(output).to.equal(
            'anytls=anytls.example.com:443,password=secret,over-tls=true,tls-verification=false,tls-host=sni.example.com,fast-open=true,udp-relay=true,server_check_url=https://check.example.com,tag=QX AnyTLS Supported Fields',
        );
    });

    it('rejects Quantumult X AnyTLS transport shapes that QX cannot represent', function () {
        const producer = QX_Producer();

        expect(() =>
            producer.produce({
                type: 'anytls',
                name: 'QX AnyTLS WS',
                server: 'anytls.example.com',
                port: 443,
                password: 'secret',
                tls: true,
                network: 'ws',
                'ws-opts': {
                    path: '/anytls',
                    headers: {
                        Host: 'cdn.example.com',
                    },
                },
            }),
        ).to.throw('Platform QX does not support AnyTLS with transport ws');
    });

    it('round-trips Quantumult X AnyTLS reality lines without changing supported semantics', function () {
        const raw =
            'anytls=example.com:443,password=pwd,over-tls=true,tls-host=apple.com,udp-relay=true,tag=anytls-reality-tls-01,reality-base64-pubkey=k4Uxez0sjl8bKaZH2Vgi8-WDFshML51QkxKFLWFIONk,reality-hex-shortid=0123456789abcdef';
        const [proxy] = ProxyUtils.parse(raw);
        const output = ProxyUtils.produce([proxy], 'QX', 'external');

        expect(output).to.equal(raw);
    });

    it('round-trips Quantumult X mieru TCP, TLS and Reality nodes', function () {
        const tcp = 'mieru=example.com:8964, username=name, password=pwd';
        const tls =
            'mieru=example.com:443, username=name, password=pwd, over-tls=true, tls-host=apple.com';
        const udp = 'udp-relay=true, udp-over-tcp=true';
        const proxies = ProxyUtils.parse(
            [
                `${tcp}, tag=mieru-plain`,
                `${tcp}, udp-relay=true, tag=mieru-relay-only`,
                `${tcp}, udp-over-tcp=true, tag=mieru-uot-only`,
                `${tcp}, fast-open=false, ${udp}, tag=mieru-udp`,
                `${tls}, tls-verification=true, udp-relay=true, udp-over-tcp=false, tag=mieru-tls`,
                `${tls}, reality-base64-pubkey=pubkey, reality-hex-shortid=0123456789abcdef, ${udp}, tag=mieru-reality`,
            ].join('\n'),
        );

        expect(proxies.map((proxy) => proxy.udp)).to.deep.equal([
            false,
            false,
            false,
            true,
            false,
            true,
        ]);
        expectSubset(proxies[5], {
            type: 'mieru',
            username: 'name',
            password: 'pwd',
            tls: true,
            sni: 'apple.com',
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '0123456789abcdef',
            },
        });

        const output = produceExternal('QX', proxies);
        expect(output).to.include('udp-relay=true,udp-over-tcp=true');
        expect(ProxyUtils.parse(output)).to.deep.equal(proxies);
    });

    it('rejects invalid Quantumult X mieru udp-over-tcp values', function () {
        for (const value of ['sp.v1', 'sp.v2', '1', 'true=invalid', '']) {
            const input = `mieru=example.com:8964,username=name,password=pwd,udp-relay=true,udp-over-tcp=${value},tag=mieru`;
            const { result, errors } = captureErrors(() =>
                ProxyUtils.parse(input),
            );

            expect(result, JSON.stringify(value)).to.be.empty;
            expect(errors).to.have.length(1);
        }
    });

    it('round-trips Quantumult X Hysteria 2 options', function () {
        const [proxy] = ProxyUtils.parse(
            'hysteria2=example.com:443, password=pwd, port-hopping=443, 20000-50000, port-hopping-interval=30, salamander-password=obfskey, tls-host=apple.com, tls-verification=false, download-bandwidth=100, udp-relay=false, tag=hy2',
        );

        expectSubset(proxy, {
            type: 'hysteria2',
            name: 'hy2',
            server: 'example.com',
            port: 443,
            password: 'pwd',
            tls: true,
            sni: 'apple.com',
            'skip-cert-verify': true,
            udp: false,
            ports: '443,20000-50000',
            'hop-interval': 30,
            obfs: 'salamander',
            'obfs-password': 'obfskey',
            down: '100',
        });
        const output =
            'hysteria2=example.com:443,password=pwd,port-hopping=443,20000-50000,port-hopping-interval=30,salamander-password=obfskey,tls-host=apple.com,tls-verification=false,download-bandwidth=100,udp-relay=false,tag=hy2';
        expect(produceExternal('QX', proxy)).to.equal(output);
        expect(
            produceExternal('QX', { ...proxy, ports: '443;20000-50000' }),
        ).to.equal(output);
        expect(
            produceExternal('QX', {
                ...proxy,
                ports: ' ',
                'hop-interval': ' ',
            }),
        ).not.to.include(',port-hopping');
    });

    it('round-trips Quantumult X Hysteria 2 Gecko obfuscation', function () {
        const raw =
            'hysteria2=example.com:443,password=pwd,gecko-password=obfskey,tls-host=apple.com,tls-verification=true,udp-relay=true,tag=hy2-05';
        const [proxy] = ProxyUtils.parse(raw);

        expectSubset(proxy, { obfs: 'gecko', 'obfs-password': 'obfskey' });
        expect(produceExternal('QX', proxy)).to.equal(raw);
    });

    it('rejects short Quantumult X Hysteria 2 obfuscation passwords on import', function () {
        for (const obfs of ['gecko', 'salamander']) {
            const prefix = `hysteria2=example.com:443,password=pwd,${obfs}-password=`;
            const input = ['x', '中', '', '中x']
                .map((key) => `${prefix}${key},tag=hy2`)
                .join('\n');
            const { result } = captureErrors(() => ProxyUtils.parse(input));

            expect(result).to.have.length(1);
            expectSubset(result[0], { obfs, 'obfs-password': '中x' });
        }
    });

    it('requires Quantumult X Hysteria 2 obfuscation passwords to be at least 4 bytes', function () {
        for (const obfs of ['gecko', 'salamander']) {
            const proxies = ['x', '中', '中x'].map((obfsPassword) => ({
                type: 'hysteria2',
                name: 'hy2',
                server: 'example.com',
                port: 443,
                password: 'pwd',
                obfs,
                'obfs-password': obfsPassword,
            }));
            const { result, errors } = captureErrors(() =>
                produceExternal('QX', proxies),
            );

            expect(result).to.equal(
                `hysteria2=example.com:443,password=pwd,${obfs}-password=中x,tag=hy2`,
            );
            expect(errors).to.have.length(2);
        }
    });

    it('rejects Quantumult X Hysteria 2 Gecko export without a key', function () {
        const proxy = {
            type: 'hysteria2',
            name: 'hy2',
            server: 'example.com',
            port: 443,
            password: 'pwd',
            obfs: 'gecko',
        };
        const { result, errors } = captureErrors(() =>
            ProxyUtils.produce([proxy], 'QX', 'external'),
        );

        expect(result).to.equal('');
        expect(errors[0]).to.include('requires gecko-password');
    });

    it('rejects combined Gecko and Salamander in Quantumult X Hysteria 2', function () {
        const { result } = captureErrors(() =>
            ProxyUtils.parse(
                'hysteria2=example.com:443,password=pwd,salamander-password=obfskey,gecko-password=obfskey,udp-relay=true,tag=hy2',
            ),
        );

        expect(result).to.be.empty;
    });

    it('limits Quantumult X Hysteria 2 port hopping intervals to 5–3600 seconds', function () {
        const prefix =
            'hysteria2=example.com:443,password=pwd,port-hopping=2000-3000';
        for (const interval of [1, 5, 3600, 3601]) {
            const option = `port-hopping-interval=${interval}`;
            const [proxy] = ProxyUtils.parse(`${prefix},${option},tag=hy2`);
            const output = produceExternal('QX', {
                ...proxy,
                'hop-interval': interval,
            });

            expect(output).to.include(',port-hopping=2000-3000,');
            if (interval === 5 || interval === 3600) {
                expect(proxy['hop-interval']).to.equal(interval);
                expect(output).to.include(`,${option},`);
            } else {
                expect(proxy).not.to.have.property('hop-interval');
                expect(output).not.to.include(',port-hopping-interval=');
            }
        }
    });

    it('preserves TLS pins and the check URL in Quantumult X Hysteria 2', function () {
        const fingerprint = 'ab'.repeat(32);
        const pubkey = 'cd'.repeat(32);
        const checkUrl = 'https://check.example.com/ping?status=204';
        const raw = `hysteria2=example.com:443,password=pwd,tls-host=peer.example.com,tls-pubkey-sha256=${pubkey},tls-cert-sha256=${fingerprint},tls-verification=verify.example.com,udp-relay=true,server_check_url=${checkUrl},tag=hy2`;
        const [proxy] = ProxyUtils.parse(raw);

        expectSubset(proxy, {
            'tls-fingerprint': fingerprint,
            'tls-pubkey-sha256': pubkey,
            'name-cert-verify': 'verify.example.com',
            'test-url': checkUrl,
        });
        expect(produceExternal('QX', proxy)).to.equal(raw);
    });

    it('round-trips Loon Tailscale with optional authentication and explicit settings', function () {
        const proxies = ProxyUtils.parse(
            [
                'Tailnet=tailscale',
                'Web Login = Tailscale, hostname="loon,device", exit-node=none',
                'Exit=tailscale,control-url="https://headscale.example.com/?key=a,b",auth-key="test-key=",hostname=loon-device,exit-node=auto,accept-routes=false,accept-dns=true,magic-dns=false,path-mode=derp,mtu=1200,idle-session-timeout=0,ip-mode=v4-only ,server-dns="system,https://dns.example.com/dns-query",udp=false,block-quic=false',
            ].join('\n'),
        );
        expect(proxies).to.deep.equal([
            { name: 'Tailnet', type: 'tailscale', udp: true },
            {
                name: 'Web Login',
                type: 'tailscale',
                hostname: 'loon,device',
                'exit-node': '',
                udp: true,
            },
            {
                name: 'Exit',
                type: 'tailscale',
                'control-url': 'https://headscale.example.com/?key=a,b',
                'auth-key': 'test-key=',
                hostname: 'loon-device',
                'exit-node': 'auto:any',
                'accept-routes': false,
                'accept-dns': true,
                'magic-dns': false,
                'path-mode': 'derp',
                mtu: 1200,
                'idle-session-timeout': 0,
                'ip-version': 'v4-only',
                'server-dns': ['system', 'https://dns.example.com/dns-query'],
                udp: false,
                'block-quic': 'off',
            },
        ]);
        expect(
            ProxyUtils.parse(produceExternal('Loon', proxies)),
        ).to.deep.equal(proxies);
    });

    it('exports a mihomo Tailscale node to Loon', function () {
        const proxies = ProxyUtils.parse(`proxies:
  - name: Tailnet
    type: tailscale
    control-url: https://headscale.example.com
    auth-key: ""
    exit-node: auto:any
    accept-routes: false
    udp: false
    ip-version: ipv6-prefer`);

        expect(produceExternal('Loon', proxies)).to.equal(
            'Tailnet=tailscale,control-url="https://headscale.example.com",exit-node=auto,accept-routes=false,udp=false,ip-mode=prefer-v6',
        );
    });

    it('round-trips Loon interface options alongside server-dns', function () {
        const expected = {
            'interface-name': 'en1',
            'allow-other-interface': false,
            'server-dns': ['system', '1.1.1.1'],
        };
        for (const input of [
            'SS=shadowsocks,ss.example.com,8388,aes-128-gcm,"secret"',
            'Tailnet=tailscale',
            'WG=wireguard,interface-ip=10.0.0.2,interface-ipv6=fd00::2,private-key=private-key,peers=[{endpoint=wg.example.com:51820,public-key=public-key}]',
        ]) {
            const [proxy] = ProxyUtils.parse(
                `${input},server-dns=system,1.1.1.1, interface = "en1", allow-other-interface = "false"`,
            );
            expectSubset(proxy, expected, input);
            const output = produceExternal('Loon', proxy);
            expect(output).to.include(
                ',interface=en1,allow-other-interface=false',
            );
            expectSubset(ProxyUtils.parse(output)[0], expected, input);
        }
    });

    it('converts interface options between Surge and Loon and accepts script edits', function () {
        const [proxy] = ProxyUtils.parse(
            'SS=ss,ss.example.com,8388,encrypt-method=aes-128-gcm,password=secret,interface=en0,allow-other-interface=true',
        );
        const output = produceExternal('Loon', proxy);
        expect(output).to.include(',interface=en0,allow-other-interface=true');
        const [parsed] = ProxyUtils.parse(output);
        const surge = produceExternal('Surge', parsed);
        expect(surge).to.include(',interface=en0');
        expect(surge).to.include(',allow-other-interface=true');

        parsed.interface = 'Wi-Fi, 2';
        delete parsed['allow-other-interface'];
        const edited = produceExternal('Loon', parsed);
        expect(edited).to.include(',interface="Wi-Fi, 2"');
        expect(edited).to.not.include('allow-other-interface=');
        expect(ProxyUtils.parse(edited)[0]['interface-name']).to.equal(
            'Wi-Fi, 2',
        );
    });

    it('keeps allow-other-interface independent of the Loon interface name', function () {
        const [proxy] = ProxyUtils.parse(
            'Proxy=trojan,example.com,443,"secret",allow-other-interface=false',
        );
        expect(proxy['allow-other-interface']).to.equal(false);
        const output = produceExternal('Loon', proxy);
        expect(output).to.include(',allow-other-interface=false');
        expect(output).to.not.include(',interface=');
    });

    it('round-trips quoted and unquoted Loon server-dns for every protocol', function () {
        const inputs = [
            'SS=shadowsocks,ss.example.com,8388,aes-128-gcm,"secret"',
            'SSR=shadowsocksr,ssr.example.com,8388,aes-256-cfb,"secret",protocol=origin,obfs=plain',
            `VMess=vmess,vmess.example.com,443,auto,"${UUID}"`,
            `VLESS=vless,vless.example.com,443,"${UUID}"`,
            'Trojan=trojan,trojan.example.com,443,"secret"',
            'AnyTLS=anytls,anytls.example.com,443,"secret"',
            'Hysteria2=hysteria2,hy2.example.com,443,"secret"',
            'Snell=snell,snell.example.com,6160,psk=secret,version=4',
            'HTTP=http,http.example.com,8080',
            'HTTPS=https,https.example.com,443',
            'SOCKS5=socks5,socks.example.com,1080',
            'WG=wireguard,interface-ip=10.0.0.2,private-key=private-key,peers=[{endpoint=wg.example.com:51820,public-key=public-key,allowed-ips="0.0.0.0/0"}]',
            'Tailnet=tailscale',
        ];
        const serverDns = [
            'system',
            '223.5.5.5',
            '223.5.5.5:53',
            '2001:4860:4860::8888',
            '[2001:4860:4860::8888]:53',
            'https://dns.example.com/dns-query',
            'quic://dns.example.com',
            'h3://dns.example.com/dns-query',
        ];

        for (const input of inputs) {
            for (const values of [
                ...serverDns.map((dns) => [dns]),
                serverDns,
            ]) {
                for (const quote of ['', '"']) {
                    const proxies = ProxyUtils.parse(
                        `${input},server-dns=${quote}${values.join(
                            ',',
                        )}${quote}`,
                    );
                    expect(proxies, input).to.have.length(1);
                    expect(proxies[0]['server-dns'], input).to.deep.equal(
                        values,
                    );
                    const output = produceExternal('Loon', proxies);
                    expect(output).to.include(
                        `,server-dns="${values.join(',')}"`,
                    );
                    expect(
                        ProxyUtils.parse(output)[0]['server-dns'],
                    ).to.deep.equal(values);
                }
            }
        }
    });

    it('keeps adjacent Loon options outside server-dns and supports script edits', function () {
        const serverDns = [
            '223.5.5.5',
            '2001:db8::53',
            'https://dns.example.com/dns-query?foo=bar',
        ];

        for (const quote of ['', '"']) {
            const value = `${quote} ${serverDns.join(' , , ')} ${quote}`;
            const [proxy] = ProxyUtils.parse(
                `DNS=trojan,proxy.example.com,443,"secret",fast-open=true, server-dns = ${value},udp=false,tls-name=sni.example.com`,
            );
            expect(proxy['server-dns']).to.deep.equal(serverDns);
            expect(proxy.tfo).to.equal(true);
            expect(proxy.udp).to.equal(false);
            expect(proxy.sni).to.equal('sni.example.com');

            const [wireguard] = ProxyUtils.parse(
                `WG=wireguard,interface-ip=10.0.0.2,private-key=private-key,server-dns=${value},mtu=1400,peers=[{endpoint=wg.example.com:51820,public-key=public-key}]`,
            );
            expect(wireguard['server-dns']).to.deep.equal(serverDns);
            expect(wireguard.mtu).to.equal(1400);
            expect(wireguard.server).to.equal('wg.example.com');

            proxy['server-dns'] = ['quic://dns.example.com'];
            expect(produceExternal('Loon', proxy)).to.include(
                ',server-dns="quic://dns.example.com"',
            );
            proxy['server-dns'] = [];
            expect(produceExternal('Loon', proxy)).not.to.include(
                'server-dns=',
            );
            delete proxy['server-dns'];
            expect(produceExternal('Loon', proxy)).not.to.include(
                'server-dns=',
            );
        }
    });

    it('round-trips Loon gRPC for VLESS, VMess AEAD, and Trojan', function () {
        const publicKey = 'A'.repeat(43);
        const input = [
            `VLESS=VLESS,example.com,443,"${UUID}",transport=grpc,grpc-service-name="/edge,a/Bridge|BridgeMulti",grpc-mode=multi,grpc-mux-max-streams=16,host=authority.example.com,sni=sni.example.com,over-tls=true,public-key="${publicKey}",short-id=0012,alpn=h2,udp=true,encryption-mode=native,encryption-public-keys=${publicKey},flow=xtls-rprx-vision`,
            `VMess=VMess,example.com,8080,aes-128-gcm,"${UUID}",alterId=0,transport=grpc,grpc-service-name="",grpc-mode=gun,grpc-mux-max-streams=1,over-tls=false`,
            'Trojan=Trojan,example.com,443,"secret",transport=grpc,grpc-service-name=trojan-grpc',
            'Trojan h2c=Trojan,example.com,8080,"secret",transport=grpc,over-tls=false',
        ].join('\n');
        const proxies = ProxyUtils.parse(input);
        expect(proxies.map(({ type, network }) => [type, network])).to.deep.equal([
            ['vless', 'grpc'],
            ['vmess', 'grpc'],
            ['trojan', 'grpc'],
            ['trojan', 'grpc'],
        ]);
        const [vless, vmess, trojan, trojanH2c] = proxies;
        expectSubset(vless, {
            tls: true,
            sni: 'sni.example.com',
            alpn: ['h2'],
            udp: true,
            flow: 'xtls-rprx-vision',
            encryption: `mlkem768x25519plus.native.0rtt.${publicKey}`,
            'reality-opts': { 'public-key': publicKey, 'short-id': '0012' },
            'grpc-opts': {
                'grpc-service-name': '/edge,a/Bridge|BridgeMulti',
                '_grpc-type': 'multi',
                '_grpc-authority': 'authority.example.com',
            },
            _loon_grpc_mux_max_streams: 16,
        });
        expectSubset(vmess, {
            alterId: 0,
            tls: false,
            udp: false,
            'grpc-opts': { 'grpc-service-name': '', '_grpc-type': 'gun' },
            _loon_grpc_mux_max_streams: 1,
        });
        expect(trojan.tls).to.be.true;
        expect(trojanH2c.tls).to.be.false;

        const output = produceExternal('Loon', proxies);
        expect(output).to.include(
            ',grpc-service-name="/edge,a/Bridge|BridgeMulti"',
        );
        expect(output).to.include(',grpc-mode=multi,grpc-mux-max-streams=16');
        expect(output).to.include(',host=authority.example.com');
        expect(output).to.include(',sni=sni.example.com');
        expect(output).to.include(
            'Trojan h2c=trojan,example.com,8080,"secret",transport=grpc,over-tls=false',
        );
        expect(ProxyUtils.parse(output)).to.deep.equal(proxies);
    });

    it('keeps TLS and the default SNI for Clash Trojan gRPC input', function () {
        const [proxy] = ProxyUtils.parse(
            'proxies:\n  - {name: Trojan, type: trojan, server: example.com, port: 443, password: secret, network: grpc, tls: false}',
        );
        expect(proxy).to.include({ tls: true, sni: 'example.com' });
        expect(produceExternal('Loon', proxy)).to.include(',over-tls=true');
    });

    it('converts VLESS gRPC share links to Loon', function () {
        const input = `vless://${UUID}@example.com:443?type=grpc&security=tls&serviceName=%2Fedge%2FBridge&authority=authority.example.com&mode=multi&sni=sni.example.com&alpn=h2#VLESS`;
        const output = produceExternal('Loon', ProxyUtils.parse(input));
        expect(output).to.include(
            ',transport=grpc,grpc-service-name=/edge/Bridge,grpc-mode=multi,host=authority.example.com,over-tls=true',
        );
        expect(output).to.include(',sni=sni.example.com');
        expect(output).not.to.include(',grpc-mux-max-streams=');
    });

    it('rejects invalid Loon gRPC configuration', function () {
        const input = `VMess=VMess,example.com,443,auto,"${UUID}",transport=grpc`;
        const proxy = {
            name: 'VMess',
            type: 'vmess',
            server: 'example.com',
            port: 443,
            uuid: UUID,
            network: 'grpc',
        };
        for (const [option, settings, error] of [
            ['alterId=1', { aead: false }, 'VMess gRPC requires AEAD'],
            ['alpn="h2,h3"', { alpn: ['h2', 'h3'] }, 'alpn must be h2'],
            [
                'grpc-mode=other',
                { 'grpc-opts': { '_grpc-type': 'other' } },
                'grpc-mode must be gun or multi',
            ],
            [
                'public-key=key,sni=sni.example.com,over-tls=false',
                {
                    'reality-opts': { 'public-key': 'key' },
                    sni: 'sni.example.com',
                    tls: false,
                },
                'gRPC REALITY requires a public-key, sni and TLS',
            ],
            ...[0, 17, 1.5].map((maxStreams) => [
                `grpc-mux-max-streams=${maxStreams}`,
                { _loon_grpc_mux_max_streams: maxStreams },
                'grpc-mux-max-streams must be 1–16',
            ]),
        ]) {
            const parsed = captureErrors(() =>
                ProxyUtils.parse(`${input},${option}`),
            );
            expect(parsed.result, option).to.be.empty;
            const { result, errors } = captureErrors(() =>
                produceInternal('Loon', { ...proxy, ...settings }),
            );
            expect(result, option).to.be.empty;
            expect(errors[0]).to.include(error);
        }
    });

    it('round-trips Loon XHTTP for VLESS, VMess AEAD, and Trojan', function () {
        const input = [
            `VLESS=vless,example.com,80,"${UUID}",transport=xhttp,path="/xhttp?route=a,b",host=cdn.example.com,over-tls=false,alpn=http/1.1,xhttp-mode=packet-up,xhttp-max-post-bytes=0,xhttp-min-post-interval-ms=30-60,xhttp-padding-obfs-mode=false,xhttp-session-id-table=Base62,xhttp-session-id-length=16-32,xhttp-header="X-Trace: a, b",xhttp-header="X-Origin: https://example.org",udp=true`,
            `VMess=vmess,example.com,443,aes-128-gcm,"${UUID}",transport=xhttp,path=/xhttp?username=test,over-tls=true,alpn=h3,xhttp-mode=stream-up,xhttp-no-grpc-header=true,alterId=0`,
            'Trojan=trojan,example.com,443,"dGVzdA==",transport=xhttp,sni=cdn.example.com,public-key=pubkey,short-id="",alpn=h2,xhttp-mode=stream-one',
        ].join('\n');
        const proxies = ProxyUtils.parse(input);
        expect(proxies.map(({ type }) => type)).to.deep.equal([
            'vless',
            'vmess',
            'trojan',
        ]);
        expect(proxies.every(({ network }) => network === 'xhttp')).to.be.true;
        const [vless, vmess, trojan] = proxies;
        expectSubset(vless, {
            tls: false,
            alpn: ['http/1.1'],
            udp: true,
            'xhttp-opts': {
                path: '/xhttp?route=a,b',
                host: 'cdn.example.com',
                mode: 'packet-up',
                'sc-max-each-post-bytes': 0,
                'sc-min-posts-interval-ms': '30-60',
                'x-padding-obfs-mode': false,
                'session-table': 'Base62',
                'session-length': '16-32',
                headers: {
                    'X-Trace': 'a, b',
                    'X-Origin': 'https://example.org',
                },
            },
        });
        expectSubset(vmess, {
            alterId: 0,
            tls: true,
            alpn: ['h3'],
            'xhttp-opts': { mode: 'stream-up', 'no-grpc-header': true },
        });
        expectSubset(trojan, {
            password: 'dGVzdA==',
            tls: true,
            'reality-opts': { 'public-key': 'pubkey', 'short-id': '' },
            'xhttp-opts': { mode: 'stream-one' },
        });

        const output = produceExternal('Loon', proxies);
        expect(output).to.include(',xhttp-header="X-Trace: a, b"');
        expect(output).to.include(
            ',xhttp-header="X-Origin: https://example.org"',
        );
        expect(output).not.to.include(',block-quic=');
        expect(ProxyUtils.parse(output)).to.deep.equal(proxies);
    });

    it('round-trips Loon XHTTP XMUX and independent download options', function () {
        const input = [
            'Split=trojan,upload.example.com,443,"secret",transport=xhttp,alpn=h3,xhttp-mode=stream-up',
            'xhttp-xmux-max-connections=3,xhttp-xmux-http-max-requests=600-900,xhttp-xmux-http-keepalive-secs=0',
            'xhttp-download-server=download.example.com,xhttp-download-port=8443,xhttp-download-host=cdn.example.com,xhttp-download-path="/down?route=a,b"',
            'xhttp-download-alpn="h3, h2",xhttp-download-over-tls=true,xhttp-download-sni=peer.example.com,xhttp-download-skip-cert-verify=false,xhttp-download-tls-profile=chrome,xhttp-download-tls-cert-sha256=cert-pin,xhttp-download-tls-pubkey-sha256=key-pin',
            'xhttp-download-xmux-max-concurrency=8-16,xhttp-download-xmux-max-reuse-times=0,xhttp-download-xmux-http-max-reusable-secs=1800-3000,xhttp-download-xmux-http-keepalive-secs=-1',
            'xhttp-download-padding-bytes=100-300,xhttp-download-padding-obfs-mode=false,xhttp-download-session-id-placement=header,xhttp-download-session-id-key=X-Session',
            'xhttp-download-header="X-Trace: a,b",xhttp-download-header="X-Origin: https://example.org"',
        ].join(',');
        const [proxy] = ProxyUtils.parse(input);
        expectSubset(proxy, {
            alpn: ['h3'],
            'xhttp-opts': {
                'reuse-settings': {
                    'max-connections': '3',
                    'h-max-request-times': '600-900',
                    'h-keep-alive-period': 0,
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    host: 'cdn.example.com',
                    path: '/down?route=a,b',
                    alpn: ['h3', 'h2'],
                    tls: true,
                    servername: 'peer.example.com',
                    'skip-cert-verify': false,
                    'client-fingerprint': 'chrome',
                    fingerprint: 'cert-pin',
                    'tls-pubkey-sha256': 'key-pin',
                    'reuse-settings': {
                        'max-concurrency': '8-16',
                        'c-max-reuse-times': '0',
                        'h-max-reusable-secs': '1800-3000',
                        'h-keep-alive-period': -1,
                    },
                    'x-padding-bytes': '100-300',
                    'x-padding-obfs-mode': false,
                    'session-placement': 'header',
                    'session-key': 'X-Session',
                    headers: {
                        'X-Trace': 'a,b',
                        'X-Origin': 'https://example.org',
                    },
                },
            },
        });
        const output = produceExternal('Loon', proxy);
        expect(output).to.include(',alpn="h3"');
        expect(output).to.include(',xhttp-download-alpn="h3,h2"');
        expect(output).to.include(',xhttp-download-header="X-Trace: a,b"');
        expect(ProxyUtils.parse(output)).to.deep.equal([proxy]);

        const [reality] = ProxyUtils.parse(
            `Split=vless,upload.example.com,443,"${UUID}",transport=xhttp,over-tls=true,alpn=h3,xhttp-download-server=download.example.com,xhttp-download-port=8443,xhttp-download-sni=peer.example.com,xhttp-download-public-key="public-key",xhttp-download-short-id=""`,
        );
        expectSubset(reality['xhttp-opts']['download-settings'], {
            tls: true,
            'reality-opts': { 'public-key': 'public-key', 'short-id': '' },
        });
        expect(
            ProxyUtils.parse(produceExternal('Loon', reality)),
        ).to.deep.equal([reality]);
    });

    it('maps REALITY ML-KEM independently for Loon XHTTP uploads and downloads', function () {
        const flag = 'support-x25519mlkem768';
        const input = `Split=vless,upload.example.com,443,"${UUID}",transport=xhttp,over-tls=true,xhttp-download-server=down.example.com,xhttp-download-over-tls=true`;
        for (const [upload, download, uploadFlag, downloadFlag] of [
            [undefined, 'chrome147', undefined, true],
            ['chrome', 'safari-ios-26', undefined, true],
            ['chrome147', 'chrome', true, undefined],
        ]) {
            const line = [
                input,
                upload && `public-key=up-key,tls-profile=${upload}`,
                `xhttp-download-tls-profile=${download}`,
            ]
                .filter(Boolean)
                .join(',');
            const [tlsOnly] = ProxyUtils.parse(line);
            expect(
                tlsOnly['xhttp-opts']['download-settings'],
            ).not.to.have.property('reality-opts');

            const [proxy] = ProxyUtils.parse(
                `${line},xhttp-download-public-key=down-key`,
            );
            const [mihomo] = produceInternal('Mihomo', proxy);
            const downloadReality =
                mihomo['xhttp-opts']['download-settings']['reality-opts'];
            expect(mihomo['reality-opts']?.[flag]).to.equal(uploadFlag);
            expect(downloadReality[flag]).to.equal(downloadFlag);

            downloadReality[flag] = false;
            const [reparsed] = ProxyUtils.parse(JSON.stringify(mihomo));
            expect(
                reparsed['xhttp-opts']['download-settings']['reality-opts'][
                    flag
                ],
            ).to.equal(false);
        }
    });

    it('allows both Loon XHTTP XMUX quotas only for an endpoint using HTTP/2', function () {
        const input = `Split=vless,upload.example.com,443,"${UUID}",transport=xhttp,xhttp-mode=stream-up`;
        const split = `${input},xhttp-download-server=download.example.com,xhttp-download-port=8443`;
        for (const [line, prefix] of [
            [input, ''],
            [split, 'xhttp-download-'],
        ]) {
            const xmux = prefix ? 'xhttp-download-xmux' : 'xhttp-xmux';
            for (const [security, alpn, allowsBoth] of [
                ['', 'h2', false],
                ['over-tls=true', '', true],
                ['over-tls=true', 'http/1.1', false],
                ['over-tls=true', 'h2', true],
                ['over-tls=true', 'h3', false],
                ['over-tls=true', 'h3,http/1.1', true],
                ['over-tls=true', 'http/1.1,h3', true],
                ['public-key=key', 'h3', true],
            ]) {
                const options = [
                    line,
                    security && prefix + security,
                    alpn && `${prefix}alpn="${alpn}"`,
                    `${xmux}-max-concurrency=0-8`,
                    `${xmux}-max-connections=3-4`,
                ]
                    .filter(Boolean)
                    .join(',');
                const proxies = ProxyUtils.parse(options);
                expect(proxies, options).to.have.length(1);
                if (allowsBoth) {
                    const output = produceExternal('Loon', proxies);
                    expect(output).to.include(`,${xmux}-max-concurrency=0-8`);
                    expect(output).to.include(`,${xmux}-max-connections=3-4`);
                } else {
                    const { result, errors } = captureErrors(() =>
                        produceInternal('Loon', proxies),
                    );
                    expect(result, options).to.be.empty;
                    expect(errors[0]).to.include(
                        `${xmux}-max-concurrency and ${xmux}-max-connections`,
                    );
                    const zero = ProxyUtils.parse(
                        options.replace('=0-8', '=0'),
                    );
                    expect(produceExternal('Loon', zero)).to.include(
                        `,${xmux}-max-connections=3-4`,
                    );
                }
            }
        }
    });

    it('checks inherited XMUX quotas against the independent HTTP/3 download', function () {
        const input = `Split=vless,upload.example.com,443,"${UUID}",transport=xhttp,over-tls=true,xhttp-mode=stream-up,xhttp-xmux-max-concurrency=8,xhttp-xmux-max-connections=3,xhttp-download-server=download.example.com,xhttp-download-port=443,xhttp-download-over-tls=true,xhttp-download-alpn=h3`;
        const { result, errors } = captureErrors(() =>
            produceInternal('Loon', ProxyUtils.parse(input)),
        );
        expect(result).to.be.empty;
        expect(errors[0]).to.include('h3 (inherited from the upload)');
        const ownQuota = ',xhttp-download-xmux-max-concurrency=0';
        expect(
            produceExternal('Loon', ProxyUtils.parse(input + ownQuota)),
        ).to.include(ownQuota);
    });

    it('validates the range of every Loon XHTTP XMUX field on both endpoints', function () {
        const input = `Split=vless,upload.example.com,443,"${UUID}",transport=xhttp,over-tls=true,alpn=h2,xhttp-mode=stream-up`;
        const split = `${input},xhttp-download-server=download.example.com,xhttp-download-port=8443,xhttp-download-over-tls=true,xhttp-download-alpn=h2`;
        for (const [line, prefix] of [
            [input, 'xhttp-xmux'],
            [split, 'xhttp-download-xmux'],
        ]) {
            for (const [key, invalid, valid] of [
                ['max-concurrency', '8-2', '8-16'],
                ['max-connections', '-1', '3'],
                ['max-reuse-times', 'invalid', '0'],
                ['http-max-requests', '1.5', '600-900'],
                ['http-max-reusable-secs', '-5', '1800'],
                ['http-keepalive-secs', '-2', '-1'],
                ['http-keepalive-secs', '10-20', '0'],
                ['http-keepalive-secs', '1.5', '15'],
            ]) {
                const option = `${prefix}-${key}`;
                const proxies = ProxyUtils.parse(
                    `${line},${option}=${invalid}`,
                );
                expect(proxies).to.have.length(1);
                const { result, errors } = captureErrors(() =>
                    produceInternal('Loon', proxies),
                );
                expect(result, option).to.be.empty;
                expect(errors[0]).to.include(`${option} must be`);

                const accepted = ProxyUtils.parse(`${line},${option}=${valid}`);
                expect(produceExternal('Loon', accepted)).to.include(
                    `,${option}=${valid}`,
                );
            }
        }
    });

    it('uses a non-blank server for Loon XHTTP downloads', function () {
        const input = `Split=vless,upload.example.com,443,"${UUID}",transport=xhttp,xhttp-download-port=8443`;
        for (const [option, expected] of [
            ['', 'upload.example.com'],
            [',xhttp-download-server=""', 'upload.example.com'],
            [',xhttp-download-server="  "', 'upload.example.com'],
            [
                ',xhttp-download-server=" download.example.com "',
                'download.example.com',
            ],
        ]) {
            const proxies = ProxyUtils.parse(input + option);
            expect(produceExternal('Loon', proxies)).to.include(
                `,xhttp-download-server=${expected}`,
            );
        }

        const [proxy] = ProxyUtils.parse(`${input},xhttp-download-server=" "`);
        const { result, errors } = captureErrors(() =>
            produceInternal('Loon', { ...proxy, server: ' ' }),
        );
        expect(result).to.be.empty;
        expect(errors[0]).to.include(
            'xhttp-download-server requires a server address',
        );
    });

    it('validates Loon XHTTP download port boundaries on export', function () {
        const input = `Split=vless,upload.example.com,443,"${UUID}",transport=xhttp,xhttp-download-server=download.example.com`;
        for (const port of [0, -1, 70000, 443.5, 'invalid']) {
            const proxies = ProxyUtils.parse(
                `${input},xhttp-download-port=${port}`,
            );
            expect(proxies).to.have.length(1);
            const { result, errors } = captureErrors(() =>
                produceInternal('Loon', proxies),
            );
            expect(result).to.be.empty;
            expect(errors[0]).to.include(
                'xhttp-download-port must be an integer',
            );
        }

        for (const port of [1, 65535]) {
            const proxies = ProxyUtils.parse(
                `${input},xhttp-download-port=${port}`,
            );
            expect(produceExternal('Loon', proxies)).to.include(
                `,xhttp-download-port=${port}`,
            );
        }
        expect(produceExternal('Loon', ProxyUtils.parse(input))).to.include(
            ',xhttp-download-port=443',
        );
    });

    it('defaults Loon XHTTP ALPN independently for upload and download', function () {
        const vless = `Defaults=vless,example.com,443,"${UUID}",transport=xhttp`;
        const trojan =
            'Defaults=trojan,example.com,443,"secret",transport=xhttp';
        const download =
            ',xhttp-download-server=down.example.com,xhttp-download-port=8443';
        for (const [input, uploadAlpn, downloadAlpn] of [
            [`${vless},xhttp-download-over-tls=true`, 'http/1.1', 'h2'],
            [`${vless},over-tls=true`, 'h2', 'http/1.1'],
            [`${trojan},alpn=h3,xhttp-download-over-tls=true`, 'h3', 'h2'],
            [
                `${vless},public-key=up-key,xhttp-download-public-key=down-key`,
                'h2',
                'h2',
            ],
            [`${trojan},alpn="",xhttp-download-alpn=""`, 'h2', 'http/1.1'],
        ]) {
            const [proxy] = ProxyUtils.parse(input + download);
            expectSubset(proxy, {
                alpn: [uploadAlpn],
                'xhttp-opts': { 'download-settings': { alpn: [downloadAlpn] } },
            });
            expect(
                ProxyUtils.parse(produceExternal('Loon', proxy)),
            ).to.deep.equal([proxy]);
        }
    });

    it('preserves the configured Loon XHTTP main ALPN list', function () {
        const proxy = {
            type: 'vless',
            name: 'Main',
            server: 'example.com',
            port: 443,
            uuid: UUID,
            network: 'xhttp',
        };
        const reality = { 'reality-opts': { 'public-key': 'A'.repeat(43) } };
        const trojan = { type: 'trojan', password: 'secret' };
        for (const [settings, reason] of [
            [{ tls: false, alpn: ['h3'] }, 'h3 requires TLS'],
            [{ type: 'vmess', alpn: ['h3'] }, 'h3 requires TLS'],
            [{ tls: true, alpn: ['h4', 'unknown'] }, 'XHTTP alpn must include'],
        ]) {
            const { result, errors } = captureErrors(() =>
                produceInternal('Loon', { ...proxy, ...settings }),
            );
            expect(result).to.be.empty;
            expect(errors[0]).to.include(reason);
        }

        expect(
            produceExternal('Loon', { ...proxy, tls: false }),
        ).not.to.include(',alpn=');
        for (const [settings, alpn] of [
            [{ tls: false, alpn: ['h2'] }, 'h2'],
            [{ tls: false, alpn: ['h3', 'http/1.1'] }, 'h3,http/1.1'],
            [{ tls: true, alpn: ['http/1.1', 'h2', 'h3'] }, 'http/1.1,h2,h3'],
            [{ tls: true, alpn: 'http/1.1, h2, unknown' }, 'http/1.1,h2'],
            [{ ...reality, tls: true, alpn: ['h3', 'h2'] }, 'h3,h2'],
            [{ ...trojan, ...reality, alpn: ['h3'] }, 'h3'],
            [{ ...trojan, alpn: ['h2', 'h3'] }, 'h2,h3'],
        ]) {
            const output = produceExternal('Loon', { ...proxy, ...settings });
            expect(output).to.include(`,alpn="${alpn}"`);
            expect(ProxyUtils.parse(output)[0].alpn).to.deep.equal(
                alpn.split(','),
            );
        }
        const plain = `Main=vless,example.com,80,"${UUID}",transport=xhttp,alpn=h3`;
        expect(captureErrors(() => ProxyUtils.parse(plain)).result).to.be.empty;
    });

    it('rejects incomplete REALITY for Loon XHTTP downloads', function () {
        const key = 'A'.repeat(43);
        const options =
            'transport=xhttp,xhttp-mode=stream-up,xhttp-download-server=down.example.com,xhttp-download-port=8443';
        for (const input of [
            `Split=vless,example.com,443,"${UUID}",over-tls=true,public-key="${key}",${options},xhttp-download-public-key=""`,
            `Split=vmess,example.com,443,aes-128-gcm,"${UUID}",alterId=0,${options},xhttp-download-public-key=" "`,
            `Split=trojan,example.com,443,"secret",${options},xhttp-download-short-id=08`,
        ]) {
            const proxies = ProxyUtils.parse(input);
            expect(proxies).to.have.length(1);
            const { result, errors } = captureErrors(() =>
                produceInternal('Loon', proxies),
            );
            expect(result).to.be.empty;
            expect(errors[0]).to.include(
                'Loon XHTTP download REALITY requires a non-blank public-key',
            );
        }
    });

    it('enforces Loon XHTTP download ALPN and certificate settings by security', function () {
        const reality = { 'reality-opts': { 'public-key': 'A'.repeat(43) } };
        const realityConflict = 'conflicts with xhttp-download-over-tls=false';
        const certificateConflict = 'or TLS certificate fingerprints';
        const makeProxy = (settings) => ({
            type: 'vless',
            name: 'Split',
            server: 'upload.example.com',
            port: 443,
            uuid: UUID,
            network: 'xhttp',
            tls: true,
            'xhttp-opts': {
                mode: 'stream-up',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    ...settings,
                },
            },
        });
        for (const [settings, reason] of [
            [{ ...reality, tls: false }, realityConflict],
            [{ ...reality, tls: 'false' }, realityConflict],
            [
                { tls: true, alpn: ['unknown'] },
                'xhttp-download-alpn must include',
            ],
            [
                { tls: true, alpn: ['h4', 'unknown'] },
                'xhttp-download-alpn must include',
            ],
            [{ ...reality, 'skip-cert-verify': true }, certificateConflict],
            [{ ...reality, 'skip-cert-verify': 'true' }, certificateConflict],
            [{ ...reality, fingerprint: 'cert-pin' }, certificateConflict],
            [
                { ...reality, 'tls-fingerprint': 'cert-pin' },
                certificateConflict,
            ],
            [
                { ...reality, 'tls-pubkey-sha256': 'key-pin' },
                certificateConflict,
            ],
        ]) {
            const { result, errors } = captureErrors(() =>
                produceInternal('Loon', makeProxy(settings)),
            );
            expect(result).to.be.empty;
            expect(errors[0]).to.include(reason);
        }

        for (const [settings, alpn] of [
            [{ alpn: ['http/1.1'] }, 'http/1.1'],
            [{ tls: false, alpn: ['h3'] }, 'h3'],
            [{ alpn: ['h2', 'http/1.1'] }, 'h2,http/1.1'],
            [{ alpn: ['h2, http/1.1'] }, 'h2,http/1.1'],
            [{ alpn: 'h2, http/1.1' }, 'h2,http/1.1'],
            [{ tls: true, alpn: ['http/1.1'] }, 'http/1.1'],
            [{ tls: true, alpn: ['http/1.1', 'h2'] }, 'http/1.1,h2'],
            [{ tls: 'true', alpn: ['http/1.1', 'h2', 'h3'] }, 'http/1.1,h2,h3'],
            [{ ...reality, alpn: ['h3', 'h2'] }, 'h3,h2'],
        ]) {
            const output = produceExternal('Loon', makeProxy(settings));
            expect(output).to.include(`,xhttp-download-alpn="${alpn}"`);
            const [parsed] = ProxyUtils.parse(output);
            expect(
                parsed['xhttp-opts']['download-settings'].alpn,
            ).to.deep.equal(alpn.split(','));
        }

        for (const settings of [{}, { tls: true }, reality]) {
            const [proxy] = ProxyUtils.parse(
                JSON.stringify(makeProxy(settings)),
            );
            expect(proxy).not.to.have.property('alpn');
            expect(
                proxy['xhttp-opts']['download-settings'],
            ).not.to.have.property('alpn');
            expect(produceExternal('Loon', proxy)).not.to.match(
                /,(?:alpn|xhttp-download-alpn)=/,
            );
        }

        const output = produceExternal(
            'Loon',
            makeProxy({
                ...reality,
                'skip-cert-verify': false,
                fingerprint: '',
                'tls-pubkey-sha256': '',
            }),
        );
        expect(output).to.include(',xhttp-download-public-key=');
        expect(output).not.to.match(
            /xhttp-download-(skip-cert-verify|tls-cert-sha256|tls-pubkey-sha256)=/,
        );
    });

    it('requires TCP with TLS or REALITY for Loon VLESS Vision without encryption', function () {
        const proxy = {
            type: 'vless',
            name: 'Vision',
            server: 'example.com',
            port: 443,
            uuid: UUID,
            flow: 'xtls-rprx-vision',
        };
        for (const settings of [
            { network: 'ws', tls: true },
            { network: 'http', tls: true, encryption: 'none' },
            { network: 'xhttp', tls: true },
            { network: 'tcp', tls: false },
            { tls: 'false', flow: 'xtls-rprx-vision-udp443' },
        ]) {
            const { result, errors } = captureErrors(() =>
                produceInternal('Loon', { ...proxy, ...settings }),
            );
            expect(result).to.be.empty;
            expect(errors[0]).to.include('requires TCP with TLS or REALITY');
        }

        for (const settings of [
            { network: 'tcp', tls: true },
            { 'reality-opts': { 'public-key': 'A'.repeat(43) } },
        ]) {
            expect(
                produceExternal('Loon', { ...proxy, ...settings }),
            ).to.include(',flow=xtls-rprx-vision');
        }
    });

    it('rejects incomplete REALITY in the Loon VLESS Vision producer', function () {
        const { produce } = Loon_Producer();
        const proxy = {
            type: 'vless',
            name: 'Vision',
            server: 'example.com',
            port: 443,
            uuid: UUID,
            network: 'tcp',
            tls: false,
            flow: 'xtls-rprx-vision',
        };
        for (const reality of [
            { 'short-id': '08' },
            { 'public-key': '' },
            { 'public-key': ' \t ' },
        ]) {
            expect(() =>
                produce({ ...proxy, 'reality-opts': reality }, 'external'),
            ).to.throw('Loon VLESS REALITY requires a non-blank public-key');
        }
    });

    it('converts Loon VLESS Encryption and Vision through VLESS links', function () {
        const keys = `${'A'.repeat(43)}.${'B'.repeat(43)}`;
        const padding = '100-128-128.75-0-111.50-0-3333';
        for (const [network, mode, rtt] of [
            ['tcp', 'native'],
            ['ws', 'xorpub', '1rtt'],
            ['http', 'random', '0rtt'],
            ['xhttp', 'native', '1rtt'],
        ]) {
            const flow = 'xtls-rprx-vision-udp443';
            const rttOption = rtt ? `,encryption-rtt=${rtt}` : '';
            const expectedRtt = rtt ?? '0rtt';
            const [proxy] = ProxyUtils.parse(
                `Encrypted=vless,example.com,443,"${UUID}",transport=${network},flow=${flow},encryption-mode=${mode},encryption-public-keys="${keys}",encryption-padding=${padding}${rttOption}`,
            );
            const encryption = `mlkem768x25519plus.${mode}.${expectedRtt}.${padding}.${keys}`;
            expect(proxy).to.include({ network, encryption, flow });

            const uri = produceExternal('URI', proxy);
            const output = produceExternal('Loon', ProxyUtils.parse(uri));
            expect(output).to.include(`,encryption-mode=${mode}`);
            expect(output).to.include(`,encryption-rtt=${expectedRtt}`);
            expect(output.split(',')).to.include(
                `encryption-public-keys=${keys}`,
            );
            expect(output).to.include(`,encryption-padding=${padding}`);
            expect(ProxyUtils.parse(output)[0]).to.include({
                network,
                encryption,
                flow,
            });
        }
    });

    it('exports unquoted Loon VLESS Encryption public keys with independent XHTTP download', function () {
        const key = 'A'.repeat(43);
        const extra = encodeURIComponent(
            JSON.stringify({
                downloadSettings: {
                    address: 'download.example.com',
                    port: 8443,
                    security: 'tls',
                },
            }),
        );
        const proxies = ProxyUtils.parse(
            `vless://${UUID}@upload.example.com:443?type=xhttp&mode=stream-up&security=tls&encryption=mlkem768x25519plus.native.0rtt.${key}&extra=${extra}#Split`,
        );
        const output = produceExternal('Loon', proxies);
        expect(output).to.include(
            ',xhttp-download-server=download.example.com,xhttp-download-port=8443,',
        );
        expect(output.split(',')).to.include(`encryption-public-keys=${key}`);
    });

    it('validates Loon VLESS Encryption padding probabilities and ranges', function () {
        const key = 'A'.repeat(43);
        const input = `Encrypted=vless,example.com,443,"${UUID}",transport=tcp,encryption-mode=native,encryption-public-keys="${key}"`;
        for (const [padding, reason] of [
            ['100-1-1', 'lengths of at least 35'],
            ['99-35-35', 'first group requires probability 100'],
            ['100-35-34', 'lengths of at least 35'],
            ['100--1-35', 'lengths of at least 35'],
            ['100-36-35', 'ordered non-negative integer bounds'],
            ['100-35-35.50-5-1', 'ordered non-negative integer bounds'],
            ['100-35-35.50--1-1', 'ordered non-negative integer bounds'],
            ['100-35-35.101-0-1', 'probabilities from 0 to 100'],
        ]) {
            const proxies = ProxyUtils.parse(
                `${input},encryption-padding=${padding}`,
            );
            expect(proxies).to.have.length(1);
            const { result, errors } = captureErrors(() =>
                produceInternal('Loon', proxies),
            );
            expect(result, padding).to.be.empty;
            expect(errors[0]).to.include(reason);
        }

        for (const padding of ['100-35-35', '100-35-36.75-0-1.50-0-0']) {
            const proxies = ProxyUtils.parse(
                `${input},encryption-padding=${padding}`,
            );
            expect(produceExternal('Loon', proxies)).to.include(
                `,encryption-padding=${padding}`,
            );
        }
    });

    it('round-trips Loon Mieru credentials and traffic patterns', function () {
        const trafficPattern = 'CI+/AQ==';
        const input = `Mieru=mieru,[2001:db8::1],8443," user,name "," pass,word ",udp=true,block-quic=false,traffic-pattern=${trafficPattern},ip-mode=prefer-v4,server-dns="system,2001:db8::53"`;
        const [proxy] = ProxyUtils.parse(input);
        expectSubset(proxy, {
            type: 'mieru',
            server: '2001:db8::1',
            port: 8443,
            transport: 'TCP',
            username: ' user,name ',
            password: ' pass,word ',
            udp: true,
            'block-quic': 'off',
            'traffic-pattern': trafficPattern,
            'ip-version': 'prefer-v4',
            'server-dns': ['system', '2001:db8::53'],
        });
        expect(produceExternal('Loon', proxy)).to.equal(input);
        const [plain] = ProxyUtils.parse(
            'Plain=mieru,example.com,8443,"user","pass"',
        );
        expect(plain.udp).to.be.false;
        expect(produceExternal('Loon', plain)).to.equal(
            'Plain=mieru,example.com,8443,"user","pass"',
        );
        const uri = `mierus://user:pass@example.com?port=8443&protocol=TCP&traffic-pattern=${encodeURIComponent(
            trafficPattern,
        )}#URI`;
        expect(produceExternal('Loon', ProxyUtils.parse(uri))).to.equal(
            `URI=mieru,example.com,8443,"user","pass",udp=true,traffic-pattern=${trafficPattern}`,
        );
    });

    it('rejects invalid Loon Mieru traffic-pattern encodings', function () {
        const [proxy] = ProxyUtils.parse(
            'Mieru=mieru,example.com,8443,"user","pass"',
        );
        for (const trafficPattern of [
            'not-base64',
            'CI-_AQ==',
            'CI+/AQ',
            'CI+/AR==',
            'CI+/ AQ==',
            42,
        ]) {
            const { result, errors } = captureErrors(() =>
                produceInternal('Loon', {
                    ...proxy,
                    'traffic-pattern': trafficPattern,
                }),
            );
            expect(result, String(trafficPattern)).to.be.empty;
            expect(errors[0]).to.include(
                'traffic-pattern must be standard Base64',
            );
        }
    });

    it('rejects malformed Protobuf in Loon Mieru traffic patterns', function () {
        const input = 'Mieru=mieru,example.com,8443,"user","pass"';
        for (const [reason, bytes] of [
            ['zero field number', [0, 0, 0]],
            ['truncated seed', [0x08, 0x80]],
            ['overflowing seed', [0x08, ...Array(9).fill(0xff), 0x02]],
            ['wrong wire type for TCPFragment', [0x18, 0x01]],
            ['truncated TCPFragment', [0x1a, 0x02, 0x08]],
            ['invalid tag inside TCPFragment', [0x1a, 0x01, 0x00]],
            ['invalid UTF-8 in NoncePattern', [0x22, 0x03, 0x2a, 0x01, 0xff]],
            ['truncated unknown fixed32 field', [0x3d, 0x01]],
            ['mismatched unknown group', [0x3b, 0x44]],
        ]) {
            const trafficPattern = Base64.fromUint8Array(
                Uint8Array.from(bytes),
            );
            const proxies = ProxyUtils.parse(
                `${input},traffic-pattern=${trafficPattern}`,
            );
            expect(proxies, reason).to.have.length(1);
            const { result, errors } = captureErrors(() =>
                produceInternal('Loon', proxies),
            );
            expect(result, reason).to.be.empty;
            expect(errors[0], reason).to.include(
                'Loon Mieru traffic-pattern Protobuf',
            );
        }
    });

    it('preserves nested Mieru traffic patterns and unknown Protobuf fields', function () {
        const bytes = Base64.toUint8Array(
            'CCoQARoECAEQAyIKCAMqBjBjYjFmZioECAwQGDIECAEQcA==',
        );
        // Field 7 is length-delimited and may carry arbitrary bytes.
        const trafficPattern = Base64.fromUint8Array(
            Uint8Array.of(...bytes, 0x3a, 0x01, 0xff),
        );
        const input = `Mieru=mieru,example.com,8443,"user","pass",traffic-pattern=${trafficPattern}`;
        expect(produceExternal('Loon', ProxyUtils.parse(input))).to.equal(
            input,
        );
    });

    it('requires and trims the server address for Loon Mieru', function () {
        const proxy = {
            type: 'mieru',
            name: 'Mieru',
            port: 8443,
            username: 'user',
            password: 'pass',
        };
        for (const server of ['', ' ', '\t ']) {
            const { result, errors } = captureErrors(() =>
                produceInternal('Loon', { ...proxy, server }),
            );
            expect(result).to.be.empty;
            expect(errors[0]).to.include('Loon Mieru requires a server');
        }

        for (const [server, address] of [
            [' example.com ', 'example.com'],
            [' 2001:db8::1 ', '[2001:db8::1]'],
        ]) {
            expect(produceExternal('Loon', { ...proxy, server })).to.equal(
                `Mieru=mieru,${address},8443,"user","pass"`,
            );
        }
    });

    it('validates Loon Mieru port and UTF-8 credential ranges', function () {
        const proxy = {
            type: 'mieru',
            name: 'Mieru',
            server: 'example.com',
            port: 1,
            username: '密'.repeat(21) + 'a',
            password: '🔒'.repeat(16),
        };
        for (const port of [1, '65535']) {
            expect(produceExternal('Loon', { ...proxy, port })).to.include(
                `,${port},"${proxy.username}","${proxy.password}"`,
            );
        }

        for (const settings of [
            { port: 0 },
            { port: 65536 },
            { port: 443.5 },
            { port: '0x1bb' },
            { username: '' },
            { password: '' },
            { username: '密'.repeat(22) },
            { password: 'a'.repeat(65) },
        ]) {
            const { result, errors } = captureErrors(() =>
                produceInternal('Loon', { ...proxy, ...settings }),
            );
            expect(result).to.be.empty;
            expect(errors[0]).to.include(
                'port' in settings ? 'from 1 to 65535' : '1-64 UTF-8 bytes',
            );
        }
    });

    it('rejects non-AEAD VMess over Loon XHTTP', function () {
        const input = `VMess=vmess,example.com,443,auto,"${UUID}",transport=xhttp,alterId=1`;
        expect(captureErrors(() => ProxyUtils.parse(input)).result).to.be.empty;
        expect(
            captureErrors(() =>
                produceInternal('Loon', {
                    name: 'VMess',
                    type: 'vmess',
                    server: 'example.com',
                    port: 443,
                    uuid: UUID,
                    aead: false,
                    network: 'xhttp',
                }),
            ).result,
        ).to.be.empty;
    });

    it('distinguishes Loon Snell v4/v5 inputs from Surge and emits Loon Snell', function () {
        const input = [
            'Surge v4=opensnell,example.com,6160,psk=secret,version=4,reuse=true,udp-relay=true,block-quic=off',
            'Loon v4=Snell,example.com,6160,"key,with=comma"',
            'Loon v5=OpenSnell,example.com,6161,psk="secret",version=5,obfs-name=http,obfs-host=cdn.example.com,obfs-uri="/a,b?c=d",udp=true,block-quic=false,ip-mode=prefer-v4,server-dns="system,2001:db8::53"',
            'Loon block=snell,example.com,6161,psk=secret,version=5,block-quic=true',
            'Surge default=snell,example.com,6161,psk="key,udp=true",reuse=true,obfs=http,obfs-uri=/obfs',
        ].join('\n');
        const proxies = ProxyUtils.parse(input);
        expect(proxies).to.have.length(5);
        const [surgeV4, loonV4, loonV5, loonBlock, surgeDefault] = proxies;
        expect(surgeV4).to.include({
            type: 'snell',
            reuse: true,
            udp: true,
            'block-quic': 'off',
        });
        expect(loonV4).to.include({
            type: 'snell',
            psk: 'key,with=comma',
            version: 4,
            udp: false,
        });
        expect(loonV4).not.to.have.property('block-quic');
        expectSubset(loonV5, {
            type: 'snell',
            version: 5,
            udp: true,
            'block-quic': 'off',
            'ip-version': 'prefer-v4',
            'server-dns': ['system', '2001:db8::53'],
            'obfs-opts': {
                mode: 'http',
                host: 'cdn.example.com',
                path: '/a,b?c=d',
            },
        });
        expect(loonBlock).to.include({ udp: false, 'block-quic': 'on' });
        expect(surgeDefault).to.include({ reuse: true, psk: 'key,udp=true' });
        expect(surgeDefault).not.to.have.property('version');
        expect(surgeDefault).not.to.have.property('block-quic');

        const { result: output } = captureErrors(() =>
            produceExternal('Loon', proxies),
        );
        expect(output.split('\n')).to.deep.equal([
            'Surge v4=snell,example.com,6160,"secret",version=4,udp=true,block-quic=false',
            'Loon v4=snell,example.com,6160,"key,with=comma",version=4,udp=false',
            'Loon v5=snell,example.com,6161,"secret",version=5,obfs=http,obfs-host=cdn.example.com,obfs-uri="/a,b?c=d",udp=true,block-quic=false,ip-mode=prefer-v4,server-dns="system,2001:db8::53"',
            'Loon block=snell,example.com,6161,"secret",version=5,udp=false,block-quic=true',
        ]);
        expect(ProxyUtils.parse(output).slice(1)).to.deep.equal(
            proxies.slice(1, 4),
        );
    });

    it('produces Loon VLESS reality websocket lines with encryption and Vision', function () {
        const publicKey = 'A'.repeat(43);
        const output = produceExternal('Loon', {
            type: 'vless',
            name: 'Loon Reality',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            flow: 'xtls-rprx-vision',
            encryption: `mlkem768x25519plus.native.1rtt.${publicKey}`,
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
            'skip-cert-verify': true,
        });

        expect(output).to.equal(
            `Loon Reality=vless,vless.example.com,443,"${UUID}",transport=ws,path=/ws,host=cdn.example.com,over-tls=true,skip-cert-verify=true,encryption-mode=native,encryption-rtt=1rtt,encryption-public-keys=${publicKey},flow=xtls-rprx-vision,sni=sni.example.com,public-key="pubkey",short-id=08`,
        );
    });

    it('produces Loon VMess, Trojan, and AnyTLS reality lines', function () {
        const output = produceExternal('Loon', [
            {
                type: 'vmess',
                name: 'Loon VMess Reality',
                server: 'vmess.example.com',
                port: 443,
                cipher: 'auto',
                uuid: UUID,
                alterId: 0,
                tls: true,
                sni: 'sni.example.com',
                'reality-opts': {
                    'public-key': 'vmess-pubkey',
                    'short-id': '01',
                },
                'skip-cert-verify': true,
            },
            {
                type: 'trojan',
                name: 'Loon Trojan Reality',
                server: 'trojan.example.com',
                port: 443,
                password: 'secret',
                sni: 'sni.example.com',
                'reality-opts': {
                    'public-key': 'trojan-pubkey',
                    'short-id': '02',
                },
                'skip-cert-verify': true,
            },
            {
                type: 'anytls',
                name: 'Loon AnyTLS Reality',
                server: 'anytls.example.com',
                port: 443,
                password: 'secret',
                network: 'tcp',
                sni: 'sni.example.com',
                'reality-opts': {
                    'public-key': 'anytls-pubkey',
                    'short-id': '03',
                },
                'skip-cert-verify': true,
            },
        ]);

        expect(output).to.equal(
            [
                `Loon VMess Reality=vmess,vmess.example.com,443,auto,"${UUID}",transport=tcp,over-tls=true,skip-cert-verify=true,sni=sni.example.com,public-key="vmess-pubkey",short-id=01,alterId=0`,
                'Loon Trojan Reality=trojan,trojan.example.com,443,"secret",skip-cert-verify=true,sni=sni.example.com,public-key="trojan-pubkey",short-id=02',
                'Loon AnyTLS Reality=anytls,anytls.example.com,443,"secret",skip-cert-verify=true,sni=sni.example.com,public-key="anytls-pubkey",short-id=03',
            ].join('\n'),
        );
    });

    it('produces Loon Shadowsocks 2022 simple obfs lines', function () {
        const output = produceExternal('Loon', [
            {
                type: 'ss',
                name: 'Loon SS2022 HTTP Obfs',
                server: 'ss2022-http.example.com',
                port: 8388,
                cipher: '2022-blake3-aes-128-gcm',
                password: 'server-key:user-key',
                plugin: 'obfs',
                'plugin-opts': {
                    mode: 'http',
                    host: 'obfs.example.com',
                    path: '/',
                },
            },
            {
                type: 'ss',
                name: 'Loon SS2022 TLS Obfs',
                server: 'ss2022-tls.example.com',
                port: 8389,
                cipher: '2022-blake3-aes-256-gcm',
                password: 'server-key:user-key',
                plugin: 'obfs',
                'plugin-opts': {
                    mode: 'tls',
                    host: 'tls.example.com',
                    path: '/tls',
                },
            },
        ]);

        expect(output).to.equal(
            [
                'Loon SS2022 HTTP Obfs=shadowsocks,ss2022-http.example.com,8388,2022-blake3-aes-128-gcm,"server-key:user-key",obfs-name=http,obfs-host=obfs.example.com,obfs-uri=/',
                'Loon SS2022 TLS Obfs=shadowsocks,ss2022-tls.example.com,8389,2022-blake3-aes-256-gcm,"server-key:user-key",obfs-name=tls,obfs-host=tls.example.com,obfs-uri=/tls',
            ].join('\n'),
        );
    });

    it('produces Loon Shadowsocks Shadow TLS passwords without quotes', function () {
        const output = produceExternal('Loon', [
            {
                type: 'ss',
                name: 'Loon SS ShadowTLS Plugin A',
                server: 'ss.example.com',
                port: 8388,
                cipher: 'chacha20-ietf-poly1305',
                password: 'ss-pass',
                plugin: 'shadow-tls',
                'plugin-opts': {
                    password: 'dzUjK3l+mXO/xxx=',
                    host: 'p11.douyinpic.com',
                    version: 3,
                },
                udp: true,
            },
            {
                type: 'ss',
                name: 'Loon SS ShadowTLS Plugin',
                server: 'ss-plugin.example.com',
                port: 8388,
                cipher: 'chacha20-ietf-poly1305',
                password: 'ss-pass',
                plugin: 'shadow-tls',
                'plugin-opts': {
                    password: 'plugin-shadow-pass',
                    host: 'mask.example.com',
                    version: 3,
                },
            },
        ]);

        expect(output).to.equal(
            [
                'Loon SS ShadowTLS Plugin A=shadowsocks,ss.example.com,8388,chacha20-ietf-poly1305,"ss-pass",shadow-tls-password=dzUjK3l+mXO/xxx=,shadow-tls-sni=p11.douyinpic.com,shadow-tls-version=3,udp=true',
                'Loon SS ShadowTLS Plugin=shadowsocks,ss-plugin.example.com,8388,chacha20-ietf-poly1305,"ss-pass",shadow-tls-password=plugin-shadow-pass,shadow-tls-sni=mask.example.com,shadow-tls-version=3',
            ].join('\n'),
        );
    });

    it('prefers plugin-scoped Loon shadow-tls alpn over top-level alpn', function () {
        const output = produceExternal('Loon', {
            type: 'ss',
            name: 'Loon ShadowTLS ALPN',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'chacha20-ietf-poly1305',
            password: 'ss-pass',
            plugin: 'shadow-tls',
            alpn: ['ignored.example'],
            'plugin-opts': {
                password: 'shadow-pass',
                host: 'mask.example.com',
                version: 3,
                alpn: ['http/1.1', 'h2'],
            },
        });

        expect(output).to.equal(
            'Loon ShadowTLS ALPN=shadowsocks,ss.example.com,8388,chacha20-ietf-poly1305,"ss-pass",shadow-tls-password=shadow-pass,shadow-tls-sni=mask.example.com,shadow-tls-version=3,alpn="http/1.1,h2"',
        );
    });

    it('emits Loon tls-profile for shadow-tls outputs', function () {
        const output = produceExternal('Loon', {
            type: 'ss',
            name: 'Loon ShadowTLS TLS Profile',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'chacha20-ietf-poly1305',
            password: 'ss-pass',
            plugin: 'shadow-tls',
            _loon_tls_profile: 'safari-ios-26',
            'plugin-opts': {
                password: 'shadow-pass',
                host: 'mask.example.com',
                version: 3,
            },
        });

        expect(output).to.equal(
            'Loon ShadowTLS TLS Profile=shadowsocks,ss.example.com,8388,chacha20-ietf-poly1305,"ss-pass",shadow-tls-password=shadow-pass,shadow-tls-sni=mask.example.com,shadow-tls-version=3,tls-profile=safari-ios-26',
        );
    });

    it('emits Loon tls-profile and alpn for TLS protocol outputs', function () {
        const alpn = ['http/1.1', 'h2', 'h3'];
        const output = produceExternal('Loon', [
            {
                type: 'vmess',
                name: 'Loon VMess TLS',
                server: 'vmess.example.com',
                port: 443,
                cipher: 'auto',
                uuid: UUID,
                alterId: 0,
                tls: true,
                sni: 'sni.example.com',
                'client-fingerprint': 'chrome',
                alpn,
            },
            {
                type: 'vless',
                name: 'Loon VLESS TLS',
                server: 'vless.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                sni: 'sni.example.com',
                'client-fingerprint': 'chrome',
                alpn,
            },
            {
                type: 'vless',
                name: 'Loon VLESS Reality',
                server: 'vless-reality.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                sni: 'sni.example.com',
                flow: 'xtls-rprx-vision',
                'reality-opts': {
                    'public-key': 'pubkey',
                    'short-id': '08',
                },
                'client-fingerprint': 'chrome',
                alpn,
            },
            {
                type: 'vless',
                name: 'Loon VLESS XTLS',
                server: 'vless-xtls.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                flow: 'xtls-rprx-vision',
                sni: 'sni.example.com',
                'client-fingerprint': 'chrome',
                alpn,
            },
            {
                type: 'trojan',
                name: 'Loon Trojan TLS',
                server: 'trojan.example.com',
                port: 443,
                password: 'secret',
                'client-fingerprint': 'chrome',
                alpn,
            },
            {
                type: 'anytls',
                name: 'Loon AnyTLS Profile',
                server: 'anytls.example.com',
                port: 443,
                password: 'secret',
                'client-fingerprint': 'chrome',
                alpn,
            },
            {
                type: 'http',
                name: 'Loon HTTPS Profile',
                server: 'https.example.com',
                port: 443,
                tls: true,
                'client-fingerprint': 'chrome',
                alpn,
            },
            {
                type: 'socks5',
                name: 'Loon SOCKS TLS',
                server: 'socks.example.com',
                port: 1080,
                tls: true,
                'client-fingerprint': 'chrome',
                alpn,
            },
            {
                type: 'hysteria2',
                name: 'Loon Hysteria2 Profile',
                server: 'hy2.example.com',
                port: 443,
                password: 'secret',
                'client-fingerprint': 'chrome',
                alpn,
            },
        ]);

        expect(output.match(/tls-profile=chrome(?=,|$)/gm)).to.have.length(9);
        expect(output.match(/alpn="http\/1\.1,h2,h3"/g)).to.have.length(9);
    });

    it('selects Loon tls-profile before client fingerprint fallback', function () {
        for (const profile of [
            'global',
            'default',
            'safari-ios18',
            'safari-ios-26',
            'chrome',
            'chrome147',
        ]) {
            for (const mlkem of [true, false, undefined]) {
                const output = produceExternal('Loon', {
                    type: 'trojan',
                    name: 'Loon TLS Profile',
                    server: 'example.com',
                    port: 443,
                    password: 'secret',
                    _loon_tls_profile: ` ${profile} `,
                    'client-fingerprint': 'ios',
                    'reality-opts': {
                        'public-key': 'pubkey',
                        'support-x25519mlkem768': mlkem,
                    },
                });
                expect(output.match(/,tls-profile=([^,]+)/)?.[1]).to.equal(
                    profile,
                );
            }
        }
    });

    it('maps Loon REALITY ML-KEM fingerprints and preserves their profiles on re-export', function () {
        const cases = [
            ['safari', 'true', 'safari-ios-26'],
            ['ios', '1', 'safari-ios-26'],
            ['chrome', 'true', 'chrome147'],
            ['safari', 'false', 'safari-ios18'],
            ['ios', 'false', 'safari-ios18'],
            ['chrome', 'false', 'chrome'],
            ['safari', undefined, 'safari-ios18'],
            ['ios', undefined, 'safari-ios18'],
            ['chrome', undefined, 'chrome'],
            ['firefox', 'true', 'chrome147'],
            ['random', 'true', 'chrome147'],
            ['global', 'true', 'chrome147'],
            ['default', 'true', 'chrome147'],
            ['safari-ios18', 'true', 'chrome147'],
            ['', 'true', 'chrome147'],
            ['firefox', 'false', undefined],
            ['', undefined, undefined],
        ];
        for (const type of ['vless', 'vmess']) {
            for (const [fingerprint, mlkem, expected] of cases) {
                const proxies = ProxyUtils.parse(
                    `${type}://${UUID}@example.com:443?security=reality&pbk=pubkey&fp=${fingerprint}${
                        mlkem == null ? '' : `&support-x25519mlkem768=${mlkem}`
                    }`,
                );
                const output = produceExternal('Loon', proxies);
                const reexported = produceExternal(
                    'Loon',
                    ProxyUtils.parse(output),
                );
                for (const result of [output, reexported]) {
                    expect(result.match(/,tls-profile=([^,]+)/)?.[1]).to.equal(
                        expected,
                    );
                }
            }
        }
    });

    it('omits invalid Loon tls-profile fallback values', function () {
        const buildTrojan = (fingerprint) => ({
            type: 'trojan',
            name: `Loon ${fingerprint || 'Blank'} Profile`,
            server: 'trojan-profile.example.com',
            port: 443,
            password: 'secret',
            'client-fingerprint': fingerprint,
        });
        const output = produceExternal('Loon', [
            buildTrojan('default'),
            buildTrojan('ios18'),
            buildTrojan('ios26'),
            buildTrojan('firefox'),
            buildTrojan('random'),
            buildTrojan('chrome120'),
            buildTrojan(''),
        ]);

        expect(output).to.not.include('tls-profile=');
    });

    it('omits Loon tls-profile for non-TLS outputs and empty fingerprints', function () {
        const output = produceExternal('Loon', [
            {
                type: 'http',
                name: 'Loon HTTP Plain',
                server: 'http.example.com',
                port: 80,
                'client-fingerprint': 'chrome',
                alpn: ['http/1.1', 'h2'],
            },
            {
                type: 'socks5',
                name: 'Loon SOCKS Plain',
                server: 'socks.example.com',
                port: 1080,
                'client-fingerprint': 'chrome',
                alpn: ['http/1.1', 'h2'],
            },
            {
                type: 'vmess',
                name: 'Loon VMess Plain',
                server: 'vmess.example.com',
                port: 80,
                cipher: 'auto',
                uuid: UUID,
                alterId: 0,
                'client-fingerprint': 'chrome',
                alpn: ['http/1.1', 'h2'],
            },
            {
                type: 'vless',
                name: 'Loon VLESS Plain',
                server: 'vless.example.com',
                port: 80,
                uuid: UUID,
                'client-fingerprint': 'chrome',
                alpn: ['http/1.1', 'h2'],
            },
            {
                type: 'trojan',
                name: 'Loon Trojan Empty Profile',
                server: 'trojan-empty.example.com',
                port: 443,
                password: 'secret',
                'client-fingerprint': '',
            },
        ]);

        expect(output).to.not.include('tls-profile=');
        expect(output).to.not.include('alpn=');
    });

    it('round-trips Loon Hysteria 2 Gecko and Salamander passwords', function () {
        const password = ' key,with=comma ';
        for (const obfs of ['gecko', 'salamander']) {
            const options = `${obfs}-password="${password}",udp=true`;
            const [proxy] = ProxyUtils.parse(
                `Hy2=hysteria2,hy2.example.com,443,"auth=secret",sni=peer.example.com,${options}`,
            );
            expectSubset(proxy, {
                password: 'auth=secret',
                obfs,
                'obfs-password': password,
            });
            const output = produceExternal('Loon', proxy);
            expect(output).to.equal(
                `Hy2=Hysteria2,hy2.example.com,443,"auth=secret",tls-name=peer.example.com,${options}`,
            );
            expect(ProxyUtils.parse(output)).to.deep.equal([proxy]);
        }
    });

    it('round-trips Loon Hysteria 2 Gecko passwords that require Base64', function () {
        for (const [scheme, password] of [
            ['hy2', ' 密,"码" '],
            ['hysteria2', 'control\tchars\n\u0000'],
        ]) {
            const uri = `${scheme}://secret@hy2.example.com:443/?obfs=gecko&obfs-password=${encodeURIComponent(
                password,
            )}#Hy2`;
            const output = produceExternal('Loon', ProxyUtils.parse(uri));
            expect(output).to.include(
                `,gecko-password-base64=${Base64.encode(password)}`,
            );
            expect(output).not.to.include(',gecko-password=');
            expectSubset(ProxyUtils.parse(output)[0], {
                password: 'secret',
                obfs: 'gecko',
                'obfs-password': password,
            });
        }
    });

    it('rejects invalid or conflicting Loon Hysteria 2 obfuscation passwords', function () {
        const input = 'Hy2=hysteria2,hy2.example.com,443,"auth=secret"';
        for (const options of [
            'gecko-password=',
            'gecko-password-base64=%%%',
            'gecko-password-base64=/w==',
            'gecko-password=mask,salamander-password=mask',
            'salamander-password=mask,gecko-password=mask',
            'gecko-password=mask,gecko-password-base64=bWFzaw==',
            'gecko-password-base64=bWFzaw==,gecko-password=mask',
        ]) {
            const { result } = captureErrors(() =>
                ProxyUtils.parse(`${input},${options}`),
            );
            expect(result, options).to.be.empty;
        }

        const [proxy] = ProxyUtils.parse(input);
        const { result } = captureErrors(() =>
            produceInternal('Loon', { ...proxy, obfs: 'gecko' }),
        );
        expect(result).to.be.empty;
    });

    it('produces Loon Hysteria2 lines with port hopping', function () {
        const output = produceExternal('Loon', {
            type: 'hysteria2',
            name: 'Loon Hysteria2',
            server: 'hy2.example.com',
            port: 443,
            password: 'secret',
            ports: '1000,2000-3000,5000',
            'hop-interval': 30,
            sni: 'peer.example.com',
            'skip-cert-verify': true,
        });

        expect(output).to.equal(
            'Loon Hysteria2=Hysteria2,hy2.example.com,443,"secret",server-ports="1000,2000-3000,5000",hop-interval=30,tls-name=peer.example.com,skip-cert-verify=true',
        );
    });

    it('does not emit empty Loon Hysteria2 port hopping fields', function () {
        const output = produceExternal('Loon', {
            type: 'hysteria2',
            name: 'Loon Hysteria2 Plain',
            server: 'hy2.example.com',
            port: 443,
            password: 'secret',
            ports: '',
            'hop-interval': '   ',
            sni: 'peer.example.com',
            'skip-cert-verify': true,
        });

        expect(output).to.equal(
            'Loon Hysteria2 Plain=Hysteria2,hy2.example.com,443,"secret",tls-name=peer.example.com,skip-cert-verify=true',
        );
    });

    it('exports URI Hysteria2 port hopping nodes to Loon fields', function () {
        const [proxy] = ProxyUtils.parse(
            'hy2://secret@hy2.example.com:443?mport=1000,2000-3000,5000&hop-interval=30#URI%20Hysteria2',
        );
        const output = produceExternal('Loon', proxy);

        expect(output).to.equal(
            'URI Hysteria2=Hysteria2,hy2.example.com,443,"secret",server-ports="1000,2000-3000,5000",hop-interval=30,tls-name=hy2.example.com,skip-cert-verify=false,fast-open=false,udp=true',
        );
    });

    it('removes comment markers from Surge and Surfboard proxy names', function () {
        const names = [
            ['HK=, #1 /=,/Backup ;VIP', 'HK 1 Backup VIP'],
            [' // #JP', 'JP'],
            ['JP#2//A;B / C', 'JP#2//A;B / C'],
            ['#//;', 'http example.com:443'],
        ];
        const targets = [
            'Surge',
            'surge',
            'SurgeMac',
            'Surfboard',
            'surfboard',
        ];
        for (const target of targets) {
            for (const [name, expected] of names) {
                const output = produceExternal(target, {
                    type: 'http',
                    name,
                    server: 'example.com',
                    port: 443,
                });
                expect(output, target).to.equal(
                    `${expected}=http,example.com,443`,
                );
            }
        }
    });

    it('emits udp-relay only for applicable Surge policies', function () {
        // https://manual.nssurge.com/policies/udp.html
        const proxies = [
            { type: 'ss', cipher: 'aes-128-gcm' },
            { type: 'socks5' },
            { type: 'socks5', tls: true },
            { type: 'h2-connect' },
            { type: 'external', exec: '/usr/bin/ssh', 'local-port': 1080 },
            { type: 'http' },
            { type: 'http', tls: true },
            { type: 'trusttunnel' },
            { type: 'ssh' },
            { type: 'direct' },
            { type: 'vmess', uuid: UUID },
            { type: 'trojan' },
            { type: 'anytls' },
            { type: 'masque-surge' },
            { type: 'tuic', token: 'secret' },
            { type: 'tuic', uuid: UUID },
            { type: 'hysteria2' },
            { type: 'wireguard-surge', 'section-name': 'test' },
            ...[1, 2, 3, 4, 5, 6].map((version) => ({
                type: 'snell',
                psk: 'secret',
                version,
            })),
        ];

        for (const platform of ['Surge', 'SurgeMac']) {
            for (const proxy of proxies) {
                if (proxy.type === 'external' && platform === 'Surge') continue;
                for (const udp of [true, false, undefined]) {
                    const output = produceExternal(platform, {
                        name: proxy.type,
                        server: 'example.com',
                        port: 443,
                        password: 'secret',
                        ...proxy,
                        udp,
                    });
                    const expected =
                        ['ss', 'socks5', 'h2-connect', 'external'].includes(
                            proxy.type,
                        ) && udp != null
                            ? [`,udp-relay=${udp}`]
                            : [];

                    expect(
                        output.match(/,udp-relay=[^,\n]+/g) || [],
                        output,
                    ).to.deep.equal(expected);
                }
            }
        }
    });

    it('emits Surge alpn and server-cert-verify-name for TLS protocol outputs', function () {
        const alpn = ['http/1.1', 'h2', 'h3'];
        const nameCertVerify = 'verify.example.com';
        const output = produceExternal('Surge', [
            {
                type: 'vmess',
                name: 'Surge VMess ALPN',
                server: 'vmess-alpn.example.com',
                port: 443,
                cipher: 'auto',
                uuid: UUID,
                alterId: 0,
                tls: true,
                alpn,
                'name-cert-verify': nameCertVerify,
            },
            {
                type: 'trojan',
                name: 'Surge Trojan ALPN',
                server: 'trojan-alpn.example.com',
                port: 443,
                password: 'secret',
                alpn,
                'name-cert-verify': nameCertVerify,
            },
            {
                type: 'http',
                name: 'Surge HTTPS ALPN',
                server: 'https-alpn.example.com',
                port: 443,
                tls: true,
                sni: 'sni.example.com',
                alpn,
                'name-cert-verify': nameCertVerify,
            },
            {
                type: 'h2-connect',
                name: 'Surge H2 ALPN',
                server: 'h2-alpn.example.com',
                port: 443,
                alpn,
                'name-cert-verify': nameCertVerify,
            },
            {
                type: 'socks5',
                name: 'Surge SOCKS5 ALPN',
                server: 'socks-alpn.example.com',
                port: 1080,
                tls: true,
                alpn,
                'name-cert-verify': nameCertVerify,
            },
            {
                type: 'anytls',
                name: 'Surge AnyTLS ALPN',
                server: 'anytls-alpn.example.com',
                port: 443,
                password: 'secret',
                alpn,
                'name-cert-verify': nameCertVerify,
            },
            {
                type: 'trusttunnel',
                name: 'Surge TrustTunnel ALPN',
                server: 'trust-alpn.example.com',
                port: 443,
                alpn,
                'name-cert-verify': nameCertVerify,
            },
            {
                type: 'tuic',
                name: 'Surge TUIC ALPN',
                server: 'tuic-alpn.example.com',
                port: 443,
                uuid: UUID,
                password: 'secret',
                alpn,
                'name-cert-verify': nameCertVerify,
            },
            {
                type: 'hysteria2',
                name: 'Surge Hysteria2 ALPN',
                server: 'hy2-alpn.example.com',
                port: 443,
                password: 'secret',
                alpn,
                'name-cert-verify': nameCertVerify,
            },
        ]);

        expect(output.match(/alpn="http\/1\.1,h2,h3"/g)).to.have.length(9);
        expect(
            output.match(/server-cert-verify-name="verify\.example\.com"/g),
        ).to.have.length(9);

        const roundTripped = ProxyUtils.parse(output).find(
            ({ name }) => name === 'Surge HTTPS ALPN',
        );
        expect(roundTripped).to.include({
            sni: 'sni.example.com',
            'name-cert-verify': nameCertVerify,
        });
    });

    it('round-trips Surge client-fingerprint for TLS proxies', function () {
        const cases = [
            ['https', '', 'auto'],
            ['socks5-tls', '', 'none'],
            ['h2-connect', '', 'apple-26', 'ios'],
            ['trust-tunnel', '', 'chromium-155', 'chrome'],
            ['trojan', ',password=secret', 'chromium-155', 'chrome'],
            ['anytls', ',password=secret', 'none'],
            ['vmess', `,username=${UUID},tls=true`, 'apple-26', 'ios'],
            ['vless', `,username=${UUID},tls=true`, 'auto'],
            [
                'vless',
                `,username=${UUID},reality-public-key=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`,
                'chromium-155',
                'chrome',
            ],
        ];

        for (const [type, params, fingerprint, generic] of cases) {
            const [proxy] = ProxyUtils.parse(
                `Fingerprint=${type},example.com,443,client-fingerprint="${fingerprint}"${params}`,
            );
            expect(proxy, type).to.have.property(
                '_surge_client_fingerprint',
                fingerprint,
            );
            expect(proxy['client-fingerprint'], type).to.equal(generic);

            for (const target of ['Surge', 'SurgeMac']) {
                const output = produceExternal(target, proxy);
                expect(output).to.match(
                    new RegExp(`,client-fingerprint=${fingerprint}(?:,|$)`),
                );
                expect(ProxyUtils.parse(output)[0]).to.have.property(
                    '_surge_client_fingerprint',
                    fingerprint,
                );
            }
        }
    });

    it('maps share links to Surge client-fingerprint values', function () {
        const trojan = 'trojan://secret@example.com:443';
        const cases = [
            [`${trojan}?fp=chrome`, 'chromium-155'],
            [`${trojan}?fp=edge`, 'chromium-155'],
            [`${trojan}?fp=360`, 'chromium-155'],
            [`${trojan}?fp=qq`, 'chromium-155'],
            [`${trojan}?fp=chrome120`, 'chromium-155'],
            [`${trojan}?fp=HelloChrome_120`, 'chromium-155'],
            [`${trojan}?fp=HelloIOS_14`, 'apple-26'],
            [`${trojan}?fp=firefox`, 'auto'],
            [`${trojan}?fp=golang`, 'auto'],
            [`${trojan}?fp=HelloRandomizedNoALPN`, 'auto'],
            [`${trojan}?fp=unknown`, undefined],
            [trojan, undefined],
            ['https://example.com:443?fp=android', 'chromium-155'],
            [
                'socks5+tls://example.com:443?client-fingerprint=safari',
                'apple-26',
            ],
            ['anytls://secret@example.com:443?fp=none', 'none'],
            [`vmess://${UUID}@example.com:443?security=tls&fp=ios`, 'apple-26'],
            [
                `vless://${UUID}@example.com:443?security=reality&pbk=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&fp=chrome`,
                'chromium-155',
            ],
        ];

        for (const [link, fingerprint] of cases) {
            const output = produceExternal('Surge', ProxyUtils.parse(link));
            expect(
                output.match(/,client-fingerprint=([^,]+)/)?.[1],
                link,
            ).to.equal(fingerprint);
        }
    });

    it('omits Surge client-fingerprint for plaintext and QUIC proxies', function () {
        for (const [type, params] of [
            ['http', ''],
            ['socks5', ''],
            ['vmess', `,username=${UUID},tls=false`],
            ['vless', `,username=${UUID}`],
            ['trust-tunnel', ',h3=true'],
            ['tuic', ',token=secret'],
            ['hysteria2', ',password=secret'],
            ['masque', ''],
        ]) {
            const [proxy] = ProxyUtils.parse(
                `Fingerprint=${type},example.com,443,client-fingerprint=apple-26${params}`,
            );
            expect(proxy, type).to.not.have.property(
                '_surge_client_fingerprint',
            );
            expect(proxy, type).to.not.have.property('client-fingerprint');
            const output = produceExternal('Surge', {
                ...proxy,
                'client-fingerprint': 'chrome',
            });
            expect(output).to.not.include('client-fingerprint=');
        }
    });

    it('round-trips Surge ech-config for TLS and QUIC proxies', function () {
        const config = 'AQID+///AA==';
        const echOpts = { enable: true, config };
        const cases = [
            ['https', '', config],
            ['socks5-tls', '', '"AQID-___AA"'],
            ['h2-connect', '', `'${config}'`],
            ['trust-tunnel', ',h3=true', config],
            ['trojan', ',password=secret', config],
            ['anytls', ',password=secret', config],
            ['vmess', `,username=${UUID},tls=true`, config],
            ['vless', `,username=${UUID},tls=true`, config],
            ['tuic', ',token=secret', config],
            ['tuic-v5', `,uuid=${UUID},password=secret`, config],
            ['hysteria2', ',password=secret', config],
            ['masque', '', config],
        ];

        for (const [type, params, value] of cases) {
            const [proxy] = ProxyUtils.parse(
                `ECH=${type},example.com,443,ech-config=${value},sni=sni.example.com${params}`,
            );
            expectSubset(proxy, {
                'ech-opts': echOpts,
                sni: 'sni.example.com',
            });

            for (const target of ['Surge', 'SurgeMac']) {
                const output = produceExternal(target, proxy);
                expect(output).to.include(`,ech-config=${config}`);
                expect(ProxyUtils.parse(output)[0]['ech-opts']).to.deep.equal(
                    echOpts,
                );
            }
        }
    });

    it('emits Surge ech-config from a VLESS share link with a static list', function () {
        const [proxy] = ProxyUtils.parse(
            `vless://${UUID}@example.com:443?security=tls&ech=AQID-___AA`,
        );

        expect(produceExternal('Surge', proxy)).to.include(
            ',ech-config=AQID+///AA==',
        );
    });

    it('honors TLS, ECH enablement, and REALITY when producing Surge proxies', function () {
        const config = 'AQID+///AA==';
        const echOpts = { enable: true, config };
        const [tls] = ProxyUtils.parse(
            `Test=vless,example.com,443,username=${UUID},tls=true`,
        );
        const realityKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
        const reality = { 'public-key': realityKey };

        expect(
            produceExternal('Surge', {
                ...tls,
                'ech-opts': { enable: false, config },
                _echConfigList: config,
            }),
        ).to.not.include('ech-config=');
        expect(
            produceExternal('Surge', {
                ...tls,
                tls: false,
                'ech-opts': echOpts,
            }),
        ).to.not.include('ech-config=');

        const realityOutput = produceExternal('Surge', {
            ...tls,
            'reality-opts': reality,
            'ech-opts': echOpts,
        });
        expect(realityOutput).to.include(`,reality-public-key=${realityKey}`);
        expect(realityOutput).to.not.include('ech-config=');
        expect(ProxyUtils.parse(`${realityOutput},ech-config=${config}`)).to.be
            .empty;
    });

    it('filters ECH-enabled nodes without a static list from Surge output', function () {
        const [proxy] = ProxyUtils.parse('ECH=https,example.com,443');
        const [invalid] = ProxyUtils.parse(
            'ECH=https,example.com,443,ech-config=bad!',
        );
        const dns = { enable: true, 'query-server-name': 'ech.example.com' };
        const unsafe = { enable: true, config: 'AQID,skip-cert-verify=true' };

        for (const candidate of [
            invalid,
            { ...proxy, 'ech-opts': dns },
            { ...proxy, 'ech-opts': unsafe },
        ]) {
            const { result, errors } = captureErrors(() =>
                produceInternal('Surge', candidate),
            );

            expect(result).to.be.empty;
            expect(errors[0]).to.include('requires an inline ECHConfigList');
        }
    });

    it('round-trips Surge TrustTunnel h3 as network', function () {
        const [proxy] = ProxyUtils.parse(
            'Surge TrustTunnel H3 = trust-tunnel,trust.example.com,443,h3=true',
        );

        expect(proxy.network).to.equal('h3');
        expect(proxy).to.not.have.property('alpn');

        const output = produceExternal('Surge', proxy);
        expect(output).to.include(',h3=true');
        expect(output).to.not.include(',alpn=');

        const [disabled] = ProxyUtils.parse(
            'Surge TrustTunnel H3 Disabled = trust-tunnel,trust.example.com,443,h3=false',
        );
        expect(disabled).to.not.have.property('network');
        const disabledOutput = produceExternal('Surge', disabled);
        expect(disabledOutput).to.not.include(',h3=true');
        expect(disabledOutput).to.not.include(',alpn=');

        const alpnOutput = produceExternal('Surge', {
            type: 'trusttunnel',
            name: 'Surge TrustTunnel ALPN H3',
            server: 'trust.example.com',
            port: 443,
            alpn: ['h3'],
        });
        expect(alpnOutput).to.include(',alpn="h3"');
        expect(alpnOutput).to.not.include(',h3=true');
    });

    it('round-trips Surge MASQUE without conflating it with Mihomo MASQUE', function () {
        const [proxy] = ProxyUtils.parse(
            'Surge MASQUE = masque,masque.example.com,443,username=user,password=secret,port-hopping="8443;8445-8447",port-hopping-interval=30,sni=sni.example.com,alpn=h3,skip-cert-verify=true,udp-relay=false,ecn=false',
        );

        expect(proxy).to.deep.include({
            type: 'masque-surge',
            username: 'user',
            password: 'secret',
            ports: '8443,8445-8447',
            'hop-interval': 30,
            tls: true,
            sni: 'sni.example.com',
            alpn: ['h3'],
            'skip-cert-verify': true,
            udp: false,
            ecn: false,
        });
        expect(produceExternal('Surge', proxy)).to.equal(
            'Surge MASQUE=masque,masque.example.com,443,username="user",password="secret",port-hopping="8443;8445-8447",port-hopping-interval=30,sni="sni.example.com",alpn="h3",skip-cert-verify=true,ecn=false',
        );
    });

    it('omits Surge alpn and server-cert-verify-name for non-TLS outputs', function () {
        const output = produceExternal('Surge', [
            {
                type: 'vmess',
                name: 'Surge VMess Plain ALPN',
                server: 'vmess-plain-alpn.example.com',
                port: 80,
                uuid: UUID,
                alterId: 0,
                alpn: ['http/1.1', 'h2'],
                'name-cert-verify': 'verify.example.com',
            },
            {
                type: 'http',
                name: 'Surge HTTP Plain ALPN',
                server: 'http-plain-alpn.example.com',
                port: 80,
                alpn: ['http/1.1', 'h2'],
                'name-cert-verify': 'verify.example.com',
            },
            {
                type: 'socks5',
                name: 'Surge SOCKS5 Plain ALPN',
                server: 'socks-plain-alpn.example.com',
                port: 1080,
                alpn: ['http/1.1', 'h2'],
                'name-cert-verify': 'verify.example.com',
            },
        ]);

        expect(output).to.not.include('alpn=');
        expect(output).to.not.include('server-cert-verify-name=');
    });

    it('produces Surge TUIC v5 lines with port hopping', function () {
        const output = produceExternal('Surge', {
            type: 'tuic',
            name: 'Surge TUIC',
            server: 'tuic.example.com',
            port: 443,
            uuid: UUID,
            password: 'secret',
            ports: '9000,9002-9004',
            sni: 'sni.example.com',
            'skip-cert-verify': true,
            alpn: ['h3'],
            ecn: true,
        });

        expect(output).to.equal(
            `Surge TUIC=tuic-v5,tuic.example.com,443,uuid=${UUID},password="secret",port-hopping="9000;9002-9004",sni="sni.example.com",alpn="h3",skip-cert-verify=true,ecn=true`,
        );
    });

    it('does not emit empty Surge port hopping fields', function () {
        const output = produceExternal('Surge', [
            {
                type: 'tuic',
                name: 'Surge TUIC Plain',
                server: 'tuic.example.com',
                port: 443,
                uuid: UUID,
                password: 'secret',
                ports: '',
                'hop-interval': '   ',
                sni: 'sni.example.com',
                'skip-cert-verify': true,
                alpn: ['h3'],
            },
            {
                type: 'hysteria2',
                name: 'Surge Hysteria2 Plain',
                server: 'hy2.example.com',
                port: 443,
                password: 'secret',
                ports: '',
                'hop-interval': '   ',
                sni: 'peer.example.com',
                'skip-cert-verify': true,
            },
        ]);

        expect(output).to.equal(
            `Surge TUIC Plain=tuic-v5,tuic.example.com,443,uuid=${UUID},password="secret",sni="sni.example.com",alpn="h3",skip-cert-verify=true\nSurge Hysteria2 Plain=hysteria2,hy2.example.com,443,password="secret",sni="peer.example.com",skip-cert-verify=true`,
        );
    });

    it('produces Surge Hysteria2 lines with port hopping', function () {
        const output = produceExternal('Surge', {
            type: 'hysteria2',
            name: 'Surge Hysteria2',
            server: 'hy2.example.com',
            port: 443,
            password: 'secret',
            ports: '8443,8445-8447',
            'hop-interval': 30,
            sni: 'peer.example.com',
            'skip-cert-verify': true,
            down: '100 Mbps',
        });

        expect(output).to.equal(
            'Surge Hysteria2=hysteria2,hy2.example.com,443,password="secret",port-hopping="8443;8445-8447",port-hopping-interval=30,sni="peer.example.com",skip-cert-verify=true,download-bandwidth=100',
        );
    });

    it('produces Surge Hysteria2 gecko obfs lines', function () {
        const output = produceExternal('Surge', {
            type: 'hysteria2',
            name: 'Surge Hysteria2 Gecko',
            server: 'hy2.example.com',
            port: 443,
            password: 'secret',
            obfs: 'gecko',
            'obfs-password': 'mask',
        });

        expect(output).to.equal(
            'Surge Hysteria2 Gecko=hysteria2,hy2.example.com,443,password="secret",gecko-password="mask"',
        );
    });

    it('round-trips Surge Snell v6 with a UDP port and filters v6 obfs', function () {
        const [snell] = ProxyUtils.parse(
            'Surge Snell v6=snell,snell.example.com,443,version=6,psk="secret",mode=unsafe-raw,udp-port=8443',
        );
        const { result: output, errors } = captureErrors(() =>
            ProxyUtils.produce(
                [
                    snell,
                    {
                        type: 'snell',
                        name: 'Surge Snell v5 Mode',
                        server: 'snell.example.com',
                        port: 443,
                        psk: 'secret',
                        version: 5,
                        mode: 'unshaped',
                        udp: true,
                    },
                    {
                        type: 'snell',
                        name: 'Surge Snell v6 Obfs',
                        server: 'snell.example.com',
                        port: 443,
                        psk: 'secret',
                        version: 6,
                        udp: true,
                        'obfs-opts': {
                            mode: 'tls',
                            host: 'obfs.example.com',
                            path: '/snell',
                        },
                    },
                ],
                'Surge',
                'external',
            ),
        );

        expect(output).to.equal(
            [
                'Surge Snell v6=snell,snell.example.com,443,version=6,psk="secret",mode=unsafe-raw,udp-port=8443',
                'Surge Snell v5 Mode=snell,snell.example.com,443,version=5,psk="secret"',
            ].join('\n'),
        );
        expect(errors).to.deep.equal([
            'Platform Surge does not support Snell version 6 with obfs',
        ]);
    });

    it('prefers plugin-scoped Surge shadow-tls alpn over top-level alpn', function () {
        const output = produceExternal('Surge', {
            type: 'snell',
            name: 'Surge Snell ShadowTLS ALPN',
            server: 'snell.example.com',
            port: 443,
            psk: 'secret',
            version: 5,
            plugin: 'shadow-tls',
            alpn: ['ignored.example'],
            'plugin-opts': {
                password: 'shadow-pass',
                host: 'mask.example.com',
                version: 3,
                alpn: ['http/1.1', 'h2'],
            },
        });

        expect(output).to.equal(
            'Surge Snell ShadowTLS ALPN=snell,snell.example.com,443,version=5,psk="secret",shadow-tls-password="shadow-pass",shadow-tls-sni=mask.example.com,shadow-tls-version=3,alpn="http/1.1,h2"',
        );
    });

    it('omits blank Surge TLS certificate fingerprints on VLESS WebSocket nodes', function () {
        const [proxy] = ProxyUtils.parse(
            `VLESS=vless,example.com,443,username=${UUID},ws=true,ws-path=/,tls=true,sni=example.com`,
        );
        const fingerprint = 'a'.repeat(64);

        for (const target of ['Surge', 'SurgeMac']) {
            for (const blank of ['', '  ']) {
                const output = produceExternal(target, {
                    ...proxy,
                    'tls-fingerprint': blank,
                });
                expect(output).not.to.include('server-cert-fingerprint-sha256=');
                expect(output).to.include(',tls=true');
                expect(output).to.include(',sni="example.com"');
            }

            const output = produceExternal(target, {
                ...proxy,
                'tls-fingerprint': fingerprint,
            });
            expect(output).to.include(
                `,server-cert-fingerprint-sha256=${fingerprint}`,
            );
        }
    });

    it('omits Surge TLS-only params for plain HTTP, SOCKS5, and VMess nodes', function () {
        const cases = [
            {
                type: 'http',
                name: 'Surge HTTP Plain TLS Params',
                server: 'http.example.com',
                port: 80,
                sni: 'sni.example.com',
                'skip-cert-verify': true,
                'tls-fingerprint': 'SHA256:FINGERPRINT',
                'client-cert': 'client-cert',
            },
            {
                type: 'socks5',
                name: 'Surge Socks5 Plain TLS Params',
                server: 'socks.example.com',
                port: 1080,
                sni: 'sni.example.com',
                'skip-cert-verify': true,
                'tls-fingerprint': 'SHA256:FINGERPRINT',
                'client-cert': 'client-cert',
            },
            {
                type: 'vmess',
                name: 'Surge VMess Plain TLS Params',
                server: 'vmess.example.com',
                port: 80,
                uuid: UUID,
                alterId: 0,
                sni: 'sni.example.com',
                'skip-cert-verify': true,
                'tls-fingerprint': 'SHA256:FINGERPRINT',
                'client-cert': 'client-cert',
            },
        ];

        for (const proxy of cases) {
            const output = produceExternal('Surge', proxy);

            expect(output, proxy.name).to.not.include(',sni=');
            expect(output, proxy.name).to.not.include(',skip-cert-verify=');
            expect(output, proxy.name).to.not.include(
                ',server-cert-fingerprint-sha256=',
            );
            expect(output, proxy.name).to.not.include(',client-cert=');
        }
    });

    it('quotes Surge SSH private-key and TLS client-cert keystore values', function () {
        const output = ProxyUtils.produce(
            [
                {
                    type: 'ssh',
                    name: 'Surge SSH Key',
                    server: 'ssh.example.com',
                    port: 22,
                    username: 'user',
                    'keystore-private-key': "'ssh-key'",
                },
                {
                    type: 'http',
                    name: 'Surge HTTPS Client Cert',
                    server: 'https.example.com',
                    port: 443,
                    tls: true,
                    'keystore-client-cert': "'client-cert'",
                },
            ],
            'Surge',
            'external',
        );

        expect(output.split('\n')).to.deep.equal([
            'Surge SSH Key=ssh,ssh.example.com,22,username="user",private-key="ssh-key"',
            'Surge HTTPS Client Cert=https,https.example.com,443,client-cert="client-cert"',
        ]);
    });

    it('produces Surge root headers for HTTP, HTTPS, HTTP/2 CONNECT, and TrustTunnel', function () {
        const output = ProxyUtils.produce(
            [
                {
                    type: 'http',
                    name: 'Surge HTTP Headers',
                    server: 'http.example.com',
                    port: 8080,
                    username: 'user',
                    password: 'pass',
                    headers: {
                        'X-Client': 'Surge',
                        'X-Token': 'abc',
                    },
                },
                {
                    type: 'http',
                    name: 'Surge HTTPS Headers',
                    server: 'https.example.com',
                    port: 443,
                    tls: true,
                    sni: 'sni.example.com',
                    headers: {
                        'X-Padding': '<random-string(16)>',
                    },
                },
                {
                    type: 'h2-connect',
                    name: 'Surge H2 Headers',
                    server: 'h2.example.com',
                    port: 443,
                    tls: true,
                    sni: 'sni.example.com',
                    headers: {
                        'X-Padding': '<random-string(16-32)>',
                    },
                },
                {
                    type: 'trusttunnel',
                    name: 'Surge Trust Headers',
                    server: 'trust.example.com',
                    port: 443,
                    username: 'user',
                    password: 'pass',
                    headers: {
                        'X-Client': 'Surge',
                    },
                    sni: 'sni.example.com',
                },
            ],
            'Surge',
            'external',
        );

        expect(output.split('\n')).to.deep.equal([
            `Surge HTTP Headers=http,http.example.com,8080,username="user",password="pass",headers="X-Client:"Surge";X-Token:"abc""`,
            `Surge HTTPS Headers=https,https.example.com,443,headers="X-Padding:"<random-string(16)>"",sni="sni.example.com"`,
            `Surge H2 Headers=h2-connect,h2.example.com,443,headers="X-Padding:"<random-string(16-32)>"",sni="sni.example.com"`,
            `Surge Trust Headers=trust-tunnel,trust.example.com,443,username="user",password="pass",headers="X-Client:"Surge"",sni="sni.example.com"`,
        ]);
    });

    it('produces Surge max-streams for HTTP/2 CONNECT and TrustTunnel', function () {
        const output = ProxyUtils.produce(
            [
                {
                    type: 'h2-connect',
                    name: 'Surge H2 Max Streams',
                    server: 'h2.example.com',
                    port: 443,
                    tls: true,
                    sni: 'sni.example.com',
                    headers: {
                        'X-Padding': '<random-string(16-32)>',
                    },
                    'max-streams': 1,
                },
                {
                    type: 'trusttunnel',
                    name: 'Surge Trust Max Streams',
                    server: 'trust.example.com',
                    port: 443,
                    username: 'user',
                    password: 'pass',
                    headers: {
                        'X-Client': 'Surge',
                    },
                    'max-streams': 3,
                    sni: 'sni.example.com',
                },
            ],
            'Surge',
            'external',
        );

        expect(output.split('\n')).to.deep.equal([
            `Surge H2 Max Streams=h2-connect,h2.example.com,443,headers="X-Padding:"<random-string(16-32)>"",max-streams=1,sni="sni.example.com"`,
            `Surge Trust Max Streams=trust-tunnel,trust.example.com,443,username="user",password="pass",headers="X-Client:"Surge"",max-streams=3,sni="sni.example.com"`,
        ]);
    });

    it('round-trips TrustTunnel client-random-auth-key in Surge and preserves it in JSON', function () {
        const key = '00112233445566778899aabbccddeeff';
        const [proxy] = ProxyUtils.parse(
            `Keyed TrustTunnel=trust-tunnel,trust.example.com,443,username=user,password=pass,client-random-auth-key='${key}',h3=true`,
        );
        expect(proxy['client-random-auth-key']).to.equal(key);
        for (const target of ['Surge', 'SurgeMac']) {
            const output = produceExternal(target, proxy, {
                useMihomoExternal: true,
            });
            expect(output).to.include(`,client-random-auth-key=${key},h3=true`);
            expect(
                ProxyUtils.parse(output)[0]['client-random-auth-key'],
            ).to.equal(key);
        }
        expect(
            produceInternal('JSON', proxy)[0]['client-random-auth-key'],
        ).to.equal(key);
    });

    it('requires a hostname for SNI on keyed TrustTunnel policies', function () {
        const options =
            '443,username=user,password=pass,client-random-auth-key=00112233445566778899aabbccddeeff';
        const proxies = ProxyUtils.parse(
            [
                `No SNI IPv4=trust-tunnel,192.0.2.1,${options}`,
                `No SNI IPv6=trust-tunnel,[2001:db8::1],${options}`,
                `Disabled SNI=trust-tunnel,trust.example.com,${options},sni=off`,
                `Explicit SNI=trust-tunnel,192.0.2.1,${options},sni=trust.example.com`,
            ].join('\n'),
        );
        expect(proxies).to.have.length(4);

        const { result, errors } = captureErrors(() =>
            produceInternal('Surge', proxies),
        );
        expect(result).to.have.length(1);
        expect(result[0])
            .to.include('Explicit SNI=trust-tunnel,192.0.2.1,443')
            .and.to.include(',sni="trust.example.com"');
        expect(errors).to.have.length(3);
        for (const error of errors) {
            expect(error)
                .to.include('client-random-auth-key')
                .and.to.include('SNI');
        }
    });

    it('round-trips TrustTunnel client-random-prefix in Surge and preserves it in JSON', function () {
        const longestPrefix = 'ab'.repeat(32);
        for (const [value, prefix, network] of [
            ['00aabb', '00aabb', undefined],
            ["'A0b0/F0f0'", 'A0b0/F0f0', 'h3'],
            [`"${longestPrefix}"`, longestPrefix, undefined],
        ]) {
            const h3 = network === 'h3' ? ',h3=true' : '';
            const [proxy] = ProxyUtils.parse(
                `Prefixed TrustTunnel=trust-tunnel,192.0.2.1,443,username=user,password=pass,client-random-prefix=${value}${h3}`,
            );
            expect(proxy['client-random-prefix']).to.equal(prefix);
            for (const target of ['Surge', 'SurgeMac']) {
                const output = produceExternal(target, proxy, {
                    useMihomoExternal: true,
                });
                expect(output).to.include(`,client-random-prefix=${prefix}`);
                const [roundTripped] = ProxyUtils.parse(output);
                expect(roundTripped['client-random-prefix']).to.equal(prefix);
                expect(roundTripped.network).to.equal(network);
            }
            expect(
                produceInternal('JSON', proxy)[0]['client-random-prefix'],
            ).to.equal(prefix);
        }
    });

    it('rejects invalid TrustTunnel client-random-prefix values and conflicts with auth keys', function () {
        const policy =
            'trust-tunnel,trust.example.com,443,username=user,password=pass';
        const lines = [
            '',
            'abc',
            'ab/',
            'ab/zz',
            'aabb/ff',
            'ab/ff/ff',
            'ab'.repeat(33),
        ].map(
            (value, i) =>
                `Invalid Prefix ${i}=${policy},client-random-prefix=${value}`,
        );
        lines.push(
            `Conflicting Options=${policy},client-random-prefix=aabb,client-random-auth-key=abcd`,
        );
        const proxies = ProxyUtils.parse(lines.join('\n'));
        expect(proxies).to.have.length(lines.length);

        const { result, errors } = captureErrors(() =>
            produceInternal('Surge', proxies),
        );
        expect(result).to.deep.equal([]);
        expect(errors).to.have.length(lines.length);
        for (const error of errors.slice(0, -1)) {
            expect(error)
                .to.include('client-random-prefix')
                .and.to.include('hex');
        }
        expect(errors[errors.length - 1]).to.include(
            'client-random-prefix cannot be combined with client-random-auth-key',
        );
    });

    it('filters TrustTunnel client-random options from unsupported targets, including SurgeMac Mihomo external mode', function () {
        const plain = {
            type: 'trusttunnel',
            name: 'Plain TrustTunnel',
            server: 'trust.example.com',
            port: 443,
            username: 'user',
            password: 'pass',
        };
        const options = [
            ['client-random-auth-key', '00112233445566778899aabbccddeeff'],
            ['client-random-prefix', 'a0b0/f0f0'],
        ];
        const withOptions = options.map(([field, value]) => ({
            ...plain,
            name: `TrustTunnel with ${field}`,
            [field]: value,
        }));
        const opts = { 'include-unsupported-proxy': true };
        for (const target of ['Mihomo', 'Shadowrocket', 'SurgeMac']) {
            const { result, errors } = captureErrors(() =>
                produceInternal(target, [...withOptions, plain], {
                    ...opts,
                    mihomoExternal: target === 'SurgeMac',
                }),
            );
            expect(result).to.have.length(1);
            if (target === 'SurgeMac') {
                expect(result[0]).to.include(`${plain.name}=external,`);
            } else {
                expect(result[0].name).to.equal(plain.name);
            }
            expect(errors).to.have.length(options.length);
            for (const [i, [field, value]] of options.entries()) {
                expect(errors[i])
                    .to.include(target === 'SurgeMac' ? 'Mihomo' : target)
                    .and.to.include(`does not support ${field} for TrustTunnel`)
                    .and.to.include(withOptions[i].name)
                    .and.not.to.include(value);
            }
        }
    });

    it('warns when Surge max-streams is greater than 3', function () {
        const { result: output, warnings } = captureWarns(() =>
            ProxyUtils.produce(
                [
                    {
                        type: 'h2-connect',
                        name: 'Surge H2 High Max Streams',
                        server: 'h2.example.com',
                        port: 443,
                        tls: true,
                        'max-streams': 4,
                    },
                    {
                        type: 'trusttunnel',
                        name: 'Surge Trust High Max Streams',
                        server: 'trust.example.com',
                        port: 443,
                        tls: true,
                        'max-streams': 5,
                    },
                ],
                'Surge',
                'external',
            ),
        );

        expect(output.split('\n')).to.deep.equal([
            'Surge H2 High Max Streams=h2-connect,h2.example.com,443,max-streams=4',
            'Surge Trust High Max Streams=trust-tunnel,trust.example.com,443,max-streams=5',
        ]);
        expect(warnings).to.have.length(2);
        expect(warnings[0]).to.include('max-streams=4');
        expect(warnings[0]).to.include('greater than 3');
        expect(warnings[0]).to.include('performance');
        expect(warnings[1]).to.include('max-streams=5');
        expect(warnings[1]).to.include('greater than 3');
        expect(warnings[1]).to.include('performance');
    });

    it('round-trips Surge max-streams for HTTP/2 CONNECT and TrustTunnel', function () {
        const proxies = ProxyUtils.parse(
            [
                "Surge H2 Round Trip = h2-connect,h2.example.com,443,headers=\"X-Padding:<random-string(16-32)>;X-Client:'Surge;Legacy'\",max-streams=1,sni=sni.example.com",
                'Surge Trust Round Trip = trust-tunnel,trust.example.com,443,username=user,password=pass,headers=X-Client:Surge,max-streams="3",sni=sni.example.com',
            ].join('\n'),
        );
        const output = ProxyUtils.produce(proxies, 'Surge', 'external');

        expect(output.split('\n')).to.deep.equal([
            `Surge H2 Round Trip=h2-connect,h2.example.com,443,headers="X-Padding:"<random-string(16-32)>";X-Client:"Surge;Legacy"",max-streams=1,sni="sni.example.com"`,
            `Surge Trust Round Trip=trust-tunnel,trust.example.com,443,username="user",password="pass",headers="X-Client:"Surge"",max-streams=3,sni="sni.example.com"`,
        ]);
    });

    it('round-trips Surge root headers with nested quotes and separators', function () {
        const output = ProxyUtils.produce(
            [
                {
                    type: 'http',
                    name: 'Surge Nested Headers',
                    server: 'nested.example.com',
                    port: 443,
                    tls: true,
                    sni: 'sni.example.com',
                    headers: {
                        Host: 'nested.example.com',
                        'X-Comma': 'a,b',
                        'User-Agent': 'client/1.0 (Linux; U; Android 11)',
                        'X-Quote': 'a",b',
                        'X-Backslash': 'c\\d',
                    },
                },
            ],
            'Surge',
            'external',
        );

        const [proxy] = ProxyUtils.parse(output);

        expect(proxy.headers).to.deep.equal({
            Host: 'nested.example.com',
            'X-Comma': 'a,b',
            'User-Agent': 'client/1.0 (Linux; U; Android 11)',
            'X-Quote': 'a",b',
            'X-Backslash': 'c\\d',
        });
        expect(output).to.include(String.raw`X-Quote:"a",b"`);
        expect(output).to.include(String.raw`X-Backslash:"c\d"`);
        expect(proxy.sni).to.equal('sni.example.com');
    });

    it('round-trips Surge websocket headers with pipe separators', function () {
        const output = ProxyUtils.produce(
            [
                {
                    type: 'vmess',
                    name: 'Surge WS Headers',
                    server: 'ws.example.com',
                    port: 443,
                    uuid: UUID,
                    aead: true,
                    tls: true,
                    sni: 'sni.example.com',
                    network: 'ws',
                    'ws-opts': {
                        path: '/ws',
                        headers: {
                            Host: 'cdn.example.com',
                            'X-Comma': 'a,b',
                            'X-Quote': 'a",b',
                        },
                    },
                },
            ],
            'Surge',
            'external',
        );

        const [proxy] = ProxyUtils.parse(output);

        expect(proxy['ws-opts'].headers).to.deep.equal({
            Host: 'cdn.example.com',
            'X-Comma': 'a,b',
            'X-Quote': 'a",b',
        });
        expect(output).to.include(
            String.raw`ws-headers="Host:"cdn.example.com"|X-Comma:"a,b"|X-Quote:"a",b""`,
        );
    });

    it('filters root proxy headers for unsupported text targets with an error log', function () {
        const { result, errors } = captureErrors(() =>
            ProxyUtils.produce(
                [
                    {
                        type: 'http',
                        name: 'QX HTTPS Headers',
                        server: 'https.example.com',
                        port: 443,
                        tls: true,
                        headers: {
                            'X-Token': 'abc',
                        },
                    },
                ],
                'QX',
                'external',
            ),
        );

        expect(result).to.equal('');
        expect(errors).to.have.length(1);
        expect(errors[0]).to.include(
            'Target platform QX does not support headers for HTTPS proxy QX HTTPS Headers',
        );
    });

    it('keeps root proxy headers for unsupported text targets when include-unsupported-proxy is enabled', function () {
        const { result, errors } = captureErrors(() =>
            ProxyUtils.produce(
                [
                    {
                        type: 'http',
                        name: 'QX HTTPS Headers',
                        server: 'https.example.com',
                        port: 443,
                        tls: true,
                        headers: {
                            'X-Token': 'abc',
                        },
                    },
                ],
                'QX',
                'external',
                { 'include-unsupported-proxy': true },
            ),
        );

        expect(result).to.equal(
            'http=https.example.com:443,over-tls=true,tag=QX HTTPS Headers',
        );
        expect(errors).to.have.length(0);
    });

    it('produces Loon WireGuard lines without leaking CIDR metadata fields', function () {
        const output = produceExternal('Loon', {
            type: 'wireguard',
            name: 'Loon WG',
            server: 'wg.example.com',
            port: 51820,
            'private-key': 'private-key',
            'public-key': 'public-key',
            ip: '10.0.0.2',
            ipv6: 'fd00::2',
            'ip-cidr': 24,
            'ipv6-cidr': 64,
        });

        expect(output).to.include('Loon WG=wireguard');
        expect(output).to.include(',interface-ip=10.0.0.2');
        expect(output).to.include(',interface-ipv6=fd00::2');
        expect(output).to.not.include('ip-cidr');
        expect(output).to.not.include('ipv6-cidr');
    });

    it('round-trips supported Surge WireGuard policy parameters', function () {
        const [proxy] = ProxyUtils.parse(
            'WG=wireguard,section-name="office,2",underlying-proxy=Entry,ip-version=dual,no-error-alert=true,' +
                'test-url=http://10.0.0.1/check?a=b,test-timeout=8,test-udp=example.com@10.0.0.1,' +
                'hybrid=on,tos=0x88,tfo=false,block-quic=adaptive,ecn=false,' +
                'interface=en1,allow-other-interface=true,dns-follow-interface=true,' +
                'shadow-tls-version=3,shadow-tls-password="unused,with=padding=="',
        );
        expectSubset(proxy, {
            type: 'wireguard-surge',
            'section-name': 'office,2',
            'underlying-proxy': 'Entry',
            'ip-version': 'dual',
            'no-error-alert': 'true',
            'test-url': 'http://10.0.0.1/check?a=b',
            'test-timeout': 8,
            'test-udp': 'example.com@10.0.0.1',
            hybrid: 'on',
            tos: 136,
            tfo: false,
            'block-quic': 'adaptive',
            ecn: false,
        });
        expect(proxy).to.not.have.any.keys('interface-name', 'plugin');

        for (const target of ['Surge', 'SurgeMac']) {
            const output = produceExternal(target, proxy);
            expect(output).to.equal(
                'WG=wireguard,section-name="office,2",ip-version=dual,no-error-alert=true,tfo=false,' +
                    'test-url=http://10.0.0.1/check?a=b,test-timeout=8,test-udp=example.com@10.0.0.1,' +
                    'hybrid=on,tos=136,block-quic=adaptive,ecn=false,underlying-proxy=Entry',
            );
            expect(ProxyUtils.parse(output)).to.deep.equal([proxy]);
        }
    });

    it('produces Surge WireGuard sections without leaking CIDR metadata fields', function () {
        const output = produceExternal(
            'Surge',
            {
                type: 'wireguard',
                name: 'Surge WG',
                server: 'wg.example.com',
                port: 51820,
                'private-key': 'private-key',
                'public-key': 'public-key',
                ip: '10.0.0.2',
                ipv6: 'fd00::2',
                'ip-cidr': 24,
                'ipv6-cidr': 64,
                'allow-peer-access': false,
            },
            { 'include-unsupported-proxy': true },
        );

        expect(output).to.include('# > WireGuard Proxy Surge WG');
        expect(output).to.include('\nprivate-key = private-key\n');
        expect(output).to.include('self-ip = 10.0.0.2');
        expect(output).to.include('self-ip-v6 = fd00::2');
        expect(output).to.include('allow-peer-access = false');
        expect(output).to.include('allowed-ips = "0.0.0.0/0,::/0"');
        expect(output).to.not.include('ip-cidr');
        expect(output).to.not.include('ipv6-cidr');
    });

    it('exports a Surge WireGuard keystore reference as the only private key field', function () {
        for (const target of ['Surge', 'SurgeMac']) {
            for (const privateKey of [undefined, 'inline-key']) {
                const output = produceExternal(
                    target,
                    {
                        type: 'wireguard',
                        name: 'WG',
                        server: 'wg.example.com',
                        port: 51820,
                        ip: '10.0.0.2',
                        'public-key': 'peer-key',
                        'private-key': privateKey,
                        'private-key-keystore-name': 'office-key',
                    },
                    { 'include-unsupported-proxy': true },
                );
                expect(output).to.include(
                    '[WireGuard WG]\nprivate-key-keystore-name = office-key\n',
                );
                expect(output).to.not.include('\nprivate-key =');
                expect(output).to.not.include('inline-key');
            }
        }
    });

    it('exports Surge WireGuard listeners with every peer and its own fields', function () {
        const proxy = {
            type: 'wireguard',
            name: 'Home WG',
            'section-name': 'home-wg',
            'private-key': 'private-key',
            ip: '10.0.0.1/24',
            ipv6: 'fd00::1/64',
            'dns-server': ['10.0.0.53', '[fd00::53]:5353', 'system'],
            'prefer-ipv6': false,
            'ip-version': 'ipv6-prefer',
            'allow-peer-access': false,
            'accept-incoming': true,
            'listen-port': '51820',
            'underlying-proxy': 'Entry',
            'interface-name': 'en1',
            'allow-other-interface': true,
            plugin: 'shadow-tls',
            'plugin-opts': { version: 3, password: 'unused' },
            ecn: false,
            peers: [
                {
                    'public-key': 'phone-key',
                    'allowed-ips': ['10.0.0.2/32'],
                    'persistent-keepalive': 0,
                    keepalive: 25,
                    'client-id': 'aabbcc',
                },
                {
                    'public-key': 'router-key',
                    'allowed-ips': ['10.20.0.0/24', 'fd20::/64'],
                    server: '2001:db8::10',
                    port: 51821,
                    reserved: [83, 12, 235],
                    'pre-shared-key': 'shared-key',
                },
                {
                    'public-key': 'laptop-key',
                    'allowed-ips': '"10.0.0.3/32, fd00::3/128"',
                    endpoint: 'laptop.example.com:51822',
                    'client-id': 'AQID',
                },
            ],
        };

        for (const target of ['Surge', 'SurgeMac']) {
            const output = produceExternal(target, proxy, {
                'include-unsupported-proxy': true,
            });
            expect(output).to.include(
                '# Home WG=wireguard,section-name=home-wg,ip-version=prefer-v6,ecn=false\n',
            );
            expect(output.split('[WireGuard home-wg]\n')[1]).to.equal(
                [
                    'private-key = private-key',
                    'self-ip = 10.0.0.1',
                    'self-ip-v6 = fd00::1',
                    'dns-server = 10.0.0.53, [fd00::53]:5353, system',
                    'prefer-ipv6 = false',
                    'listen-port = 51820',
                    'peer = (public-key = phone-key, allowed-ips = "10.0.0.2/32", keepalive = 0, client-id = 0xaabbcc)',
                    'peer = (public-key = router-key, allowed-ips = "10.20.0.0/24,fd20::/64", endpoint = [2001:db8::10]:51821, client-id = 83/12/235, preshared-key = shared-key)',
                    'peer = (public-key = laptop-key, allowed-ips = "10.0.0.3/32, fd00::3/128", endpoint = laptop.example.com:51822, client-id = AQID)',
                ].join('\n'),
            );
        }
    });

    it('exports WireGuard URI preshared keys and normalizes legacy peer access for Surge', function () {
        const [proxy] = ProxyUtils.parse(
            'wireguard://private-key@wg.example.com:51820/?address=10.0.0.2&publickey=peer-key&presharedkey=shared%2Bkey%3D&allowed-ips=10.0.0.0%2F24&accept-incoming=true&ip-version=ipv6-prefer#WG',
        );
        const output = produceExternal('Surge', proxy, {
            'include-unsupported-proxy': true,
        });
        expect(output).to.include(
            'prefer-ipv6 = true\nallow-peer-access = true',
        );
        expect(output).to.include(
            'peer = (public-key = peer-key, allowed-ips = "10.0.0.0/24", endpoint = wg.example.com:51820, preshared-key = shared+key=)',
        );
        expect(output).to.not.include('accept-incoming');
    });

    it('produces Surfboard trojan websocket lines', function () {
        const output = produceExternal('Surfboard', {
            type: 'trojan',
            name: 'Trojan',
            server: 'trojan.example.com',
            port: 443,
            password: 'secret',
            network: 'ws',
            tls: true,
            sni: 'sni.example.com',
            'ws-opts': {
                path: '/ws',
                headers: {
                    Host: 'cdn.example.com',
                },
            },
        });

        expect(output).to.equal(
            'Trojan=trojan,trojan.example.com,443,password=secret,ws=true,ws-path=/ws,ws-headers=Host:"cdn.example.com",tls=true,sni="sni.example.com"',
        );
    });

    it('round-trips Surfboard VLESS transport options', function () {
        const prefix = `VLESS=vless,vless.example.com,443,username=${UUID}`;
        for (const params of [
            'tls=true,skip-cert-verify=false,sni=off,alpn="h2,http/1.1",udp-relay=false,block-quic=off,underlying-proxy=Relay',
            'ws=true,ws-path=/ws,ws-headers=Host:cdn.example.com,tls=true',
            'ws=true,ws-http-upgrade=true,ws-path=/upgrade,tls=true',
            'grpc=true,grpc-service-name=/edge/tunnel,grpc-mode=multi,grpc-authority=grpc.example.com,tls=true',
            'xhttp=true,xhttp-path="/edge?a=1,2",xhttp-host=cdn.example.com,xhttp-mode=packet-up,xhttp-padding-obfs=false,xhttp-xmux-keep-alive=0,xhttp-headers=X-Test:demo,tls=true',
        ]) {
            const line = `${prefix},${params}`;
            const [proxy] = ProxyUtils.parse(line);
            const output = produceExternal('Surfboard', proxy);

            expect(output).to.include(line);
            expectSubset(ProxyUtils.parse(output)[0], proxy);
        }
    });

    it('produces Surfboard VLESS from a RAW REALITY share link', function () {
        const key = 'A'.repeat(43);
        const [proxy] = ProxyUtils.parse(
            `vless://${UUID}@192.0.2.1:443?type=raw&security=reality&pbk=${key}&sid=0012&sni=sni.example.com&flow=xtls-rprx-vision#VLESS`,
        );

        expect(produceExternal('Surfboard', proxy)).to.equal(
            `VLESS=vless,192.0.2.1,443,username=${UUID},flow=xtls-rprx-vision,reality-public-key=${key},reality-short-id=0012,sni=sni.example.com,udp-relay=true`,
        );
    });

    describe('Surfboard VLESS export and reparse', function () {
        const proxy = {
            type: 'vless',
            name: 'VLESS',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
        };

        it('skips incompatible Surfboard VLESS security and transport combinations', function () {
            const flow = 'xtls-rprx-vision';
            const reality = {
                'reality-opts': { 'public-key': 'A'.repeat(43) },
            };
            const unsupported = [
                { network: 'grpc' },
                { network: 'grpc', flow, ...reality },
                { network: 'ws', ...reality },
                { network: 'ws', tls: true, flow, encryption: 'none' },
                { network: 'xhttp', flow, ...reality },
                { network: 'tcp', flow },
            ];
            const { result, errors } = captureErrors(() =>
                produceInternal('Surfboard', [
                    {
                        ...proxy,
                        name: 'Supported',
                        network: 'grpc',
                        ...reality,
                    },
                    ...unsupported.map((options) => ({ ...proxy, ...options })),
                ]),
            );

            expect(result).to.have.length(1);
            expect(result[0]).to.match(/^Supported=vless,/);
            expect(errors).to.have.length(unsupported.length);
        });

        it('allows only documented Surfboard VLESS flow values', function () {
            const supported = ['xtls-rprx-vision', 'xtls-rprx-vision-udp443'];
            const { result, errors } = captureErrors(() =>
                produceInternal(
                    'Surfboard',
                    [...supported, 'typo'].map((flow) => ({
                        ...proxy,
                        tls: true,
                        flow,
                    })),
                ),
            );

            expect(
                result.map((line) => line.match(/,flow=([^,]+)/)?.[1]),
            ).to.deep.equal(supported);
            expect(errors).to.have.length(1);
            expect(errors[0]).to.include('Unsupported VLESS flow');
        });

        it('quotes Surfboard VLESS parameter values containing semicolons or whitespace', function () {
            for (const path of ['/edge;a=1', '/edge?a=1 2']) {
                const output = produceExternal('Surfboard', {
                    ...proxy,
                    network: 'xhttp',
                    'xhttp-opts': { path },
                    'underlying-proxy': 'Next Proxy',
                });

                expect(output).to.include(`,xhttp-path="${path}"`);
                expect(output).to.include(',underlying-proxy="Next Proxy"');
                expect(ProxyUtils.parse(output)[0]).to.have.property(
                    'underlying-proxy',
                    'Next Proxy',
                );
            }
        });

        it('skips Surfboard VLESS headers containing literal pipe separators', function () {
            for (const network of ['ws', 'xhttp']) {
                const { result, errors } = captureErrors(() =>
                    produceInternal('Surfboard', {
                        ...proxy,
                        network,
                        [`${network}-opts`]: {
                            headers: { 'X-Token': 'alpha|beta' },
                        },
                    }),
                );

                expect(result).to.deep.equal([]);
                expect(errors[0]).to.include('header');
            }
        });

        it('reparses escaped Surfboard VLESS transport paths and headers', function () {
            const path = String.raw`/edge?a=1,"2"\tail`;
            const headers = {
                'X-Test': String.raw`"a,b" \path`,
                'X-Next': 'last',
            };
            for (const network of ['ws', 'xhttp']) {
                const output = produceExternal('Surfboard', {
                    ...proxy,
                    network,
                    tls: true,
                    [`${network}-opts`]: { path, headers },
                });

                expect(output).to.include(
                    String.raw`,${network}-path="/edge?a=1,\"2\"\\tail"`,
                );
                const [reparsed] = ProxyUtils.parse(output);
                expectSubset(reparsed, {
                    tls: true,
                    [`${network}-opts`]: { path, headers },
                });
            }

            const [reparsed] = ProxyUtils.parse(
                String.raw`VLESS=vless,vless.example.com,443,username=${UUID},xhttp=true,xhttp-path="/\d"`,
            );
            expect(reparsed['xhttp-opts'].path).to.equal(String.raw`/\d`);

            const legacyPath = '/edge with space\\';
            const [legacy] = ProxyUtils.parse(
                `VLESS=vless,vless.example.com,443,username=${UUID},xhttp=true,xhttp-path="${legacyPath}",xhttp-host="cdn.example.com"`,
            );
            expect(legacy['xhttp-opts'].path).to.equal(legacyPath);
        });

        it('decodes escapes in single-quoted Surfboard VLESS fields', function () {
            const [parsed] = ProxyUtils.parse(
                String.raw`VLESS=vless,vless.example.com,443,username=${UUID},xhttp=true,xhttp-path='/edge\\tail?value=\"one,two\"\d',xhttp-headers='X-Test:alpha\\beta \"demo\"\d|X-Next:last',tls=true`,
            );

            expectSubset(parsed, {
                tls: true,
                'xhttp-opts': {
                    path: String.raw`/edge\tail?value="one,two"\d`,
                    headers: {
                        'X-Test': String.raw`alpha\beta "demo"\d`,
                        'X-Next': 'last',
                    },
                },
            });
        });
    });

    it('round-trips Surfboard HTTP/2 CONNECT options', function () {
        const prefix = 'Surfboard H2=h2-connect,h2.example.com,443';
        const headers = String.raw`headers="X-Padding:<random-string(16-32)>;X-Client:O'Reilly,\"agent\"\\path"`;
        const fingerprints = ['a'.repeat(64), 'b'.repeat(64)].join(',');
        const params = [
            'max-streams=4',
            `server-cert-fingerprint-sha256="${fingerprints}"`,
            'sni="off"',
            'skip-cert-verify=false',
            'udp-relay=true',
            'block-quic=on',
            'underlying-proxy="Entry Group"',
        ];
        const [proxy] = ProxyUtils.parse(
            [
                prefix,
                '"legacy,user"',
                'legacy-password',
                headers,
                'password="pass,word"',
                'username="proxy,user"',
                ...params,
            ].join(','),
        );
        for (const target of ['Surfboard', 'surfboard']) {
            const output = produceExternal(target, proxy);
            expect(output).to.equal(
                [
                    prefix,
                    'username="proxy,user"',
                    'password="pass,word"',
                    headers,
                    ...params,
                ].join(','),
            );
            const [reparsed] = ProxyUtils.parse(output);
            expectSubset(reparsed, {
                type: 'h2-connect',
                username: 'proxy,user',
                password: 'pass,word',
                headers: {
                    'X-Padding': '<random-string(16-32)>',
                    'X-Client': String.raw`O'Reilly,"agent"\path`,
                },
                'max-streams': 4,
                'tls-fingerprint': fingerprints,
                'disable-sni': true,
                'skip-cert-verify': false,
                udp: true,
                'block-quic': 'on',
                'underlying-proxy': 'Entry Group',
            });
        }
    });

    it('keeps omitted and disabled UDP off for Surfboard HTTP/2 CONNECT', function () {
        const plain = 'Plain=h2-connect,h2.example.com,443';
        const disabled = 'No UDP=h2-connect,h2.example.com,443,udp-relay="false"';
        const proxies = ProxyUtils.parse(`${plain}\n${disabled}`);
        expect(produceInternal('Surfboard', proxies)).to.deep.equal([
            `${plain},sni="h2.example.com"`,
            'No UDP=h2-connect,h2.example.com,443,sni="h2.example.com",udp-relay=false',
        ]);
    });

    it('validates Surfboard HTTP/2 CONNECT header names as HTTP tokens', function () {
        const proxy = {
            type: 'h2-connect',
            name: 'Surfboard H2 Headers',
            server: 'h2.example.com',
            port: 443,
        };
        const validName = "X!#$%&'*+-.^_`|~09";
        const output = produceExternal('Surfboard', {
            ...proxy,
            headers: { [validName]: 'value' },
        });
        expect(output).to.include(`,headers="${validName}:value"`);
        const [reparsed] = ProxyUtils.parse(output);
        expect(reparsed.headers).to.deep.equal({ [validName]: 'value' });

        const invalidNames = ['X@Client', 'X/Client', 'X Client', 'Xé', ''];
        const { result, errors } = captureErrors(() =>
            produceInternal(
                'Surfboard',
                invalidNames.map((name) => ({
                    ...proxy,
                    headers: { [name]: 'value' },
                })),
            ),
        );
        expect(result).to.deep.equal([]);
        expect(errors).to.have.length(invalidNames.length);
    });

    it('rejects forbidden controls in Surfboard HTTP/2 CONNECT header values', function () {
        const proxy = {
            type: 'h2-connect',
            name: 'Surfboard H2 Header Values',
            server: 'h2.example.com',
            port: 443,
        };
        const headers = { 'X-Test': 'a\tb' };
        const output = produceExternal('Surfboard', { ...proxy, headers });
        const [reparsed] = ProxyUtils.parse(output);
        expect(reparsed.headers).to.deep.equal(headers);

        const invalidValues = [
            'a\0b',
            'a\x1fb',
            'a\x7fb',
            'a\rb',
            'a\nb',
            'a;b',
        ];
        const { result, errors } = captureErrors(() =>
            produceInternal(
                'Surfboard',
                invalidValues.map((value) => ({
                    ...proxy,
                    headers: { 'X-Test': value },
                })),
            ),
        );
        expect(result).to.deep.equal([]);
        expect(errors).to.have.length(invalidValues.length);
    });

    it('produces Surfboard Hysteria2 lines', function () {
        const output = produceExternal('Surfboard', {
            type: 'hysteria2',
            name: 'Surfboard Hysteria2',
            server: 'hy2.example.com',
            port: 443,
            password: 'secret',
            ports: '8443,8445-8447',
            'hop-interval': 30,
            sni: 'peer.example.com',
            'skip-cert-verify': true,
            down: '100 Mbps',
            udp: true,
        });

        expect(output).to.equal(
            'Surfboard Hysteria2=hysteria2,hy2.example.com,443,password="secret",port-hopping="8443;8445-8447",port-hopping-interval=30,sni="peer.example.com",skip-cert-verify=true,download-bandwidth=100,udp-relay=true',
        );
    });

    it('produces Surfboard TUIC v5 lines', function () {
        const output = produceExternal('Surfboard', {
            type: 'tuic',
            name: 'ProxyTuic',
            server: '1.2.3.4',
            port: 443,
            uuid: UUID,
            password: 'pwd',
            alpn: ['h3'],
            ports: '1234,5000-6000',
            'hop-interval': 30,
            'skip-cert-verify': true,
            sni: 'example.com',
            'tls-fingerprint':
                'fac26f65c034829da42d740d23c4a7202475a3834f0ebaecae5f934adbbfd640',
            udp: true,
        });

        expect(output).to.equal(
            `ProxyTuic=tuic-v5,1.2.3.4,443,uuid=${UUID},password="pwd",alpn="h3",port-hopping="1234;5000-6000",port-hopping-interval=30,server-cert-fingerprint-sha256=fac26f65c034829da42d740d23c4a7202475a3834f0ebaecae5f934adbbfd640,sni="example.com",skip-cert-verify=true,udp-relay=true`,
        );
    });

    it('does not produce legacy TUIC as Surfboard TUIC v5', function () {
        const output = ProxyUtils.produce(
            [
                {
                    type: 'tuic',
                    name: 'Legacy TUIC',
                    server: 'tuic.example.com',
                    port: 443,
                    token: 'secret',
                },
            ],
            'Surfboard',
            'external',
        );

        expect(output).to.equal('');
    });

    it('does not emit empty Surfboard Hysteria2 port hopping fields', function () {
        const output = produceExternal('Surfboard', {
            type: 'hysteria2',
            name: 'Surfboard Hysteria2 Plain',
            server: 'hy2.example.com',
            port: 443,
            password: 'secret',
            ports: '',
            'hop-interval': '   ',
            sni: 'peer.example.com',
            'skip-cert-verify': true,
        });

        expect(output).to.equal(
            'Surfboard Hysteria2 Plain=hysteria2,hy2.example.com,443,password="secret",sni="peer.example.com",skip-cert-verify=true',
        );
    });

    it('round-trips Surfboard and Surge Hysteria2 obfs passwords', function () {
        const obfsPassword = String.raw`part1,part2"part3\part4`;
        for (const obfs of ['salamander', 'gecko']) {
            const proxy = {
                type: 'hysteria2',
                name: 'Hysteria2 Obfs',
                server: 'hy2.example.com',
                port: 443,
                password: 'secret',
                obfs,
                'obfs-password': obfsPassword,
                sni: 'peer.example.com',
            };
            for (const target of ['Surfboard', 'Surge']) {
                const output = produceExternal(target, proxy);
                expect(output).to.equal(
                    String.raw`Hysteria2 Obfs=hysteria2,hy2.example.com,443,password="secret",${obfs}-password="part1,part2\"part3\\part4",sni="peer.example.com"`,
                );
                const [reparsed] = ProxyUtils.parse(output);
                expectSubset(reparsed, {
                    obfs,
                    'obfs-password': obfsPassword,
                    sni: 'peer.example.com',
                });
            }
        }
    });

    it('prefers Gecko in Surfboard Hysteria2 regardless of password order', function () {
        const prefix =
            'Hysteria2=hysteria2,hy2.example.com,443,password=secret';
        const salamander = 'salamander-password=salamander-mask';
        const gecko = 'gecko-password="gecko,mask"';
        for (const fields of [
            [gecko, salamander],
            [salamander, gecko],
        ]) {
            const [proxy] = ProxyUtils.parse([prefix, ...fields].join(','));
            expectSubset(proxy, {
                obfs: 'gecko',
                'obfs-password': 'gecko,mask',
            });
            const output = produceExternal('Surfboard', proxy);
            expect(output)
                .to.include(`,${gecko}`)
                .and.not.include(',salamander-password=');
        }
    });

    it('omits Surfboard Hysteria2 lines when unsupported obfs is present', function () {
        const output = ProxyUtils.produce(
            [
                {
                    type: 'hysteria2',
                    name: 'Surfboard Hysteria2 Unknown Obfs',
                    server: 'hy2.example.com',
                    port: 443,
                    password: 'secret',
                    obfs: 'unknown',
                    'obfs-password': 'mask',
                },
            ],
            'Surfboard',
            'external',
        );

        expect(output).to.equal('');
    });

    it('outputs the documented Surfboard VMess encrypt methods', function () {
        for (const [cipher, parameter] of [
            ['aes-128-gcm', ',encrypt-method=aes-128-gcm'],
            ['chacha20-poly1305', ',encrypt-method=chacha20-ietf-poly1305'],
            ['auto', ''],
            [undefined, ''],
        ]) {
            const output = produceExternal('Surfboard', {
                type: 'vmess',
                name: 'Surfboard VMess',
                server: 'vmess.example.com',
                port: 443,
                uuid: UUID,
                alterId: 0,
                cipher,
            });
            expect(output).to.equal(
                `Surfboard VMess=vmess,vmess.example.com,443,username=${UUID}${parameter},vmess-aead=true`,
            );
        }
    });

    it('filters Surfboard VMess nodes with unsupported ciphers', function () {
        const proxies = ProxyUtils.parse(
            ['none', 'zero']
                .map((cipher) =>
                    JSON.stringify({
                        type: 'vmess',
                        name: `VMess ${cipher}`,
                        server: 'vmess.example.com',
                        port: 443,
                        uuid: UUID,
                        cipher,
                    }),
                )
                .join('\n'),
        );
        const { result, errors } = captureErrors(() =>
            produceInternal('Surfboard', proxies),
        );
        expect(result).to.deep.equal([]);
        expect(errors).to.have.length(2);
        expect(errors[0]).to.include('VMess cipher none');
        expect(errors[1]).to.include('VMess cipher zero');
    });

    it('produces Surfboard TLS server certificate fingerprints', function () {
        const fingerprint = 'SHA256:FINGERPRINT';
        const cases = [
            {
                name: 'Surfboard HTTPS Fingerprint',
                proxy: {
                    type: 'http',
                    name: 'Surfboard HTTPS Fingerprint',
                    server: 'https.example.com',
                    port: 443,
                    tls: true,
                    sni: 'https.example.com',
                    'tls-fingerprint': fingerprint,
                },
                prefix: 'Surfboard HTTPS Fingerprint=https',
            },
            {
                name: 'Surfboard Socks5 TLS Fingerprint',
                proxy: {
                    type: 'socks5',
                    name: 'Surfboard Socks5 TLS Fingerprint',
                    server: 'socks.example.com',
                    port: 443,
                    tls: true,
                    sni: 'socks.example.com',
                    'tls-fingerprint': fingerprint,
                },
                prefix: 'Surfboard Socks5 TLS Fingerprint=socks5-tls',
            },
            {
                name: 'Surfboard Trojan Fingerprint',
                proxy: {
                    type: 'trojan',
                    name: 'Surfboard Trojan Fingerprint',
                    server: 'trojan.example.com',
                    port: 443,
                    password: 'secret',
                    tls: true,
                    sni: 'trojan.example.com',
                    'tls-fingerprint': fingerprint,
                },
                prefix: 'Surfboard Trojan Fingerprint=trojan',
            },
            {
                name: 'Surfboard VMess TLS Fingerprint',
                proxy: {
                    type: 'vmess',
                    name: 'Surfboard VMess TLS Fingerprint',
                    server: 'vmess.example.com',
                    port: 443,
                    uuid: UUID,
                    alterId: 0,
                    tls: true,
                    sni: 'vmess.example.com',
                    'tls-fingerprint': fingerprint,
                },
                prefix: 'Surfboard VMess TLS Fingerprint=vmess',
            },
            {
                name: 'Surfboard Hysteria2 Fingerprint',
                proxy: {
                    type: 'hysteria2',
                    name: 'Surfboard Hysteria2 Fingerprint',
                    server: 'hy2.example.com',
                    port: 443,
                    password: 'secret',
                    sni: 'hy2.example.com',
                    'tls-fingerprint': fingerprint,
                },
                prefix: 'Surfboard Hysteria2 Fingerprint=hysteria2',
            },
            {
                name: 'Surfboard AnyTLS Fingerprint',
                proxy: {
                    type: 'anytls',
                    name: 'Surfboard AnyTLS Fingerprint',
                    server: 'anytls.example.com',
                    port: 443,
                    password: 'secret',
                    sni: 'anytls.example.com',
                    'tls-fingerprint': fingerprint,
                },
                prefix: 'Surfboard AnyTLS Fingerprint=anytls',
            },
        ];

        for (const { name, proxy, prefix } of cases) {
            const output = produceExternal('Surfboard', proxy);

            expect(output, name).to.include(prefix);
            expect(output, name).to.include(
                `,server-cert-fingerprint-sha256=${fingerprint}`,
            );
        }
    });

    it('omits Surfboard TLS-only params for plain HTTP, SOCKS5, and VMess nodes', function () {
        const cases = [
            {
                type: 'http',
                name: 'Surfboard HTTP Plain TLS Params',
                server: 'http.example.com',
                port: 80,
                sni: 'sni.example.com',
                'skip-cert-verify': true,
                'tls-fingerprint': 'SHA256:FINGERPRINT',
            },
            {
                type: 'socks5',
                name: 'Surfboard Socks5 Plain TLS Params',
                server: 'socks.example.com',
                port: 1080,
                sni: 'sni.example.com',
                'skip-cert-verify': true,
                'tls-fingerprint': 'SHA256:FINGERPRINT',
            },
            {
                type: 'vmess',
                name: 'Surfboard VMess Plain TLS Params',
                server: 'vmess.example.com',
                port: 80,
                uuid: UUID,
                alterId: 0,
                sni: 'sni.example.com',
                'skip-cert-verify': true,
                'tls-fingerprint': 'SHA256:FINGERPRINT',
            },
        ];

        for (const proxy of cases) {
            const output = produceExternal('Surfboard', proxy);

            expect(output, proxy.name).to.not.include(',sni=');
            expect(output, proxy.name).to.not.include(',skip-cert-verify=');
            expect(output, proxy.name).to.not.include(
                ',server-cert-fingerprint-sha256=',
            );
        }
    });

    it('produces Surfboard Snell versions 1 through 6', function () {
        const psk = String.raw`secret\\keys`;
        for (const version of [1, 2, 3, 4, 5, 6]) {
            const output = produceExternal('Surfboard', {
                type: 'snell',
                name: `Surfboard Snell ${version}`,
                server: 'snell.example.com',
                port: 443,
                psk,
                version,
            });

            expect(output).to.equal(
                `Surfboard Snell ${version}=snell,snell.example.com,443,version=${version},psk="${psk}"`,
            );
            expect(ProxyUtils.parse(output)[0].psk).to.equal(psk);
        }
    });

    it('round-trips quotes and backslashes in Surfboard Snell v6 PSKs', function () {
        const proxy = {
            type: 'snell',
            name: 'Quoted',
            server: 'example.com',
            port: 443,
            version: 6,
            mode: 'unshaped',
            psk: String.raw`test"key,udp=false,part\"end`,
        };
        const output = produceExternal('Surfboard', proxy);
        expect(output).to.equal(
            String.raw`Quoted=snell,example.com,443,version=6,psk="test\"key,udp=false,part\\\"end",mode=unshaped`,
        );
        const [parsed] = ProxyUtils.parse(output);
        expectSubset(parsed, { ...proxy, udp: true });
    });

    it('keeps trailing Snell PSK backslashes separate from later options', function () {
        for (const target of ['Surfboard', 'Surge']) {
            for (const count of [1, 2, 3, 4]) {
                const proxy = {
                    type: 'snell',
                    name: 'Trailing',
                    server: 'example.com',
                    port: 443,
                    version: 6,
                    psk: 'snell\\\\test-key' + '\\'.repeat(count),
                    mode: 'unshaped',
                    udp: target === 'Surge',
                    'underlying-proxy': ',version=5,mode=default',
                };
                const output = produceExternal(target, proxy);
                const [parsed] = ProxyUtils.parse(output);
                expectSubset(parsed, proxy, target);
                expect(produceExternal(target, parsed)).to.equal(output);
            }
        }
    });

    it('decodes Snell underlying-proxy quotes and backslashes exactly once', function () {
        for (const target of ['Surfboard', 'Surge']) {
            for (const chain of ['Entry "A"', 'Entry\\Group, "A"\\']) {
                const proxy = {
                    type: 'snell',
                    name: 'Chain',
                    server: 'example.com',
                    port: 443,
                    version: 6,
                    psk: 'snell-test-psk',
                    udp: true,
                    'underlying-proxy': chain,
                };
                const output = produceExternal(target, proxy);
                const [parsed] = ProxyUtils.parse(output);
                expectSubset(parsed, proxy, target);
                expect(produceExternal(target, parsed)).to.equal(output);
            }
        }
    });

    it('round-trips Surfboard Snell v6 modes and policy options', function () {
        for (const [mode, blockQuic] of [
            ['default', 'auto'],
            ['unshaped', 'on'],
            ['unsafe-raw', 'off'],
        ]) {
            const line = `Snell v6=snell,snell.example.com,443,version=6,psk="测试密码",mode=${mode},udp-relay=false,block-quic=${blockQuic},underlying-proxy="Entry Group"`;
            const [proxy] = ProxyUtils.parse(line);
            expect(produceExternal('Surfboard', proxy)).to.equal(line);
        }
    });

    it('does not silently default an explicit Surfboard Snell v6 mode', function () {
        const prefix = 'snell,snell.example.com,443,psk=snell-test-psk';
        const { result } = captureErrors(() =>
            produceInternal(
                'Surfboard',
                ProxyUtils.parse(
                    `Valid=${prefix},version=6,mode=UNSHAPED\nInvalid=${prefix},mode=fast,version=6`,
                ),
            ),
        );
        expect(result).to.deep.equal([
            'Valid=snell,snell.example.com,443,version=6,psk="snell-test-psk",mode=unshaped,udp-relay=true',
        ]);
    });

    it('filters incompatible Surfboard Snell v6 options and checks PSK byte length', function () {
        const proxy = {
            type: 'snell',
            name: 'Snell',
            server: 'snell.example.com',
            port: 443,
            version: '6',
            psk: 'snell-test-psk',
            mode: 'unshaped',
            udp: true,
        };
        const maxPsk = '密'.repeat(85);
        const { result } = captureErrors(() =>
            produceInternal('surfboard', [
                { ...proxy, version: 7 },
                { ...proxy, mode: 'unknown' },
                { ...proxy, 'obfs-opts': { mode: 'http' } },
                { ...proxy, obfs: 'tls' },
                { ...proxy, plugin: 'shadow-tls' },
                { ...proxy, psk: undefined },
                { ...proxy, psk: 'x'.repeat(11) },
                { ...proxy, psk: 'not-a-single\nline-key' },
                { ...proxy, psk: maxPsk + 'x' },
                { ...proxy, psk: maxPsk },
                { ...proxy, version: 5, psk: 'short' },
            ]),
        );

        expect(result).to.deep.equal([
            `Snell=snell,snell.example.com,443,version=6,psk="${maxPsk}",mode=unshaped,udp-relay=true`,
            'Snell=snell,snell.example.com,443,version=5,psk="short",udp-relay=true',
        ]);
    });

    it('appends Surfboard block-quic to supported protocols', function () {
        const proxies = [
            {
                type: 'ss',
                name: 'Surfboard SS Block QUIC',
                server: 'ss.example.com',
                port: 443,
                cipher: 'aes-128-gcm',
                password: 'secret',
            },
            {
                type: 'snell',
                name: 'Surfboard Snell Block QUIC',
                server: 'snell.example.com',
                port: 443,
                psk: 'secret',
                version: 5,
            },
            {
                type: 'http',
                name: 'Surfboard HTTP Block QUIC',
                server: 'http.example.com',
                port: 80,
            },
            {
                type: 'socks5',
                name: 'Surfboard Socks5 Block QUIC',
                server: 'socks.example.com',
                port: 1080,
            },
            {
                type: 'trojan',
                name: 'Surfboard Trojan Block QUIC',
                server: 'trojan.example.com',
                port: 443,
                password: 'secret',
            },
            {
                type: 'vmess',
                name: 'Surfboard VMess Block QUIC',
                server: 'vmess.example.com',
                port: 443,
                uuid: UUID,
                alterId: 0,
            },
            {
                type: 'hysteria2',
                name: 'Surfboard Hysteria2 Block QUIC',
                server: 'hy2.example.com',
                port: 443,
                password: 'secret',
            },
            {
                type: 'anytls',
                name: 'Surfboard AnyTLS Block QUIC',
                server: 'anytls.example.com',
                port: 443,
                password: 'secret',
            },
            {
                type: 'wireguard-surge',
                name: 'Surfboard WireGuard Block QUIC',
            },
        ];

        for (const proxy of proxies) {
            const output = produceExternal('Surfboard', {
                ...proxy,
                'block-quic': 'on',
            });

            expect(output, proxy.name).to.include(',block-quic=on');
        }
    });

    it('produces SurgeMac external lines', function () {
        const output = produceExternal('SurgeMac', {
            type: 'external',
            name: 'External #1',
            exec: '/usr/bin/ssh',
            'local-port': 1080,
            args: ['-D', 'localhost:1080'],
            addresses: ['1.1.1.1', '2001:db8::1'],
            udp: true,
            tfo: true,
            'test-url': 'https://test.example.com',
            'block-quic': 'on',
        });

        expect(output).to.equal(
            'External 1=external,exec="/usr/bin/ssh",local-port=1080,args="-D",args="localhost:1080",addresses=1.1.1.1,addresses=2001:db8::1,udp-relay=true,tfo=true,test-url=https://test.example.com,block-quic=on',
        );
    });

    it('round-trips Surge HTTPUpgrade for VMess, Trojan and VLESS', function () {
        for (const [type, credentials] of [
            ['vmess', `username=${UUID},vmess-aead=true`],
            ['trojan', 'password=test-password'],
            ['vless', `username=${UUID}`],
        ]) {
            const prefix = `Upgrade = ${type}, example.com, 443, ${credentials}, tls=true`;
            const [proxy] = ProxyUtils.parse(
                `${prefix}, ws-http-upgrade=true, ws=true, ws-path=/upgrade?x=1, ws-headers=Host:cdn.example.com`,
            );
            const expected = {
                type,
                network: 'ws',
                tls: true,
                'ws-opts': {
                    'v2ray-http-upgrade': true,
                    path: '/upgrade?x=1',
                    headers: { Host: 'cdn.example.com' },
                },
            };
            expectSubset(proxy, expected);
            expectSubset(
                ProxyUtils.parse(produceExternal('URI', proxy))[0],
                expected,
            );

            for (const target of ['Surge', 'SurgeMac']) {
                const output = produceExternal(target, proxy, {
                    useMihomoExternal: true,
                });
                expect(output).to.include(',ws=true,ws-http-upgrade=true,');
                expectSubset(ProxyUtils.parse(output)[0], expected);
            }
        }
    });

    it('round-trips Surge VLESS with RAW, WebSocket, gRPC and REALITY', function () {
        const cases = [
            [
                'ws=false,xhttp=false,xhttp-path=/unused,tls=true,flow=xtls-rprx-vision-udp443,encryption=none',
                {
                    network: 'tcp',
                    tls: true,
                    flow: 'xtls-rprx-vision-udp443',
                    encryption: 'none',
                },
            ],
            [
                'ws=true,ws-path=/edge,ws-headers=Host:cdn.example.com,tls=true',
                {
                    network: 'ws',
                    tls: true,
                    'ws-opts': {
                        path: '/edge',
                        headers: { Host: 'cdn.example.com' },
                    },
                },
            ],
            [
                'grpc=true,grpc-service-name=/edge/tun|tunmulti,grpc-mode=multi,grpc-authority=grpc.example.com,reality-public-key=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=,reality-short-id="0012",sni=sni.example.com',
                {
                    network: 'grpc',
                    tls: true,
                    sni: 'sni.example.com',
                    'grpc-opts': {
                        'grpc-service-name': '/edge/tun|tunmulti',
                        '_grpc-type': 'multi',
                        '_grpc-authority': 'grpc.example.com',
                    },
                    'reality-opts': {
                        'public-key':
                            'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                        'short-id': '0012',
                    },
                },
            ],
        ];
        for (const [params, fields] of cases) {
            const [proxy] = ProxyUtils.parse(
                `Surge VLESS = vless,vless.example.com,443,username="${UUID}",${params}`,
            );
            const expected = {
                type: 'vless',
                uuid: UUID,
                'packet-encoding': 'xudp',
                ...fields,
            };
            expectSubset(proxy, expected);

            for (const target of ['Surge', 'SurgeMac']) {
                const output = produceExternal(target, proxy, {
                    useMihomoExternal: true,
                });
                expect(output).to.match(/^Surge VLESS=vless,/);
                expect(output).not.to.include('vmess-aead=');
                expectSubset(ProxyUtils.parse(output)[0], expected);
            }
        }
    });

    it('produces native Surge VLESS from a RAW REALITY share link', function () {
        const [proxy] = ProxyUtils.parse(
            `vless://${UUID}@192.0.2.1:443?type=raw&security=reality&pbk=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&sid=0012&sni=sni.example.com&flow=xtls-rprx-vision#RAW`,
        );
        const output = produceExternal('Surge', proxy);

        expect(output).to.equal(
            `RAW=vless,192.0.2.1,443,username=${UUID},flow=xtls-rprx-vision,reality-public-key=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA,reality-short-id=0012,sni="sni.example.com"`,
        );
    });

    it('round-trips REALITY ML-DSA-65 keys between VLESS links and Surge', function () {
        const link = `vless://${UUID}@192.0.2.1:443?security=reality&pbk=${'A'.repeat(43)}`;
        for (const key of ['a+/8/38=', 'a-_8_38']) {
            const pqv = `&pqv=${encodeURIComponent(key)}`;
            const [proxy] = ProxyUtils.parse(`${link}${pqv}#RAW`);

            for (const target of ['Surge', 'SurgeMac']) {
                const output = produceExternal(target, proxy);
                expect(output).to.include(`,reality-mldsa65-verify=${key}`);
                const [reparsed] = ProxyUtils.parse(output);
                expect(reparsed._pqv).to.equal(key);
                expect(produceExternal('URI', reparsed)).to.include(pqv);
            }
        }
    });

    it('round-trips Surge VLESS XHTTP modes', function () {
        const prefix = `XHTTP=vless,example.com,443,username=${UUID},xhttp=true,xhttp-path=/path,xhttp-host=cdn.example.com`;
        for (const mode of [
            undefined,
            'auto',
            'packet-up',
            'stream-up',
            'stream-one',
        ]) {
            const [proxy] = ProxyUtils.parse(
                `${prefix}${mode ? `,xhttp-mode=${mode}` : ''},tls=true`,
            );
            const expected = {
                network: 'xhttp',
                tls: true,
                'xhttp-opts': {
                    path: '/path',
                    host: 'cdn.example.com',
                    mode: mode ?? 'auto',
                },
            };
            expectSubset(proxy, expected);

            for (const target of ['Surge', 'SurgeMac']) {
                const output = produceExternal(target, proxy, {
                    useMihomoExternal: true,
                });
                expect(output).to.equal(
                    `${prefix},xhttp-mode=${mode ?? 'auto'},tls=true,sni="example.com"`,
                );
                expectSubset(ProxyUtils.parse(output)[0], expected);
            }
        }
    });

    it('produces Surge VLESS XHTTP from a share link without a mode', function () {
        const extra = encodeURIComponent(
            '{"headers":{"Host":"cdn.example.com"}}',
        );
        const [proxy] = ProxyUtils.parse(
            `vless://${UUID}@example.com:443?type=xhttp&security=tls&path=%2Fpath%3Fa%3D1%2C2&extra=${extra}#XHTTP`,
        );
        const output = produceExternal('Surge', proxy);
        expect(output).to.include(
            ',xhttp=true,xhttp-path="/path?a=1,2",xhttp-host=cdn.example.com,tls=true',
        );
        expect(ProxyUtils.parse(output)[0]['xhttp-opts']).to.deep.equal({
            path: '/path?a=1,2',
            host: 'cdn.example.com',
            mode: 'auto',
        });
    });

    it('round-trips the documented Surge VLESS XHTTP options and share-link extra', function () {
        const params = [
            'xhttp=true',
            'xhttp-path=/edge',
            'xhttp-host=cdn.example.com',
            'xhttp-mode=packet-up',
            'xhttp-padding-bytes=64-128',
            'xhttp-padding-obfs=true',
            'xhttp-padding-key=padding',
            'xhttp-padding-header=X-Padding',
            'xhttp-padding-placement=queryInHeader',
            'xhttp-padding-method=tokenish',
            'xhttp-uplink-method=PUT',
            'xhttp-session-placement=header',
            'xhttp-session-key=X-Session',
            'xhttp-session-table=Base62',
            'xhttp-session-length=16',
            'xhttp-seq-placement=header',
            'xhttp-seq-key=X-Seq',
            'xhttp-uplink-data-placement=header',
            'xhttp-uplink-data-key=X-Chunk',
            'xhttp-uplink-chunk-size=1024',
            'xhttp-no-grpc-header=true',
            'xhttp-max-each-post-bytes=10000-20000',
            'xhttp-min-posts-interval=25',
            'xhttp-xmux-max-concurrency=8-16',
            'xhttp-xmux-max-connections=0',
            'xhttp-xmux-max-reuse-times=10',
            'xhttp-xmux-max-request-times=600-900',
            'xhttp-xmux-max-reusable-secs=1800-3000',
            'xhttp-xmux-keep-alive=-1',
        ];
        const [proxy] = ProxyUtils.parse(
            `XHTTP = vless, example.com, 443, username=${UUID}, ${params.join(', ')}, xhttp-headers="User-Agent:firefox|X-Test:'a,b|c:d'|hOsT:ignored.example.com", tls=true, alpn=h3`,
        );
        const expected = {
            network: 'xhttp',
            tls: true,
            alpn: ['h3'],
            'xhttp-opts': {
                path: '/edge',
                host: 'cdn.example.com',
                mode: 'packet-up',
                headers: { 'User-Agent': 'firefox', 'X-Test': 'a,b|c:d' },
                'x-padding-bytes': '64-128',
                'x-padding-obfs-mode': true,
                'x-padding-key': 'padding',
                'x-padding-header': 'X-Padding',
                'x-padding-placement': 'queryInHeader',
                'x-padding-method': 'tokenish',
                'uplink-http-method': 'PUT',
                'session-placement': 'header',
                'session-key': 'X-Session',
                'session-table': 'Base62',
                'session-length': '16',
                'seq-placement': 'header',
                'seq-key': 'X-Seq',
                'uplink-data-placement': 'header',
                'uplink-data-key': 'X-Chunk',
                'uplink-chunk-size': 1024,
                'no-grpc-header': true,
                'sc-max-each-post-bytes': '10000-20000',
                'sc-min-posts-interval-ms': 25,
                'reuse-settings': {
                    'max-concurrency': '8-16',
                    'max-connections': '0',
                    'c-max-reuse-times': '10',
                    'h-max-request-times': '600-900',
                    'h-max-reusable-secs': '1800-3000',
                    'h-keep-alive-period': -1,
                },
            },
        };
        expectSubset(proxy, expected);
        expect(proxy['xhttp-opts'].headers).to.deep.equal(
            expected['xhttp-opts'].headers,
        );

        const uri = produceExternal('URI', proxy).replace(
            'type=xhttp',
            'type=splithttp',
        );
        const [fromUri] = ProxyUtils.parse(
            uri.replace('#XHTTP', '&insecure=1#XHTTP'),
        );
        expectSubset(fromUri, { ...expected, 'skip-cert-verify': true });
        for (const target of ['Surge', 'SurgeMac']) {
            const output = produceExternal(target, fromUri);
            for (const param of [...params, 'skip-cert-verify=true']) {
                expect(output.split(',')).to.include(param);
            }
            expect(output).not.to.include('ignored.example.com');
            expectSubset(ProxyUtils.parse(output)[0], expected);
        }
    });

    it('falls back to Mihomo for SurgeMac VLESS XHTTP with download settings', function () {
        const proxy = {
            type: 'vless',
            name: 'Split Download',
            server: '192.0.2.1',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'xhttp',
            'xhttp-opts': {
                mode: 'stream-up',
                'download-settings': { server: 'download.example.com' },
            },
        };
        expect(ProxyUtils.produce([proxy], 'Surge', 'external')).to.equal('');
        const output = produceExternal('SurgeMac', proxy, {
            useMihomoExternal: true,
        });
        const [, config] = output.match(/args="([A-Za-z0-9+/=]+)"/);
        const [wrapped] = JSON.parse(Base64.decode(config)).proxies;
        expect(wrapped['xhttp-opts']['download-settings']).to.deep.equal({
            server: 'download.example.com',
        });
    });

    it('preserves explicit false, zero and empty Surge VLESS XHTTP options', function () {
        const params = 'xhttp-padding-obfs=false,xhttp-session-table="",xhttp-no-grpc-header=false,xhttp-max-each-post-bytes=10000,xhttp-xmux-keep-alive=0';
        const [proxy] = ProxyUtils.parse(
            `XHTTP=vless,example.com,443,username=${UUID},xhttp=true,${params}`,
        );
        expect(proxy['xhttp-opts']).to.deep.equal({
            mode: 'auto',
            'x-padding-obfs-mode': false,
            'session-table': '',
            'no-grpc-header': false,
            'sc-max-each-post-bytes': 10000,
            'reuse-settings': { 'h-keep-alive-period': 0 },
        });
        expect(produceExternal('Surge', proxy)).to.include(params);
    });

    it('round-trips Surge VLESS encryption with XHTTP', function () {
        const encryption = `mlkem768x25519plus.native.0rtt.100-111-1111.75-0-111.50-0-3333.${'Ab9_'.repeat(394)}a-A`;
        const [proxy] = ProxyUtils.parse(
            `enc = vless, a.com, 443, username=${UUID}, encryption=${encryption}, xhttp=true, xhttp-path=/path, xhttp-host=host.com, xhttp-mode=stream-one, tls=true`,
        );
        expect(proxy.encryption).to.equal(encryption);

        for (const target of ['Surge', 'SurgeMac']) {
            const output = produceExternal(target, proxy, {
                useMihomoExternal: true,
            });
            expect(output).to.include(
                `,xhttp-mode=stream-one,encryption=${encryption},tls=true`,
            );
            expect(ProxyUtils.parse(output)[0].encryption).to.equal(encryption);
        }
    });

    it('enables Surge VLESS Vision with encryption on RAW, WebSocket and XHTTP', function () {
        const encryption = `mlkem768x25519plus.native.1rtt.${'A'.repeat(43)}`;
        const flow = 'xtls-rprx-vision';
        for (const [transport, network] of [
            ['', 'tcp'],
            [',ws=true', 'ws'],
            [',xhttp=true', 'xhttp'],
        ]) {
            const [proxy] = ProxyUtils.parse(
                `Vision=vless,example.com,443,username=${UUID},flow=${flow},encryption=${encryption}${transport}`,
            );
            const output = produceExternal('Surge', proxy);
            expectSubset(ProxyUtils.parse(output)[0], {
                network,
                flow,
                encryption,
            });
            expect(output).not.to.include('tls=true');
        }
        const [grpc] = ProxyUtils.parse(
            `Vision=vless,example.com,443,username=${UUID},flow=${flow},encryption=${encryption},grpc=true,tls=true`,
        );
        expect(ProxyUtils.produce([grpc], 'Surge', 'external')).to.equal('');
    });

    it('preserves gRPC authority from a VLESS share link without a service name', function () {
        const [proxy] = ProxyUtils.parse(
            `vless://${UUID}@edge.example.com:443?type=grpc&security=tls&authority=grpc.example.com#VLESS`,
        );
        const output = produceExternal('Surge', proxy);

        expect(output).to.include(',grpc-authority=grpc.example.com');
        expect(output).not.to.include('grpc-service-name=');
    });

    it('keeps ws-http-upgrade disabled unless both Surge options are true', function () {
        const prefix = `Upgrade=vless,example.com,443,username=${UUID}`;
        const [tcp, ws] = ProxyUtils.parse(
            `${prefix},ws=false,ws-http-upgrade=true\n${prefix},ws=true,ws-http-upgrade=false`,
        );
        expect(tcp.network).to.equal('tcp');
        expect(ws.network).to.equal('ws');
        expect(produceExternal('Surge', [tcp, ws])).not.to.include(
            'ws-http-upgrade=',
        );
    });

    it('wraps unsupported SurgeMac VLESS transports with Mihomo external mode when requested', function () {
        const output = produceExternal(
            'SurgeMac',
            {
                type: 'vless',
                name: 'Mihomo VLESS',
                server: 'vless.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                network: 'h2',
                'h2-opts': { path: '/edge' },
            },
            { useMihomoExternal: true, localPort: 16666 },
        );

        expect(output).to.include(
            'Mihomo VLESS=external,exec="/usr/local/bin/mihomo",local-port=16666',
        );
        expect(output).to.include('args="-config"');
        expect(output).to.include('udp-relay=true');
    });

    it('does not wrap malformed SurgeMac nodes with Mihomo external mode', function () {
        const output = ProxyUtils.produce(
            [
                {
                    type: 'ss',
                    name: 'Broken Obfs',
                    server: 'ss.example.com',
                    port: 8388,
                    cipher: 'aes-128-gcm',
                    password: 'secret',
                    plugin: 'obfs',
                },
            ],
            'SurgeMac',
            'external',
            { useMihomoExternal: true, localPort: 16666 },
        );

        expect(output).to.equal('');
    });

    it('forces SurgeMac nodes with _mihomoExternal to use Mihomo external mode', function () {
        const output = produceExternal(
            'SurgeMac',
            {
                type: 'tuic',
                name: 'Forced Mihomo',
                server: 'tuic.example.com',
                port: 443,
                uuid: UUID,
                password: 'secret',
                sni: 'sni.example.com',
                _mihomoExternal: true,
            },
            { localPort: 17777 },
        );

        expect(output).to.include(
            'Forced Mihomo=external,exec="/usr/local/bin/mihomo",local-port=17777',
        );
        expect(output).to.not.include('Forced Mihomo=tuic-v5');
    });

    it('merges SurgeMac _config once so GLOBAL lists each merged node once', function () {
        // A Script Operator naturally builds the override once and assigns the
        // same object to every node, so the shared reference must survive.
        const override = {
            'proxy-groups': [
                {
                    name: 'GLOBAL',
                    type: 'fallback',
                    proxies: ['20000', '19999', '19998'],
                    url: 'http://cp.cloudflare.com/generate_204',
                    interval: 300,
                },
            ],
        };
        const proxies = ['A', 'B', 'C'].map((name) => ({
            type: 'trojan',
            name,
            server: `${name.toLowerCase()}.example.com`,
            port: 443,
            password: 'secret',
            _merge: true,
            _mihomoExternal: true,
            _localPort: 20000,
            _config: override,
        }));

        const output = ProxyUtils.produce(proxies, 'SurgeMac', 'external', {
            mergeName: 'Merged //Proxy',
        });
        expect(output).to.include('\nMerged Proxy=external,');

        const args = [...output.matchAll(/args="([^"]+)"/g)].map((m) => m[1]);
        const config = JSON.parse(Base64.decode(args[args.length - 1]));
        const globalGroup = config['proxy-groups'].find(
            (group) => group.name === 'GLOBAL',
        );

        expect(globalGroup.proxies).to.deep.equal(['20000', '19999', '19998']);
        expect(globalGroup.url).to.equal(
            'http://cp.cloudflare.com/generate_204',
        );
        expect(globalGroup.interval).to.equal(300);
        expect(config.listeners).to.have.lengthOf(3);
        expect(config.proxies).to.have.lengthOf(3);
        expect(config['mixed-port']).to.equal(19997);
    });

    it('keeps earlier SurgeMac _config fields when later nodes add partial overrides', function () {
        const overrides = [{ 'allow-lan': true }, { 'log-level': 'debug' }, {}];
        const proxies = ['A', 'B', 'C'].map((name, index) => ({
            type: 'trojan',
            name,
            server: `${name.toLowerCase()}.example.com`,
            port: 443,
            password: 'secret',
            _merge: true,
            _mihomoExternal: true,
            _localPort: 20000,
            _config: overrides[index],
        }));

        const output = ProxyUtils.produce(proxies, 'SurgeMac', 'external', {});
        const args = [...output.matchAll(/args="([^"]+)"/g)].map((m) => m[1]);
        const config = JSON.parse(Base64.decode(args[args.length - 1]));

        expect(config['allow-lan']).to.equal(true);
        expect(config['log-level']).to.equal('debug');
    });

    it('produces URI WireGuard links with stored and default CIDR suffixes', function () {
        const output = produceExternal('URI', [
            {
                type: 'wireguard',
                name: 'URI WG Explicit CIDR',
                server: 'wg-explicit.example.com',
                port: 51820,
                'private-key': 'private-key-1',
                'public-key': 'public-key-1',
                ip: '10.0.0.2',
                ipv6: 'fd00::2',
                'ip-cidr': 24,
                'ipv6-cidr': 64,
                udp: true,
            },
            {
                type: 'wireguard',
                name: 'URI WG Default CIDR',
                server: 'wg-default.example.com',
                port: 51820,
                'private-key': 'private-key-2',
                'public-key': 'public-key-2',
                ip: '10.0.0.3',
                ipv6: 'fd00::3',
                udp: true,
            },
        ]);

        const [explicit, defaults] = output.split('\n');
        expect(explicit).to.include('address=10.0.0.2%2F24%2Cfd00%3A%3A2%2F64');
        expect(defaults).to.include(
            'address=10.0.0.3%2F32%2Cfd00%3A%3A3%2F128',
        );
        expect(explicit).to.not.include('ip-cidr=');
        expect(explicit).to.not.include('ipv6-cidr=');
        expect(defaults).to.not.include('ip-cidr=');
        expect(defaults).to.not.include('ipv6-cidr=');
    });

    it('normalizes SSR protocol parameter aliases and preserves them on URI round-trips', function () {
        const canonical = Base64.encode('user:pass');
        const legacy = Base64.encode('legacy:pass');

        for (const [query, expected] of [
            [`protoparam=${canonical}`, 'user:pass'],
            [`protocolparam=${legacy}`, 'legacy:pass'],
            [`protoparam=${canonical}&protocolparam=${legacy}`, 'user:pass'],
            [`protocolparam=${legacy}&protoparam=${canonical}`, 'user:pass'],
            [`protoparam=&protocolparam=${legacy}`, 'legacy:pass'],
        ]) {
            const input = `ssr://${Base64.encode(
                `ssr.example.com:8899:auth_aes128_md5:aes-256-cfb:plain:${Base64.encode(
                    'secret',
                )}/?remarks=${Base64.encode('SSR')}&${query}`,
            )}`;
            const [proxy] = ProxyUtils.parse(input);
            expect(proxy['protocol-param'], query).to.equal(expected);

            const output = produceExternal('URI', proxy);
            const decoded = Base64.decode(output.slice(6));
            expect(decoded, query).to.include(
                `&protoparam=${Base64.encode(expected)}`,
            );
            expect(decoded, query).not.to.include('&protocolparam=');
            const [reparsed] = ProxyUtils.parse(output);
            expect(reparsed['protocol-param'], query).to.equal(expected);
        }
    });

    it('produces URI shadowsocks links with v2ray-plugin mux and tls flags', function () {
        const plugin = encodeURIComponent(
            'v2ray-plugin;obfs=websocket;mode=websocket;obfs-host=cdn.example.com;host=cdn.example.com;path=/socket;tls;sni=sni.example.com;skip-cert-verify=true;mux=0',
        );
        const output = produceExternal('URI', {
            type: 'ss',
            name: 'SS V2ray Flags',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'v2ray-plugin',
            'plugin-opts': {
                mode: 'websocket',
                host: 'cdn.example.com',
                path: '/socket',
                tls: true,
                sni: 'sni.example.com',
                'skip-cert-verify': true,
                mux: 0,
            },
        });

        expect(output).to.equal(
            `ss://${Base64.encode(
                'aes-128-gcm:secret',
            )}@ss.example.com:443/?plugin=${plugin}&udp=0#SS%20V2ray%20Flags`,
        );
    });

    it('serializes explicit shadowsocks UDP flags as numeric URI values', function () {
        const enabled = produceExternal('URI', {
            type: 'ss',
            name: 'SS UDP On',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            udp: true,
        });
        const disabled = produceExternal('URI', {
            type: 'ss',
            name: 'SS UDP Off',
            server: 'ss.example.com',
            port: 8388,
            cipher: 'aes-128-gcm',
            password: 'secret',
            udp: false,
        });

        expect(enabled).to.equal(
            `ss://${Base64.encode(
                'aes-128-gcm:secret',
            )}@ss.example.com:8388?udp=1#SS%20UDP%20On`,
        );
        expect(disabled).to.equal(
            `ss://${Base64.encode(
                'aes-128-gcm:secret',
            )}@ss.example.com:8388?udp=0#SS%20UDP%20Off`,
        );
    });

    it('preserves XHTTP extra on shadowsocks URI round-trips', function () {
        const userInfo = Base64.encode('aes-128-gcm:example-password');
        const extra = JSON.stringify({
            xmux: { maxConcurrency: 8, cMaxReuseTimes: 32 },
            headers: { 'X-Test': 'a+b=c&d#e' },
        });
        const input = `ss://${userInfo}@ss.example.com:443?type=xhttp&security=tls&path=%2Fxhttp&extra=${encodeURIComponent(
            extra,
        )}#SS%20XHTTP`;
        const [proxy] = ProxyUtils.parse(input);
        expect(proxy._extra).to.equal(extra);

        const output = produceExternal('URI', proxy);
        expect(new URL(output).searchParams.get('extra')).to.equal(extra);
        expect(Base64.decode(produceExternal('V2Ray', proxy))).to.equal(output);
    });

    it('produces URI shadowsocks httpupgrade links with early data metadata', function () {
        const output = produceExternal('URI', {
            type: 'ss',
            name: 'SS Upgrade',
            server: 'ss-upgrade.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/upgrade?a=1&b=2',
                headers: {
                    Host: 'upgrade.example.com',
                },
                'v2ray-http-upgrade': true,
                'v2ray-http-upgrade-fast-open': true,
                '_v2ray-http-upgrade-ed': '1024',
            },
        });

        expect(output).to.equal(
            `ss://${Base64.encode(
                'aes-128-gcm:secret',
            )}@ss-upgrade.example.com:443?udp=0&sni=ss-upgrade.example.com&type=httpupgrade&path=%2Fupgrade%3Fa%3D1%26b%3D2%26ed%3D1024&host=upgrade.example.com&security=tls#SS%20Upgrade`,
        );

        const reparsed = ProxyUtils.parse(output)[0];
        expect(reparsed['ws-opts'].path).to.equal('/upgrade?a=1&b=2');
        expect(reparsed['ws-opts']['v2ray-http-upgrade-fast-open']).to.equal(
            true,
        );
        expect(reparsed['ws-opts']['_v2ray-http-upgrade-ed']).to.equal('1024');
        expect(reparsed['ws-opts']).to.not.have.property('max-early-data');
        expect(reparsed['ws-opts']).to.not.have.property(
            'early-data-header-name',
        );
    });

    it('produces URI shadowsocks websocket links with early data metadata', function () {
        const output = produceExternal('URI', {
            type: 'ss',
            name: 'SS WS Early',
            server: 'ss-ws.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/ws?a=1&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
                'max-early-data': 2048,
                'early-data-header-name': 'Sec-WebSocket-Protocol',
            },
        });

        expect(output).to.equal(
            `ss://${Base64.encode(
                'aes-128-gcm:secret',
            )}@ss-ws.example.com:443?udp=0&sni=ss-ws.example.com&type=ws&path=%2Fws%3Fa%3D1%26b%3D2%26ed%3D2048&host=cdn.example.com&security=tls#SS%20WS%20Early`,
        );

        const reparsed = ProxyUtils.parse(output)[0];
        expect(reparsed['ws-opts'].path).to.equal('/ws?a=1&b=2');
        expect(reparsed['ws-opts']['max-early-data']).to.equal(2048);
        expect(reparsed['ws-opts']['early-data-header-name']).to.equal(
            'Sec-WebSocket-Protocol',
        );
        expect(reparsed['ws-opts']).to.not.have.property('v2ray-http-upgrade');
    });

    it('does not serialize URI websocket early data for formats without custom header support', function () {
        const proxies = [
            {
                type: 'ss',
                name: 'SS WS Custom Early',
                server: 'ss-ws.example.com',
                port: 443,
                cipher: 'aes-128-gcm',
                password: 'secret',
                tls: true,
                network: 'ws',
                'ws-opts': {
                    path: '/ws?a=1&ed=1024&b=2',
                    headers: {
                        Host: 'cdn.example.com',
                    },
                    'max-early-data': 2048,
                    'early-data-header-name': 'X-Data',
                },
            },
            {
                type: 'vmess',
                name: 'VMess WS Custom Early',
                server: 'vmess-ws.example.com',
                port: 443,
                uuid: UUID,
                cipher: 'auto',
                alterId: 0,
                tls: true,
                network: 'ws',
                'ws-opts': {
                    path: '/ws?a=1&ed=1024&b=2',
                    headers: {
                        Host: 'cdn.example.com',
                    },
                    'max-early-data': 2048,
                    'early-data-header-name': 'X-Data',
                },
            },
            {
                type: 'trojan',
                name: 'Trojan WS Custom Early',
                server: 'trojan-ws.example.com',
                port: 443,
                password: 'secret',
                tls: true,
                network: 'ws',
                'ws-opts': {
                    path: '/ws?a=1&ed=1024&b=2',
                    headers: {
                        Host: 'cdn.example.com',
                    },
                    'max-early-data': 2048,
                    'early-data-header-name': 'X-Data',
                },
            },
        ];

        for (const proxy of proxies) {
            const reparsed = ProxyUtils.parse(produceExternal('URI', proxy))[0];

            expect(reparsed['ws-opts'].path, proxy.type).to.equal(
                '/ws?a=1&b=2',
            );
            expect(reparsed['ws-opts'], proxy.type).to.not.have.property(
                'max-early-data',
            );
            expect(reparsed['ws-opts'], proxy.type).to.not.have.property(
                'early-data-header-name',
            );
        }
    });

    it('normalizes boolean v2ray-plugin mux values to integers in URI links', function () {
        const muxOnPlugin = encodeURIComponent(
            'v2ray-plugin;obfs=websocket;mode=websocket;obfs-host=cdn.example.com;host=cdn.example.com;path=/socket;tls;mux=1',
        );
        const muxOffPlugin = encodeURIComponent(
            'v2ray-plugin;obfs=websocket;mode=websocket;obfs-host=cdn.example.com;host=cdn.example.com;path=/socket;mux=0',
        );

        const muxOnOutput = produceExternal('URI', {
            type: 'ss',
            name: 'SS Boolean Mux On',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'v2ray-plugin',
            'plugin-opts': {
                mode: 'websocket',
                host: 'cdn.example.com',
                path: '/socket',
                tls: true,
                mux: true,
            },
        });
        const muxOffOutput = produceExternal('URI', {
            type: 'ss',
            name: 'SS Boolean Mux Off',
            server: 'ss.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            plugin: 'v2ray-plugin',
            'plugin-opts': {
                mode: 'websocket',
                host: 'cdn.example.com',
                path: '/socket',
                mux: false,
            },
        });

        expect(muxOnOutput).to.equal(
            `ss://${Base64.encode(
                'aes-128-gcm:secret',
            )}@ss.example.com:443/?plugin=${muxOnPlugin}&udp=0#SS%20Boolean%20Mux%20On`,
        );
        expect(muxOffOutput).to.equal(
            `ss://${Base64.encode(
                'aes-128-gcm:secret',
            )}@ss.example.com:443/?plugin=${muxOffPlugin}&udp=0#SS%20Boolean%20Mux%20Off`,
        );
    });

    it('round-trips Clash-style boolean v2ray-plugin mux flags into URI links', function () {
        const proxies = ProxyUtils.parse(`proxies:
  - name: Clash Boolean Mux On
    type: ss
    server: ss.example.com
    port: 443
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
    port: 443
    cipher: aes-128-gcm
    password: secret
    plugin: v2ray-plugin
    plugin-opts:
      mode: websocket
      host: cdn.example.com
      path: /socket
      mux: false
`);

        const output = produceExternal('URI', proxies);
        const userInfo = Base64.encode('aes-128-gcm:secret');
        const muxOnPlugin = encodeURIComponent(
            'v2ray-plugin;obfs=websocket;mode=websocket;obfs-host=cdn.example.com;host=cdn.example.com;path=/socket;tls;mux=1',
        );
        const muxOffPlugin = encodeURIComponent(
            'v2ray-plugin;obfs=websocket;mode=websocket;obfs-host=cdn.example.com;host=cdn.example.com;path=/socket;mux=0',
        );

        expect(output).to.equal(
            [
                `ss://${userInfo}@ss.example.com:443/?plugin=${muxOnPlugin}&udp=1#Clash%20Boolean%20Mux%20On`,
                `ss://${userInfo}@ss.example.com:443/?plugin=${muxOffPlugin}&udp=1#Clash%20Boolean%20Mux%20Off`,
            ].join('\n'),
        );
    });

    it('round-trips Clash-style string boolean v2ray-plugin mux flags into URI links', function () {
        const proxies = ProxyUtils.parse(`proxies:
  - name: Clash String Mux On
    type: ss
    server: ss.example.com
    port: 443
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
    port: 443
    cipher: aes-128-gcm
    password: secret
    plugin: v2ray-plugin
    plugin-opts:
      mode: websocket
      host: cdn.example.com
      path: /socket
      mux: ' false '
`);

        const output = produceExternal('URI', proxies);
        const userInfo = Base64.encode('aes-128-gcm:secret');
        const muxOnPlugin = encodeURIComponent(
            'v2ray-plugin;obfs=websocket;mode=websocket;obfs-host=cdn.example.com;host=cdn.example.com;path=/socket;tls;mux=1',
        );
        const muxOffPlugin = encodeURIComponent(
            'v2ray-plugin;obfs=websocket;mode=websocket;obfs-host=cdn.example.com;host=cdn.example.com;path=/socket;mux=0',
        );

        expect(output).to.equal(
            [
                `ss://${userInfo}@ss.example.com:443/?plugin=${muxOnPlugin}&udp=1#Clash%20String%20Mux%20On`,
                `ss://${userInfo}@ss.example.com:443/?plugin=${muxOffPlugin}&udp=1#Clash%20String%20Mux%20Off`,
            ].join('\n'),
        );
    });

    it('round-trips REALITY ML-KEM through URI, V2Ray and Mihomo exports', function () {
        const cases = [
            [true, 'true', true],
            [false, null],
            ['true', 'true', true],
            ['false', 'false'],
            [1, '1', true],
            [0, null],
            ['0', '0'],
            [undefined, null],
            [null, null],
            ['', null],
            ['true&pbk=other', 'true&pbk=other'],
        ];
        for (const type of ['vless', 'vmess']) {
            for (const [mlkem, queryValue, enabled] of cases) {
                const proxy = {
                    type,
                    name: 'ML-KEM # test',
                    server: '2001:db8::1',
                    port: 443,
                    uuid: UUID,
                    tls: true,
                    network: 'tcp',
                    ...(type === 'vmess'
                        ? { cipher: 'aes-128-gcm', alterId: 0 }
                        : {}),
                    'reality-opts': {
                        'public-key': 'pubkey',
                        'short-id': '08',
                        'support-x25519mlkem768': mlkem,
                    },
                };
                const [mihomo] = ProxyUtils.parse(
                    produceExternal('Mihomo', proxy),
                );
                for (const platform of ['URI', 'V2Ray']) {
                    const output = produceExternal(platform, mihomo);
                    const uri =
                        platform === 'V2Ray' ? Base64.decode(output) : output;
                    expect(uri).to.include(
                        `${type}://${UUID}@[2001:db8::1]:443?security=reality`,
                    );
                    expect(
                        new URL(uri).searchParams.get('support-x25519mlkem768'),
                    ).to.equal(queryValue);
                    const [reparsed] = ProxyUtils.parse(output);
                    expect(reparsed.name).to.equal(proxy.name);
                    expect(reparsed.server).to.equal(proxy.server);
                    expect(reparsed['reality-opts']).to.deep.equal({
                        'public-key': 'pubkey',
                        'short-id': '08',
                        ...(enabled ? { 'support-x25519mlkem768': true } : {}),
                    });
                    if (type === 'vmess') {
                        expect(reparsed.cipher).to.equal('aes-128-gcm');
                        expect(reparsed.alterId).to.equal(0);
                    }
                }
            }
        }
    });

    it('rejects non-AEAD VMess conversion to query URIs for REALITY', function () {
        for (const auth of [{ alterId: 64 }, { aead: false }]) {
            const { result, errors } = captureErrors(() =>
                ProxyUtils.produce(
                    [
                        {
                            type: 'vmess',
                            name: 'Legacy VMess REALITY',
                            server: 'example.com',
                            port: 443,
                            uuid: UUID,
                            'reality-opts': { 'public-key': 'pubkey' },
                            ...auth,
                        },
                    ],
                    'URI',
                ),
            );
            expect(result).to.equal('');
            expect(errors.join('\n')).to.include(
                'VMess query URI format cannot represent non-AEAD authentication',
            );
        }
    });

    it('preserves finalmask as _finalmask through VLESS and VMess AEAD URI round-trips', function () {
        const fm = JSON.stringify(
            {
                udp: [
                    {
                        type: 'salamander',
                        settings: { password: 'a&b=c#d%2F+ /中文' },
                    },
                ],
            },
            null,
            2,
        );
        for (const type of ['vless', 'vmess']) {
            for (const security of ['none', 'tls', 'reality']) {
                const input = `${type}://${UUID}@[2001:db8::1]:443?security=${security}${
                    security === 'reality' ? '&pbk=pubkey' : ''
                }&encryption=none&fm=${encodeURIComponent(
                    fm,
                )}#Finalmask%20%23%20test`;
                const [proxy] = ProxyUtils.parse(input);
                expect(proxy._finalmask).to.deep.equal(JSON.parse(fm));
                expect(proxy).not.to.have.property('finalmask');
                proxy._finalmask.udp[0].settings.password += ' edited';
                for (const platform of ['URI', 'V2Ray']) {
                    const output = produceExternal(platform, proxy);
                    const uri =
                        platform === 'V2Ray' ? Base64.decode(output) : output;
                    expect(uri).to.include(
                        `&fm=${encodeURIComponent(
                            JSON.stringify(proxy._finalmask),
                        )}`,
                    );
                    const [reparsed] = ProxyUtils.parse(output);
                    expect(reparsed).to.include({
                        type,
                        name: 'Finalmask # test',
                        server: '2001:db8::1',
                    });
                    expect(reparsed._finalmask).to.deep.equal(proxy._finalmask);
                    if (type === 'vmess') {
                        expect(reparsed.cipher).to.equal('none');
                        expect(reparsed.alterId).to.equal(0);
                    }
                }
                const mihomo = produceExternal('Mihomo', proxy);
                expect(mihomo).not.to.include('_finalmask');
                expect(mihomo).not.to.include('salamander');
            }
        }
    });

    it('preserves finalmask string overrides and falls back to raw text for invalid or non-object JSON', function () {
        for (const type of ['vless', 'vmess']) {
            for (const [fm, expected] of [
                [' { "udp": [] } ', { udp: [] }],
                ...['{bad', 'null', 'false', '0', '[]', '"raw"'].map(
                    (value) => [value, value],
                ),
            ]) {
                const uri = produceExternal('URI', {
                    type,
                    name: 'Finalmask String',
                    server: 'example.com',
                    port: 443,
                    uuid: UUID,
                    _finalmask: fm,
                });
                expect(new URL(uri).searchParams.get('fm')).to.equal(fm);
                const [proxy] = ProxyUtils.parse(uri);
                expect(proxy._finalmask).to.deep.equal(expected);
            }
        }
    });

    it('rejects non-AEAD VMess conversion to query URIs for finalmask', function () {
        for (const auth of [{ alterId: 64 }, { aead: false }]) {
            const { result, errors } = captureErrors(() =>
                ProxyUtils.produce(
                    [
                        {
                            type: 'vmess',
                            name: 'Legacy VMess Finalmask',
                            server: 'example.com',
                            port: 443,
                            uuid: UUID,
                            _finalmask: '{}',
                            ...auth,
                        },
                    ],
                    'URI',
                ),
            );
            expect(result).to.equal('');
            expect(errors.join('\n')).to.include(
                'VMess query URI format cannot represent non-AEAD authentication',
            );
        }
    });

    it('produces URI VLESS reality websocket links', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI Reality',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            flow: 'xtls-rprx-vision',
            network: 'ws',
            'ws-opts': {
                path: '/ws',
                headers: {
                    Host: 'cdn.example.com',
                },
                'max-early-data': 2048,
                'early-data-header-name': 'Sec-WebSocket-Protocol',
            },
            'reality-opts': {
                'public-key': 'pubkey',
                'short-id': '08',
                '_spider-x': '/spider',
            },
            'client-fingerprint': 'chrome',
            alpn: ['h2'],
        });

        expect(output).to.equal(
            `vless://${UUID}@vless.example.com:443?security=reality&type=ws&path=%2Fws&host=cdn.example.com&ed=2048&alpn=h2&sni=sni.example.com&fp=chrome&flow=xtls-rprx-vision&sid=08&spx=%2Fspider&pbk=pubkey#URI%20Reality`,
        );
    });

    it('produces URI VLESS websocket links with packet encoding and custom early data headers', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI WS Early',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            udp: true,
            'packet-encoding': 'packetaddr',
            network: 'ws',
            'ws-opts': {
                path: '/ws',
                headers: {
                    Host: 'cdn.example.com',
                },
                'max-early-data': 2048,
                'early-data-header-name': 'X-Data',
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless.example.com:443?security=tls&type=ws&path=%2Fws&host=cdn.example.com&ed=2048&eh=X-Data&packetEncoding=packet&sni=sni.example.com#URI%20WS%20Early`,
        );
    });

    it('produces URI VLESS websocket links with xudp packet encoding', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI WS XUDP',
            server: 'vless-xudp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            udp: true,
            'packet-encoding': 'xudp',
            network: 'ws',
            'ws-opts': {
                path: '/ws',
                headers: {
                    Host: 'cdn.example.com',
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-xudp.example.com:443?security=tls&type=ws&path=%2Fws&host=cdn.example.com&packetEncoding=xudp#URI%20WS%20XUDP`,
        );
    });

    it('prefers legacy xudp over legacy packet addr for URI VLESS links', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI WS Legacy XUDP',
            server: 'vless-legacy-xudp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            udp: true,
            xudp: true,
            'packet-addr': true,
            network: 'ws',
            'ws-opts': {
                path: '/ws',
                headers: {
                    Host: 'cdn.example.com',
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-legacy-xudp.example.com:443?security=tls&type=ws&path=%2Fws&host=cdn.example.com&packetEncoding=xudp#URI%20WS%20Legacy%20XUDP`,
        );
    });

    it('replaces stale URI VLESS websocket path early data with max-early-data', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI WS Conflict',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/ws?a=1&ed=999&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
                'max-early-data': 2048,
                'early-data-header-name': 'Sec-WebSocket-Protocol',
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless.example.com:443?security=tls&type=ws&path=%2Fws%3Fa%3D1%26b%3D2&host=cdn.example.com&ed=2048#URI%20WS%20Conflict`,
        );

        const reparsed = ProxyUtils.parse(output)[0];
        expect(reparsed['ws-opts'].path).to.equal('/ws?a=1&b=2');
        expect(reparsed['ws-opts']['max-early-data']).to.equal(2048);
    });

    it('produces URI VLESS websocket links with pcs from tls fingerprint', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI WS PCS',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            'tls-fingerprint': 'fingerprint',
            network: 'ws',
            'ws-opts': {
                path: '/ws',
                headers: {
                    Host: 'cdn.example.com',
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless.example.com:443?security=tls&type=ws&path=%2Fws&host=cdn.example.com&pcs=fingerprint&sni=sni.example.com#URI%20WS%20PCS`,
        );
    });

    it('produces URI VLESS links with vcn from name-cert-verify', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI WS VCN',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            'name-cert-verify': 'edited.example.com',
            _vcn: ['cert.example.com', 'backup.example.com'],
            network: 'ws',
            'ws-opts': {
                path: '/ws',
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless.example.com:443?security=tls&type=ws&path=%2Fws&vcn=cert.example.com%2Cbackup.example.com#URI%20WS%20VCN`,
        );
    });

    it('produces URI VLESS links with ech from mihomo ech opts config', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI WS ECH',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            _echConfigList: 'STALE',
            'ech-opts': {
                enable: true,
                config: 'ECHCONFIG',
            },
            network: 'ws',
            'ws-opts': {
                path: '/ws',
                headers: {
                    Host: 'cdn.example.com',
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless.example.com:443?security=tls&type=ws&path=%2Fws&host=cdn.example.com&ech=ECHCONFIG&sni=sni.example.com#URI%20WS%20ECH`,
        );
    });

    it('produces URI Hysteria2 links with ech from mihomo ech opts config', function () {
        const output = produceExternal('URI', {
            type: 'hysteria2',
            name: 'URI Hysteria2 ECH',
            server: 'hy2.example.com',
            port: 443,
            password: 'secret',
            'ech-opts': {
                enable: true,
                config: 'ECHCONFIG',
            },
        });

        expect(output).to.equal(
            'hysteria2://secret@hy2.example.com:443?ech=ECHCONFIG#URI%20Hysteria2%20ECH',
        );
    });

    it('matches mihomo ECH enable decoding when producing URI VLESS links', function () {
        const baseProxy = {
            type: 'vless',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            _echConfigList: 'FALLBACK',
            network: 'ws',
            'ws-opts': {
                path: '/ws',
                headers: {
                    Host: 'cdn.example.com',
                },
            },
        };
        const outputWithNumericEnable = produceExternal('URI', {
            ...baseProxy,
            name: 'URI WS ECH Numeric',
            'ech-opts': {
                enable: 1,
                config: 'ECHCONFIG',
            },
        });
        const outputWithoutEnable = produceExternal('URI', {
            ...baseProxy,
            name: 'URI WS ECH Missing Enable',
            'ech-opts': {
                config: 'ECHCONFIG',
            },
        });
        const outputWithStringEnable = produceExternal('URI', {
            ...baseProxy,
            name: 'URI WS ECH String Enable',
            'ech-opts': {
                enable: 'true',
                config: 'ECHCONFIG',
            },
        });

        expect(outputWithNumericEnable).to.equal(
            `vless://${UUID}@vless.example.com:443?security=tls&type=ws&path=%2Fws&host=cdn.example.com&ech=ECHCONFIG&sni=sni.example.com#URI%20WS%20ECH%20Numeric`,
        );
        expect(outputWithoutEnable).to.not.include('&ech=');
        expect(outputWithStringEnable).to.not.include('&ech=');
    });

    it('produces URI VLESS links with ech DNS from mihomo sidecar fields', function () {
        const echConfigList = 'ech.example.com+https://1.1.1.1/dns-query';
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI WS ECH DNS',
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
            network: 'ws',
            'ws-opts': {
                path: '/ws',
                headers: {
                    Host: 'cdn.example.com',
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless.example.com:443?security=tls&type=ws&path=%2Fws&host=cdn.example.com&ech=${encodeURIComponent(
                echConfigList,
            )}&sni=sni.example.com#URI%20WS%20ECH%20DNS`,
        );
    });

    it('uses default ECH DNS and warns when URI VLESS ech opts only set query server name', function () {
        const echConfigList =
            'ech.example.com+https://dns.alidns.com/dns-query';
        const { result: output, warnings } = captureWarns(() =>
            produceExternal('URI', {
                type: 'vless',
                name: 'URI WS ECH Default DNS',
                server: 'vless.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                sni: 'sni.example.com',
                'ech-opts': {
                    enable: true,
                    'query-server-name': 'ech.example.com',
                },
                network: 'ws',
                'ws-opts': {
                    path: '/ws',
                    headers: {
                        Host: 'cdn.example.com',
                    },
                },
            }),
        );

        expect(output).to.equal(
            `vless://${UUID}@vless.example.com:443?security=tls&type=ws&path=%2Fws&host=cdn.example.com&ech=${encodeURIComponent(
                echConfigList,
            )}&sni=sni.example.com#URI%20WS%20ECH%20Default%20DNS`,
        );
        expect(warnings).to.have.length(1);
        expect(warnings[0]).to.include('https://dns.alidns.com/dns-query');
        expect(warnings[0]).to.include('ech-opts._dns');
    });

    it('produces URI VLESS fake-http links with method and headerType', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI HTTP',
            server: 'vless-http.example.com',
            port: 80,
            uuid: UUID,
            network: 'http',
            udp: true,
            'packet-encoding': '',
            'http-opts': {
                path: ['/edge'],
                method: 'GET',
                headers: {
                    Host: ['http.example.com'],
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-http.example.com:80?security=none&type=tcp&headerType=http&path=%2Fedge&host=http.example.com&method=GET&packetEncoding=none#URI%20HTTP`,
        );
    });

    it('produces URI VLESS httpupgrade links with early data metadata', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI Upgrade',
            server: 'vless-upgrade.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/upgrade',
                headers: {
                    Host: 'upgrade.example.com',
                },
                'v2ray-http-upgrade': true,
                'v2ray-http-upgrade-fast-open': true,
                '_v2ray-http-upgrade-ed': '1024',
                'early-data-header-name': 'X-Upgrade',
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-upgrade.example.com:443?security=tls&type=httpupgrade&path=%2Fupgrade%3Fed%3D1024&host=upgrade.example.com&eh=X-Upgrade#URI%20Upgrade`,
        );
    });

    it('defaults URI VLESS httpupgrade path early data without reusing websocket early data', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI Upgrade Default',
            server: 'vless-upgrade.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/upgrade',
                headers: {
                    Host: 'upgrade.example.com',
                },
                'v2ray-http-upgrade': true,
                'v2ray-http-upgrade-fast-open': true,
                'max-early-data': 1024,
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-upgrade.example.com:443?security=tls&type=httpupgrade&path=%2Fupgrade%3Fed%3D2560&host=upgrade.example.com#URI%20Upgrade%20Default`,
        );
    });

    it('keeps URI VLESS httpupgrade early data from path when metadata is absent', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI Upgrade Existing Path Early',
            server: 'vless-upgrade.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/upgrade?a=1&ed=1024&b=2',
                headers: {
                    Host: 'upgrade.example.com',
                },
                'v2ray-http-upgrade': true,
                'v2ray-http-upgrade-fast-open': true,
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-upgrade.example.com:443?security=tls&type=httpupgrade&path=%2Fupgrade%3Fa%3D1%26b%3D2%26ed%3D1024&host=upgrade.example.com#URI%20Upgrade%20Existing%20Path%20Early`,
        );
    });

    it('adds URI VLESS httpupgrade early data to paths with existing query params', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI Upgrade Query',
            server: 'vless-upgrade.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/upgrade?a=1&b=2',
                headers: {
                    Host: 'upgrade.example.com',
                },
                'v2ray-http-upgrade': true,
                'v2ray-http-upgrade-fast-open': true,
                '_v2ray-http-upgrade-ed': '1024',
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-upgrade.example.com:443?security=tls&type=httpupgrade&path=%2Fupgrade%3Fa%3D1%26b%3D2%26ed%3D1024&host=upgrade.example.com#URI%20Upgrade%20Query`,
        );
    });

    it('replaces invalid URI VLESS httpupgrade path early data', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI Upgrade Invalid Query',
            server: 'vless-upgrade.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/upgrade?ed=abc&x=1',
                headers: {
                    Host: 'upgrade.example.com',
                },
                'v2ray-http-upgrade': true,
                'v2ray-http-upgrade-fast-open': true,
                '_v2ray-http-upgrade-ed': '1024',
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-upgrade.example.com:443?security=tls&type=httpupgrade&path=%2Fupgrade%3Fx%3D1%26ed%3D1024&host=upgrade.example.com#URI%20Upgrade%20Invalid%20Query`,
        );
    });

    it('does not serialize invalid URI early data values', function () {
        const invalidVlessWsOutput = produceExternal('URI', {
            type: 'vless',
            name: 'URI WS Invalid Early',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/ws?a=1&ed=1024&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
                'max-early-data': '999999999999999999999',
                'early-data-header-name': 'Sec-WebSocket-Protocol',
            },
        });
        const invalidSsWsOutput = produceExternal('URI', {
            type: 'ss',
            name: 'SS WS Invalid Early',
            server: 'ss-ws.example.com',
            port: 443,
            cipher: 'aes-128-gcm',
            password: 'secret',
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/ws?a=1&ed=1024&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
                'max-early-data': 'abc',
                'early-data-header-name': 'Sec-WebSocket-Protocol',
            },
        });
        const invalidHttpUpgradeOutput = produceExternal('URI', {
            type: 'vless',
            name: 'URI Upgrade Invalid Metadata',
            server: 'vless-upgrade.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/upgrade?ed=abc',
                headers: {
                    Host: 'upgrade.example.com',
                },
                'v2ray-http-upgrade': true,
                'v2ray-http-upgrade-fast-open': true,
                '_v2ray-http-upgrade-ed': 'abc',
            },
        });

        const reparsedVlessWs = ProxyUtils.parse(invalidVlessWsOutput)[0];
        const reparsedSsWs = ProxyUtils.parse(invalidSsWsOutput)[0];

        expect(reparsedVlessWs['ws-opts'].path).to.equal('/ws?a=1&b=2');
        expect(reparsedVlessWs['ws-opts']).to.not.have.property(
            'max-early-data',
        );
        expect(reparsedSsWs['ws-opts'].path).to.equal('/ws?a=1&b=2');
        expect(reparsedSsWs['ws-opts']).to.not.have.property('max-early-data');
        expect(invalidHttpUpgradeOutput).to.equal(
            `vless://${UUID}@vless-upgrade.example.com:443?security=tls&type=httpupgrade&path=%2Fupgrade%3Fed%3D2560&host=upgrade.example.com#URI%20Upgrade%20Invalid%20Metadata`,
        );
    });

    it('produces URI VMess httpupgrade links with early data metadata', function () {
        const output = produceExternal('URI', {
            type: 'vmess',
            name: 'URI VMess Upgrade',
            server: 'vmess-upgrade.example.com',
            port: 443,
            uuid: UUID,
            cipher: 'auto',
            alterId: 0,
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/upgrade?a=1&b=2',
                headers: {
                    Host: 'upgrade.example.com',
                },
                'v2ray-http-upgrade': true,
                'v2ray-http-upgrade-fast-open': true,
                '_v2ray-http-upgrade-ed': '1024',
            },
        });
        const payload = JSON.parse(
            Base64.decode(output.replace(/^vmess:\/\//, '')),
        );

        expect(payload.net).to.equal('httpupgrade');
        expect(payload.path).to.equal('/upgrade?a=1&b=2&ed=1024');

        const reparsed = ProxyUtils.parse(output)[0];
        expect(reparsed['ws-opts'].path).to.equal('/upgrade?a=1&b=2');
        expect(reparsed['ws-opts']['v2ray-http-upgrade-fast-open']).to.equal(
            true,
        );
        expect(reparsed['ws-opts']['_v2ray-http-upgrade-ed']).to.equal('1024');
        expect(reparsed['ws-opts']).to.not.have.property('max-early-data');
        expect(reparsed['ws-opts']).to.not.have.property(
            'early-data-header-name',
        );
    });

    it('produces URI VMess websocket links with early data metadata', function () {
        const output = produceExternal('URI', {
            type: 'vmess',
            name: 'URI VMess WS Early',
            server: 'vmess-ws.example.com',
            port: 443,
            uuid: UUID,
            cipher: 'auto',
            alterId: 0,
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/ws?a=1&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
                'max-early-data': 2048,
                'early-data-header-name': 'Sec-WebSocket-Protocol',
            },
        });
        const payload = JSON.parse(
            Base64.decode(output.replace(/^vmess:\/\//, '')),
        );

        expect(payload.net).to.equal('ws');
        expect(payload.path).to.equal('/ws?a=1&b=2&ed=2048');

        const reparsed = ProxyUtils.parse(output)[0];
        expect(reparsed['ws-opts'].path).to.equal('/ws?a=1&b=2');
        expect(reparsed['ws-opts']['max-early-data']).to.equal(2048);
        expect(reparsed['ws-opts']['early-data-header-name']).to.equal(
            'Sec-WebSocket-Protocol',
        );
    });

    it('normalizes unsupported URI VMess scy values to auto', function () {
        const output = produceExternal('URI', {
            type: 'vmess',
            name: 'URI VMess Invalid Security',
            server: 'vmess-invalid.example.com',
            port: 443,
            uuid: UUID,
            cipher: 'aes-128-ctr',
            alterId: 0,
            tls: true,
            network: 'ws',
        });
        const payload = JSON.parse(
            Base64.decode(output.replace(/^vmess:\/\//, '')),
        );

        expect(payload.scy).to.equal('auto');
    });

    it('produces URI VMess h2 links from mihomo h2-opts host', function () {
        const output = produceExternal('URI', {
            type: 'vmess',
            name: 'URI VMess H2',
            server: 'vmess-h2.example.com',
            port: 443,
            uuid: UUID,
            cipher: 'auto',
            alterId: 0,
            tls: true,
            network: 'h2',
            'h2-opts': {
                path: '/h2',
                host: ['h2.example.com'],
            },
        });
        const payload = JSON.parse(
            Base64.decode(output.replace(/^vmess:\/\//, '')),
        );

        expect(payload.net).to.equal('h2');
        expect(payload.path).to.equal('/h2');
        expect(payload.host).to.equal('h2.example.com');
    });

    it('produces URI VLESS h2 links using share-link http transport type', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI H2',
            server: 'vless-h2.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            udp: true,
            'packet-encoding': '',
            network: 'h2',
            _h2: true,
            'h2-opts': {
                path: '/h2',
                host: ['h2.example.com'],
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-h2.example.com:443?security=tls&type=http&path=%2Fh2&host=h2.example.com&packetEncoding=none&h2=1#URI%20H2`,
        );
    });

    it('produces URI VLESS xhttp links with mihomo transport mode', function () {
        const extra = JSON.stringify({
            noGRPCHeader: true,
            xPaddingBytes: '64-128',
            sessionIDTable: 'Base62',
            sessionIDLength: 16,
        });
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP',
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
                'session-table': 'Base62',
                'session-length': 16,
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                extra,
            )}#URI%20XHTTP`,
        );
    });

    it('round-trips Mihomo XHTTP receive windows through URI and V2Ray', function () {
        const field = 'max-receive-buffer-per-stream';
        const yaml = `
proxies:
  - name: XHTTP Receive Window
    type: vless
    server: xhttp.example.com
    port: 443
    uuid: ${UUID}
    tls: true
    network: xhttp
    xhttp-opts:
      mode: stream-up
      ${field}: 8388608
      download-settings:
        server: download.example.com
`;
        for (const downloadWindow of [0, 2147483647, undefined]) {
            const input =
                downloadWindow == null
                    ? yaml
                    : `${yaml}        ${field}: ${downloadWindow}\n`;
            const [proxy] = ProxyUtils.parse(input);

            for (const platform of ['URI', 'V2Ray']) {
                const output = produceExternal(platform, proxy);
                const link =
                    platform === 'V2Ray' ? Base64.decode(output) : output;
                const extra = JSON.parse(
                    new URL(link).searchParams.get('extra'),
                );
                expect(extra.maxReceiveBufferPerStream).to.equal(8388608);
                expect(
                    extra.downloadSettings.xhttpSettings
                        .maxReceiveBufferPerStream,
                ).to.equal(downloadWindow);

                const [reparsed] = ProxyUtils.parse(output);
                expect(reparsed).to.not.have.property('_extra_unsupported');
                const {
                    proxies: [mihomo],
                } = loadProducedYaml('Mihomo', reparsed);
                const options = mihomo['xhttp-opts'];
                expect(options[field]).to.equal(8388608);
                expect(options['download-settings'][field]).to.equal(
                    downloadWindow,
                );
            }
        }
    });

    it('produces URI VLESS xhttp links with explicit empty session table strings', function () {
        const extra = JSON.stringify({
            sessionIDTable: '',
        });
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Empty Session Table',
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
                'session-table': '',
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                extra,
            )}#URI%20XHTTP%20Empty%20Session%20Table`,
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(reparsed[0]['xhttp-opts']?.['session-table']).to.equal('');
        expect(reparsed[0]).to.not.have.property('_extra_unsupported');
    });

    it('preserves _extra_unsupported without letting it override structured xhttp fields when producing URI VLESS links', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Unsupported Extra',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            _extra_unsupported: {
                customField: 'keep-me',
                sessionIDTable: 'stale-table',
                downloadSettings: {
                    sockopt: {
                        mark: 255,
                    },
                    address: 'old.example.com',
                    xhttpSettings: {
                        sessionIDLength: '1-2',
                    },
                },
            },
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'no-grpc-header': true,
                'session-table': 'Base62',
                'session-length': '16-32',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    path: '/download',
                    host: 'download-host.example.com',
                    'session-table': 'abcXYZ012',
                    'session-length': '8-12',
                },
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.customField).to.equal('keep-me');
        expect(extra.noGRPCHeader).to.equal(true);
        expect(extra.sessionIDTable).to.equal('Base62');
        expect(extra.sessionIDLength).to.equal('16-32');
        expect(extra.downloadSettings?.address).to.equal(
            'download.example.com',
        );
        expect(extra.downloadSettings?.port).to.equal(8443);
        expect(extra.downloadSettings?.network).to.equal('xhttp');
        expect(extra.downloadSettings?.security).to.equal('tls');
        expect(extra.downloadSettings?.sockopt).to.deep.equal({
            mark: 255,
        });
        expect(extra.downloadSettings?.xhttpSettings?.path).to.equal(
            '/download',
        );
        expect(extra.downloadSettings?.xhttpSettings?.host).to.equal(
            'download-host.example.com',
        );
        expect(extra.downloadSettings?.xhttpSettings?.sessionIDTable).to.equal(
            'abcXYZ012',
        );
        expect(extra.downloadSettings?.xhttpSettings?.sessionIDLength).to.equal(
            '8-12',
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.server,
        ).to.equal('download.example.com');
        expect(reparsed[0]['xhttp-opts']?.['session-table']).to.equal('Base62');
        expect(reparsed[0]['xhttp-opts']?.['session-length']).to.equal('16-32');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.['session-table'],
        ).to.equal('abcXYZ012');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'session-length'
            ],
        ).to.equal('8-12');
        expect(reparsed[0]._extra_unsupported).to.deep.equal({
            customField: 'keep-me',
            downloadSettings: {
                sockopt: {
                    mark: 255,
                },
            },
        });
    });

    it('uses string _extra as the final xhttp URI extra without rebuilding it', function () {
        const rawExtra = JSON.stringify({
            customField: 'keep-me',
            scMinPostsIntervalMs: '0-300',
            sessionIDTable: 'raw-table',
            sessionIDLength: '8-12',
        });
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Raw Extra String',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            _extra: rawExtra,
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'sc-min-posts-interval-ms': 300,
                'session-table': 'structured-table',
                'session-length': '16-32',
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        expect(decodeURIComponent(encodedExtra)).to.equal(rawExtra);

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(
            reparsed[0]['xhttp-opts']?.['sc-min-posts-interval-ms'],
        ).to.equal('0-300');
        expect(reparsed[0]['xhttp-opts']?.['session-table']).to.equal(
            'raw-table',
        );
        expect(reparsed[0]['xhttp-opts']?.['session-length']).to.equal('8-12');
    });

    it('stringifies plain-object _extra before using it as the final xhttp URI extra', function () {
        const rawExtra = {
            customField: 'keep-me',
            scMinPostsIntervalMs: '0-300',
        };
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Raw Extra Object',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            _extra: rawExtra,
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'sc-min-posts-interval-ms': 300,
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        expect(JSON.parse(decodeURIComponent(encodedExtra))).to.deep.equal(
            rawExtra,
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(
            reparsed[0]['xhttp-opts']?.['sc-min-posts-interval-ms'],
        ).to.equal('0-300');
    });

    it('prefers explicit _extra over _extra_unsupported when both are present', function () {
        const rawExtra = JSON.stringify({
            customField: 'raw-wins',
            scMinPostsIntervalMs: '0-300',
        });
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Raw Extra Wins',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            _extra: rawExtra,
            _extra_unsupported: {
                customField: 'stale-sidecar',
                downloadSettings: {
                    sockopt: {
                        mark: 255,
                    },
                },
            },
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'sc-min-posts-interval-ms': 300,
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                },
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        expect(decodeURIComponent(encodedExtra)).to.equal(rawExtra);

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(
            reparsed[0]['xhttp-opts']?.['sc-min-posts-interval-ms'],
        ).to.equal('0-300');
        expect(reparsed[0]._extra_unsupported).to.deep.equal({
            customField: 'raw-wins',
        });
    });

    it('keeps structured xhttp scalar normalization even if _extra_unsupported carries conflicting raw fields', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Unsupported Extra Scalars',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            _extra_unsupported: {
                customField: 'keep-me',
                scMaxEachPostBytes: '000-1000000',
                scMinPostsIntervalMs: '0300',
                uplinkChunkSize: '00064 - 00128',
                downloadSettings: {
                    xhttpSettings: {
                        scMaxEachPostBytes: '000-1000000',
                        scMinPostsIntervalMs: '000-300',
                        uplinkChunkSize: '00048',
                    },
                },
            },
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'sc-max-each-post-bytes': 1000000,
                'sc-min-posts-interval-ms': 300,
                'uplink-chunk-size': '00064 - 00128',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    'sc-max-each-post-bytes': 1000000,
                    'sc-min-posts-interval-ms': 300,
                    'uplink-chunk-size': '00048',
                },
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.customField).to.equal('keep-me');
        expect(extra.scMaxEachPostBytes).to.equal(1000000);
        expect(extra.scMinPostsIntervalMs).to.equal(300);
        expect(extra.uplinkChunkSize).to.equal('64-128');
        expect(
            extra.downloadSettings?.xhttpSettings?.scMaxEachPostBytes,
        ).to.equal(1000000);
        expect(
            extra.downloadSettings?.xhttpSettings?.scMinPostsIntervalMs,
        ).to.equal(300);
        expect(extra.downloadSettings?.xhttpSettings?.uplinkChunkSize).to.equal(
            48,
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(reparsed[0]['xhttp-opts']?.['sc-max-each-post-bytes']).to.equal(
            1000000,
        );
        expect(
            reparsed[0]['xhttp-opts']?.['sc-min-posts-interval-ms'],
        ).to.equal(300);
        expect(reparsed[0]['xhttp-opts']?.['uplink-chunk-size']).to.equal(
            '64-128',
        );
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'uplink-chunk-size'
            ],
        ).to.equal(48);
        expect(reparsed[0]._extra_unsupported).to.deep.equal({
            customField: 'keep-me',
        });
    });

    it('round-trips unsupported xhttp extra sidecar values without dropping them', function () {
        const rawExtra = JSON.stringify({
            uplinkChunkSize: 'fast',
            xmux: {
                hKeepAlivePeriod: '9007199254740993',
            },
            downloadSettings: {
                address: 'download.example.com',
                port: 8443,
                security: 'tls',
                tlsSettings: {
                    alpn: ['h2', { foo: 1 }],
                },
                xhttpSettings: {
                    path: '/download',
                },
            },
        });
        const [parsed] = ProxyUtils.parse(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                rawExtra,
            )}#URI%20XHTTP%20Unsupported%20Roundtrip`,
        );
        const output = produceExternal('URI', parsed);

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.uplinkChunkSize).to.equal('fast');
        expect(extra.xmux).to.deep.equal({
            hKeepAlivePeriod: '9007199254740993',
        });
        expect(extra.downloadSettings?.address).to.equal(
            'download.example.com',
        );
        expect(extra.downloadSettings?.port).to.equal(8443);
        expect(extra.downloadSettings?.network).to.equal('xhttp');
        expect(extra.downloadSettings?.security).to.equal('tls');
        expect(extra.downloadSettings?.tlsSettings?.alpn).to.deep.equal([
            'h2',
            { foo: 1 },
        ]);
        expect(extra.downloadSettings?.xhttpSettings?.path).to.equal(
            '/download',
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.network,
        ).to.equal('xhttp');
        expect(reparsed[0]).to.have.property('_extra_unsupported');
        expect(reparsed[0]._extra_unsupported).to.deep.equal({
            uplinkChunkSize: 'fast',
            xmux: {
                hKeepAlivePeriod: '9007199254740993',
            },
            downloadSettings: {
                tlsSettings: {
                    alpn: ['h2', { foo: 1 }],
                },
            },
        });
    });

    it('round-trips unsupported-only nested download settings with structured xhttp network', function () {
        const rawExtra = JSON.stringify({
            downloadSettings: {
                network: 'xhttp',
                sockopt: {
                    mark: 255,
                },
            },
        });
        const [parsed] = ProxyUtils.parse(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                rawExtra,
            )}#URI%20XHTTP%20Download%20Unsupported%20Only`,
        );
        expect(parsed['xhttp-opts']?.['download-settings']).to.deep.equal({
            network: 'xhttp',
        });
        expect(parsed._extra_unsupported).to.deep.equal({
            downloadSettings: {
                sockopt: {
                    mark: 255,
                },
            },
        });

        const output = produceExternal('URI', parsed);
        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.downloadSettings).to.deep.equal({
            network: 'xhttp',
            xhttpSettings: {
                path: '/xhttp',
                host: 'cdn.example.com',
                mode: 'stream-up',
            },
            sockopt: {
                mark: 255,
            },
        });

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(reparsed[0]['xhttp-opts']?.['download-settings']).to.deep.equal({
            network: 'xhttp',
            path: '/xhttp',
            host: 'cdn.example.com',
            mode: 'stream-up',
        });
        expect(reparsed[0]._extra_unsupported).to.deep.equal({
            downloadSettings: {
                sockopt: {
                    mark: 255,
                },
            },
        });
    });

    it('keeps structured nested xhttp network out of mixed download settings sidecars', function () {
        const rawExtra = JSON.stringify({
            downloadSettings: {
                address: 'download.example.com',
                network: 'xhttp',
                port: 8443,
                security: 'tls',
                xhttpSettings: {
                    path: '/download',
                },
                sockopt: {
                    mark: 255,
                },
            },
        });
        const [parsed] = ProxyUtils.parse(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                rawExtra,
            )}#URI%20XHTTP%20Download%20Mixed%20Sidecar`,
        );

        expect(parsed['xhttp-opts']?.['download-settings']).to.deep.equal({
            network: 'xhttp',
            server: 'download.example.com',
            port: 8443,
            tls: true,
            path: '/download',
        });
        expect(parsed._extra_unsupported).to.deep.equal({
            downloadSettings: {
                sockopt: {
                    mark: 255,
                },
            },
        });

        delete parsed['xhttp-opts']['download-settings'];

        const output = produceExternal('URI', parsed);
        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.downloadSettings).to.deep.equal({
            sockopt: {
                mark: 255,
            },
        });
    });

    it('round-trips invalid xhttp extra strings through _extra', function () {
        const rawExtra = '{bad';
        const [parsed] = ProxyUtils.parse(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                rawExtra,
            )}#URI%20XHTTP%20Invalid%20Extra`,
        );

        expect(parsed._extra).to.equal(rawExtra);

        const output = produceExternal('URI', parsed);
        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        expect(decodeURIComponent(encodedExtra)).to.equal(rawExtra);
    });

    it('normalizes structured xhttp xmux values when producing URI VLESS links', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP XMUX',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'reuse-settings': {
                    'max-connections': '+0008',
                    'max-concurrency': '0008-0016',
                    'h-keep-alive-period': '+15',
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    path: '/download',
                    'reuse-settings': {
                        'h-max-request-times': '+0004-0008',
                        'h-keep-alive-period': -1,
                    },
                },
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.xmux).to.deep.equal({
            maxConnections: '8',
            maxConcurrency: '8-16',
            hKeepAlivePeriod: 15,
        });
        expect(
            extra.downloadSettings?.xhttpSettings?.extra?.xmux,
        ).to.deep.equal({
            hMaxRequestTimes: '4-8',
            hKeepAlivePeriod: -1,
        });

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(reparsed[0]['xhttp-opts']?.['reuse-settings']).to.deep.equal({
            'max-connections': '8',
            'max-concurrency': '8-16',
            'h-keep-alive-period': 15,
        });
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'reuse-settings'
            ],
        ).to.deep.equal({
            'h-max-request-times': '4-8',
            'h-keep-alive-period': -1,
        });
    });

    it('produces URI VLESS xhttp links with structured scMinPostsIntervalMs', function () {
        const extra = JSON.stringify({
            noGRPCHeader: true,
            xPaddingBytes: '64-128',
            scMaxEachPostBytes: 1000000,
            scMinPostsIntervalMs: 300,
            xmux: {
                maxConnections: '8',
            },
        });
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Min Interval',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'no-grpc-header': true,
                'x-padding-bytes': '64-128',
                'sc-max-each-post-bytes': 1000000,
                'sc-min-posts-interval-ms': 300,
                'reuse-settings': {
                    'max-connections': '8',
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                extra,
            )}#URI%20XHTTP%20Min%20Interval`,
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(
            reparsed[0]['xhttp-opts']?.['sc-min-posts-interval-ms'],
        ).to.equal(300);
    });

    it('produces URI VLESS xhttp links with extended structured extra fields', function () {
        const extra = JSON.stringify({
            headers: {
                'X-Test': 'demo',
            },
            noGRPCHeader: true,
            xPaddingBytes: '64-128',
            xPaddingObfsMode: true,
            xPaddingKey: 'x_padding',
            xPaddingHeader: 'Referer',
            xPaddingPlacement: 'header',
            xPaddingMethod: 'tokenish',
            uplinkHTTPMethod: 'PUT',
            sessionIDPlacement: 'query',
            sessionIDKey: 'x_session_id',
            seqPlacement: 'header',
            seqKey: 'X-Seq',
            uplinkDataPlacement: 'header',
            uplinkDataKey: 'X-Data',
            uplinkChunkSize: '64-128',
            xmux: {
                maxConcurrency: '16-32',
                hKeepAlivePeriod: 15,
            },
            downloadSettings: {
                address: 'download.example.com',
                network: 'xhttp',
                port: 8443,
                security: 'tls',
                tlsSettings: {
                    serverName: 'download-sni.example.com',
                    fingerprint: 'chrome',
                    allowInsecure: true,
                    alpn: ['h2'],
                    echConfigList: 'ECHCONFIG',
                },
                xhttpSettings: {
                    path: '/download',
                    host: 'download-host.example.com',
                    mode: 'stream-up',
                    headers: {
                        'X-Download': '1',
                    },
                    noGRPCHeader: true,
                    xPaddingBytes: '16-32',
                    xPaddingObfsMode: true,
                    xPaddingKey: 'x_padding_dl',
                    xPaddingHeader: 'Cookie',
                    xPaddingPlacement: 'query',
                    xPaddingMethod: 'repeat-x',
                    uplinkHTTPMethod: 'PATCH',
                    sessionIDPlacement: 'header',
                    sessionIDKey: 'X-Session',
                    seqPlacement: 'query',
                    seqKey: 'x_seq',
                    uplinkDataPlacement: 'cookie',
                    uplinkDataKey: 'x_data',
                    uplinkChunkSize: 48,
                    extra: {
                        xmux: {
                            maxConcurrency: '8-16',
                            hKeepAlivePeriod: -1,
                        },
                    },
                },
            },
        });
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Extended',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                    'X-Test': 'demo',
                },
                'no-grpc-header': true,
                'x-padding-bytes': '64-128',
                'x-padding-obfs-mode': true,
                'x-padding-key': 'x_padding',
                'x-padding-header': 'Referer',
                'x-padding-placement': 'header',
                'x-padding-method': 'tokenish',
                'uplink-http-method': 'PUT',
                'session-placement': 'query',
                'session-key': 'x_session_id',
                'seq-placement': 'header',
                'seq-key': 'X-Seq',
                'uplink-data-placement': 'header',
                'uplink-data-key': 'X-Data',
                'uplink-chunk-size': '64-128',
                'reuse-settings': {
                    'max-concurrency': '16-32',
                    'h-keep-alive-period': 15,
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    servername: 'download-sni.example.com',
                    'client-fingerprint': 'chrome',
                    'skip-cert-verify': true,
                    alpn: ['h2'],
                    'ech-opts': {
                        enable: true,
                        config: 'ECHCONFIG',
                    },
                    path: '/download',
                    host: 'download-host.example.com',
                    headers: {
                        'X-Download': '1',
                    },
                    'no-grpc-header': true,
                    'x-padding-bytes': '16-32',
                    'x-padding-obfs-mode': true,
                    'x-padding-key': 'x_padding_dl',
                    'x-padding-header': 'Cookie',
                    'x-padding-placement': 'query',
                    'x-padding-method': 'repeat-x',
                    'uplink-http-method': 'PATCH',
                    'session-placement': 'header',
                    'session-key': 'X-Session',
                    'seq-placement': 'query',
                    'seq-key': 'x_seq',
                    'uplink-data-placement': 'cookie',
                    'uplink-data-key': 'x_data',
                    'uplink-chunk-size': 48,
                    'reuse-settings': {
                        'max-concurrency': '8-16',
                        'h-keep-alive-period': -1,
                    },
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                extra,
            )}#URI%20XHTTP%20Extended`,
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(reparsed[0]['xhttp-opts']?.headers?.['X-Test']).to.equal('demo');
        expect(
            reparsed[0]['xhttp-opts']?.['reuse-settings']?.[
                'h-keep-alive-period'
            ],
        ).to.equal(15);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.headers?.[
                'X-Download'
            ],
        ).to.equal('1');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'uplink-chunk-size'
            ],
        ).to.equal(48);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'reuse-settings'
            ]?.['h-keep-alive-period'],
        ).to.equal(-1);
    });

    it('normalizes Mihomo leading-zero structured xhttp values when producing URI VLESS links', function () {
        const extra = JSON.stringify({
            scMaxEachPostBytes: '1-1000000',
            scMinPostsIntervalMs: 300,
            downloadSettings: {
                address: 'download.example.com',
                network: 'xhttp',
                port: 8443,
                security: 'tls',
                xhttpSettings: {
                    path: '/download',
                    host: 'download-host.example.com',
                    mode: 'stream-up',
                    scMaxEachPostBytes: '1-1000000',
                    scMinPostsIntervalMs: '0-300',
                },
            },
        });
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Leading Zero Scalars',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'sc-max-each-post-bytes': '000001-1000000',
                'sc-min-posts-interval-ms': '0300',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    path: '/download',
                    host: 'download-host.example.com',
                    'sc-max-each-post-bytes': '000001-1000000',
                    'sc-min-posts-interval-ms': '000-300',
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                extra,
            )}#URI%20XHTTP%20Leading%20Zero%20Scalars`,
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(reparsed[0]['xhttp-opts']?.['sc-max-each-post-bytes']).to.equal(
            '1-1000000',
        );
        expect(
            reparsed[0]['xhttp-opts']?.['sc-min-posts-interval-ms'],
        ).to.equal(300);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'sc-max-each-post-bytes'
            ],
        ).to.equal('1-1000000');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'sc-min-posts-interval-ms'
            ],
        ).to.equal('0-300');
    });

    it('normalizes Mihomo explicit-plus structured xhttp values when producing URI VLESS links', function () {
        const extra = JSON.stringify({
            scMaxEachPostBytes: '500000-1000000',
            scMinPostsIntervalMs: 300,
            downloadSettings: {
                address: 'download.example.com',
                network: 'xhttp',
                port: 8443,
                security: 'tls',
                xhttpSettings: {
                    path: '/download',
                    host: 'download-host.example.com',
                    mode: 'stream-up',
                    scMaxEachPostBytes: '1-1000000',
                    scMinPostsIntervalMs: '0-300',
                },
            },
        });
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Explicit Plus Scalars',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'sc-max-each-post-bytes': '+500000-+1000000',
                'sc-min-posts-interval-ms': '+300',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    path: '/download',
                    host: 'download-host.example.com',
                    'sc-max-each-post-bytes': '+1-+1000000',
                    'sc-min-posts-interval-ms': '+0-+300',
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                extra,
            )}#URI%20XHTTP%20Explicit%20Plus%20Scalars`,
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(reparsed[0]['xhttp-opts']?.['sc-max-each-post-bytes']).to.equal(
            '500000-1000000',
        );
        expect(
            reparsed[0]['xhttp-opts']?.['sc-min-posts-interval-ms'],
        ).to.equal(300);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'sc-max-each-post-bytes'
            ],
        ).to.equal('1-1000000');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'sc-min-posts-interval-ms'
            ],
        ).to.equal('0-300');
    });

    it('produces URI VLESS xhttp links from structured download settings', function () {
        const extra = JSON.stringify({
            noGRPCHeader: true,
            xPaddingBytes: '64-128',
            xmux: {
                maxConnections: '8',
            },
            downloadSettings: {
                address: 'download.example.com',
                network: 'xhttp',
                port: 8443,
                security: 'tls',
                tlsSettings: {
                    serverName: 'download-sni.example.com',
                    fingerprint: 'chrome',
                    alpn: ['h2', 'http/1.1'],
                },
                xhttpSettings: {
                    path: '/download',
                    host: 'download-host.example.com',
                    mode: 'stream-up',
                    noGRPCHeader: true,
                    xPaddingBytes: '32-64',
                    scMaxEachPostBytes: 1000000,
                    scMinPostsIntervalMs: 300,
                    extra: {
                        xmux: {
                            maxConcurrency: '16-32',
                        },
                    },
                },
            },
        });
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Download',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'no-grpc-header': true,
                'x-padding-bytes': '64-128',
                'reuse-settings': {
                    'max-connections': '8',
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    servername: 'download-sni.example.com',
                    'client-fingerprint': 'chrome',
                    alpn: ['h2', 'http/1.1'],
                    path: '/download',
                    host: 'download-host.example.com',
                    'no-grpc-header': true,
                    'x-padding-bytes': '32-64',
                    'sc-max-each-post-bytes': 1000000,
                    'sc-min-posts-interval-ms': 300,
                    'reuse-settings': {
                        'max-concurrency': '16-32',
                    },
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                extra,
            )}#URI%20XHTTP%20Download`,
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'sc-max-each-post-bytes'
            ],
        ).to.equal(1000000);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'sc-min-posts-interval-ms'
            ],
        ).to.equal(300);
    });

    it('normalizes structured xhttp uplinkChunkSize values when producing URI VLESS links', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Uplink Chunk Size',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'uplink-chunk-size': '00064 - 00128',
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    path: '/download',
                    host: 'download-host.example.com',
                    'uplink-chunk-size': '00048',
                },
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.uplinkChunkSize).to.equal('64-128');
        expect(extra.downloadSettings?.xhttpSettings?.uplinkChunkSize).to.equal(
            48,
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(reparsed[0]['xhttp-opts']?.['uplink-chunk-size']).to.equal(
            '64-128',
        );
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'uplink-chunk-size'
            ],
        ).to.equal(48);
    });

    it('preserves reality download settings TLS extras when producing URI VLESS links', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Reality Download',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    servername: 'download-sni.example.com',
                    'client-fingerprint': 'chrome',
                    'skip-cert-verify': true,
                    alpn: ['h2', 'http/1.1'],
                    'ech-opts': {
                        enable: true,
                        config: 'ECHCONFIG',
                    },
                    'reality-opts': {
                        'public-key': 'pubkey',
                        'short-id': '08',
                    },
                    path: '/download',
                    host: 'download-host.example.com',
                },
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.downloadSettings?.network).to.equal('xhttp');
        expect(extra.downloadSettings?.security).to.equal('reality');
        expect(extra.downloadSettings?.tlsSettings).to.deep.equal({
            serverName: 'download-sni.example.com',
            fingerprint: 'chrome',
            allowInsecure: true,
            alpn: ['h2', 'http/1.1'],
            echConfigList: 'ECHCONFIG',
        });
        expect(extra.downloadSettings?.realitySettings).to.deep.equal({
            serverName: 'download-sni.example.com',
            fingerprint: 'chrome',
            publicKey: 'pubkey',
            shortId: '08',
        });

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.servername,
        ).to.equal('download-sni.example.com');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'client-fingerprint'
            ],
        ).to.equal('chrome');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'skip-cert-verify'
            ],
        ).to.equal(true);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.alpn,
        ).to.deep.equal(['h2', 'http/1.1']);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.['ech-opts']
                ?.config,
        ).to.equal('ECHCONFIG');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.['reality-opts'],
        ).to.deep.equal({
            'public-key': 'pubkey',
            'short-id': '08',
        });
    });

    it('produces nested xhttp download TLS ECH DNS fields from mihomo sidecar fields', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Nested ECH DNS',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    'ech-opts': {
                        enable: true,
                        _dns: 'https://1.1.1.1/dns-query',
                        'query-server-name': 'download-ech.example.com',
                        '_force-query': 'full',
                        _sockopt: {
                            mark: 255,
                        },
                    },
                    path: '/download',
                    host: 'download-host.example.com',
                },
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.downloadSettings?.tlsSettings).to.deep.equal({
            echConfigList: 'download-ech.example.com+https://1.1.1.1/dns-query',
            echForceQuery: 'full',
            echSockopt: {
                mark: 255,
            },
        });

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.['ech-opts'],
        ).to.deep.equal({
            enable: true,
            _dns: 'https://1.1.1.1/dns-query',
            'query-server-name': 'download-ech.example.com',
            '_force-query': 'full',
            _sockopt: {
                mark: 255,
            },
        });
    });

    it('uses default ECH DNS and warns for nested xhttp download ECH query server name without DNS', function () {
        const { result: output, warnings } = captureWarns(() =>
            produceExternal('URI', {
                type: 'vless',
                name: 'URI XHTTP Nested ECH Default DNS',
                server: 'vless-xhttp.example.com',
                port: 443,
                uuid: UUID,
                tls: true,
                sni: 'sni.example.com',
                network: 'xhttp',
                'xhttp-opts': {
                    path: '/xhttp',
                    mode: 'stream-up',
                    headers: {
                        Host: 'cdn.example.com',
                    },
                    'download-settings': {
                        server: 'download.example.com',
                        port: 8443,
                        tls: true,
                        'ech-opts': {
                            enable: true,
                            'query-server-name': 'download-ech.example.com',
                            '_force-query': 'half',
                        },
                        path: '/download',
                    },
                },
            }),
        );

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.downloadSettings?.tlsSettings).to.deep.equal({
            echConfigList:
                'download-ech.example.com+https://dns.alidns.com/dns-query',
            echForceQuery: 'half',
        });
        expect(warnings).to.have.length(1);
        expect(warnings[0]).to.include('https://dns.alidns.com/dns-query');
        expect(warnings[0]).to.include(
            'xhttp-opts.download-settings.ech-opts._dns',
        );
    });

    it('omits nested xhttp download TLS ECH extras without an ECH config list', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Nested ECH Sidecar Only',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    'ech-opts': {
                        enable: true,
                        '_force-query': 'full',
                        _sockopt: {
                            mark: 255,
                        },
                    },
                    path: '/download',
                },
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.downloadSettings?.security).to.equal('tls');
        expect(extra.downloadSettings).to.not.have.property('tlsSettings');
    });

    it('drops unsupported nested xhttp download TLS ECH force query values', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Nested ECH Invalid Force Query',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    'ech-opts': {
                        enable: true,
                        _dns: 'https://1.1.1.1/dns-query',
                        '_force-query': 'invalid',
                        _sockopt: {
                            mark: 255,
                        },
                    },
                    path: '/download',
                },
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.downloadSettings?.tlsSettings).to.deep.equal({
            echConfigList: 'https://1.1.1.1/dns-query',
            echSockopt: {
                mark: 255,
            },
        });
    });

    it('skips URI VLESS exports when nested reality download settings are missing public keys', function () {
        const rawExtra = JSON.stringify({
            downloadSettings: {
                address: 'download.example.com',
                network: 'xhttp',
                port: 8443,
                security: 'reality',
                xhttpSettings: {
                    path: '/download',
                },
            },
        });
        const parsed = ProxyUtils.parse(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                rawExtra,
            )}#URI%20XHTTP%20Invalid%20Reality%20Download`,
        );

        expect(parsed).to.have.length(1);
        expect(
            parsed[0]['xhttp-opts']?.['download-settings']?.['reality-opts'],
        ).to.deep.equal({});

        const output = ProxyUtils.produce(parsed, 'URI', 'external');
        expect(output).to.equal('');
    });

    it('skips URI VLESS exports when outer reality is valid but nested download reality is missing public keys', function () {
        const rawExtra = JSON.stringify({
            downloadSettings: {
                address: 'download.example.com',
                network: 'xhttp',
                port: 8443,
                security: 'reality',
                xhttpSettings: {
                    path: '/download',
                },
            },
        });
        const parsed = ProxyUtils.parse(
            `vless://${UUID}@vless-xhttp.example.com:443?security=reality&pbk=outer-pub&sid=01&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                rawExtra,
            )}#URI%20XHTTP%20Mixed%20Reality`,
        );

        expect(parsed).to.have.length(1);
        expect(parsed[0]['reality-opts']).to.deep.equal({
            'public-key': 'outer-pub',
            'short-id': '01',
        });
        expect(
            parsed[0]['xhttp-opts']?.['download-settings']?.['reality-opts'],
        ).to.deep.equal({});

        const output = ProxyUtils.produce(parsed, 'URI', 'external');
        expect(output).to.equal('');
    });

    it('skips URI VLESS exports when xhttp stream-one is combined with download-settings', function () {
        const rawExtra = JSON.stringify({
            downloadSettings: {
                address: 'download.example.com',
                network: 'xhttp',
                port: 8443,
                security: 'tls',
                xhttpSettings: {
                    path: '/download',
                },
            },
        });
        const parsed = ProxyUtils.parse(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-one&extra=${encodeURIComponent(
                rawExtra,
            )}#URI%20XHTTP%20Stream%20One%20Download`,
        );

        expect(parsed).to.have.length(1);
        expect(parsed[0]['xhttp-opts']?.mode).to.equal('stream-one');
        expect(parsed[0]['xhttp-opts']?.['download-settings']).to.deep.include({
            server: 'download.example.com',
            port: 8443,
            tls: true,
        });

        const output = ProxyUtils.produce(parsed, 'URI', 'external');
        expect(output).to.equal('');
    });

    it('uses nested download Host header when producing URI VLESS links', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Download Host Header',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    path: '/download',
                    headers: {
                        Host: 'download-host.example.com',
                        'X-Download': '1',
                    },
                },
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.downloadSettings?.xhttpSettings?.host).to.equal(
            'download-host.example.com',
        );
        expect(extra.downloadSettings?.xhttpSettings?.headers).to.deep.equal({
            'X-Download': '1',
        });

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(reparsed[0]['xhttp-opts']?.['download-settings']?.host).to.equal(
            'download-host.example.com',
        );
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.headers,
        ).to.deep.equal({
            'X-Download': '1',
        });
    });

    it('prefers explicit nested download host over nested download Host header when producing URI VLESS links', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Download Host Precedence',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    path: '/download',
                    host: 'download-host.example.com',
                    headers: {
                        Host: 'ignored-header.example.com',
                        'X-Download': '1',
                    },
                },
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.downloadSettings?.xhttpSettings?.host).to.equal(
            'download-host.example.com',
        );
        expect(extra.downloadSettings?.xhttpSettings?.headers).to.deep.equal({
            'X-Download': '1',
        });

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(reparsed[0]['xhttp-opts']?.['download-settings']?.host).to.equal(
            'download-host.example.com',
        );
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.headers,
        ).to.deep.equal({
            'X-Download': '1',
        });
    });

    it('preserves empty xhttp header values when round-tripping URI VLESS links', function () {
        const extra = JSON.stringify({
            headers: {
                'X-Empty': '',
                'X-Value': '1',
            },
            noGRPCHeader: false,
            xPaddingObfsMode: false,
            downloadSettings: {
                network: 'xhttp',
                xhttpSettings: {
                    path: '/download',
                    headers: {
                        'X-Download-Empty': '',
                        'X-Download': '1',
                    },
                    noGRPCHeader: false,
                    xPaddingObfsMode: false,
                },
            },
        });
        const input = `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&extra=${encodeURIComponent(
            extra,
        )}#URI%20XHTTP%20Empty%20Headers`;

        const parsed = ProxyUtils.parse(input);
        expect(parsed, input).to.have.length(1);
        expect(parsed[0]['xhttp-opts']?.headers).to.deep.equal({
            'X-Empty': '',
            'X-Value': '1',
        });
        expect(
            parsed[0]['xhttp-opts']?.['download-settings']?.headers,
        ).to.deep.equal({
            'X-Download-Empty': '',
            'X-Download': '1',
        });

        const output = produceExternal('URI', parsed[0]);
        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const reparsedExtra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(reparsedExtra.headers).to.deep.equal({
            'X-Empty': '',
            'X-Value': '1',
        });
        expect(reparsedExtra.noGRPCHeader).to.equal(false);
        expect(reparsedExtra.xPaddingObfsMode).to.equal(false);
        expect(
            reparsedExtra.downloadSettings?.xhttpSettings?.headers,
        ).to.deep.equal({
            'X-Download-Empty': '',
            'X-Download': '1',
        });
        expect(
            reparsedExtra.downloadSettings?.xhttpSettings?.noGRPCHeader,
        ).to.equal(false);
        expect(
            reparsedExtra.downloadSettings?.xhttpSettings?.xPaddingObfsMode,
        ).to.equal(false);

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(reparsed[0]['xhttp-opts']?.headers).to.deep.equal({
            'X-Empty': '',
            'X-Value': '1',
        });
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.headers,
        ).to.deep.equal({
            'X-Download-Empty': '',
            'X-Download': '1',
        });
    });

    it('normalizes structured xhttp range-form scalars when producing URI VLESS links', function () {
        const extra = JSON.stringify({
            noGRPCHeader: true,
            xPaddingBytes: '64-128',
            sessionIDTable: 'Base62',
            sessionIDLength: '16-32',
            scMaxEachPostBytes: '1-1000000',
            scMinPostsIntervalMs: '0-300',
            xmux: {
                maxConnections: '8',
            },
            downloadSettings: {
                address: 'download.example.com',
                network: 'xhttp',
                port: 8443,
                security: 'tls',
                xhttpSettings: {
                    path: '/download',
                    host: 'download-host.example.com',
                    mode: 'stream-up',
                    sessionIDTable: 'abcXYZ012',
                    sessionIDLength: '8-12',
                    scMaxEachPostBytes: '500000-1000000',
                    scMinPostsIntervalMs: '0-300',
                    extra: {
                        xmux: {
                            maxConcurrency: '16-32',
                        },
                    },
                },
            },
        });
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Range Scalars',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'no-grpc-header': true,
                'x-padding-bytes': '64-128',
                'session-table': 'Base62',
                'session-length': '16-32',
                'sc-max-each-post-bytes': '1-1000000',
                'sc-min-posts-interval-ms': '0-300',
                'reuse-settings': {
                    'max-connections': '8',
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    path: '/download',
                    host: 'download-host.example.com',
                    'session-table': 'abcXYZ012',
                    'session-length': '8-12',
                    'sc-max-each-post-bytes': '500000 - 1000000',
                    'sc-min-posts-interval-ms': '0 - 300',
                    'reuse-settings': {
                        'max-concurrency': '16-32',
                    },
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                extra,
            )}#URI%20XHTTP%20Range%20Scalars`,
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(reparsed[0]['xhttp-opts']?.['sc-max-each-post-bytes']).to.equal(
            '1-1000000',
        );
        expect(
            reparsed[0]['xhttp-opts']?.['sc-min-posts-interval-ms'],
        ).to.equal('0-300');
        expect(reparsed[0]['xhttp-opts']?.['session-table']).to.equal('Base62');
        expect(reparsed[0]['xhttp-opts']?.['session-length']).to.equal('16-32');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'sc-max-each-post-bytes'
            ],
        ).to.equal('500000-1000000');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'sc-min-posts-interval-ms'
            ],
        ).to.equal('0-300');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.['session-table'],
        ).to.equal('abcXYZ012');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings']?.[
                'session-length'
            ],
        ).to.equal('8-12');
    });

    it('does not truncate malformed nested download port strings when producing URI VLESS links', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Invalid Download Port',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: '8443foo',
                    tls: true,
                    path: '/download',
                },
            },
        });

        const [, encodedExtra] = output.match(/[?&]extra=([^#]+)/);
        const extra = JSON.parse(decodeURIComponent(encodedExtra));
        expect(extra.downloadSettings).to.not.have.property('port');
        expect(extra.downloadSettings).to.deep.equal({
            address: 'download.example.com',
            network: 'xhttp',
            security: 'tls',
            xhttpSettings: {
                path: '/download',
                host: 'cdn.example.com',
                mode: 'stream-up',
            },
        });

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings'],
        ).to.not.have.property('port');
        expect(reparsed[0]['xhttp-opts']?.['download-settings']).to.deep.equal({
            server: 'download.example.com',
            network: 'xhttp',
            tls: true,
            path: '/download',
            host: 'cdn.example.com',
            mode: 'stream-up',
        });
    });

    it('drops invalid structured xhttp scalars when producing URI VLESS links', function () {
        const extra = JSON.stringify({
            noGRPCHeader: true,
            xPaddingBytes: '64-128',
            xmux: {
                maxConnections: '8',
            },
            downloadSettings: {
                address: 'download.example.com',
                network: 'xhttp',
                port: 8443,
                security: 'tls',
                xhttpSettings: {
                    path: '/download',
                    host: 'download-host.example.com',
                    mode: 'stream-up',
                    noGRPCHeader: true,
                    xPaddingBytes: '32-64',
                    extra: {
                        xmux: {
                            maxConcurrency: '16-32',
                        },
                    },
                },
            },
        });
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Invalid Scalars',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'no-grpc-header': true,
                'x-padding-bytes': '64-128',
                'sc-max-each-post-bytes': '9007199254740993',
                'sc-min-posts-interval-ms': 0,
                'session-length': '0-32',
                'uplink-chunk-size': '64-fast',
                'reuse-settings': {
                    'max-connections': '8',
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    path: '/download',
                    host: 'download-host.example.com',
                    'no-grpc-header': true,
                    'x-padding-bytes': '32-64',
                    'sc-max-each-post-bytes': '1-9007199254740993',
                    'sc-min-posts-interval-ms': 'fast',
                    'session-length': 0,
                    'uplink-chunk-size': 'fast',
                    'reuse-settings': {
                        'max-concurrency': '16-32',
                    },
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                extra,
            )}#URI%20XHTTP%20Invalid%20Scalars`,
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(reparsed[0]['xhttp-opts']).to.not.have.property(
            'sc-max-each-post-bytes',
        );
        expect(reparsed[0]['xhttp-opts']).to.not.have.property(
            'sc-min-posts-interval-ms',
        );
        expect(reparsed[0]['xhttp-opts']).to.not.have.property(
            'uplink-chunk-size',
        );
        expect(reparsed[0]['xhttp-opts']).to.not.have.property(
            'session-length',
        );
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings'],
        ).to.not.have.property('sc-max-each-post-bytes');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings'],
        ).to.not.have.property('sc-min-posts-interval-ms');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings'],
        ).to.not.have.property('uplink-chunk-size');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings'],
        ).to.not.have.property('session-length');
    });

    it('omits top-level URI xhttp extra when only invalid structured scalars remain', function () {
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Invalid Scalars Only',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'sc-max-each-post-bytes': '9007199254740993',
                'sc-min-posts-interval-ms': 0,
                'session-table': 123,
                'session-length': '0-32',
                'uplink-chunk-size': 'fast',
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up#URI%20XHTTP%20Invalid%20Scalars%20Only`,
        );
        expect(output).to.not.include('&extra=');
    });

    it('omits nested xhttp download settings when only invalid structured scalars remain', function () {
        const extra = JSON.stringify({
            downloadSettings: {
                address: 'download.example.com',
                network: 'xhttp',
                port: 8443,
                security: 'tls',
                xhttpSettings: {
                    path: '/xhttp',
                    host: 'cdn.example.com',
                    mode: 'stream-up',
                },
            },
        });
        const output = produceExternal('URI', {
            type: 'vless',
            name: 'URI XHTTP Invalid Download Scalars Only',
            server: 'vless-xhttp.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            network: 'xhttp',
            'xhttp-opts': {
                path: '/xhttp',
                mode: 'stream-up',
                headers: {
                    Host: 'cdn.example.com',
                },
                'download-settings': {
                    server: 'download.example.com',
                    port: 8443,
                    tls: true,
                    'sc-max-each-post-bytes': '1-9007199254740993',
                    'sc-min-posts-interval-ms': 'fast',
                    'session-table': false,
                    'session-length': 0,
                    'uplink-chunk-size': 'fast',
                },
            },
        });

        expect(output).to.equal(
            `vless://${UUID}@vless-xhttp.example.com:443?security=tls&type=xhttp&path=%2Fxhttp&host=cdn.example.com&sni=sni.example.com&mode=stream-up&extra=${encodeURIComponent(
                extra,
            )}#URI%20XHTTP%20Invalid%20Download%20Scalars%20Only`,
        );

        const reparsed = ProxyUtils.parse(output);
        expect(reparsed, output).to.have.length(1);
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings'],
        ).to.not.have.property('sc-max-each-post-bytes');
        expect(
            reparsed[0]['xhttp-opts']?.['download-settings'],
        ).to.not.have.property('sc-min-posts-interval-ms');
        expect(reparsed[0]['xhttp-opts']?.['download-settings']?.path).to.equal(
            '/xhttp',
        );
        expect(reparsed[0]['xhttp-opts']?.['download-settings']?.host).to.equal(
            'cdn.example.com',
        );
    });

    it('produces URI Trojan websocket links with pcs from tls fingerprint', function () {
        const output = produceExternal('URI', {
            type: 'trojan',
            name: 'URI Trojan PCS',
            server: 'trojan.example.com',
            port: 443,
            password: 'secret',
            tls: true,
            sni: 'sni.example.com',
            'tls-fingerprint': 'fingerprint',
            network: 'ws',
            'ws-opts': {
                path: '/ws',
                headers: {
                    Host: 'cdn.example.com',
                },
            },
        });

        expect(output).to.equal(
            'trojan://secret@trojan.example.com:443?sni=sni.example.com&type=ws&path=%2Fws&host=cdn.example.com&pcs=fingerprint#URI%20Trojan%20PCS',
        );
    });

    it('percent-encodes the URI Trojan password', function () {
        const proxy = {
            type: 'trojan',
            name: 'URI Trojan Password',
            server: 'trojan.example.com',
            port: 443,
            password: 'p@ss:w/rd#1?',
            tls: true,
            sni: 'trojan.example.com',
        };
        const output = produceExternal('URI', proxy);

        expect(output).to.equal(
            'trojan://p%40ss%3Aw%2Frd%231%3F@trojan.example.com:443?sni=trojan.example.com#URI%20Trojan%20Password',
        );
        const [parsed] = ProxyUtils.parse(output);
        expect(parsed.server).to.equal('trojan.example.com');
        expect(parsed.password).to.equal('p@ss:w/rd#1?');
    });

    it('percent-encodes the URI AnyTLS password', function () {
        const output = produceExternal('URI', {
            type: 'anytls',
            name: 'URI AnyTLS Password',
            server: 'anytls.example.com',
            port: 443,
            password: 'p@ss:w/rd#1?',
            sni: 'anytls.example.com',
        });

        expect(
            output.startsWith(
                'anytls://p%40ss%3Aw%2Frd%231%3F@anytls.example.com:443?',
            ),
        ).to.equal(true);
        const [parsed] = ProxyUtils.parse(output);
        expect(parsed.server).to.equal('anytls.example.com');
        expect(parsed.password).to.equal('p@ss:w/rd#1?');
    });

    for (const password of ['p%40ss', 'p%ss']) {
        it(`round-trips the URI AnyTLS password ${password}`, function () {
            const output = produceExternal('URI', {
                type: 'anytls',
                name: 'URI AnyTLS Password',
                server: 'anytls.example.com',
                port: 443,
                password,
                sni: 'anytls.example.com',
            });

            const parsed = ProxyUtils.parse(output);
            expect(parsed).to.have.length(1);
            expect(parsed[0].password).to.equal(password);
        });
    }

    it('round-trips Mieru through URI and V2Ray exports', function () {
        const proxies = [
            {
                type: 'mieru',
                name: 'Mieru #1',
                server: '2001:db8::1',
                username: 'user:name',
                password: 'p@ss:w/rd#1?',
                'port-range': '8000-8002',
                transport: 'UDP',
                multiplexing: 'MULTIPLEXING_HIGH',
                'handshake-mode': 'HANDSHAKE_NO_WAIT',
                'traffic-pattern': 'CI+/AQ==',
            },
            {
                type: 'mieru',
                name: 'Mieru TCP',
                server: 'example.com',
                username: 'user',
                password: 'pass',
                port: 443,
            },
        ];
        const uri = produceExternal('URI', proxies);
        const v2ray = produceExternal('V2Ray', proxies);

        expect(uri.split('\n')).to.deep.equal([
            'mierus://user%3Aname:p%40ss%3Aw%2Frd%231%3F@[2001:db8::1]?port=8000-8002&protocol=UDP&profile=Mieru%20%231&multiplexing=MULTIPLEXING_HIGH&handshake-mode=HANDSHAKE_NO_WAIT&traffic-pattern=CI%2B%2FAQ%3D%3D',
            'mierus://user:pass@example.com?port=443&protocol=TCP&profile=Mieru%20TCP',
        ]);
        expect(Base64.decode(v2ray)).to.equal(uri);

        const parsed = ProxyUtils.parse(v2ray);
        expect(parsed).to.have.length(2);
        expectSubset(parsed[0], proxies[0]);
        expectSubset(parsed[1], { ...proxies[1], transport: 'TCP' });
    });

    it('keeps every h2 host in URI VMess links', function () {
        const output = produceExternal('URI', {
            type: 'vmess',
            name: 'URI VMess H2',
            server: 'vmess.example.com',
            port: 443,
            uuid: UUID,
            alterId: 0,
            cipher: 'auto',
            tls: true,
            network: 'h2',
            'h2-opts': {
                path: '/h2',
                host: ['a.example.com', 'b.example.com'],
            },
        });

        const json = JSON.parse(Base64.decode(output.replace('vmess://', '')));
        expect(json.host).to.equal('a.example.com,b.example.com');
        const [parsed] = ProxyUtils.parse(output);
        expect(parsed['h2-opts'].host).to.deep.equal([
            'a.example.com',
            'b.example.com',
        ]);
    });

    it('produces URI Trojan links with vcn from the sidecar', function () {
        const output = produceExternal('URI', {
            type: 'trojan',
            name: 'URI Trojan VCN',
            server: 'trojan.example.com',
            port: 443,
            password: 'secret',
            tls: true,
            sni: 'sni.example.com',
            'name-cert-verify': 'edited.example.com',
            _vcn: ['cert.example.com', 'backup.example.com'],
        });

        expect(output).to.equal(
            'trojan://secret@trojan.example.com:443?sni=sni.example.com&vcn=cert.example.com%2Cbackup.example.com#URI%20Trojan%20VCN',
        );
    });

    it('produces URI Trojan websocket links with early data metadata', function () {
        const output = produceExternal('URI', {
            type: 'trojan',
            name: 'URI Trojan WS Early',
            server: 'trojan.example.com',
            port: 443,
            password: 'secret',
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/ws?a=1&b=2',
                headers: {
                    Host: 'cdn.example.com',
                },
                'max-early-data': 2048,
                'early-data-header-name': 'Sec-WebSocket-Protocol',
            },
        });

        expect(output).to.equal(
            'trojan://secret@trojan.example.com:443?sni=trojan.example.com&type=ws&path=%2Fws%3Fa%3D1%26b%3D2%26ed%3D2048&host=cdn.example.com#URI%20Trojan%20WS%20Early',
        );

        const reparsed = ProxyUtils.parse(output)[0];
        expect(reparsed['ws-opts'].path).to.equal('/ws?a=1&b=2');
        expect(reparsed['ws-opts']['max-early-data']).to.equal(2048);
        expect(reparsed['ws-opts']['early-data-header-name']).to.equal(
            'Sec-WebSocket-Protocol',
        );
    });

    it('produces URI Trojan httpupgrade links with early data metadata', function () {
        const output = produceExternal('URI', {
            type: 'trojan',
            name: 'URI Trojan Upgrade',
            server: 'trojan-upgrade.example.com',
            port: 443,
            password: 'secret',
            tls: true,
            network: 'ws',
            'ws-opts': {
                path: '/upgrade?a=1&b=2',
                headers: {
                    Host: 'upgrade.example.com',
                },
                'v2ray-http-upgrade': true,
                'v2ray-http-upgrade-fast-open': true,
                '_v2ray-http-upgrade-ed': '1024',
            },
        });

        expect(output).to.equal(
            'trojan://secret@trojan-upgrade.example.com:443?sni=trojan-upgrade.example.com&type=httpupgrade&path=%2Fupgrade%3Fa%3D1%26b%3D2%26ed%3D1024&host=upgrade.example.com#URI%20Trojan%20Upgrade',
        );

        const reparsed = ProxyUtils.parse(output)[0];
        expect(reparsed['ws-opts'].path).to.equal('/upgrade?a=1&b=2');
        expect(reparsed['ws-opts']['v2ray-http-upgrade-fast-open']).to.equal(
            true,
        );
        expect(reparsed['ws-opts']['_v2ray-http-upgrade-ed']).to.equal('1024');
        expect(reparsed['ws-opts']).to.not.have.property('max-early-data');
        expect(reparsed['ws-opts']).to.not.have.property(
            'early-data-header-name',
        );
    });

    it('produces V2Ray exports as base64 encoded URI lists', function () {
        const output = produceExternal('V2Ray', {
            type: 'vless',
            name: 'URI Reality',
            server: 'vless.example.com',
            port: 443,
            uuid: UUID,
            tls: true,
            sni: 'sni.example.com',
            flow: 'xtls-rprx-vision',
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
        });

        expect(Base64.decode(output)).to.equal(
            `vless://${UUID}@vless.example.com:443?security=reality&type=ws&path=%2Fws&host=cdn.example.com&sni=sni.example.com&flow=xtls-rprx-vision&sid=08&pbk=pubkey#URI%20Reality`,
        );
    });
});
