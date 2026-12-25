import { resolveCollectionSubscriptions } from '@/utils/collection-subscriptions';
import $ from '@/core/app';
import {
    ARTIFACTS_KEY,
    COLLECTIONS_KEY,
    RULES_KEY,
    SUBS_KEY,
    FILES_KEY,
    SETTINGS_KEY,
} from '@/constants';
import { failed, success } from '@/restful/response';
import { InternalServerError, ResourceNotFoundError } from '@/restful/errors';
import {
    formatArtifactLogName,
    shouldSyncArtifactInGlobalCron,
} from '@/utils/artifact-cron';
import { findByName, updateByName } from '@/utils/database';
import download from '@/utils/download';
import { ProxyUtils } from '@/core/proxy-utils';
import { RuleUtils } from '@/core/rule-utils';
import {
    normalizeArtifactSyncBatchSize,
    syncToGist,
} from '@/restful/artifacts';
import {
    buildEmptySubscriptionOutput,
    handleIgnoreFailedRemoteSubError,
    notifyIgnoreFailedRemoteSubFallback,
    resolveIgnoreFailedRemoteSubMode,
    shouldFallbackIgnoreFailedRemoteSub,
    shouldNotifyIgnoreFailedRemoteSub,
} from '@/restful/ignore-failed-remote-sub';
import { normalizeClashYaml } from '@/core/proxy-utils/preprocessors';
import { applyAgeOutputEncryption } from '@/restful/age-output';
import { maskAgeSecretInUrl } from '@/utils/age';
import { isMihomoConfigFile, normalizeFileConfig } from '@/utils/file-type';

const MIHOMO_CONFIG_STATE_KEY = Symbol.for('sub-store.mihomo-config-state');

export default function register($app) {
    // Initialization
    if (!$.read(ARTIFACTS_KEY)) $.write({}, ARTIFACTS_KEY);

    // sync all artifacts
    $app.get('/api/sync/artifacts', syncAllArtifacts);
    $app.get('/api/sync/artifact/:name', syncArtifact);
}

const MERGE_SOURCE_MODES = ['localFirst', 'remoteFirst'];
const MIHOMO_PROFILE_FILE_SOURCE_TYPES = ['local', 'remote'];
const MIHOMO_CONFIG_SOURCE_TYPES = [
    'collection',
    'local',
    'none',
    'remote',
    'subscription',
];

function formatAgeSafeUrls(errors) {
    return Object.keys(errors).map(maskAgeSecretInUrl).join(', ');
}

function isMergeSourceMode(mode) {
    return MERGE_SOURCE_MODES.includes(mode);
}

function normalizeFileSourceType(file) {
    if (isMihomoConfigFile(file)) {
        return normalizeMihomoConfigSourceType(file);
    }
    return file?.source;
}

function normalizeMihomoConfigSourceType(file) {
    return MIHOMO_CONFIG_SOURCE_TYPES.includes(file?.sourceType)
        ? file.sourceType
        : 'collection';
}

function normalizeRawFiles(raw) {
    return (Array.isArray(raw) ? raw : [raw]).flat();
}

function joinRawFileContent(raw) {
    return normalizeRawFiles(raw)
        .filter((i) => i != null && i !== '')
        .join('\n');
}

function resolveFileIgnoreFailedRemoteFile(file, ignoreFailedRemoteFile) {
    if (ignoreFailedRemoteFile != null && ignoreFailedRemoteFile !== '') {
        return ignoreFailedRemoteFile;
    }
    return file.ignoreFailedRemoteFile;
}

async function downloadFileSources({
    file,
    sourceUrl,
    ua,
    proxy,
    noCache,
    noFlow,
    ignoreFailedRemoteFile,
    notifyTitle = '🌍 Sub-Store 处理文件失败',
}) {
    const errors = {};
    const urls = `${sourceUrl || ''}`
        .split(/[\r\n]+/)
        .map((i) => i.trim())
        .filter((i) => i.length);
    if (urls.length === 0) {
        throw new Error(`文件 ${file.name} 未配置远程文件 URL`);
    }

    const raw = await Promise.all(
        urls.map(async (url) => {
            try {
                return await download(
                    url,
                    ua || file.ua,
                    undefined,
                    file.proxy || proxy,
                    undefined,
                    undefined,
                    noCache || file.noCache,
                    undefined,
                    { noFlow },
                );
            } catch (err) {
                errors[url] = err;
                $.error(
                    `文件 ${file.name} 的远程文件 ${maskAgeSecretInUrl(
                        url,
                    )} 发生错误: ${err}`,
                );
                return '';
            }
        }),
    );

    const fileIgnoreFailedRemoteFile = resolveFileIgnoreFailedRemoteFile(
        file,
        ignoreFailedRemoteFile,
    );

    if (Object.keys(errors).length > 0) {
        if (!fileIgnoreFailedRemoteFile) {
            throw new Error(
                `文件 ${file.name} 的远程文件 ${formatAgeSafeUrls(
                    errors,
                )} 发生错误, 请查看日志`,
            );
        } else if (fileIgnoreFailedRemoteFile === 'enabled') {
            $.notify(
                notifyTitle,
                `❌ ${file.name}`,
                `远程文件 ${formatAgeSafeUrls(errors)} 发生错误, 请查看日志`,
            );
        }
    }

    return raw;
}

async function resolveFileRawContent(
    file,
    {
        url,
        ua,
        content,
        mergeSources,
        ignoreFailedRemoteFile,
        proxy,
        noCache,
        noFlow,
        notifyTitle,
    } = {},
) {
    if (content && !isMergeSourceMode(mergeSources)) {
        return content;
    }

    if (url) {
        const raw = await downloadFileSources({
            file,
            sourceUrl: url,
            ua,
            proxy,
            noCache,
            noFlow,
            ignoreFailedRemoteFile,
            notifyTitle,
        });
        if (mergeSources === 'localFirst') {
            raw.unshift(content);
        } else if (mergeSources === 'remoteFirst') {
            raw.push(content);
        }
        return raw;
    }

    if (
        normalizeFileSourceType(file) === 'local' &&
        !isMergeSourceMode(file.mergeSources)
    ) {
        return file.content;
    }

    const raw = await downloadFileSources({
        file,
        sourceUrl: file.url,
        ua,
        proxy,
        noCache,
        noFlow,
        ignoreFailedRemoteFile,
        notifyTitle,
    });

    if (file.mergeSources === 'localFirst') {
        raw.unshift(file.content);
    } else if (file.mergeSources === 'remoteFirst') {
        raw.push(file.content);
    }

    return raw;
}

async function prepareMihomoProfileContent(file, sourceOptions = {}) {
    const { returnConfig = false, ...rawSourceOptions } = sourceOptions;
    const config = {};
    const sourceType = normalizeMihomoConfigSourceType(file);
    if (sourceType === 'none') {
        return returnConfig ? { config } : ProxyUtils.yaml.safeDump(config);
    }

    if (MIHOMO_PROFILE_FILE_SOURCE_TYPES.includes(sourceType)) {
        const raw = await resolveFileRawContent(file, rawSourceOptions);
        if (file?.mode !== 'proxy') {
            const content = joinRawFileContent(raw);
            return returnConfig ? { content } : content;
        }

        const proxies = normalizeRawFiles(raw)
            .map((i) => ProxyUtils.parse(i))
            .flat();
        if (proxies.length === 0) {
            throw new Error(`文件 ${file.name} 中不含有效节点`);
        }
        config.proxies = ProxyUtils.produce(
            proxies,
            'mihomo',
            'internal',
            {
                'delete-underscore-fields': true,
                'include-unsupported-proxy': file?.includeUnsupportedProxy,
            },
        );
    } else {
        config.proxies = await produceArtifact({
            type: sourceType,
            name: file?.sourceName,
            platform: 'mihomo',
            produceType: 'internal',
            produceOpts: {
                'delete-underscore-fields': true,
                'include-unsupported-proxy': file?.includeUnsupportedProxy,
            },
            noFlow: rawSourceOptions.noFlow,
        });
    }
    return returnConfig ? { config } : ProxyUtils.yaml.safeDump(config);
}

function createMihomoFileInput(config, $options, file) {
    const state = { config, content: null };
    const getLazyContent = () => {
        if (state.content == null && state.config != null) {
            state.content = ProxyUtils.yaml.safeDump(state.config);
        }
        return state.content ?? '';
    };
    const lazyFiles = [undefined];
    Object.defineProperty(lazyFiles, 0, {
        enumerable: true,
        configurable: true,
        get: getLazyContent,
    });
    const input = {
        $files: lazyFiles,
        $options,
        $file: file,
        [MIHOMO_CONFIG_STATE_KEY]: state,
    };
    Object.defineProperty(input, '$content', {
        enumerable: true,
        configurable: true,
        get: getLazyContent,
        set(val) {
            state.content = val;
            state.config = null;
        },
    });
    return input;
}

async function produceArtifact({
    type,
    name,
    platform,
    url,
    ua,
    content,
    mergeSources,
    ignoreFailedRemoteSub,
    ignoreFailedRemoteFile,
    produceType,
    produceOpts = {},
    subscription,
    file: sourceFile,
    awaitCustomCache,
    $options,
    proxy,
    noCache,
    noFlow,
    all,
    includeRaw,
}) {
    platform = platform || 'JSON';

    if (['subscription', 'sub'].includes(type)) {
        let sub;
        if (name) {
            const allSubs = $.read(SUBS_KEY);
            sub = findByName(allSubs, name);
            if (!sub) throw new Error(`找不到订阅 ${name}`);
        } else if (subscription) {
            sub = subscription;
        } else {
            throw new Error('未提供订阅名称或订阅数据');
        }
        const subIgnoreFailedRemoteSub = resolveIgnoreFailedRemoteSubMode(
            ignoreFailedRemoteSub,
            sub.ignoreFailedRemoteSub,
        );
        const skipFlow = noFlow || sub.noFlow;
        let sourceRaw = [];

        try {
            let raw;
            if (
                content &&
                !['localFirst', 'remoteFirst'].includes(mergeSources)
            ) {
                raw = content;
                sourceRaw = content;
            } else if (url) {
                const errors = {};
                const downloaded = await Promise.all(
                    url
                        .split(/[\r\n]+/)
                        .map((i) => i.trim())
                        .filter((i) => i.length)
                        .map(async (url) => {
                            try {
                                return await download(
                                    url,
                                    ua || sub.ua,
                                    undefined,
                                    proxy || sub.proxy,
                                    undefined,
                                    awaitCustomCache,
                                    noCache || sub.noCache,
                                    true,
                                    { returnRaw: true, noFlow: skipFlow },
                                );
                            } catch (err) {
                                errors[url] = err;
                                $.error(
                                    `订阅 ${sub.name} 的远程订阅 ${maskAgeSecretInUrl(
                                        url,
                                    )} 发生错误: ${err}`,
                                );
                                return '';
                            }
                        }),
                );
                raw = downloaded.map((i) => i.result ?? i);
                sourceRaw = downloaded.map((i) => i.raw ?? i);

                if (Object.keys(errors).length > 0) {
                    const message = `订阅 ${
                        sub.name
                    } 的远程订阅 ${formatAgeSafeUrls(
                        errors,
                    )} 发生错误, 请查看日志`;
                    handleIgnoreFailedRemoteSubError({
                        mode: subIgnoreFailedRemoteSub,
                        message,
                        notify: () => {
                            $.notify(
                                `🌍 Sub-Store 处理订阅失败`,
                                `❌ ${sub.name}`,
                                message,
                            );
                        },
                    });
                }
                if (mergeSources === 'localFirst') {
                    raw.unshift(content);
                    sourceRaw.unshift(content);
                } else if (mergeSources === 'remoteFirst') {
                    raw.push(content);
                    sourceRaw.push(content);
                }
            } else if (
                sub.source === 'local' &&
                !['localFirst', 'remoteFirst'].includes(sub.mergeSources)
            ) {
                raw = sub.content;
                sourceRaw = sub.content;
            } else {
                const errors = {};
                const downloaded = await Promise.all(
                    sub.url
                        .split(/[\r\n]+/)
                        .map((i) => i.trim())
                        .filter((i) => i.length)
                        .map(async (url) => {
                            try {
                                return await download(
                                    url,
                                    ua || sub.ua,
                                    undefined,
                                    proxy || sub.proxy,
                                    undefined,
                                    awaitCustomCache,
                                    noCache || sub.noCache,
                                    true,
                                    { returnRaw: true, noFlow: skipFlow },
                                );
                            } catch (err) {
                                errors[url] = err;
                                $.error(
                                    `订阅 ${sub.name} 的远程订阅 ${maskAgeSecretInUrl(
                                        url,
                                    )} 发生错误: ${err}`,
                                );
                                return '';
                            }
                        }),
                );
                raw = downloaded.map((i) => i.result ?? i);
                sourceRaw = downloaded.map((i) => i.raw ?? i);

                if (Object.keys(errors).length > 0) {
                    const message = `订阅 ${
                        sub.name
                    } 的远程订阅 ${formatAgeSafeUrls(
                        errors,
                    )} 发生错误, 请查看日志`;
                    handleIgnoreFailedRemoteSubError({
                        mode: subIgnoreFailedRemoteSub,
                        message,
                        notify: () => {
                            $.notify(
                                `🌍 Sub-Store 处理订阅失败`,
                                `❌ ${sub.name}`,
                                message,
                            );
                        },
                    });
                }
                if (sub.mergeSources === 'localFirst') {
                    raw.unshift(sub.content);
                    sourceRaw.unshift(sub.content);
                } else if (sub.mergeSources === 'remoteFirst') {
                    raw.push(sub.content);
                    sourceRaw.push(sub.content);
                }
            }
            if (produceType === 'raw') {
                const result = JSON.stringify(
                    (Array.isArray(raw) ? raw : [raw]).flat(),
                );
                return includeRaw
                    ? {
                          result,
                          raw: Array.isArray(sourceRaw) ? sourceRaw : [sourceRaw],
                      }
                    : result;
            }
            // parse proxies
            let proxies = (Array.isArray(raw) ? raw : [raw])
                .map((i) => ProxyUtils.parse(i))
                .flat();

            proxies.forEach((proxy) => {
                proxy._subName = sub.name;
                proxy._subDisplayName = sub.displayName;
            });
            // apply processors
            proxies = await ProxyUtils.process(
                proxies,
                sub.process || [],
                platform,
                { [sub.name]: sub },
                $options,
                sourceRaw,
                { noFlow: skipFlow },
            );
            if (proxies.length === 0) {
                throw new Error(`订阅 ${name} 中不含有效节点`);
            }
            // check duplicate
            const exist = {};
            for (const proxy of proxies) {
                if (exist[proxy.name]) {
                    $.notify(
                        '🌍 Sub-Store',
                        `⚠️ 订阅 ${name} 包含重复节点 ${proxy.name}！`,
                        '请仔细检测配置！',
                        {
                            'media-url':
                                'https://cdn3.iconfinder.com/data/icons/seo-outline-1/512/25_code_program_programming_develop_bug_search_developer-512.png',
                        },
                    );
                    break;
                }
                exist[proxy.name] = true;
            }
            // produce
            const result = ProxyUtils.produce(
                proxies,
                platform,
                produceType,
                produceOpts,
            );
            return includeRaw
                ? {
                      result,
                      raw: Array.isArray(sourceRaw) ? sourceRaw : [sourceRaw],
                  }
                : result;
        } catch (err) {
            if (!shouldFallbackIgnoreFailedRemoteSub(subIgnoreFailedRemoteSub)) {
                throw err;
            }

            notifyIgnoreFailedRemoteSubFallback({
                mode: subIgnoreFailedRemoteSub,
                error: err,
                notify: (error) => {
                    $.notify(
                        `🌍 Sub-Store 处理订阅失败`,
                        `❌ ${sub.name}`,
                        `🤔 原因：${error.message ?? error}`,
                    );
                },
            });
            $.error(
                `订阅 ${sub.name} 启用兜底后返回空结果: ${err.message ?? err}`,
            );

            const result = buildEmptySubscriptionOutput({
                platform,
                produceType,
                produceOpts,
            });
            return includeRaw
                ? {
                      result,
                      raw: Array.isArray(sourceRaw) ? sourceRaw : [sourceRaw],
                  }
                : result;
        }
    } else if (['collection', 'col'].includes(type)) {
        const allSubs = $.read(SUBS_KEY);
        const allCols = $.read(COLLECTIONS_KEY);
        const collection = findByName(allCols, name);
        if (!collection) throw new Error(`找不到组合订阅 ${name}`);
        const subnames = resolveCollectionSubscriptions(collection, allSubs);
        const collectionIgnoreFailedRemoteSub = resolveIgnoreFailedRemoteSubMode(
            ignoreFailedRemoteSub,
            collection.ignoreFailedRemoteSub,
        );
        const skipFlow = noFlow || collection.noFlow;
        const rawResults = {};

        try {
            const results = {};
            const errors = {};
            let processed = 0;

            await Promise.all(
                subnames.map(async (name) => {
                    const sub = findByName(allSubs, name);
                    const subMode = resolveIgnoreFailedRemoteSubMode(
                        sub.ignoreFailedRemoteSub,
                    );
                    const passThroughUA = sub.passThroughUA;
                    let reqUA = sub.ua;
                    if (passThroughUA) {
                        $.info(
                            `订阅开启了透传 User-Agent, 使用请求的 User-Agent: ${ua}`,
                        );
                        reqUA = ua;
                    }
                    try {
                        $.info(`正在处理子订阅：${sub.name}...`);
                        let raw;
                        let sourceRaw;
                        if (
                            sub.source === 'local' &&
                            !['localFirst', 'remoteFirst'].includes(
                                sub.mergeSources,
                            )
                        ) {
                            raw = sub.content;
                            sourceRaw = sub.content;
                        } else {
                            const errors = {};
                            const downloaded = await Promise.all(
                                sub.url
                                    .split(/[\r\n]+/)
                                    .map((i) => i.trim())
                                    .filter((i) => i.length)
                                    .map(async (url) => {
                                        try {
                                            return await download(
                                                url,
                                                reqUA,
                                                undefined,
                                                proxy ||
                                                    sub.proxy ||
                                                    collection.proxy,
                                                undefined,
                                                undefined,
                                                noCache || sub.noCache,
                                                true,
                                                {
                                                    returnRaw: true,
                                                    noFlow:
                                                        skipFlow || sub.noFlow,
                                                },
                                            );
                                        } catch (err) {
                                            errors[url] = err;
                                            $.error(
                                                `订阅 ${
                                                    sub.name
                                                } 的远程订阅 ${maskAgeSecretInUrl(
                                                    url,
                                                )} 发生错误: ${err}`,
                                            );
                                            return '';
                                        }
                                    }),
                            );
                            raw = downloaded.map((i) => i.result ?? i);
                            sourceRaw = downloaded.map((i) => i.raw ?? i);

                            if (Object.keys(errors).length > 0) {
                                const message = `订阅 ${
                                    sub.name
                                } 的远程订阅 ${formatAgeSafeUrls(
                                    errors,
                                )} 发生错误, 请查看日志`;
                                handleIgnoreFailedRemoteSubError({
                                    mode: subMode,
                                    message,
                                    notify: () => {
                                        $.notify(
                                            `🌍 Sub-Store 处理订阅失败`,
                                            `❌ ${sub.name}`,
                                            message,
                                        );
                                    },
                                });
                            }
                            if (sub.mergeSources === 'localFirst') {
                                raw.unshift(sub.content);
                                sourceRaw.unshift(sub.content);
                            } else if (sub.mergeSources === 'remoteFirst') {
                                raw.push(sub.content);
                                sourceRaw.push(sub.content);
                            }
                        }
                        // parse proxies
                        let currentProxies = (Array.isArray(raw) ? raw : [raw])
                            .map((i) => ProxyUtils.parse(i))
                            .flat();

                        currentProxies.forEach((proxy) => {
                            proxy._subName = sub.name;
                            proxy._subDisplayName = sub.displayName;
                            proxy._collectionName = collection.name;
                            proxy._collectionDisplayName =
                                collection.displayName;
                        });

                        // apply processors
                        const currentRaw = Array.isArray(sourceRaw)
                            ? sourceRaw
                            : [sourceRaw];
                        currentProxies = await ProxyUtils.process(
                            currentProxies,
                            sub.process || [],
                            platform,
                            {
                                [sub.name]: sub,
                                _collection: collection,
                                $options,
                            },
                            undefined,
                            currentRaw,
                            { noFlow: skipFlow || sub.noFlow },
                        );
                        results[name] = currentProxies;
                        rawResults[name] = currentRaw;
                        processed++;
                        $.info(
                            `✅ 子订阅：${sub.name}加载成功，进度--${
                                100 * (processed / subnames.length).toFixed(1)
                            }% `,
                        );
                    } catch (err) {
                        processed++;

                        if (shouldFallbackIgnoreFailedRemoteSub(subMode)) {
                            notifyIgnoreFailedRemoteSubFallback({
                                mode: subMode,
                                error: err,
                                notify: (error) => {
                                    $.notify(
                                        `🌍 Sub-Store 处理订阅失败`,
                                        `❌ ${sub.name}`,
                                        `🤔 原因：${error.message ?? error}`,
                                    );
                                },
                            });
                            $.error(
                                `订阅 ${sub.name} 在组合订阅处理中启用兜底后返回空结果: ${
                                    err.message ?? err
                                }`,
                            );
                            results[name] = [];
                            rawResults[name] = [];
                            return;
                        }

                        errors[name] = err;
                        rawResults[name] = undefined;
                        $.error(
                            `❌ 处理组合订阅中的子订阅: ${
                                sub.name
                            }时出现错误：${err}！进度--${
                                100 * (processed / subnames.length).toFixed(1)
                            }%`,
                        );
                    }
                }),
            );

            if (Object.keys(errors).length > 0) {
                const message = `组合订阅 ${collection.name} 的子订阅 ${Object.keys(
                    errors,
                ).join(', ')} 发生错误, 请查看日志`;
                const notify = () => {
                    $.notify(
                        `🌍 Sub-Store 处理组合订阅失败`,
                        `❌ ${collection.name}`,
                        message,
                    );
                };
                const hasProcessedSubscriptions =
                    Object.keys(results).length > 0;
                if (
                    hasProcessedSubscriptions &&
                    shouldFallbackIgnoreFailedRemoteSub(
                        collectionIgnoreFailedRemoteSub,
                    )
                ) {
                    Object.keys(errors).forEach((name) => {
                        rawResults[name] = [];
                    });
                    if (
                        shouldNotifyIgnoreFailedRemoteSub(
                            collectionIgnoreFailedRemoteSub,
                        )
                    ) {
                        notify();
                    }
                } else {
                    handleIgnoreFailedRemoteSubError({
                        mode: collectionIgnoreFailedRemoteSub,
                        message,
                        notify,
                    });
                }
            }

            // merge proxies with the original order
            let proxies = Array.prototype.concat.apply(
                [],
                subnames.map((name) => results[name] || []),
            );

            proxies.forEach((proxy) => {
                proxy._collectionName = collection.name;
                proxy._collectionDisplayName = collection.displayName;
            });

            // apply own processors
            proxies = await ProxyUtils.process(
                proxies,
                collection.process || [],
                platform,
                { _collection: collection },
                $options,
                rawResults,
                { noFlow: skipFlow },
            );
            if (proxies.length === 0) {
                throw new Error(`组合订阅 ${name} 中不含有效节点`);
            }
            // check duplicate
            const exist = {};
            for (const proxy of proxies) {
                if (exist[proxy.name]) {
                    $.notify(
                        '🌍 Sub-Store',
                        `⚠️ 组合订阅 ${name} 包含重复节点 ${proxy.name}！`,
                        '请仔细检测配置！',
                        {
                            'media-url':
                                'https://cdn3.iconfinder.com/data/icons/seo-outline-1/512/25_code_program_programming_develop_bug_search_developer-512.png',
                        },
                    );
                    break;
                }
                exist[proxy.name] = true;
            }
            const result = ProxyUtils.produce(
                proxies,
                platform,
                produceType,
                produceOpts,
            );
            return includeRaw ? { result, raw: rawResults } : result;
        } catch (err) {
            if (
                !shouldFallbackIgnoreFailedRemoteSub(
                    collectionIgnoreFailedRemoteSub,
                )
            ) {
                throw err;
            }

            notifyIgnoreFailedRemoteSubFallback({
                mode: collectionIgnoreFailedRemoteSub,
                error: err,
                notify: (error) => {
                    $.notify(
                        `🌍 Sub-Store 处理组合订阅失败`,
                        `❌ ${collection.name}`,
                        `🤔 原因：${error.message ?? error}`,
                    );
                },
            });
            $.error(
                `组合订阅 ${collection.name} 启用兜底后返回空结果: ${
                    err.message ?? err
                }`,
            );

            const result = buildEmptySubscriptionOutput({
                platform,
                produceType,
                produceOpts,
            });
            return includeRaw ? { result, raw: rawResults } : result;
        }
    } else if (type === 'rule') {
        const allRules = $.read(RULES_KEY);
        const rule = findByName(allRules, name);
        if (!rule) throw new Error(`找不到规则 ${name}`);
        let rules = [];
        for (let i = 0; i < rule.urls.length; i++) {
            const url = rule.urls[i];
            $.info(
                `正在处理URL：${url}，进度--${
                    100 * ((i + 1) / rule.urls.length).toFixed(1)
                }% `,
            );
            try {
                const { body } = await download(url);
                const currentRules = RuleUtils.parse(body);
                rules = rules.concat(currentRules);
            } catch (err) {
                $.error(
                    `处理分流订阅中的URL: ${url}时出现错误：${err}! 该订阅已被跳过。`,
                );
            }
        }
        // remove duplicates
        rules = await RuleUtils.process(rules, [
            { type: 'Remove Duplicate Filter' },
        ]);
        // produce output
        return RuleUtils.produce(rules, platform);
    } else if (type === 'file') {
        const allFiles = $.read(FILES_KEY);
        const file = normalizeFileConfig(
            sourceFile || findByName(allFiles, name),
        );
        if (!file) throw new Error(`找不到文件 ${name}`);
        const hasProcess =
            Array.isArray(file.process) && file.process.length > 0;
        let raw = '';
        let preparedMihomo;
        if (isMihomoConfigFile(file)) {
            if (hasProcess && produceType !== 'raw') {
                preparedMihomo = await prepareMihomoProfileContent(file, {
                    url,
                    ua,
                    content,
                    mergeSources,
                    ignoreFailedRemoteFile,
                    proxy,
                    noCache,
                    noFlow,
                    returnConfig: true,
                });
            } else {
                raw = await prepareMihomoProfileContent(file, {
                    url,
                    ua,
                    content,
                    mergeSources,
                    ignoreFailedRemoteFile,
                    proxy,
                    noCache,
                    noFlow,
                });
            }
        } else {
            raw = await resolveFileRawContent(file, {
                url,
                ua,
                content,
                mergeSources,
                ignoreFailedRemoteFile,
                proxy,
                noCache,
                noFlow,
            });
        }
        if (produceType === 'raw') {
            return JSON.stringify(normalizeRawFiles(raw));
        }

        let processInput;
        if (preparedMihomo?.config) {
            processInput = createMihomoFileInput(
                preparedMihomo.config,
                $options,
                file,
            );
        } else {
            const files = normalizeRawFiles(
                preparedMihomo ? preparedMihomo.content : raw,
            );
            const filesContent = joinRawFileContent(files);
            processInput = {
                $files: files,
                $content: filesContent,
                $options,
                $file: file,
            };
        }

        // apply processors
        const processed = hasProcess
            ? await ProxyUtils.process(
                  processInput,
                  file.process,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                  { noFlow },
              )
            : processInput;

        const finalContent = normalizeClashYaml(processed?.$content ?? '');
        if (processed && typeof processed === 'object') {
            processed.$content = finalContent;
        }

        return (all ? processed : finalContent) ?? '';
    }
}

function createArtifactUploadBatches(names, batchSize) {
    const batches = [];
    for (let index = 0; index < names.length; index += batchSize) {
        batches.push(names.slice(index, index + batchSize));
    }
    return batches;
}

function normalizeUploadResponseFiles(files) {
    if (Array.isArray(files)) {
        return {
            isGitLab: true,
            files: Object.fromEntries(files.map((item) => [item.path, item])),
        };
    }

    return {
        isGitLab: false,
        files: files || {},
    };
}

function logUploadResponse(body) {
    delete body.history;
    delete body.forks;
    delete body.owner;
    if (body.files) {
        Object.values(body.files).forEach((file) => {
            delete file.content;
        });
    }
    $.info('上传配置响应:');
    $.info(JSON.stringify(body, null, 2));
}

function resolveArtifactUploadUrl(body, artifactName) {
    const { files, isGitLab } = normalizeUploadResponseFiles(body.files);
    const encodedName = encodeURIComponent(artifactName);
    const raw_url = files[encodedName]?.raw_url;
    const new_url = isGitLab
        ? raw_url
        : raw_url?.replace(/\/raw\/[^/]*\/(.*)/, '/raw/$1');
    $.info(
        `上传配置完成\n文件列表: ${Object.keys(files).join(
            ', ',
        )}\n当前文件: ${encodedName}\n响应返回的原始链接: ${raw_url}\n处理完的新链接: ${new_url}`,
    );
    return new_url;
}

function shouldUploadArtifact(artifact) {
    return artifact?.upload !== false;
}

function findArtifactSourceConfig(artifact) {
    if (!artifact?.source) return null;

    if (['subscription', 'sub'].includes(artifact.type)) {
        return findByName($.read(SUBS_KEY), artifact.source);
    }
    if (['collection', 'col'].includes(artifact.type)) {
        return findByName($.read(COLLECTIONS_KEY), artifact.source);
    }
    if (artifact.type === 'file') {
        return findByName($.read(FILES_KEY), artifact.source);
    }

    return null;
}

async function produceSyncArtifactOutput(artifact) {
    const useMihomoExternal = artifact.platform === 'SurgeMac';
    const output = await produceArtifact({
        type: artifact.type,
        name: artifact.source,
        platform: artifact.platform,
        produceOpts: {
            'include-unsupported-proxy': artifact.includeUnsupportedProxy,
            useMihomoExternal,
            prettyYaml: artifact.prettyYaml,
        },
    });

    return applyAgeOutputEncryption({
        body: output,
        configs: [artifact, findArtifactSourceConfig(artifact)],
    });
}

function markArtifactProducedWithoutUpload(artifact) {
    artifact.updated = new Date().getTime();
    delete artifact.url;
}

function patchArtifactSyncResult(name, patcher) {
    const latestArtifacts = $.read(ARTIFACTS_KEY);
    const currentArtifact = findByName(latestArtifacts, name);
    if (!currentArtifact) {
        $.info(`远程配置 ${name} 已不存在, 跳过同步结果写入`);
        return null;
    }

    const nextArtifact = patcher({ ...currentArtifact });
    updateByName(latestArtifacts, name, nextArtifact);
    $.write(latestArtifacts, ARTIFACTS_KEY);
    return nextArtifact;
}

async function uploadArtifactBatches({ allArtifacts, files, valid, invalid }) {
    const settings = $.read(SETTINGS_KEY) || {};
    const batchSize = normalizeArtifactSyncBatchSize(
        settings.artifactSyncBatchSize,
    );
    const uploadNames = valid.filter((name) => {
        const artifact = findByName(allArtifacts, name);
        return artifact && shouldUploadArtifact(artifact);
    });
    const batches = createArtifactUploadBatches(uploadNames, batchSize);
    const uploaded = [];

    if (uploadNames.length === 0) {
        $.info('没有需要上传的同步配置');
        return uploaded;
    }

    $.info(
        `准备分批上传同步配置: 共 ${uploadNames.length} 个, 每批 ${batchSize} 个, 批次数 ${batches.length}`,
    );

    for (let index = 0; index < batches.length; index++) {
        const batchNames = batches[index];
        const batchFiles = Object.fromEntries(
            batchNames.map((name) => [
                encodeURIComponent(name),
                files[encodeURIComponent(name)],
            ]),
        );

        try {
            $.info(
                `正在上传第 ${index + 1}/${
                    batches.length
                } 批同步配置: ${batchNames.join(', ')}`,
            );
            const resp = await syncToGist(batchFiles);
            const body = JSON.parse(resp.body);
            logUploadResponse(body);

            for (const artifact of allArtifacts) {
                if (
                    artifact.sync &&
                    artifact.source &&
                    batchNames.includes(artifact.name)
                ) {
                    const newUrl = resolveArtifactUploadUrl(
                        body,
                        artifact.name,
                    );
                    if (newUrl) {
                        artifact.updated = new Date().getTime();
                        artifact.url = newUrl;
                        uploaded.push(artifact.name);
                    } else {
                        $.error(
                            `同步配置 ${artifact.name} 上传成功但响应中未找到文件链接`,
                        );
                        invalid.push(artifact.name);
                    }
                }
            }
        } catch (e) {
            $.error(
                `第 ${index + 1}/${
                    batches.length
                } 批同步配置上传失败: ${batchNames.join(', ')}, 原因: ${
                    e.message ?? e
                }`,
            );
            invalid.push(...batchNames);
        }
    }

    return uploaded;
}

function shouldSyncArtifact(artifact, { skipCronArtifacts = false } = {}) {
    return (
        artifact.sync &&
        artifact.source &&
        (!skipCronArtifacts || shouldSyncArtifactInGlobalCron(artifact))
    );
}

async function syncArtifacts(options = {}) {
    $.info('开始同步所有远程配置...');
    // Generation and upload may overlap edits. Don't mutate the live records.
    const allArtifacts = $.read(ARTIFACTS_KEY).map((item) => ({ ...item }));
    const files = {};

    try {
        const valid = [];
        const invalid = [];
        const producedWithoutUpload = [];
        const allSubs = $.read(SUBS_KEY);
        const allCols = $.read(COLLECTIONS_KEY);
        const subNames = [];
        let enabledCount = 0;
        allArtifacts.map((artifact) => {
            if (shouldSyncArtifact(artifact, options)) {
                enabledCount++;
                if (artifact.type === 'subscription') {
                    const subName = artifact.source;
                    const sub = findByName(allSubs, subName);
                    if (sub && sub.url && !subNames.includes(subName)) {
                        subNames.push(subName);
                    }
                } else if (artifact.type === 'collection') {
                    const collection = findByName(allCols, artifact.source);
                    if (collection && Array.isArray(collection.subscriptions)) {
                        collection.subscriptions.map((subName) => {
                            const sub = findByName(allSubs, subName);
                            if (sub && sub.url && !subNames.includes(subName)) {
                                subNames.push(subName);
                            }
                        });
                    }
                }
            }
        });

        if (enabledCount === 0) {
            $.info(
                `需同步的配置: ${enabledCount}, 总数: ${allArtifacts.length}`,
            );
            return;
        }

        if (subNames.length > 0) {
            await Promise.all(
                subNames.map(async (subName) => {
                    try {
                        await produceArtifact({
                            type: 'subscription',
                            name: subName,
                            awaitCustomCache: true,
                        });
                    } catch (e) {
                        // $.error(`${e.message ?? e}`);
                    }
                }),
            );
        }

        await Promise.all(
            allArtifacts.map(async (artifact) => {
                try {
                    if (shouldSyncArtifact(artifact, options)) {
                        $.info(
                            `正在同步云配置：${formatArtifactLogName(
                                artifact,
                            )}...`,
                        );

                        const useMihomoExternal =
                            artifact.platform === 'SurgeMac';

                        if (useMihomoExternal) {
                            $.info(
                                `手动指定了 target 为 SurgeMac, 将使用 mihomo External`,
                            );
                        }

                        const output = await produceSyncArtifactOutput(
                            artifact,
                        );

                        // if (!output || output.length === 0)
                        //     throw new Error('该配置的结果为空 不进行上传');

                        if (shouldUploadArtifact(artifact)) {
                            files[encodeURIComponent(artifact.name)] = {
                                content: output,
                            };
                            valid.push(artifact.name);
                        } else {
                            markArtifactProducedWithoutUpload(artifact);
                            producedWithoutUpload.push(artifact.name);
                        }
                    }
                } catch (e) {
                    $.error(
                        `生成同步配置 ${formatArtifactLogName(
                            artifact,
                        )} 发生错误: ${
                            e.message ?? e
                        }`,
                    );
                    invalid.push(artifact.name);
                }
            }),
        );

        const producedCount = valid.length + producedWithoutUpload.length;
        $.info(
            `${producedCount} 个同步配置生成成功: ${valid
                .concat(producedWithoutUpload)
                .join(', ')}`,
        );
        $.info(`${invalid.length} 个同步配置生成失败: ${invalid.join(', ')}`);
        if (producedWithoutUpload.length > 0) {
            $.info(
                `${
                    producedWithoutUpload.length
                } 个同步配置仅生成未上传: ${producedWithoutUpload.join(', ')}`,
            );
        }

        if (producedCount === 0) {
            throw new Error(
                `同步配置 ${invalid.join(', ')} 生成失败 详情请查看日志`,
            );
        }

        const uploaded = await uploadArtifactBatches({
            allArtifacts,
            files,
            valid,
            invalid,
        });

        const completed = new Set([...uploaded, ...producedWithoutUpload]);
        const results = new Map(
            allArtifacts
                .filter((item) => completed.has(item.name))
                .map((item) => [item.name, item]),
        );
        const latest = $.read(ARTIFACTS_KEY);
        const next = latest.map((item) => {
            const result = results.get(item.name);
            if (
                !result ||
                result.source !== item.source ||
                result.type !== item.type
            ) {
                return item;
            }
            const patched = { ...item, updated: result.updated };
            if (result.url) patched.url = result.url;
            else delete patched.url;
            return patched;
        });
        if (next.some((item, index) => item !== latest[index])) {
            $.write(next, ARTIFACTS_KEY);
        }
        $.info('同步配置执行完成');

        if (invalid.length > 0) {
            throw new Error(
                `同步配置成功 ${
                    uploaded.length + producedWithoutUpload.length
                } 个, 失败 ${invalid.length} 个, 详情请查看日志`,
            );
        } else {
            $.info(
                `同步配置成功 ${
                    uploaded.length + producedWithoutUpload.length
                } 个`,
            );
        }
    } catch (e) {
        $.error(`同步配置失败，原因：${e.message ?? e}`);
        throw e;
    }
}
async function syncAllArtifacts(_, res) {
    $.info('开始同步所有远程配置...');
    try {
        await syncArtifacts();
        success(res);
    } catch (e) {
        $.error(`同步配置失败，原因：${e.message ?? e}`);
        failed(
            res,
            new InternalServerError(
                `FAILED_TO_SYNC_ARTIFACTS`,
                `Failed to sync all artifacts`,
                `Reason: ${e.message ?? e}`,
            ),
        );
    }
}

async function syncArtifactItem(name) {
    const allArtifacts = $.read(ARTIFACTS_KEY);
    const artifact = findByName(allArtifacts, name);

    if (!artifact) {
        $.error(`找不到远程配置 ${name}`);
        throw new ResourceNotFoundError(
            'RESOURCE_NOT_FOUND',
            `找不到远程配置 ${name}`,
        );
    }

    if (!artifact.source) {
        $.error(`远程配置 ${formatArtifactLogName(artifact)} 未设置来源`);
        throw new ResourceNotFoundError(
            'RESOURCE_HAS_NO_SOURCE',
            `远程配置 ${formatArtifactLogName(artifact)} 未设置来源`,
        );
    }

    $.info(`开始同步远程配置 ${formatArtifactLogName(artifact)}...`);

    const useMihomoExternal = artifact.platform === 'SurgeMac';

    if (useMihomoExternal) {
        $.info(`手动指定了 target 为 SurgeMac, 将使用 mihomo External`);
    }
    const output = await produceSyncArtifactOutput(artifact);

    // if (!output || output.length === 0)
    //     throw new Error('该配置的结果为空 不进行上传');
    if (!shouldUploadArtifact(artifact)) {
        $.info(
            `配置 ${formatArtifactLogName(
                artifact,
            )} 已关闭上传, 仅更新执行时间`,
        );
        const updated = new Date().getTime();
        const patchedArtifact = patchArtifactSyncResult(
            name,
            (currentArtifact) => {
                currentArtifact.updated = updated;
                delete currentArtifact.url;
                return currentArtifact;
            },
        );
        if (patchedArtifact) return patchedArtifact;

        const fallbackArtifact = {
            ...artifact,
            updated,
        };
        delete fallbackArtifact.url;
        return fallbackArtifact;
    }

    $.info(
        `正在上传配置：${formatArtifactLogName(artifact)}\n>>>${JSON.stringify(
            artifact,
            null,
            2,
        )}`,
    );
    const resp = await syncToGist({
        [encodeURIComponent(artifact.name)]: {
            content: output,
        },
    });
    const updated = new Date().getTime();
    const body = JSON.parse(resp.body);

    logUploadResponse(body);
    const new_url = resolveArtifactUploadUrl(body, artifact.name);
    const patchedArtifact = patchArtifactSyncResult(
        name,
        (currentArtifact) => ({
            ...currentArtifact,
            updated,
            url: new_url,
        }),
    );
    return (
        patchedArtifact || {
            ...artifact,
            updated,
            url: new_url,
        }
    );
}

async function syncArtifact(req, res) {
    let { name } = req.params;

    try {
        const artifact = await syncArtifactItem(name);
        success(res, artifact);
    } catch (err) {
        $.error(`远程配置 ${name} 发生错误: ${err.message ?? err}`);
        failed(
            res,
            err instanceof ResourceNotFoundError
                ? err
                : new InternalServerError(
                      `FAILED_TO_SYNC_ARTIFACT`,
                      `Failed to sync artifact ${name}`,
                      `Reason: ${err}`,
                  ),
            err instanceof ResourceNotFoundError ? 404 : undefined,
        );
    }
}

export {
    markArtifactProducedWithoutUpload,
    prepareMihomoProfileContent,
    produceArtifact,
    produceSyncArtifactOutput,
    resolveFileRawContent,
    shouldUploadArtifact,
    syncArtifactItem,
    syncArtifacts,
    uploadArtifactBatches,
};
