import { Base64 } from 'js-base64';
import { expect } from 'chai';
import { describe, it } from 'mocha';

import { UUID, parseAll, parseOne, expectSubset } from './helpers';

describe('Proxy URI parser coverage', function () {
    describe('generic URIs', function () {
        it('parses NaiveProxy HTTPS and QUIC links in Base64 subscriptions', function () {
            const headers = 'X-Example: a:b\r\nX-Other: two';
            const input = [
                'naive+https://proxy.example.com#Naive%20Default',
                'naive+quic://a%40b:p%40ss%3A%23@[2001:db8::1]:8443/?extra-headers=' +
                    encodeURIComponent(headers) +
                    '#QUIC',
            ].join('\n');
            const proxies = parseAll(Base64.encode(input));
            expect(proxies).to.have.length(2);
            expect(proxies[0]).to.include({
                name: 'Naive Default',
                type: 'naive',
                server: 'proxy.example.com',
                port: 443,
                protocol: 'https',
                tls: true,
            });
            expect(proxies[0]).not.to.have.property('username');
            expect(proxies[1]).to.include({
                name: 'QUIC',
                type: 'naive',
                server: '2001:db8::1',
                port: 8443,
                protocol: 'quic',
                username: 'a@b',
                password: 'p@ss:#',
                'extra-headers': headers,
            });
        });

        it('parses HTTPS URIs with implicit default port', function () {
            const proxy = parseOne(
                'https://alice:pa%24%24@https.example.com#HTTPS%20Default',
            );

            expectSubset(proxy, {
                type: 'http',
                name: 'HTTPS Default',
                server: 'https.example.com',
                port: 443,
                tls: true,
                username: 'alice',
                password: 'pa$$',
            });
        });

        it('keeps the full https fragment comment after the first hash', function () {
            const proxy = parseOne(
                'https://alice:pa%24%24@https.example.com#HTTPS%20Outer#Remark',
            );

            expectSubset(proxy, {
                type: 'http',
                name: 'HTTPS Outer#Remark',
                server: 'https.example.com',
                port: 443,
                tls: true,
                username: 'alice',
                password: 'pa$$',
            });
        });

        it('parses legacy socks:// URIs with base64 auth', function () {
            const proxy = parseOne(
                `socks://${encodeURIComponent(
                    Base64.encode('bob:secret'),
                )}@socks.example.com:1080#SOCKS`,
            );

            expectSubset(proxy, {
                type: 'socks5',
                name: 'SOCKS',
                server: 'socks.example.com',
                port: 1080,
                username: 'bob',
                password: 'secret',
            });
        });

        it('keeps the full socks fragment comment after the first hash', function () {
            const proxy = parseOne(
                `socks://${encodeURIComponent(
                    Base64.encode('bob:secret'),
                )}@socks.example.com:1080#SOCKS#Remark`,
            );

            expectSubset(proxy, {
                type: 'socks5',
                name: 'SOCKS#Remark',
                server: 'socks.example.com',
                port: 1080,
                username: 'bob',
                password: 'secret',
            });
        });
    });

    describe('shadowsocks family', function () {
        it('parses SIP002 shadowsocks URIs with obfs and transport flags', function () {
            const userInfo = encodeURIComponent(
                Base64.encode('aes-128-gcm:secret'),
            );
            const plugin = encodeURIComponent(
                'obfs-local;obfs=http;obfs-host=obfs.example.com',
            );
            const proxy = parseOne(
                `ss://${userInfo}@ss.example.com:8388/?plugin=${plugin}&uot=1&tfo=1#SS%20Obfs`,
            );

            expectSubset(proxy, {
                type: 'ss',
                name: 'SS Obfs',
                server: 'ss.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password: 'secret',
                udp: true,
                plugin: 'obfs',
                'plugin-opts': {
                    mode: 'http',
                    host: 'obfs.example.com',
                },
                'udp-over-tcp': true,
                tfo: true,
            });
        });

        it('parses SIP002 Base64URL shadowsocks userinfo', function () {
            const proxy = parseOne(
                `ss://${Base64.encodeURI(
                    'aes-128-gcm:aa>',
                )}@ss.example.com:8388#SS%20Base64URL`,
            );

            expectSubset(proxy, {
                type: 'ss',
                name: 'SS Base64URL',
                server: 'ss.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password: 'aa>',
            });
        });

        it('disables shadowsocks UDP for explicit false query values', function () {
            const userInfo = encodeURIComponent(
                Base64.encode('aes-128-gcm:secret'),
            );

            expect(
                parseOne(
                    `ss://${userInfo}@ss.example.com:8388?udp=0#SS%20UDP%200`,
                ).udp,
            ).to.equal(false);
            expect(
                parseOne(
                    `ss://${userInfo}@ss.example.com:8388?udp=false#SS%20UDP%20False`,
                ).udp,
            ).to.equal(false);
        });

        it('parses SIP002 plain shadowsocks userinfo with percent-encoded credentials', function () {
            const password = 'sec:ret@/plus+';
            const proxy = parseOne(
                `ss://aes-128-gcm:${encodeURIComponent(
                    password,
                )}@ss.example.com:8388#SS%20Plain`,
            );

            expectSubset(proxy, {
                type: 'ss',
                name: 'SS Plain',
                server: 'ss.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password,
            });
        });

        it('parses SIP002 AEAD-2022 plain userinfo without Base64URL decoding', function () {
            const password = 'YctPZ6U7xPPcU+gp3u+0tx/tRizJN9K8y+uKlW2qjlI=';
            const proxy = parseOne(
                `ss://2022-blake3-aes-256-gcm:${encodeURIComponent(
                    password,
                )}@192.168.100.1:8888#SS%202022`,
            );

            expectSubset(proxy, {
                type: 'ss',
                name: 'SS 2022',
                server: '192.168.100.1',
                port: 8888,
                cipher: '2022-blake3-aes-256-gcm',
                password,
            });
        });

        it('parses legacy shadowsocks URIs with v2ray-plugin options', function () {
            const legacy = Base64.encode(
                'chacha20-ietf-poly1305:legacy-pass@legacy.example.com:443',
            );
            const plugin = encodeURIComponent(
                'v2ray-plugin;tls;host=cdn.example.com;path=/socket',
            );
            const proxy = parseOne(
                `ss://${legacy}?plugin=${plugin}#SS%20V2ray`,
            );

            expectSubset(proxy, {
                type: 'ss',
                name: 'SS V2ray',
                server: 'legacy.example.com',
                port: 443,
                cipher: 'chacha20-ietf-poly1305',
                password: 'legacy-pass',
                plugin: 'v2ray-plugin',
                'plugin-opts': {
                    mode: 'websocket',
                    host: 'cdn.example.com',
                    path: '/socket',
                    tls: true,
                },
            });
        });

        it('keeps the full shadowsocks fragment comment after the first hash', function () {
            const userInfo = encodeURIComponent(
                Base64.encode('aes-128-gcm:secret'),
            );
            const proxy = parseOne(
                `ss://${userInfo}@ss.example.com:8388#SS%20Outer#Remark`,
            );

            expectSubset(proxy, {
                type: 'ss',
                name: 'SS Outer#Remark',
                server: 'ss.example.com',
                port: 8388,
                cipher: 'aes-128-gcm',
                password: 'secret',
            });
        });

        it('parses shadowsocks v2ray-plugin URI flags for sni, skip-cert-verify, and mux', function () {
            const userInfo = encodeURIComponent(
                Base64.encode('aes-128-gcm:secret'),
            );
            const plugin = encodeURIComponent(
                'v2ray-plugin;obfs=websocket;host=cdn.example.com;path=/socket;tls;sni=sni.example.com;skip-cert-verify=1;mux=1',
            );
            const proxy = parseOne(
                `ss://${userInfo}@ss.example.com:443/?plugin=${plugin}#SS%20V2ray%20Flags`,
            );

            expectSubset(proxy, {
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
                    mux: 1,
                },
            });
        });

        it('parses v2ray-plugin paths containing escaped equals signs', function () {
            const userInfo = encodeURIComponent(
                Base64.encode('aes-128-gcm:secret'),
            );
            const plugin = encodeURIComponent(
                'v2ray-plugin;mode=websocket;host=cdn.example.com;path=/?enc\\=aes-128-gcm',
            );
            const proxy = parseOne(
                `ss://${userInfo}@ss.example.com:8080?plugin=${plugin}#SS%20Escaped%20Path`,
            );

            expectSubset(proxy, {
                type: 'ss',
                name: 'SS Escaped Path',
                server: 'ss.example.com',
                port: 8080,
                cipher: 'aes-128-gcm',
                password: 'secret',
                plugin: 'v2ray-plugin',
                'plugin-opts': {
                    mode: 'websocket',
                    host: 'cdn.example.com',
                    path: '/?enc=aes-128-gcm',
                },
            });
        });

        it('parses shadowsocks websocket path early data without keeping it in path', function () {
            const userInfo = encodeURIComponent(
                Base64.encode('aes-128-gcm:secret'),
            );
            const proxy = parseOne(
                `ss://${userInfo}@ss-ws.example.com:443?type=ws&path=${encodeURIComponent(
                    '/ws?a=1&ed=2048&b=2',
                )}&host=cdn.example.com&security=tls#SS%20WS%20Early`,
            );

            expectSubset(proxy, {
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
            expect(proxy['ws-opts']).to.not.have.property('v2ray-http-upgrade');
        });

        it('does not double-decode shadowsocks path query values before extracting early data', function () {
            const userInfo = encodeURIComponent(
                Base64.encode('aes-128-gcm:secret'),
            );
            const proxy = parseOne(
                `ss://${userInfo}@ss-upgrade.example.com:443?type=httpupgrade&path=${encodeURIComponent(
                    '/upgrade?redirect=%26ed%3D2048',
                )}&host=cdn.example.com&security=tls#SS%20Upgrade%20Escaped`,
            );

            expectSubset(proxy, {
                type: 'ss',
                name: 'SS Upgrade Escaped',
                network: 'ws',
                'ws-opts': {
                    path: '/upgrade?redirect=%26ed%3D2048',
                    headers: {
                        Host: 'cdn.example.com',
                    },
                    'v2ray-http-upgrade': true,
                },
            });
            expect(proxy['ws-opts']).to.not.have.property(
                'v2ray-http-upgrade-fast-open',
            );
            expect(proxy['ws-opts']).to.not.have.property(
                '_v2ray-http-upgrade-ed',
            );
        });

        it('parses shadowsocks shadow-tls compatibility payloads', function () {
            const userInfo = Base64.encode('aes-256-gcm:shadow-pass');
            const payload = Base64.encode(
                JSON.stringify({
                    host: 'mask.example.com',
                    password: 'tls-pass',
                    version: '3',
                    address: '1.1.1.1',
                    port: '9443',
                }),
            );
            const proxy = parseOne(
                `ss://${userInfo}@ss.example.com:8388?shadow-tls=${payload}#SS%20ShadowTLS`,
            );

            expectSubset(proxy, {
                type: 'ss',
                name: 'SS ShadowTLS',
                server: '1.1.1.1',
                port: 9443,
                cipher: 'aes-256-gcm',
                password: 'shadow-pass',
                plugin: 'shadow-tls',
                'plugin-opts': {
                    host: 'mask.example.com',
                    password: 'tls-pass',
                    version: 3,
                },
            });
        });

        it('parses Shadowrocket shadowsocks gost-plugin payloads', function () {
            const proxy = parseOne(
                'ss://MjAyMi1ibGFrZTMtYWVzLTEyOC1nY206WVRFMVpXVTRaVEV5WmpjM1ltRXpaQT09OlkySmhaVFUzT0RZdFpqZzNNQzAwTkE9PUBvcGVuYWkuY29tOjEx?gost=eyJwYXRoIjoiXC93cyIsInBvcnQiOiIxMSIsImhvc3QiOiJhIiwicm91dGUiOiJ3cyIsImFkZHJlc3MiOiJhIn0#%F0%9F%87%AF%F0%9F%87%B5%20%E6%97%A5%E6%9C%AC-A77ACD92',
            );

            expectSubset(proxy, {
                type: 'ss',
                name: '🇯🇵 日本-A77ACD92',
                server: 'a',
                port: 11,
                cipher: '2022-blake3-aes-128-gcm',
                password: 'YTE1ZWU4ZTEyZjc3YmEzZA==:Y2JhZTU3ODYtZjg3MC00NA==',
                plugin: 'gost-plugin',
                'plugin-opts': {
                    mode: 'websocket',
                    host: 'a',
                    path: '/ws',
                },
            });
        });

        it('parses SSR URIs with protocol and obfs parameters', function () {
            const encoded = Base64.encode(
                [
                    'ssr.example.com:8899:origin:aes-256-cfb:http_simple:',
                    Base64.encode('ssr-secret'),
                    '/?remarks=',
                    Base64.encode('SSR Node'),
                    '&obfsparam=',
                    Base64.encode('cdn.example.com'),
                    '&protoparam=',
                    Base64.encode('user:pass'),
                ].join(''),
            );
            const proxy = parseOne(`ssr://${encoded}`);

            expectSubset(proxy, {
                type: 'ssr',
                name: 'SSR Node',
                server: 'ssr.example.com',
                port: 8899,
                protocol: 'origin',
                cipher: 'aes-256-cfb',
                obfs: 'http_simple',
                password: 'ssr-secret',
                'protocol-param': 'user:pass',
                'obfs-param': 'cdn.example.com',
            });
        });
    });

    describe('other modern URI formats', function () {
        it('parses AnyTLS URIs and drops plain tcp transport metadata', function () {
            const proxy = parseOne(
                'anytls://top-secret@anytls.example.com:443?type=tcp&alpn=h2,http/1.1&insecure=1&udp=1#AnyTLS',
            );

            expectSubset(proxy, {
                type: 'anytls',
                name: 'AnyTLS',
                server: 'anytls.example.com',
                port: 443,
                password: 'top-secret',
                tls: true,
                sni: 'anytls.example.com',
                alpn: ['h2', 'http/1.1'],
                udp: true,
                'skip-cert-verify': true,
            });
            expect(proxy.network).to.equal(undefined);
        });

        it('parses Mieru simple links with paired ports and protocols', function () {
            const proxies = parseAll(
                [
                    'mierus://user%3Aname:p%40ss@[2001:db8::1]?port=443&port=8000-8002&protocol=TCP&protocol=UDP&profile=Default&multiplexing=MULTIPLEXING_HIGH&handshake-mode=HANDSHAKE_NO_WAIT&traffic-pattern=CI%2B%2FAQ%3D%3D#Mieru%20Node',
                    'mierus://user:pass@example.com?port=8443&port=8444&protocol=TCP&protocol=TCP&profile=Other+Node',
                ].join('\n'),
            );

            expect(proxies.map((proxy) => proxy.name)).to.deep.equal([
                'Mieru Node:443/TCP',
                'Mieru Node:8000-8002/UDP',
                'Other Node:8443/TCP',
                'Other Node:8444/TCP',
            ]);
            expectSubset(proxies[0], {
                type: 'mieru',
                server: '2001:db8::1',
                username: 'user:name',
                password: 'p@ss',
                port: 443,
                transport: 'TCP',
                udp: true,
                multiplexing: 'MULTIPLEXING_HIGH',
                'handshake-mode': 'HANDSHAKE_NO_WAIT',
                'traffic-pattern': 'CI+/AQ==',
            });
            expectSubset(proxies[1], {
                'port-range': '8000-8002',
                transport: 'UDP',
            });
            expect(proxies[1]).not.to.have.property('port');
        });

        it('normalizes Mieru protocols and falls back to transport', function () {
            const proxies = parseAll(
                [
                    'mierus://user:pass@example.com?udp=1&transport=tcp&port=44147&profile=🇰🇷kr_mieru&user-hint-is-mandatory=1',
                    'mierus://user:pass@example.com?port=443&transport=tcp&protocol=udp&profile=Explicit',
                ].join('\n'),
            );

            expect(proxies).to.have.length(2);
            expectSubset(proxies[0], {
                name: '🇰🇷kr_mieru',
                port: 44147,
                transport: 'TCP',
            });
            expectSubset(proxies[1], { transport: 'UDP' });
        });

        it('rejects an entire Mieru link if any port binding is invalid', function () {
            const before =
                'mierus://user:pass@example.com?port=1&protocol=TCP&profile=First';
            const after =
                'mierus://user:pass@example.com?port=65535-65535&protocol=UDP&profile=Last';

            for (const [port, protocol] of [
                ['443-', 'TCP'],
                ['0', 'TCP'],
                ['65536', 'UDP'],
                ['0-443', 'TCP'],
                ['443-65536', 'UDP'],
                ['444-443', 'TCP'],
                ['443', 'QUIC'],
            ]) {
                const invalid = `mierus://user:pass@example.com?port=443&port=${port}&protocol=TCP&protocol=${protocol}`;
                const proxies = parseAll([before, invalid, after].join('\n'));
                expect(
                    proxies.map((proxy) => proxy.name),
                    `${port}/${protocol}`,
                ).to.deep.equal(['First', 'Last']);
            }
        });

        it('parses Hysteria URIs with fallback SNI and throughput fields', function () {
            const proxy = parseOne(
                'hy://hysteria.example.com:8443?auth=token&peer=sni.example.com&alpn=h3,h2&mport=2000,3000&obfsParam=mask&upmbps=10&downmbps=20&insecure=1#Hysteria',
            );

            expectSubset(proxy, {
                type: 'hysteria',
                name: 'Hysteria',
                server: 'hysteria.example.com',
                port: 8443,
                protocol: 'udp',
                'auth-str': 'token',
                sni: 'sni.example.com',
                alpn: ['h3', 'h2'],
                ports: '2000,3000',
                obfs: 'mask',
                up: '10',
                down: '20',
                'skip-cert-verify': true,
            });
        });

        it('parses Hysteria2 URIs with port hopping ranges', function () {
            const proxy = parseOne(
                'hy2://hy2-secret@hy2.example.com:8443-8445?peer=peer.example.com&obfs=salamander&obfs-password=mask&insecure=1&fastopen=1&pinSHA256=fingerprint&hop-interval=30&keepalive=15#Hy2%20Range',
            );

            expectSubset(proxy, {
                type: 'hysteria2',
                name: 'Hy2 Range',
                server: 'hy2.example.com',
                ports: '8443-8445',
                password: 'hy2-secret',
                sni: 'peer.example.com',
                obfs: 'salamander',
                'obfs-password': 'mask',
                'skip-cert-verify': true,
                tfo: true,
                'tls-fingerprint': 'fingerprint',
                'hop-interval': 30,
                keepalive: 15,
            });
            expect(proxy.port).to.be.within(8443, 8445);
        });

        it('splits Hysteria2 URI hop-interval ranges during normalization', function () {
            const proxy = parseOne(
                'hy2://hy2-secret@hy2.example.com:443?hop-interval=15-30#Hy2%20Hop%20Range',
            );

            expectSubset(proxy, {
                type: 'hysteria2',
                name: 'Hy2 Hop Range',
                server: 'hy2.example.com',
                port: 443,
                password: 'hy2-secret',
                'hop-interval': 15,
                'hop-interval-max': 30,
            });
        });

        it('drops invalid Hysteria2 URI hop-interval values during normalization', function () {
            const proxy = parseOne(
                'hy2://hy2-secret@hy2.example.com:443?hop-interval=30-15#Hy2%20Invalid%20Hop',
            );

            expectSubset(proxy, {
                type: 'hysteria2',
                name: 'Hy2 Invalid Hop',
                server: 'hy2.example.com',
                port: 443,
                password: 'hy2-secret',
            });
            expect(proxy).to.not.have.property('hop-interval');
            expect(proxy).to.not.have.property('hop-interval-max');
        });

        it('parses Hysteria2 URIs with mport overrides', function () {
            const proxy = parseOne(
                'hy2://hy2-secret@hy2.example.com:443?mport=9000,9002-9004#Hy2%20Mport',
            );

            expectSubset(proxy, {
                type: 'hysteria2',
                name: 'Hy2 Mport',
                server: 'hy2.example.com',
                port: 443,
                ports: '9000,9002-9004',
                password: 'hy2-secret',
            });
        });

        it('parses Hysteria2 URI throughput fields', function () {
            const proxy = parseOne(
                'hy2://hy2-secret@hy2.example.com:443?upmbps=50&downmbps=100#Hy2%20Throughput',
            );

            expectSubset(proxy, {
                type: 'hysteria2',
                name: 'Hy2 Throughput',
                server: 'hy2.example.com',
                port: 443,
                password: 'hy2-secret',
                up: '50',
                down: '100',
            });
        });

        it('parses Hysteria2 URI ech fields', function () {
            const proxy = parseOne(
                'hy2://hy2-secret@hy2.example.com:443?ech=ECHCONFIG#Hy2%20ECH',
            );

            expect(proxy['ech-opts']).to.deep.equal({
                enable: true,
                config: 'ECHCONFIG',
            });
        });

        it('rejects Hysteria2 obfs modes without obfs-password', function () {
            for (const obfs of ['salamander', 'gecko']) {
                const proxies = parseAll(
                    `hy2://hy2-secret@hy2.example.com:443?obfs=${obfs}#Hy2%20Missing%20Password`,
                );

                expect(proxies).to.be.empty;
            }
        });

        it('parses TUIC URIs with colon-containing passwords and booleans', function () {
            const proxy = parseOne(
                `tuic://${UUID}:pass%3Aword@tuic.example.com?alpn=h3,hq-29&allow-insecure=1&fast-open=1&disable-sni=1&reduce-rtt=1&congestion-control=bbr#TUIC`,
            );

            expectSubset(proxy, {
                type: 'tuic',
                name: 'TUIC',
                server: 'tuic.example.com',
                port: 443,
                uuid: UUID,
                password: 'pass:word',
                alpn: ['h3', 'hq-29'],
                'skip-cert-verify': true,
                tfo: true,
                'disable-sni': true,
                'reduce-rtt': true,
                'congestion-controller': 'bbr',
            });
        });

        it('parses WireGuard URIs with address lists and reserved bytes', function () {
            const proxy = parseOne(
                'wg://private-key@wg.example.com?publickey=public-key&privatekey=override-key&address=10.0.0.2/32,[fd00::2]/128&reserved=1,2,3&mtu=1280&udp=0#WG',
            );

            expectSubset(proxy, {
                type: 'wireguard',
                name: 'WG',
                server: 'wg.example.com',
                port: 51820,
                'private-key': 'override-key',
                'public-key': 'public-key',
                ip: '10.0.0.2',
                ipv6: 'fd00::2',
                'ip-cidr': 32,
                'ipv6-cidr': 128,
                reserved: [1, 2, 3],
                mtu: 1280,
                udp: false,
            });
        });

        it('defaults WireGuard CIDR suffixes when address entries omit them', function () {
            const proxy = parseOne(
                'wg://private-key@wg.example.com?publickey=public-key&address=10.0.0.2,[fd00::2]#WG%20Default%20CIDR',
            );

            expectSubset(proxy, {
                type: 'wireguard',
                name: 'WG Default CIDR',
                ip: '10.0.0.2',
                ipv6: 'fd00::2',
                'ip-cidr': 32,
                'ipv6-cidr': 128,
            });
        });

        it('preserves trailing base64 padding in WireGuard key query params', function () {
            const proxy = parseOne(
                'wg://120.233.41.77:19368?publicKey=N+K9fXobvy0vy3VFbn8a7tPRgUNcQbGRwjlyOMx4WHc=&privateKey=QJjrFqqqpbIqfI5qhbYWrPXhaBFmFq71jCj8mMaQE04=&ip=10.0.20.45/16,fd10:10:10:0:10:0:20:45/64&mtu=1420&udp=1#HK-%E5%A4%A7%E5%B8%A6%E5%AE%BD4',
            );

            expectSubset(proxy, {
                type: 'wireguard',
                name: 'HK-大带宽4',
                server: '120.233.41.77',
                port: 19368,
                'public-key': 'N+K9fXobvy0vy3VFbn8a7tPRgUNcQbGRwjlyOMx4WHc=',
                'private-key': 'QJjrFqqqpbIqfI5qhbYWrPXhaBFmFq71jCj8mMaQE04=',
                ip: '10.0.20.45',
                'ip-cidr': 16,
                ipv6: 'fd10:10:10:0:10:0:20:45',
                'ipv6-cidr': 64,
                mtu: 1420,
                udp: true,
            });
        });

        it('parses Trojan URIs with websocket transport', function () {
            const proxy = parseOne(
                'trojan://trojan-pass@trojan-ws.example.com?type=ws&host=ws.example.com&path=%2Fws%3Fed%3D1024%26a%3D1%26b%3D2#Trojan%20WS',
            );

            expectSubset(proxy, {
                type: 'trojan',
                name: 'Trojan WS',
                server: 'trojan-ws.example.com',
                port: 443,
                password: 'trojan-pass',
                network: 'ws',
                'ws-opts': {
                    path: '/ws?a=1&b=2',
                    headers: {
                        Host: 'ws.example.com',
                    },
                    'max-early-data': 1024,
                    'early-data-header-name': 'Sec-WebSocket-Protocol',
                },
            });
        });

        it('parses Trojan IPv6 URIs with valueless flags', function () {
            const proxy = parseOne(
                'trojan://trojan-pass@[2001:db8::1]:443?udp&tfo&ws&wspath=%2Fws#Trojan%20IPv6',
            );

            expectSubset(proxy, {
                type: 'trojan',
                name: 'Trojan IPv6',
                server: '2001:db8::1',
                port: 443,
                network: 'ws',
                udp: true,
                tfo: true,
                'ws-opts': {
                    path: '/ws',
                },
            });

            expectSubset(
                parseOne(
                    'trojan://trojan-pass@2001:db8::1:443#Trojan%20Bare%20IPv6',
                ),
                {
                    server: '2001:db8::1',
                    port: 443,
                },
            );
        });

        it('keeps the trojan name when there is no query string', function () {
            expectSubset(
                parseOne(
                    'trojan://trojan-pass@trojan.example.com:8443#My%20Node',
                ),
                {
                    server: 'trojan.example.com',
                    port: 8443,
                    name: 'My Node',
                },
            );
            expectSubset(
                parseOne(
                    'trojan://trojan-pass@trojan.example.com#Default%20Port',
                ),
                {
                    server: 'trojan.example.com',
                    port: 443,
                    name: 'Default Port',
                },
            );
            expectSubset(
                parseOne('trojan://trojan-pass@[2001:db8::2]#IPv6%20Name'),
                {
                    server: '2001:db8::2',
                    port: 443,
                    name: 'IPv6 Name',
                },
            );
        });

        it('does not double-decode Trojan path query values before extracting early data', function () {
            const proxy = parseOne(
                `trojan://trojan-pass@trojan-ws.example.com?type=ws&host=ws.example.com&path=${encodeURIComponent(
                    '/ws?redirect=%26ed%3D2048',
                )}#Trojan%20WS%20Escaped`,
            );

            expectSubset(proxy, {
                type: 'trojan',
                name: 'Trojan WS Escaped',
                network: 'ws',
                'ws-opts': {
                    path: '/ws?redirect=%26ed%3D2048',
                    headers: {
                        Host: 'ws.example.com',
                    },
                },
            });
            expect(proxy['ws-opts']).to.not.have.property('max-early-data');
            expect(proxy['ws-opts']).to.not.have.property(
                'early-data-header-name',
            );
        });

        it('parses Trojan URIs with pcs as tls fingerprint', function () {
            const proxy = parseOne(
                'trojan://trojan-pass@trojan-ws.example.com?type=ws&host=ws.example.com&path=%2Fws&pcs=fingerprint#Trojan%20WS%20PCS',
            );

            expectSubset(proxy, {
                type: 'trojan',
                name: 'Trojan WS PCS',
                server: 'trojan-ws.example.com',
                port: 443,
                password: 'trojan-pass',
                'tls-fingerprint': 'fingerprint',
                network: 'ws',
                'ws-opts': {
                    path: '/ws',
                    headers: {
                        Host: 'ws.example.com',
                    },
                },
            });
        });

        it('parses Trojan vcn values into mihomo and sidecar fields', function () {
            const proxy = parseOne(
                'trojan://trojan-pass@trojan.example.com:443?vcn=first.example.com%2Csecond.example.com#Trojan%20VCN',
            );

            expect(proxy['name-cert-verify']).to.equal('first.example.com');
            expect(proxy._vcn).to.deep.equal([
                'first.example.com',
                'second.example.com',
            ]);
        });

        it('parses Trojan URIs with grpc reality metadata', function () {
            const proxy = parseOne(
                'trojan://trojan-pass@trojan-grpc.example.com?type=grpc&serviceName=grpc-service&authority=grpc.example.com&mode=multi&security=reality&pbk=pubkey==&sid=08&spx=%2Fspider&extra=%7B%22x%22%3A1%7D&udp=1&tfo=1#Trojan%20Reality',
            );

            expectSubset(proxy, {
                type: 'trojan',
                name: 'Trojan Reality',
                server: 'trojan-grpc.example.com',
                port: 443,
                password: 'trojan-pass',
                network: 'grpc',
                udp: true,
                tfo: true,
                'grpc-opts': {
                    'grpc-service-name': 'grpc-service',
                    '_grpc-type': 'multi',
                    '_grpc-authority': 'grpc.example.com',
                },
                'reality-opts': {
                    'public-key': 'pubkey==',
                    'short-id': '08',
                    '_spider-x': '/spider',
                },
                _mode: 'multi',
                _extra: '{"x":1}',
            });
        });

        it('rejects Trojan URIs with out-of-range ports', function () {
            for (const port of [0, 65536]) {
                expect(
                    parseAll(
                        `trojan://trojan-pass@trojan.example.com:${port}#Invalid%20Port`,
                    ),
                ).to.deep.equal([]);
            }
        });

        it('rejects colon-containing Trojan hosts that are not IPv6', function () {
            expect(
                parseAll('trojan://trojan-pass@host:123:443#Invalid%20Host'),
            ).to.deep.equal([]);
        });

        it('rejects Trojan transport paths that target object prototypes', function () {
            const pollutedKey = 'ws-opts';

            for (const type of ['__proto__.ws', 'constructor.prototype.ws']) {
                delete Object.prototype[pollutedKey];

                try {
                    expect(
                        parseAll(
                            `trojan://trojan-pass@trojan.example.com:443?type=${type}&path=%2Fx#Prototype%20Pollution`,
                        ),
                    ).to.deep.equal([]);
                    expect(
                        Object.prototype.hasOwnProperty.call(
                            Object.prototype,
                            pollutedKey,
                        ),
                    ).to.equal(false);
                } finally {
                    delete Object.prototype[pollutedKey];
                }
            }
        });
    });
});
