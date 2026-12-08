import { SUBS_KEY, COLLECTIONS_KEY } from '@/constants';
import $ from '@/core/app';
import { ENV } from '@/vendor/open-api';
import { findByName } from '@/utils/database';
import { flowTransfer } from '@/utils/flow';
import { fetchFlowInfo } from '@/utils/flow-info';
import { mapWithConcurrency, withTimeout } from '@/utils/concurrency';
import { renderTemplate, formatDate } from '@/utils/flow-info-template';

export const TARGETS = ['surge', 'stash', 'loon', 'egern', 'json'];
export const DEFAULT_CONCURRENCY = 3;
export const MAX_CONCURRENCY = 10;

export const PRESETS = {
    default: {
        line: '{name}: 已用 {used}[ / {total}][  剩余 {remaining}][  到期 {expire}][  距重置 {resetDays} 天]',
    },
    compact: {
        line: '{name}: [剩 {remaining} · ]用 {used}[ · {expire}]',
    },
    detail: {
        line: '{name}[ ({planName})]\\n  已用 {used}[ / {total} ({percent}%)][  剩余 {remaining}][\\n  到期 {expire} (剩 {expireDays} 天)][\\n  距重置 {resetDays} 天]',
    },
    emoji: {
        line: '📦 {name}  ⬆️ {upload}  ⬇️ {download}[  💾 {remaining}][  📅 {expire}]',
    },
};

const DEFAULTS = {
    title: '订阅流量',
    noFlowLine: '{name}: 无流量信息',
    errorLine: '{name}: {error}',
    separator: '\\n',
    empty: '没有可显示的订阅',
    dateFormat: 'YYYY-MM-DD',
};

function safeDecode(value) {
    try {
        return decodeURIComponent(value);
    } catch (e) {
        return value;
    }
}

export function parseArgument(rawArgument) {
    if (rawArgument == null) return {};
    if (typeof rawArgument === 'object') return rawArgument;
    const raw = `${rawArgument}`.trim();
    if (raw.startsWith('{')) {
        try {
            return JSON.parse(raw);
        } catch (e) {
            // fallthrough: 按 a=b&c=d 解析
        }
    }
    return Object.fromEntries(
        raw
            .split('&')
            .filter(Boolean)
            .map((item) => {
                const [key, ...value] = item.split('=');
                return [safeDecode(key), safeDecode(value.join('='))];
            }),
    );
}

function parseNames(value) {
    if (Array.isArray(value)) value = value.join(',');
    return `${value ?? ''}`
        .split(/,|，/g)
        .map((i) => i.trim())
        .filter((i) => i.length > 0);
}

export function normalizeConcurrency(value) {
    const parsed = Number(value);
    if (value == null || value === '' || !Number.isInteger(parsed)) {
        return DEFAULT_CONCURRENCY;
    }
    return Math.min(Math.max(parsed, 1), MAX_CONCURRENCY);
}

export function detectTarget(env = ENV()) {
    if (env.isStash) return 'stash';
    if (env.isLoon) return 'loon';
    if (env.isEgern) return 'egern';
    return 'surge';
}

function resolveOptions(arg) {
    const preset = PRESETS[arg.preset] || PRESETS.default;
    const target = `${arg.target || ''}`.toLowerCase();
    return {
        ...DEFAULTS,
        ...preset,
        ...Object.fromEntries(
            Object.entries(arg).filter(([, v]) => v != null && v !== ''),
        ),
        target: TARGETS.includes(target) ? target : detectTarget(),
        concurrency: normalizeConcurrency(arg.concurrency),
        timeout: Number(arg.timeout) > 0 ? Number(arg.timeout) * 1000 : 0,
    };
}

function formatBytes(bytes) {
    if (bytes == null || Number.isNaN(bytes)) return '';
    const { value, unit } = flowTransfer(bytes);
    return `${value}${unit}`;
}

function toDate(seconds) {
    return new Date(seconds * (seconds < 1e12 ? 1000 : 1));
}

function round1(n) {
    return Math.round(n * 10) / 10;
}

export function buildFlowVars(flow, { dateFormat } = {}) {
    const upload = flow.usage?.upload ?? 0;
    const download = flow.usage?.download ?? 0;
    const used = upload + download;
    const total = flow.total > 0 ? flow.total : undefined;
    const vars = {
        used: formatBytes(used),
        upload: formatBytes(upload),
        download: formatBytes(download),
        total: total != null ? formatBytes(total) : '',
        remaining: total != null ? formatBytes(Math.max(total - used, 0)) : '',
        percent: total != null ? round1((used / total) * 100) : '',
        remainingPercent:
            total != null
                ? round1((Math.max(total - used, 0) / total) * 100)
                : '',
        expire: '',
        expireDays: '',
        resetDays: flow.remainingDays ?? '',
        planName: flow.planName ?? '',
        appUrl: flow.appUrl ?? '',
    };
    if (flow.expires) {
        const date = toDate(flow.expires);
        vars.expire = formatDate(date, dateFormat || DEFAULTS.dateFormat);
        vars.expireDays = Math.max(
            Math.ceil((date.getTime() - Date.now()) / 86400000),
            0,
        );
    }
    return vars;
}

function isNoFlowError(error) {
    return error?.code === 'NO_FLOW_INFO';
}

function describeError(error) {
    return `${error?.details || error?.message || error}`;
}

function resolveSubscriptionNames(subNames, colNames, allSubs) {
    const names = [...subNames];
    if (colNames.length > 0) {
        const collections = $.read(COLLECTIONS_KEY) || [];
        for (const colName of colNames) {
            const collection = findByName(collections, colName);
            names.push(...(collection?.subscriptions ?? []));
        }
    }
    if (subNames.length === 0 && colNames.length === 0) {
        names.push(...allSubs.map((sub) => sub.name));
    }
    return [...new Set(names)].filter((name) => findByName(allSubs, name));
}

/**
 * 收集订阅流量信息, 返回 [{ name, displayName, flow?, error? }], 顺序与输入一致.
 */
export async function collectFlowInfo(names, { concurrency, timeout } = {}) {
    const allSubs = $.read(SUBS_KEY) || [];
    return mapWithConcurrency(
        names,
        normalizeConcurrency(concurrency),
        async (name) => {
            const sub = findByName(allSubs, name) || {};
            const item = {
                name,
                displayName: sub.displayName || sub['display-name'] || name,
            };
            try {
                item.flow = await withTimeout(
                    fetchFlowInfo(name),
                    timeout,
                    `获取流量信息超时`,
                );
            } catch (error) {
                item.error = error;
                $.error(
                    `获取订阅 ${name} 的流量信息失败: ${describeError(error)}`,
                );
            }
            return item;
        },
    );
}

function escapeHtml(text) {
    return `${text}`
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function pick(obj) {
    return Object.fromEntries(
        Object.entries(obj).filter(([, v]) => v != null && v !== ''),
    );
}

export function renderOutput(target, { title, content }, options = {}) {
    switch (target) {
        case 'stash':
            return pick({
                title,
                content,
                icon: options.icon,
                backgroundColor: options.backgroundColor,
                url: options.url,
            });
        case 'loon':
            return {
                title,
                content,
                htmlMessage: escapeHtml(content).replace(/\n/g, '<br>'),
            };
        case 'egern': {
            const lines = `${content}`.split('\n');
            const textColor = options.textColor || '#FFFFFF';
            return pick({
                type: 'widget',
                backgroundColor: options.backgroundColor,
                padding: 16,
                gap: 4,
                children: [
                    {
                        type: 'text',
                        text: title,
                        font: { size: 'headline', weight: 'bold' },
                        textColor,
                    },
                    ...lines.map((text) => ({
                        type: 'text',
                        text,
                        font: { size: 'footnote' },
                        textColor,
                    })),
                ],
            });
        }
        case 'json':
            return { title, content, subscriptions: options.items || [] };
        case 'surge':
        default:
            return pick({
                title,
                content,
                style: options.style || 'info',
                icon: options.icon,
                'icon-color': options.iconColor,
            });
    }
}

export async function buildFlowInfoOutput(rawArgument) {
    const arg = parseArgument(rawArgument);
    const options = resolveOptions(arg);
    const subNames = parseNames(arg.subscription ?? arg.sub);
    const colNames = parseNames(arg.collection ?? arg.col);
    const explicit = subNames.length > 0 || colNames.length > 0;

    const allSubs = $.read(SUBS_KEY) || [];
    const names = resolveSubscriptionNames(subNames, colNames, allSubs);
    const items = await collectFlowInfo(names, options);

    // 未显式指定订阅时, 只展示有流量信息的订阅
    const visible = explicit ? items : items.filter((item) => item.flow);
    const count = visible.length;
    const data = [];
    const lines = visible.map((item, index) => {
        const base = {
            name: item.displayName,
            rawName: item.name,
            index: index + 1,
            count,
        };
        if (item.flow) {
            const vars = { ...buildFlowVars(item.flow, options), ...base };
            data.push({ ...vars, flow: item.flow });
            return renderTemplate(options.line, vars);
        }
        const error = isNoFlowError(item.error)
            ? undefined
            : describeError(item.error);
        data.push({ ...base, error });
        return isNoFlowError(item.error)
            ? renderTemplate(options.noFlowLine, base)
            : renderTemplate(options.errorLine, { ...base, error });
    });

    const separator = renderTemplate(options.separator);
    const content = lines.join(separator) || renderTemplate(options.empty);
    const title = renderTemplate(options.title, { count });
    return renderOutput(
        options.target,
        { title, content },
        { ...options, items: data },
    );
}
