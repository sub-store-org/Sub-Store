import { expect } from 'chai';
import { describe, it } from 'mocha';

import { ProxyUtils } from '@/core/proxy-utils';
import {
    UUID,
    loadProducedYaml,
    produceExternal,
    produceInternal,
} from './helpers';

const endpoint = { server: 'proxy.example.com', port: 443 };

describe('Stash proxy producer', function () {
    it('keeps Reality on all documented VLESS transports', function () {
        const transports = {
            tcp: {},
            ws: { 'ws-opts': { path: '/ws' } },
            h2: { 'h2-opts': { path: '/h2', host: ['cdn.example.com'] } },
            http: { 'http-opts': { path: ['/http'] } },
            grpc: { 'grpc-opts': { 'grpc-service-name': 'service' } },
            xhttp: { 'xhttp-opts': { mode: 'auto', path: '/xhttp' } },
        };
        const proxies = Object.entries({ ...transports, kcp: {} }).map(
            ([network, options]) => ({
                ...endpoint,
                ...options,
                name: network,
                type: 'vless',
                uuid: UUID,
                network,
                tls: true,
                sni: 'sni.example.com',
                'reality-opts': { 'public-key': 'pubkey', 'short-id': '08' },
            }),
        );

        const output = loadProducedYaml('Stash', proxies).proxies;
        expect(output.map((proxy) => proxy.network)).to.deep.equal(
            Object.keys(transports),
        );
        for (const proxy of output) {
            expect(proxy.sni).to.equal('sni.example.com');
            expect(proxy['reality-opts']).to.deep.equal({
                'public-key': 'pubkey',
                'short-id': '08',
            });
        }
    });

    it('keeps root headers on HTTP and HTTPS proxies', function () {
        const headers = { 'X-Example': 'test' };
        const proxies = [false, true].map((tls) => ({
            ...endpoint,
            name: tls ? 'HTTPS' : 'HTTP',
            type: 'http',
            tls,
            headers,
        }));

        for (const target of ['Stash', 'stash']) {
            const output = loadProducedYaml(target, proxies).proxies;
            expect(output.map((proxy) => proxy.headers)).to.deep.equal([
                headers,
                headers,
            ]);
        }
    });

    it('filters unsupported Shadowsocks, ShadowsocksR, and VMess options by default', function () {
        const ss = {
            ...endpoint,
            type: 'ss',
            cipher: 'chacha20',
            password: 'test',
        };
        const shadowTls = [1, 2, 3, 4].map((version) => ({
            ...ss,
            name: `ShadowTLS ${version}`,
            plugin: 'shadow-tls',
            'plugin-opts': {
                version,
                host: 'sni.example.com',
                password: 'test',
            },
        }));
        const proxies = [
            { ...ss, name: 'Chacha20' },
            ...shadowTls,
            {
                ...ss,
                type: 'ssr',
                name: 'SSR Chacha20 IETF',
                cipher: 'chacha20-ietf',
            },
            { ...ss, type: 'ssr', name: 'SSR Blowfish', cipher: 'bf-cfb' },
            { ...endpoint, type: 'vmess', name: 'VMess TCP', uuid: UUID },
            {
                ...endpoint,
                type: 'vmess',
                name: 'VMess KCP',
                uuid: UUID,
                network: 'kcp',
            },
        ];

        expect(
            produceInternal('Stash', proxies).map((proxy) => proxy.name),
        ).to.deep.equal([
            'Chacha20',
            'ShadowTLS 2',
            'ShadowTLS 3',
            'SSR Chacha20 IETF',
            'VMess TCP',
        ]);
        expect(
            produceInternal('Stash', proxies, {
                'include-unsupported-proxy': true,
            }),
        ).to.have.length(proxies.length);
    });

    it('uses sni for both connections of VLESS XHTTP from JSON and URI', function () {
        const json = JSON.stringify({
            ...endpoint,
            type: 'vless',
            name: 'XHTTP JSON',
            uuid: UUID,
            network: 'xhttp',
            tls: true,
            servername: 'upload-sni.example.com',
            'xhttp-opts': {
                mode: 'stream-up',
                'download-settings': {
                    server: 'download.example.com',
                    servername: 'download-sni.example.com',
                },
            },
        });
        const extra = encodeURIComponent(
            JSON.stringify({
                downloadSettings: {
                    address: 'download.example.com',
                    security: 'tls',
                    tlsSettings: { serverName: 'download-sni.example.com' },
                },
            }),
        );
        const uri =
            `vless://${UUID}@proxy.example.com:443?type=xhttp&mode=stream-up&security=tls` +
            `&sni=upload-sni.example.com&extra=${extra}#XHTTP%20URI`;
        const proxies = ProxyUtils.parse(`${json}\n${uri}`);

        const output = loadProducedYaml('Stash', proxies).proxies;
        expect(output).to.have.length(2);
        for (const proxy of output) {
            expect(proxy).to.have.property('sni', 'upload-sni.example.com');
            expect(proxy).to.not.have.property('servername');
            const download = proxy['xhttp-opts']['download-settings'];
            expect(download).to.have.property('server', 'download.example.com');
            expect(download).to.have.property(
                'sni',
                'download-sni.example.com',
            );
            expect(download).to.not.have.property('servername');
        }
    });

    it('maps SSH username to user and prefers the explicit user', function () {
        const ssh = { ...endpoint, type: 'ssh', port: 22, username: 'fixture' };
        const proxies = [
            { ...ssh, name: 'Mihomo SSH' },
            { ...ssh, name: 'Stash SSH', user: 'explicit' },
        ];

        const output = loadProducedYaml('Stash', proxies).proxies;
        expect(output.map((proxy) => proxy.user)).to.deep.equal([
            'fixture',
            'explicit',
        ]);
        expect(
            output.every((proxy) => !Object.hasOwn(proxy, 'username')),
        ).to.equal(true);
    });

    it('normalizes port lists on input and uses the target delimiter on output', function () {
        const sources = [
            'hy2://fixture@proxy.example.com:443;8443-8445,9000/#URI',
            'hy2://fixture@proxy.example.com:443/?mport=443/8443-8445;9000#Mport',
            JSON.stringify({
                ...endpoint,
                type: 'hysteria2',
                name: 'JSON',
                password: 'fixture',
                ports: '443;8443-8445/9000',
            }),
        ];
        const proxies = ProxyUtils.parse(sources.join('\n'));
        const stash = loadProducedYaml('Stash', proxies).proxies;
        const surge = produceExternal('Surge', proxies).split('\n');

        for (const output of [proxies, stash]) {
            expect(output).to.have.length(sources.length);
            for (const proxy of output) {
                expect(proxy.ports).to.equal('443,8443-8445,9000');
                expect([443, 8443, 8444, 8445, 9000]).to.include(proxy.port);
            }
        }
        expect(surge).to.have.length(sources.length);
        for (const line of surge) {
            expect(line).to.include('port-hopping="443;8443-8445;9000"');
        }
    });

    it('keeps Stash wildcard port hopping with a valid numeric port', function () {
        const proxies = ['*', 'all'].map((ports) => ({
            server: endpoint.server,
            type: 'hysteria2',
            name: ports,
            ports,
            password: 'test',
        }));

        const output = loadProducedYaml('Stash', proxies).proxies;
        expect(output.map((proxy) => proxy.ports)).to.deep.equal(['*', 'all']);
        for (const proxy of output) {
            expect(proxy.port).to.be.within(1, 65535);
        }
    });

    it('emits ECN booleans for Stash QUIC proxies and omits unsupported values', function () {
        const cases = [
            ['hysteria', 'off', false],
            ['hysteria2', false, false],
            ['tuic', true, true],
            ['juicity', 'on', true],
            ['masque', false, false],
            ['masque', true, true, 'h3'],
            ['masque', false, undefined, 'h2'],
            ['hysteria2', 'auto', undefined],
            ['http', true, undefined],
        ];
        const proxies = cases.map(([type, ecn, , network], index) => ({
            ...endpoint,
            name: `${type} ${index}`,
            type,
            ecn,
            network,
        }));
        const expected = cases.map(([, , ecn]) => ecn);

        for (const output of [
            produceInternal('Stash', proxies),
            loadProducedYaml('Stash', proxies).proxies,
            loadProducedYaml('Stash', proxies, { 'pretty-yaml': true }).proxies,
        ]) {
            expect(output.map((proxy) => proxy.ecn)).to.deep.equal(expected);
        }
        const [mihomo] = produceInternal('Mihomo', proxies[1]);
        expect(mihomo).to.not.have.property('ecn');
    });

    it('requires VLESS Encryption for Vision over XHTTP', function () {
        const xhttp = {
            ...endpoint,
            type: 'vless',
            uuid: UUID,
            tls: true,
            network: 'xhttp',
            'xhttp-opts': { mode: 'stream-up', path: '/xhttp' },
        };
        const encryption = `mlkem768x25519plus.native.1rtt.${'A'.repeat(43)}`;
        const proxies = [
            ...[undefined, 'none', 'invalid'].map((value, index) => ({
                ...xhttp,
                name: `Invalid Vision ${index}`,
                flow: 'xtls-rprx-vision',
                encryption: value,
            })),
            { ...xhttp, name: 'Plain XHTTP', encryption: 'none' },
            {
                ...xhttp,
                name: 'Encrypted Vision',
                flow: 'xtls-rprx-vision',
                encryption,
            },
        ];

        const output = loadProducedYaml('Stash', proxies).proxies;
        expect(output.map((proxy) => proxy.name)).to.deep.equal([
            'Plain XHTTP',
            'Encrypted Vision',
        ]);
        expect(output[1].encryption).to.equal(encryption);
    });
});
