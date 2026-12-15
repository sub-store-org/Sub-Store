import { Buffer } from 'buffer';
import peggy from 'peggy';
import { getLoonGrpcSettings, LOON_TROJAN_GRPC_H2C } from '../../loon-grpc';
import { getLoonXhttpAlpnSettings, setLoonXhttpOption } from '../../loon-xhttp';

const grammars = String.raw`
// global initializer
{{
    function $set(obj, path, value) {
      if (Object(obj) !== obj) return obj;
      if (!Array.isArray(path)) path = path.toString().match(/[^.[\]]+/g) || [];
      path
        .slice(0, -1)
        .reduce((a, c, i) => (Object(a[c]) === a[c] ? a[c] : (a[c] = Math.abs(path[i + 1]) >> 0 === +path[i + 1] ? [] : {})), obj)[
        path[path.length - 1]
      ] = value;
      return obj;
    }
}}

// per-parser initializer
{
    const proxy = {};
    const obfs = {};
    const transport = {};
    const xhttpOpts = {};
    const vlessEncryption = {};
    const shadowTLS = {};
    const $ = {};

    function setXhttpAlpn(endpoint, isDownload = false) {
        const { protocols, httpVersion } = options.getLoonXhttpAlpnSettings(endpoint, isDownload);
        // An explicit default keeps other formats from inheriting the upload ALPN.
        endpoint.alpn = protocols.length ? protocols : [httpVersion];
    }

    function handleTransport() {
        if (transport.type === "tcp") { /* do nothing */ }
        else if (transport.type === "ws") {
            proxy.network = "ws";
            $set(proxy, "ws-opts.path", transport.path);
            $set(proxy, "ws-opts.headers.Host", transport.host);
        } else if (transport.type === "http") {
            proxy.network = "http";
            $set(proxy, "http-opts.path", transport.path);
            $set(proxy, "http-opts.headers.Host", transport.host);
        } else if (transport.type === "grpc") {
            if (proxy.type === "vmess" && proxy.alterId !== 0) {
                throw new Error("VMess gRPC requires AEAD");
            }
            proxy.network = "grpc";
            proxy.udp ??= false;
            const { "service-name": serviceName, mode, host } = transport;
            if (serviceName != null) $set(proxy, "grpc-opts.grpc-service-name", serviceName);
            if (mode != null) $set(proxy, "grpc-opts._grpc-type", mode);
            if (host != null) $set(proxy, "grpc-opts._grpc-authority", host);
            const { tls, maxStreams } = options.getLoonGrpcSettings(
                proxy, proxy.alpn?.join(","), transport["mux-max-streams"]
            );
            proxy.tls = tls;
            if (proxy.type === "trojan" && tls === false) {
                proxy[options.LOON_TROJAN_GRPC_H2C] = true;
            }
            if (maxStreams != null) proxy._loon_grpc_mux_max_streams = maxStreams;
        } else if (transport.type === "xhttp") {
            if (proxy.type === "vmess" && proxy.alterId !== 0) {
                throw new Error("VMess XHTTP requires AEAD");
            }
            proxy.network = "xhttp";
            proxy.udp ??= false;
            setXhttpAlpn(proxy);
            if (transport.path != null) xhttpOpts.path = transport.path;
            if (transport.host != null) xhttpOpts.host = transport.host;
            const download = xhttpOpts["download-settings"];
            if (download) {
                download.tls ??= Boolean(download["reality-opts"]?.["public-key"]);
                setXhttpAlpn(download, true);
                const fingerprint = loonClientFingerprint(download._loon_tls_profile);
                if (fingerprint) download["client-fingerprint"] = fingerprint;
            }
            proxy["xhttp-opts"] = xhttpOpts;
        }
    }

    function handleShadowTLS() {
        if (shadowTLS.password) {
            if (shadowTLS.version < 2) {
                throw new Error("shadow-tls version " + shadowTLS.version + " is not supported");
            }
            proxy.plugin = "shadow-tls";
            proxy["plugin-opts"] = {
                host: shadowTLS.host,
                password: shadowTLS.password,
                version: shadowTLS.version,
            };
            if (proxy.alpn) {
                $set(proxy, "plugin-opts.alpn", proxy.alpn);
                delete proxy.alpn;
            }
        }
    }

    function normalizeVmessSecurity(security) {
        const normalized = String(security || "").trim().toLowerCase();
        const supported = ["none", "auto", "aes-128-gcm", "chacha20-ietf-poly1305"];
        if (!supported.includes(normalized)) return "auto";
        return normalized === "chacha20-ietf-poly1305" ? "chacha20-poly1305" : normalized;
    }

    function loonClientFingerprint(tlsProfile) {
        switch (String(tlsProfile || "").trim()) {
            case "chrome":
            case "chrome147":
                return "chrome";
            case "safari-ios18":
            case "safari-ios-26":
                return "ios";
        }
    }
}

start = (shadowsocksr/shadowsocks/vmess/vless/trojan/https/http/socks5/hysteria2/anytls/tailscale/snell/mieru) {
    return proxy;
}

shadowsocksr = tag equals "shadowsocksr"i address method password (ssr_protocol/ssr_protocol_param/obfs_ssr/obfs_ssr_param/obfs_host/obfs_uri/fast_open/udp_relay/udp_port/tls_profile/alpn/shadow_tls_version/shadow_tls_sni/shadow_tls_password/ip_mode/block_quic/others)*{
    proxy.type = "ssr";
    // handle ssr obfs
    proxy.obfs = obfs.type;
    handleShadowTLS();
}
shadowsocks = tag equals "shadowsocks"i address method password (obfs_typev obfs_hostv)? (obfs_ss/obfs_host/obfs_uri/fast_open/udp_relay/udp_port/tls_profile/alpn/shadow_tls_version/shadow_tls_sni/shadow_tls_password/ip_mode/block_quic/udp_over_tcp/others)* {
    proxy.type = "ss";
    // handle ss obfs
    if (obfs.type == "http" || obfs.type === "tls") {
        proxy.plugin = "obfs";
        $set(proxy, "plugin-opts.mode", obfs.type);
        $set(proxy, "plugin-opts.host", obfs.host);
        $set(proxy, "plugin-opts.path", obfs.path);
    }
    handleShadowTLS();
}
vmess = tag equals "vmess"i address vmess_method uuid (grpc_transport/xhttp_transport/transport/transport_host/transport_path/grpc_option/xhttp_option/over_tls/tls_name/sni/tls_verification/tls_cert_sha256/tls_pubkey_sha256/tls_profile/alpn/vmess_alterId/fast_open/udp_relay/ip_mode/public_key/short_id/block_quic/others)* {
    proxy.type = "vmess";
    proxy.cipher = proxy.cipher || "auto";
    proxy.alterId = proxy.alterId || 0;
    handleTransport();
}
vless = tag equals "vless"i address uuid (grpc_transport/xhttp_transport/transport/transport_host/transport_path/grpc_option/xhttp_option/over_tls/tls_name/sni/tls_verification/tls_cert_sha256/tls_pubkey_sha256/tls_profile/alpn/fast_open/udp_relay/ip_mode/flow/vless_encryption/public_key/short_id/block_quic/others)* {
    proxy.type = "vless";
    const { mode, rtt, padding, "public-keys": publicKeys } = vlessEncryption;
    if (mode && mode !== "none") {
        if (!publicKeys) throw new Error("VLESS encryption requires public keys");
        proxy.encryption = ["mlkem768x25519plus", mode, rtt || "0rtt", padding, publicKeys].filter(Boolean).join(".");
    }
    handleTransport();
}
trojan = tag equals "trojan"i address password (grpc_transport/xhttp_transport/transport/transport_host/transport_path/grpc_option/xhttp_option/over_tls/tls_name/sni/tls_verification/tls_cert_sha256/tls_pubkey_sha256/tls_profile/alpn/fast_open/udp_relay/ip_mode/public_key/short_id/block_quic/others)* {
    proxy.type = "trojan";
    handleTransport();
}
anytls = tag equals "anytls"i address password (transport/transport_host/transport_path/over_tls/tls_name/sni/tls_verification/tls_cert_sha256/tls_pubkey_sha256/tls_profile/alpn/fast_open/udp_relay/ip_mode/public_key/short_id/block_quic/idle_session_check_interval/idle_session_timeout/min_idle_session/max_stream_count/others)* {
    proxy.type = "anytls";
    handleTransport();
}
hysteria2 = tag equals "hysteria2"i address password (tls_name/sni/tls_verification/tls_cert_sha256/tls_pubkey_sha256/tls_profile/alpn/udp_relay/fast_open/download_bandwidth/server_ports/hop_interval/hysteria2_obfs_password/ecn/ip_mode/block_quic/others)* {
    proxy.type = "hysteria2";
}
https = tag equals "https"i address (username password)? (tls_name/sni/tls_verification/tls_cert_sha256/tls_pubkey_sha256/tls_profile/alpn/fast_open/udp_relay/ip_mode/block_quic/others)* {
    proxy.type = "http";
    proxy.tls = true;
}
http = tag equals "http"i address (username password)? (fast_open/udp_relay/ip_mode/block_quic/others)* {
    proxy.type = "http";
}
socks5 = tag equals "socks5"i address (username password)? (over_tls/tls_name/sni/tls_verification/tls_cert_sha256/tls_pubkey_sha256/tls_profile/alpn/fast_open/udp_relay/ip_mode/block_quic/others)* {
    proxy.type = "socks5";
}
tailscale = tag equals "tailscale"i (tailscale_string/tailscale_bool/tailscale_mtu/idle_session_timeout/udp_relay/block_quic/others)* {
    proxy.type = "tailscale";
    if (proxy["exit-node"] === "auto") proxy["exit-node"] = "auto:any";
    if (proxy["exit-node"] === "none") proxy["exit-node"] = "";
}
snell = tag equals ("snell"i/"opensnell"i) address snell_positional_psk? (snell_psk/snell_version/snell_obfs/obfs_host/obfs_uri/udp_relay/ip_mode/block_quic/others)* {
    if (!proxy.psk) throw new Error("Missing Snell PSK");
    proxy.type = "snell";
    proxy.version ??= 4;
    proxy.udp ??= false;
    if (obfs.type === "http") {
        proxy["obfs-opts"] = { mode: obfs.type, host: obfs.host, path: obfs.path };
    }
}
mieru = tag equals "mieru"i address comma user:option_value comma pass:option_value (udp_relay/ip_mode/block_quic/mieru_traffic_pattern/others)* {
    proxy.type = "mieru";
    proxy.transport = "TCP";
    proxy.username = user;
    proxy.password = pass;
    proxy.udp ??= false;
}

tailscale_string = comma key:("auth-key"/"control-url"/"hostname"/"exit-node"/"path-mode"/"ip-mode") equals value:(
    '"' match:$[^"]* '"' { return match; }
    / match:$[^,"]* { return match.trim(); }
) {
    if (value !== "" || key === "exit-node") {
        proxy[key === "ip-mode" ? "ip-version" : key] = value;
    }
}
tailscale_bool = comma key:("accept-routes"/"accept-dns"/"magic-dns") equals flag:bool { proxy[key] = flag; }
tailscale_mtu = comma "mtu" equals match:$[0-9]+ { proxy.mtu = Number(match); }

address = comma server:server comma port:port {
    proxy.server = server;
    proxy.port = port;
}

server = ip/domain

ip = & {
    const start = peg$currPos;
    let j = start;
    while (j < input.length) {
        if (input[j] === ",") break;
        j++;
    }
    peg$currPos = j;
    $.ip = input.substring(start, j).trim();
    return true;
} { return $.ip; }

domain = match:[0-9a-zA-z-_.]+ { 
    const domain = match.join(""); 
    if (/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9][a-z0-9-]{0,61}[a-z0-9]/.test(domain)) {
        return domain;
    }
    throw new Error("Invalid domain: " + domain);
}

port = digits:[0-9]+ { 
    const port = parseInt(digits.join(""), 10); 
    if (port >= 0 && port <= 65535) {
    	return port;
    }
    throw new Error("Invalid port number: " + port);
}

method = comma cipher:cipher { 
    proxy.cipher = cipher;
}
vmess_method = comma cipher:$[^,]+ {
    proxy.cipher = normalizeVmessSecurity(cipher);
}
cipher = ("aes-128-cfb"/"aes-128-ctr"/"aes-128-gcm"/"aes-192-cfb"/"aes-192-ctr"/"aes-192-gcm"/"aes-256-cfb"/"aes-256-ctr"/"aes-256-gcm"/"auto"/"bf-cfb"/"camellia-128-cfb"/"camellia-192-cfb"/"camellia-256-cfb"/"chacha20-ietf-poly1305"/"chacha20-ietf"/"chacha20-poly1305"/"chacha20"/"none"/"rc4-md5"/"rc4"/"salsa20"/"xchacha20-ietf-poly1305"/"2022-blake3-aes-128-gcm"/"2022-blake3-aes-256-gcm");

username = & {
    let j = peg$currPos; 
    let start, end;
    let first = true;
    while (j < input.length) {
        if (input[j] === ',') {
            if (first) {
                start = j + 1;
                first = false;
            } else {
                end = j;
                break;
            }
        }
        j++;
    }
    const match = input.substring(start, end);
    if (match.indexOf("=") === -1) {
        $.username = match;
        peg$currPos = end;
        return true;
    }
} { proxy.username = $.username; }
password = comma '"' match:[^"]* '"' { proxy.password = match.join(""); }
uuid = comma '"' match:[^"]+ '"' { proxy.uuid = match.join(""); }

obfs_typev = comma type:("http"/"tls") { obfs.type = type; }
obfs_hostv = comma match:[^,]+ { obfs.host = match.join(""); }

obfs_ss = comma "obfs-name" equals type:("http"/"tls") { obfs.type = type; }

obfs_ssr = comma "obfs" equals type:("plain"/"http_simple"/"http_post"/"random_head"/"tls1.2_ticket_auth"/"tls1.2_ticket_fastauth") { obfs.type = type; }
obfs_ssr_param = comma "obfs-param" equals match:$[^,]+ { proxy["obfs-param"] = match; }

obfs_host = comma "obfs-host" equals value:option_value { obfs.host = value; }
obfs_uri = comma "obfs-uri" equals value:option_value { obfs.path = value; }

snell_positional_psk = comma psk:quoted_value { proxy.psk = psk; }
snell_psk = comma "psk" equals psk:option_value { proxy.psk = psk; }
snell_version = comma "version" equals version:$[0-9]+ { proxy.version = Number(version); }
snell_obfs = comma ("obfs-name"/"obfs") equals type:("none"/"http") { obfs.type = type; }

transport = comma "transport" equals type:("tcp"/"ws"/"http") { transport.type = type; }
transport_host = comma "host" equals value:option_value { transport.host = value; }
transport_path = comma "path" equals value:option_value { transport.path = value; }

grpc_transport = comma "transport" equals "grpc" { transport.type = "grpc"; }
grpc_option = comma "grpc-" key:("service-name"/"mode"/"mux-max-streams") equals value:option_value {
    transport[key] = value;
}

xhttp_transport = comma "transport" equals "xhttp" { transport.type = "xhttp"; }
xhttp_option = comma "xhttp-" key:$[a-z0-9-]+ equals value:option_value {
    options.setLoonXhttpOption(xhttpOpts, key, value);
}

ssr_protocol = comma "protocol" equals protocol:("origin"/"auth_sha1_v4"/"auth_aes128_md5"/"auth_aes128_sha1"/"auth_chain_a"/"auth_chain_b") { proxy.protocol = protocol; }
ssr_protocol_param = comma "protocol-param" equals param:$[^=,]+ { proxy["protocol-param"] = param; }

vmess_alterId = comma "alterId" equals alterId:$[0-9]+ { proxy.alterId = parseInt(alterId); } 

udp_port = comma "udp-port" equals match:$[0-9]+ { proxy["udp-port"] = parseInt(match.trim()); }
shadow_tls_version = comma "shadow-tls-version" equals match:$[0-9]+ { shadowTLS.version = parseInt(match.trim()); }
shadow_tls_sni = comma "shadow-tls-sni" equals match:[^,]+ { shadowTLS.host = match.join(""); }
shadow_tls_password = comma "shadow-tls-password" equals match:[^,]+ { shadowTLS.password = match.join("").replace(/^"(.*?)"$/, '$1').replace(/^'(.*?)'$/, '$1'); }

over_tls = comma "over-tls" equals flag:bool { proxy.tls = flag; }
tls_name = comma sni:("tls-name") equals match:[^,]+ { proxy.sni = match.join("").replace(/^"(.*)"$/, '$1'); }
sni = comma "sni" equals match:[^,]+ { proxy.sni = match.join("").replace(/^"(.*)"$/, '$1'); }
tls_verification = comma "skip-cert-verify" equals flag:bool { proxy["skip-cert-verify"] = flag; }
tls_cert_sha256 = comma "tls-cert-sha256" equals match:[^,]+ { proxy["tls-fingerprint"] = match.join("").replace(/^"(.*)"$/, '$1'); }
tls_pubkey_sha256 = comma "tls-pubkey-sha256" equals match:[^,]+ { proxy["tls-pubkey-sha256"] = match.join("").replace(/^"(.*)"$/, '$1'); }
tls_profile = comma "tls-profile" equals match:[^,]+ {
    const tlsProfile = match.join("").replace(/^"(.*)"$/, '$1').trim();
    proxy["_loon_tls_profile"] = tlsProfile;
    const clientFingerprint = loonClientFingerprint(tlsProfile);
    if (clientFingerprint) proxy["client-fingerprint"] = clientFingerprint;
}
alpn = comma "alpn" equals match:option_value {
    const values = match
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item !== "");
    if (values.length > 0) proxy.alpn = values;
}

flow = comma "flow" equals match:[^,]+ { proxy["flow"] = match.join("").replace(/^"(.*)"$/, '$1'); }
vless_encryption = comma "encryption-" key:("mode"/"rtt"/"public-keys"/"padding") equals value:option_value {
    vlessEncryption[key] = value;
}
public_key = comma "public-key" equals match:[^,]+ { proxy["reality-opts"] = proxy["reality-opts"] || {}; proxy["reality-opts"]["public-key"] = match.join("").replace(/^"(.*)"$/, '$1'); }
short_id = comma "short-id" equals value:option_value { proxy["reality-opts"] = proxy["reality-opts"] || {}; proxy["reality-opts"]["short-id"] = value; }

fast_open = comma "fast-open" equals flag:bool { proxy.tfo = flag; }
udp_relay = comma "udp" equals flag:bool { proxy.udp = flag; }
ip_mode = comma "ip-mode" equals match:[^,]+ { proxy["ip-version"] = match.join(""); }

ecn = comma "ecn" equals flag:bool { proxy.ecn = flag; }
download_bandwidth = comma "download-bandwidth" equals match:[^,]+ { proxy.down = match.join(""); }
server_ports = comma "server-ports" equals '"' match:$[^"]+ '"' { proxy.ports = match.trim().replace(/\s*-\s*/g, "-").replace(/\s*,\s*/g, ","); }
hop_interval = comma "hop-interval" equals match:$[0-9]+ { proxy["hop-interval"] = parseInt(match, 10); }
hysteria2_obfs_password = comma key:("gecko-password-base64"/"gecko-password"/"salamander-password") equals value:option_value {
    if (obfs.passwordKey && obfs.passwordKey !== key) {
        throw new Error("Loon Hysteria 2 obfuscation password options are mutually exclusive");
    }
    obfs.passwordKey = key;
    proxy.obfs = key === "salamander-password" ? "salamander" : "gecko";
    proxy["obfs-password"] = key === "gecko-password-base64" ? options.decodeGeckoPassword(value) : value;
}

mieru_traffic_pattern = comma "traffic-pattern" equals value:option_value {
    if (value) proxy["traffic-pattern"] = value;
}

block_quic = comma "block-quic" equals flag:bool { if(flag) proxy["block-quic"] = "on"; else proxy["block-quic"] = "off"; }

idle_session_check_interval = comma "idle-session-check-interval" equals match:$[0-9]+ { proxy["idle-session-check-interval"] = parseInt(match.trim()); }
idle_session_timeout = comma "idle-session-timeout" equals match:$[0-9]+ { proxy["idle-session-timeout"] = parseInt(match.trim()); }
min_idle_session = comma "min-idle-session" equals match:$[0-9]+ { proxy["min-idle-session"] = parseInt(match.trim()); }
max_stream_count = comma "max-stream-count" equals match:$[0-9]+ { proxy["max-stream-count"] = parseInt(match.trim()); }

udp_over_tcp = comma "udp-over-tcp" equals flag:bool { proxy["udp-over-tcp"] = true; proxy["udp-over-tcp-version"] = 2; }

server_dns = comma "server-dns" equals value:(
    '"' match:$[^"]* '"' { return match; }
    / $(!(comma [a-zA-Z0-9_-]+ equals) [^"])*
) {
    proxy["server-dns"] = value.split(",").map((item) => item.trim()).filter(Boolean);
}

interface_option = comma key:("interface"/"allow-other-interface") equals value:option_value {
    options.setLoonInterfaceOption(proxy, key, value);
}

tag = match:[^=,]* { proxy.name = match.join("").trim(); }
quoted_value = '"' match:$[^"]* '"' { return match; }
option_value = quoted_value / match:$[^,"]* { return match.trim(); }
comma = _ "," _
equals = _ "=" _
_ = [ \r\t]*
bool = b:("true"/"false") { return b === "true" }
others = server_dns / interface_option / (comma [^=,]+ equals [^=,]+)
`;

export function setLoonInterfaceOption(proxy, key, value) {
    value = value.trim();
    if (key === 'interface') {
        if (value) proxy.interface = value;
    } else if (value === 'true' || value === 'false') {
        proxy[key] = value === 'true';
    }
}

function decodeGeckoPassword(value) {
    const bytes = Buffer.from(value, 'base64');
    const password = bytes.toString('utf8');
    if (
        bytes.toString('base64') !== value ||
        !bytes.equals(Buffer.from(password, 'utf8'))
    ) {
        throw new Error('Invalid Loon Hysteria 2 gecko-password-base64');
    }
    return password;
}

let parser;
export default function getParser() {
    if (!parser) {
        const generated = peggy.generate(grammars);
        parser = {
            parse: (input) =>
                generated.parse(input, {
                    getLoonGrpcSettings,
                    LOON_TROJAN_GRPC_H2C,
                    getLoonXhttpAlpnSettings,
                    setLoonXhttpOption,
                    setLoonInterfaceOption,
                    decodeGeckoPassword,
                }),
        };
    }
    return parser;
}
