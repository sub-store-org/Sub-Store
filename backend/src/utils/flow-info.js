import {
    NetworkError,
    InternalServerError,
    ResourceNotFoundError,
    RequestInvalidError,
} from '@/restful/errors';
import { SUBS_KEY } from '@/constants';
import $ from '@/core/app';
import { findByName } from '@/utils/database';
import { maskAgeSecretInUrl } from '@/utils/age';
import {
    getFlowHeaders,
    parseFlowHeaders,
    getRmainingDays,
} from '@/utils/flow';

function withStatus(error, statusCode) {
    if (statusCode != null) error.statusCode = statusCode;
    return error;
}

function noFlowError(name, statusCode) {
    return withStatus(
        new RequestInvalidError(
            'NO_FLOW_INFO',
            'N/A',
            `Subscription ${name}: noFlow`,
        ),
        statusCode,
    );
}

function parseFlowError() {
    return new RequestInvalidError(
        'NO_FLOW_INFO',
        'N/A',
        `Failed to parse flow info`,
    );
}

export async function resolveCustomSubUserinfo(sub, proxy) {
    const { name, subUserinfo } = sub;
    if (!/^(?:https?:\/\/|\/api\/file\/)/.test(subUserinfo)) return subUserinfo;
    try {
        return await getFlowHeaders(
            undefined,
            undefined,
            undefined,
            proxy || sub.proxy,
            subUserinfo,
        );
    } catch (e) {
        $.error(
            `订阅 ${name} 使用自定义流量链接获取流量信息时发生错误: ${
                e.message ?? e
            }`,
        );
    }
}

function parseSubscriptionUrl(rawUrl) {
    let url =
        `${rawUrl}`
            .split(/[\r\n]+/)
            .map((i) => i.trim())
            .filter((i) => i.length)?.[0] || '';

    let $arguments = {};
    const rawArgs = url.split('#');
    url = url.split('#')[0];
    if (rawArgs.length > 1) {
        try {
            // 支持 `#${encodeURIComponent(JSON.stringify({arg1: "1"}))}`
            $arguments = JSON.parse(decodeURIComponent(rawArgs[1]));
        } catch (e) {
            for (const pair of rawArgs[1].split('&')) {
                const key = pair.split('=')[0];
                const value = pair.split('=')[1];
                // 部分兼容之前的逻辑 const value = pair.split('=')[1] || true;
                $arguments[key] =
                    value == null || value === ''
                        ? true
                        : decodeURIComponent(value);
            }
        }
    }
    return { url, $arguments };
}

async function fetchLocalFlowInfo(name, sub) {
    const subUserInfo = await resolveCustomSubUserinfo(sub);
    if (!subUserInfo) {
        throw new RequestInvalidError(
            'NO_FLOW_INFO',
            'N/A',
            `Local subscription ${name} has no flow information!`,
        );
    }
    try {
        return { ...parseFlowHeaders(subUserInfo) };
    } catch (e) {
        $.error(
            `Failed to parse flow info for local subscription ${name}: ${
                e.message ?? e
            }`,
        );
        throw parseFlowError();
    }
}

async function fetchRemoteFlowInfo(name, sub, customUrl) {
    let url;
    let $arguments;
    let flowHeaders;
    try {
        ({ url, $arguments } = parseSubscriptionUrl(customUrl || sub.url));
        if ($arguments.noFlow) {
            return { noFlow: true };
        }
        flowHeaders = await getFlowHeaders(
            $arguments?.insecure ? `${url}#insecure` : url,
            $arguments.flowUserAgent,
            undefined,
            sub.proxy,
            $arguments.flowUrl,
            $arguments.flowHeaders,
        );
    } catch (err) {
        throw new NetworkError(
            `URL_NOT_ACCESSIBLE`,
            `The URL for subscription ${name} is inaccessible.`,
        );
    }

    const subUserInfo = await resolveCustomSubUserinfo(sub);
    if (!flowHeaders && !subUserInfo) {
        if (!/^https?/.test(url)) return { noFlow: true };
        throw new InternalServerError(
            'NO_FLOW_INFO',
            'No flow info',
            `Failed to fetch flow headers`,
        );
    }
    try {
        const remainingDays = getRmainingDays({
            resetDay: $arguments.resetDay,
            startDate: $arguments.startDate,
            cycleDays: $arguments.cycleDays,
        });
        const result = {
            ...parseFlowHeaders(
                [subUserInfo, flowHeaders].filter((i) => i).join('; '),
            ),
        };
        if (remainingDays != null) {
            result.remainingDays = remainingDays;
        }
        return { data: result };
    } catch (e) {
        $.error(
            `Failed to parse flow info for subscription ${name}: ${
                e.message ?? e
            }`,
        );
        throw parseFlowError();
    }
}

/**
 * 获取单个订阅的流量信息, 逻辑与 `/api/sub/flow/:name` 一致.
 * 成功时返回流量数据, 失败时抛出带 `statusCode` (可选) 的 restful 错误.
 */
export async function fetchFlowInfo(name, { url, noFlow } = {}) {
    if (url) {
        $.info(`指定远程订阅 URL: ${maskAgeSecretInUrl(url)}`);
    }
    const allSubs = $.read(SUBS_KEY);
    const sub = findByName(allSubs, name);
    if (!sub) {
        throw withStatus(
            new ResourceNotFoundError(
                'RESOURCE_NOT_FOUND',
                `Subscription ${name} does not exist!`,
            ),
            404,
        );
    }
    if (noFlow || sub.noFlow) throw noFlowError(name, 400);
    if (
        sub.source === 'local' &&
        !['localFirst', 'remoteFirst'].includes(sub.mergeSources)
    ) {
        return fetchLocalFlowInfo(name, sub);
    }
    const result = await fetchRemoteFlowInfo(name, sub, url);
    if (result.noFlow) throw noFlowError(name);
    return result.data;
}
