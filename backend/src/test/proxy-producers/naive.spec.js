import { expect } from 'chai';
import { describe, it } from 'mocha';

import { ProxyUtils } from '@/core/proxy-utils';
import { loadProducedJson, loadProducedYaml, produceInternal } from './helpers';

const endpoint = {
    name: 'Naive',
    type: 'naive',
    server: '192.0.2.1',
    port: 443,
    username: 'alice',
    password: 'test',
    sni: 'proxy.example.com',
};
const headers = { 'X-Region': 'west', 'X-URL': 'https://example.com:8443' };
const headerLines = 'X-Region: west\r\nX-URL: https://example.com:8443';
const ca = '-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----';

describe('NaiveProxy conversion', function () {
    it('exports default HTTPS nodes without an explicit TLS or UDP flag', function () {
        const [node] = ProxyUtils.parse(JSON.stringify(endpoint));
        expect(node.tls).to.equal(true);
        for (const target of ['Mihomo', 'Clash.Meta', 'Stash']) {
            const [output] = loadProducedYaml(target, node).proxies;
            expect(output).to.include(endpoint);
            expect(output).not.to.have.property('tls');
            expect(output).not.to.have.property('udp');
            expect(output).not.to.have.property('udp-over-tcp');
            expect(output).not.to.have.property('udp-over-tcp-version');
        }
        for (const target of ['Clash', 'Shadowrocket']) {
            expect(produceInternal(target, node)).to.deep.equal([]);
        }
    });

    it('preserves native Mihomo Naive options through YAML', function () {
        const proxy = {
            ...endpoint,
            protocol: 'quic',
            udp: true,
            'udp-over-tcp': true,
            'udp-over-tcp-version': 2,
            'extra-headers': headerLines,
            'insecure-concurrency': 2,
            'idle-timeout': 0,
            'tunnel-timeout': 900,
            'ech-opts': {
                enable: true,
                'query-server-name': 'ech.example.com',
            },
            'dialer-proxy': 'upstream',
            ca,
        };
        const parsed = ProxyUtils.parse(
            ProxyUtils.yaml.safeDump({ proxies: [proxy] }),
        );
        for (const prettyYaml of [false, true]) {
            expect(
                loadProducedYaml('mihomo', parsed, { prettyYaml }).proxies,
            ).to.deep.equal([proxy]);
        }
    });

    it('keeps QUIC without enabling UDP routing when udp is omitted', function () {
        const proxy = {
            ...endpoint,
            quic: true,
            'quic-congestion-control': 'bbr2',
            'udp-over-tcp': true,
            'udp-over-tcp-version': 2,
            'extra-headers': headers,
        };
        expect(loadProducedYaml('Mihomo', proxy).proxies).to.deep.equal([
            {
                ...endpoint,
                protocol: 'quic',
                'udp-over-tcp': true,
                'udp-over-tcp-version': 2,
                'extra-headers': headerLines,
            },
        ]);
        const [stash] = loadProducedYaml('stash', proxy).proxies;
        expect(stash.quic).to.equal(true);
        expect(stash['congestion-controller']).to.equal('bbr2');
        expect(stash).not.to.have.property('quic-congestion-control');
        expect(stash['udp-over-tcp']).to.equal(true);
        const parsed = ProxyUtils.parse(
            ProxyUtils.yaml.safeDump({ proxies: [proxy] }),
        );
        expect(parsed[0]).not.to.have.property('udp');
        const [singBox] = loadProducedJson('sing-box', parsed).outbounds;
        expect(singBox.quic).to.equal(true);
        expect(singBox.quic_congestion_control).to.equal('bbr2');
        expect(singBox.extra_headers).to.deep.equal(headers);
        expect(singBox).not.to.have.property('udp_over_tcp');
    });

    it('keeps Mihomo UDP routing and UoT independent on all transports', function () {
        const options = [
            { udp: true },
            { 'udp-over-tcp': true },
            { udp: false, 'udp-over-tcp': true, 'udp-over-tcp-version': 0 },
            { udp: true, 'udp-over-tcp': false },
            { udp: true, 'udp-over-tcp': true, 'udp-over-tcp-version': 1 },
        ];
        for (const protocol of ['http', 'https', 'quic']) {
            const proxies = options.map((flags) => ({
                ...endpoint,
                protocol,
                ...flags,
            }));
            expect(
                loadProducedYaml('Clash.Meta', proxies).proxies,
            ).to.deep.equal(proxies);
        }
    });

    it('prefers explicit UoT flags over the alias and handles quoted booleans', function () {
        const proxies = [
            { ...endpoint, udp: true, 'udp-over-tcp': false, uot: true },
            { ...endpoint, udp: true, 'udp-over-tcp': 'false', uot: true },
            { ...endpoint, udp: true, uot: 'off' },
            { ...endpoint, udp: 'false', 'udp-over-tcp': 'true' },
            { ...endpoint, udp: false, uot: true },
        ];
        for (const target of ['Mihomo', 'Stash']) {
            const output = loadProducedYaml(target, proxies).proxies;
            expect(output.map((p) => p['udp-over-tcp'])).to.deep.equal([
                false,
                false,
                false,
                true,
                true,
            ]);
            expect(output[3].udp).to.equal(false);
            for (const proxy of output)
                expect(proxy).not.to.have.property('uot');
        }
        const { outbounds } = loadProducedJson('sing-box', proxies);
        expect(outbounds).to.have.length(proxies.length);
        for (const outbound of outbounds)
            expect(outbound).not.to.have.property('udp_over_tcp');
    });

    it('requires both UDP routing and UoT when converting Naive YAML to sing-box', function () {
        const nodes = ProxyUtils.parse(`proxies:
  - {name: UoT only, type: naive, server: 192.0.2.1, port: 443, udp-over-tcp: true}
  - {name: UDP only, type: naive, server: 192.0.2.1, port: 443, udp: true}
  - {name: Disabled, type: naive, server: 192.0.2.1, port: 443, udp: " off ", uot: true}
  - {name: Enabled, type: naive, server: 192.0.2.1, port: 443, udp: "on", uot: true}`);
        const { outbounds } = loadProducedJson('sing-box', nodes);
        expect(outbounds).to.have.length(4);
        for (const outbound of outbounds.slice(0, 3))
            expect(outbound).not.to.have.property('udp_over_tcp');
        expect(outbounds[3].udp_over_tcp).to.deep.equal({
            enabled: true,
            version: 1,
        });
    });

    it('preserves the Mihomo UoT default and explicit alias versions in sing-box', function () {
        const enabled = { ...endpoint, udp: true };
        const proxies = [
            { ...enabled, 'udp-over-tcp': true },
            { ...enabled, 'udp-over-tcp': true, 'udp-over-tcp-version': 0 },
            { ...enabled, uot: true, 'udp-over-tcp-version': 1 },
            { ...enabled, uot: true, 'udp-over-tcp-version': '2' },
        ];
        const [, , v1, v2] = loadProducedYaml('Mihomo', proxies).proxies;
        expect(v1['udp-over-tcp-version']).to.equal(1);
        expect(v2['udp-over-tcp-version']).to.equal(2);
        const { outbounds } = loadProducedJson('sing-box', proxies);
        expect(outbounds.map((p) => p.udp_over_tcp)).to.deep.equal([
            { enabled: true, version: 1 },
            { enabled: true, version: 1 },
            { enabled: true, version: 1 },
            { enabled: true, version: 2 },
        ]);
    });

    it('preserves Stash Naive options and converts them for Mihomo and sing-box', function () {
        const proxy = {
            ...endpoint,
            'udp-nameserver': ['1.1.1.1'],
            'skip-cert-verify': true,
            alpn: ['h2', 'h3'],
            'extra-headers': headers,
            quic: true,
            'congestion-controller': 'bbr',
        };
        const nodes = ProxyUtils.parse(
            ProxyUtils.yaml.safeDump({ proxies: [proxy] }),
        );
        expect(loadProducedYaml('Stash', nodes).proxies).to.deep.equal([proxy]);
        expect(loadProducedYaml('Mihomo', nodes).proxies).to.deep.equal([
            { ...endpoint, protocol: 'quic', 'extra-headers': headerLines },
        ]);
        const [singBox] = loadProducedJson('sing-box', nodes).outbounds;
        expect(singBox).to.include({
            quic: true,
            quic_congestion_control: 'bbr',
        });
        expect(singBox).not.to.have.property('udp_over_tcp');
    });

    it('prefers the target congestion setting when both keys are present', function () {
        const proxy = {
            ...endpoint,
            quic: true,
            'congestion-controller': 'bbr',
            'quic-congestion-control': 'cubic',
        };
        const [stash] = loadProducedYaml('Stash', proxy).proxies;
        expect(stash['congestion-controller']).to.equal('bbr');
        expect(stash).not.to.have.property('quic-congestion-control');
        const [singBox] = loadProducedJson('sing-box', proxy).outbounds;
        expect(singBox.quic_congestion_control).to.equal('cubic');
    });

    it('omits unsupported Naive congestion algorithms from sing-box', function () {
        const [singBox] = loadProducedJson('sing-box', {
            ...endpoint,
            quic: true,
            'congestion-controller': 'unknown',
        }).outbounds;
        expect(singBox.quic).to.equal(true);
        expect(singBox).not.to.have.property('quic_congestion_control');
    });

    it('uses the explicit protocol when exporting to Stash and sing-box', function () {
        const proxies = [
            { ...endpoint, protocol: 'quic', quic: false },
            { ...endpoint, protocol: 'https', quic: true },
        ];
        for (const target of ['Stash', 'sing-box']) {
            const [quic, https] = produceInternal(target, proxies);
            expect(quic.quic).to.equal(true);
            expect(https.quic).not.to.equal(true);
            expect(quic).not.to.have.property('protocol');
        }
    });

    it('keeps the original options when a script exports the same nodes repeatedly', function () {
        const source = {
            ...endpoint,
            quic: true,
            uot: true,
            'extra-headers': headers,
        };
        const nodes = ProxyUtils.parse(JSON.stringify(source));
        const [mihomo] = ProxyUtils.produce(nodes, 'Mihomo', 'internal');
        const [stash] = ProxyUtils.produce(nodes, 'Stash', 'internal');
        const [singBox] = ProxyUtils.produce(nodes, 'sing-box', 'internal');
        expect(mihomo.protocol).to.equal('quic');
        expect(mihomo['udp-over-tcp']).to.equal(true);
        expect(mihomo).not.to.have.property('udp');
        expect(mihomo).not.to.have.property('uot');
        expect(stash['udp-over-tcp']).to.equal(true);
        expect(singBox).not.to.have.property('udp_over_tcp');
        expect(nodes).to.deep.equal([{ ...source, tls: true }]);
    });

    it('keeps the last case-insensitive header value and colons in Stash and sing-box', function () {
        const node = {
            ...endpoint,
            protocol: 'quic',
            'extra-headers': 'x-region: east\n' + headerLines,
        };
        const [stash] = loadProducedYaml('Stash', node).proxies;
        const [singBox] = loadProducedJson('sing-box', node).outbounds;
        expect(stash['extra-headers']).to.deep.equal(headers);
        expect(singBox.extra_headers).to.deep.equal(headers);
    });

    it('filters invalid Mihomo settings without changing transports', function () {
        const invalid = [
            { protocol: 'invalid' },
            { 'idle-timeout': -1 },
            { 'tunnel-timeout': 2147483648 },
            { 'insecure-concurrency': 1.5 },
            { 'udp-over-tcp-version': 3 },
            { 'udp-over-tcp-version': [2] },
            { 'udp-over-tcp-version': '1e0' },
            { 'udp-over-tcp': false, 'udp-over-tcp-version': -1 },
            { 'udp-over-tcp': true, 'udp-over-tcp-version': 'invalid' },
            { protocol: 'http', 'ech-opts': { enable: true } },
        ].map((options) => ({ ...endpoint, ...options }));
        expect(produceInternal('Mihomo', invalid)).to.deep.equal([]);
        expect(
            produceInternal('Mihomo', invalid, {
                'include-unsupported-proxy': true,
            }),
        ).to.have.length(invalid.length);
        const [cleartext] = ProxyUtils.parse(
            JSON.stringify({ ...endpoint, protocol: 'http' }),
        );
        expect(cleartext.tls).to.equal(false);
        expect(produceInternal('Mihomo', cleartext)[0].protocol).to.equal(
            'http',
        );
        expect(produceInternal('Stash', cleartext)).to.deep.equal([]);
        expect(produceInternal('sing-box', cleartext)).to.deep.equal([]);
    });

    it('keeps sing-box receive windows and explicit rotation settings', function () {
        const [outbound] = loadProducedJson('sing-box', {
            ...endpoint,
            'stream-receive-window': '6MB',
            'connection-receive-window': 15728640,
            'tunnel-timeout': 900,
            'connection-rotation-interval': '5m',
            ca: 'roots.pem',
            alpn: ['h2'],
            'client-fingerprint': 'chrome',
            'skip-cert-verify': true,
            smux: { enabled: true },
        }).outbounds;
        expect(outbound).to.include({
            stream_receive_window: '6MB',
            connection_receive_window: 15728640,
            connection_rotation_interval: '5m',
        });
        expect(outbound.tls.certificate_path).to.equal('roots.pem');
        expect(outbound.tls).not.to.have.property('insecure');
        expect(outbound.tls).not.to.have.property('alpn');
        expect(outbound.tls).not.to.have.property('utls');
        expect(outbound).not.to.have.property('multiplex');
    });

    it('converts Mihomo headers, PEM CA, ECH and tunnel rotation for sing-box', function () {
        const [outbound] = loadProducedJson('sing-box', {
            ...endpoint,
            protocol: 'quic',
            'extra-headers': headerLines,
            'insecure-concurrency': 2,
            'tunnel-timeout': 900,
            'ech-opts': { enable: true, config: 'YWJj' },
            ca,
        }).outbounds;
        expect(outbound).to.include({
            type: 'naive',
            quic: true,
            insecure_concurrency: 2,
            connection_rotation_interval: '900s',
        });
        expect(outbound.extra_headers).to.deep.equal(headers);
        expect(outbound.tls.server_name).to.equal(endpoint.sni);
        expect(outbound.tls.certificate).to.deep.equal([ca]);
        expect(outbound.tls).not.to.have.property('certificate_path');
        expect(outbound.tls.ech.config).to.deep.equal([
            '-----BEGIN ECH CONFIGS-----',
            'YWJj',
            '-----END ECH CONFIGS-----',
        ]);
    });
});
