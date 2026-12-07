import { SUBS_KEY, COLLECTIONS_KEY } from '@/constants';
import $ from '@/core/app';
import { getFlowInfo } from '@/restful/subscriptions';
import { flowTransfer } from '@/utils/flow';
import { findByName } from '@/utils/database';

function parseArgument(rawArgument) {
    if (rawArgument == null) return {};
    if (typeof rawArgument === 'object') return rawArgument;
    return Object.fromEntries(
        `${rawArgument}`
            .split('&')
            .filter(Boolean)
            .map((item) => {
                const [key, ...value] = item.split('=');
                return [key, value.join('=')];
            }),
    );
}

function parseNames(value) {
    return `${value ?? ''}`
        .split(/,|，/g)
        .map((i) => i.trim())
        .filter((i) => i.length > 0)
        .map((i) => decodeURIComponent(i));
}

function formatBytes(bytes) {
    const { value, unit } = flowTransfer(bytes);
    return `${value}${unit}`;
}

function formatDate(seconds) {
    const date = new Date(seconds * (seconds < 1e12 ? 1000 : 1));
    const pad = (n) => `${n}`.padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
        date.getDate(),
    )}`;
}

async function queryFlow(name) {
    let result;
    await getFlowInfo(
        { params: { name }, query: {} },
        {
            status() {
                return this;
            },
            json(body) {
                result = body;
            },
        },
    );
    return result?.status === 'success' ? result.data : undefined;
}

function describeFlow(name, flow) {
    if (!flow) return `${name}: 无流量信息`;
    const used = (flow.usage?.upload ?? 0) + (flow.usage?.download ?? 0);
    const parts = [
        `已用 ${formatBytes(used)} / ${formatBytes(flow.total)}`,
        `剩余 ${formatBytes(Math.max(flow.total - used, 0))}`,
    ];
    if (flow.expires) parts.push(`到期 ${formatDate(flow.expires)}`);
    if (flow.remainingDays != null) {
        parts.push(`距重置 ${flow.remainingDays} 天`);
    }
    return `${name}: ${parts.join('  ')}`;
}

export async function buildFlowPanel(rawArgument) {
    const arg = parseArgument(rawArgument);
    const subNames = parseNames(arg.subscription ?? arg.sub);
    const colNames = parseNames(arg.collection ?? arg.col);

    const allSubs = $.read(SUBS_KEY) || [];
    const explicit = subNames.length > 0 || colNames.length > 0;
    if (colNames.length > 0) {
        const collections = $.read(COLLECTIONS_KEY) || [];
        for (const colName of colNames) {
            const collection = findByName(collections, colName);
            subNames.push(...(collection?.subscriptions ?? []));
        }
    }
    if (!explicit) subNames.push(...allSubs.map((sub) => sub.name));

    const lines = [];
    for (const name of new Set(subNames)) {
        const sub = findByName(allSubs, name);
        if (!sub) continue;
        const flow = await queryFlow(name);
        if (!flow && !explicit) continue;
        lines.push(
            describeFlow(sub.displayName || sub['display-name'] || name, flow),
        );
    }

    return {
        title: arg.title || '订阅流量',
        content: lines.join('\n') || '没有可显示的订阅',
        style: arg.style || 'info',
    };
}
