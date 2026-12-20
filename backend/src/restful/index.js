import { Base64 } from 'js-base64';
import _ from 'lodash';
import express from '@/vendor/express';
import $ from '@/core/app';
import migrate from '@/utils/migration';
import download, { downloadFile } from '@/utils/download';
import {
    syncArtifacts,
    produceArtifact,
    syncArtifactItem,
} from '@/restful/sync';
import { gistBackupAction } from '@/restful/miscs';
import { SETTINGS_KEY } from '@/constants';
import { startArtifactCronJobs } from '@/utils/artifact-cron';
import { createFrontendStaticMiddleware } from '@/utils/frontend-static';

import registerSubscriptionRoutes from './subscriptions';
import registerCollectionRoutes from './collections';
import registerArtifactRoutes from './artifacts';
import registerFileRoutes from './file';
import registerTokenRoutes from './token';
import registerArchiveRoutes from './archives';
import registerModuleRoutes from './module';
import registerSyncRoutes from './sync';
import registerDownloadRoutes from './download';
import registerSettingRoutes from './settings';
import registerPreviewRoutes from './preview';
import registerSortingRoutes from './sort';
import registerMiscRoutes from './miscs';
import registerNodeInfoRoutes from './node-info';
import registerParserRoutes from './parser';
import registerLogRoutes from './logs';
import registerAgeRoutes from './age';
import { consumeShareToken } from './token';
import { AGE_PUBLIC_KEY } from '@/utils/age';
import getFs from '@/runtime/fs';
import getPath from '@/runtime/path';

export function stripBackendPath(url, backendPath) {
    return (backendPath === '/' ? url : url.replace(backendPath, '')) || '/';
}

export function matchesBackendPath(path, backendPath, merge) {
    if (backendPath !== '/') return path.startsWith(backendPath);
    return (
        /^\/(api|download|share)(\/|$)/.test(path) &&
        (!merge || !path.startsWith('/share/'))
    );
}

export default function serve() {
    let port;
    let host;
    if ($.env.isNode) {
        port = eval('process.env.SUB_STORE_BACKEND_API_PORT') || 3000;
        host = eval('process.env.SUB_STORE_BACKEND_API_HOST') || '::';
    }
    const $app = express({ substore: $, port, host });
    if ($.env.isNode) {
        const be_merge = eval('process.env.SUB_STORE_BACKEND_MERGE');
        const be_prefix = eval('process.env.SUB_STORE_BACKEND_PREFIX');
        const fe_be_path = eval('process.env.SUB_STORE_FRONTEND_BACKEND_PATH');
        const fe_path = eval('process.env.SUB_STORE_FRONTEND_PATH');
        const path = getPath();
        const fs = getFs();
        if (fe_path) {
            try {
                fs.accessSync(path.join(fe_path, 'index.html'));
            } catch (e) {
                $.error(
                    `[FRONTEND] index.html file not found in ${fe_path}`,
                );
            }
        }
        const mergedFrontend =
            be_merge && fe_path
                ? createFrontendStaticMiddleware(fe_path, '/index.html')
                : null;
        if (be_prefix || be_merge) {
            if (!fe_be_path?.startsWith('/')) {
                throw new Error(
                    'SUB_STORE_FRONTEND_BACKEND_PATH must be set and start with "/" when SUB_STORE_BACKEND_PREFIX or SUB_STORE_BACKEND_MERGE is enabled',
                );
            }
            if (be_merge) {
                $.info(`[BACKEND] MERGE mode is [ON].`);
                $.info(`[BACKEND && FRONTEND] ${host}:${port}`);
            }
            $.info(
                `[BACKEND PREFIX] ${host}:${port}${
                    fe_be_path === '/' ? '' : fe_be_path
                }`,
            );
            $app.use((req, res, next) => {
                if (matchesBackendPath(req.path, fe_be_path, be_merge)) {
                    req.url = stripBackendPath(req.url, fe_be_path);
                    if (be_merge && req.url.startsWith('/api/')) {
                        req.query['share'] = 'true';
                    }
                    next();
                    return;
                }
                const pathname =
                    decodeURIComponent(req._parsedUrl.pathname) || '/';
                if (
                    be_merge &&
                    req.path.startsWith('/share/') &&
                    req.query.token
                ) {
                    if (req.method.toLowerCase() !== 'get') {
                        res.status(405).send('Method not allowed');
                        return;
                    }
                    const token = consumeShareToken({
                        token: req.query.token,
                        pathname,
                    });
                    if (token) {
                        req.subStoreShareToken = token;
                        next();
                        return;
                    } else {
                        const settings = $.read(SETTINGS_KEY) || {};
                        if (settings?.appearanceSetting?.invalidShareFakeNode) {
                            req.query._fakeNode = true;
                            req.url = req.url.replace(
                                /\/share\/.*?\//,
                                '/share/sub/',
                            );
                            next();
                            return;
                        }
                    }
                }
                const isBackendRoute = matchesBackendPath(req.path, '/', false);
                if (mergedFrontend && !isBackendRoute) {
                    mergedFrontend(req, res, next);
                    return;
                }
                res.status(404).end();
                return;
            });
        }
    }
    // register routes
    registerCollectionRoutes($app);
    registerSubscriptionRoutes($app);
    registerDownloadRoutes($app);
    registerPreviewRoutes($app);
    registerSortingRoutes($app);
    registerSettingRoutes($app);
    registerArtifactRoutes($app);
    registerFileRoutes($app);
    registerTokenRoutes($app);
    registerArchiveRoutes($app);
    registerModuleRoutes($app);
    registerSyncRoutes($app);
    registerNodeInfoRoutes($app);
    registerMiscRoutes($app);
    registerParserRoutes($app);
    registerLogRoutes($app);
    registerAgeRoutes($app);

    $app.start();

    if ($.env.isNode) {
        startArtifactCronJobs(syncArtifactItem);

        // Deprecated: SUB_STORE_BACKEND_CRON, SUB_STORE_CRON
        const backend_sync_cron = eval(
            'process.env.SUB_STORE_BACKEND_SYNC_CRON',
        );

        if (backend_sync_cron) {
            $.info(`[SYNC CRON] ${backend_sync_cron} enabled`);
            const { CronJob } = eval(`require("cron")`);
            new CronJob(
                backend_sync_cron,
                async function () {
                    try {
                        $.info(`[SYNC CRON] ${backend_sync_cron} started`);
                        await syncArtifacts({ skipCronArtifacts: true });
                        $.info(`[SYNC CRON] ${backend_sync_cron} finished`);
                    } catch (e) {
                        $.error(
                            `[SYNC CRON] ${backend_sync_cron} error: ${
                                e.message ?? e
                            }`,
                        );
                    }
                }, // onTick
                null, // onComplete
                true, // start
                // 'Asia/Shanghai' // timeZone
            );
        } else {
            if (eval('process.env.SUB_STORE_BACKEND_CRON')) {
                $.error(
                    `[SYNC CRON] SUB_STORE_BACKEND_CRON 已弃用, 请使用 SUB_STORE_BACKEND_SYNC_CRON`,
                );
            }
            if (eval('process.env.SUB_STORE_CRON')) {
                $.error(
                    `[SYNC CRON] SUB_STORE_CRON 已弃用, 请使用 SUB_STORE_BACKEND_SYNC_CRON`,
                );
            }
        }
        // 格式: 0 */2 * * *,sub,a;0 */3 * * *,col,b
        // 每 2 小时处理一次单条订阅 a, 每 3 小时处理一次组合订阅 b
        const produce_cron = eval('process.env.SUB_STORE_PRODUCE_CRON');
        if (produce_cron) {
            $.info(`[PRODUCE CRON] ${produce_cron} enabled`);
            const { CronJob } = eval(`require("cron")`);
            produce_cron
                .split(/\s*;\s*/)
                .map((item) => item.trim())
                .filter((item) => item.length > 0)
                .forEach((item) => {
                    const [cron, type, name] = item.split(/\s*,\s*/);
                    $.info(`[PRODUCE CRON] ${type} ${name} ${cron} scheduled`);
                    new CronJob(
                        cron.trim(),
                        async function () {
                            try {
                                $.info(
                                    `[PRODUCE CRON] ${type} ${name} ${cron} started`,
                                );
                                await produceArtifact({ type, name });
                                $.info(
                                    `[PRODUCE CRON] ${type} ${name} ${cron} finished`,
                                );
                            } catch (e) {
                                $.error(
                                    `[PRODUCE CRON] ${type} ${name} ${cron} error: ${
                                        e.message ?? e
                                    }`,
                                );
                            }
                        }, // onTick
                        null, // onComplete
                        true, // start
                        // 'Asia/Shanghai' // timeZone
                    );
                });
        }
        const backend_download_cron = eval(
            'process.env.SUB_STORE_BACKEND_DOWNLOAD_CRON',
        );
        if (backend_download_cron) {
            $.info(`[DOWNLOAD CRON] ${backend_download_cron} enabled`);
            const { CronJob } = eval(`require("cron")`);
            new CronJob(
                backend_download_cron,
                async function () {
                    try {
                        $.info(
                            `[DOWNLOAD CRON] ${backend_download_cron} started`,
                        );
                        await gistBackupAction('download');
                        $.info(
                            `[DOWNLOAD CRON] ${backend_download_cron} finished`,
                        );
                    } catch (e) {
                        $.error(
                            `[DOWNLOAD CRON] ${backend_download_cron} error: ${
                                e.message ?? e
                            }`,
                        );
                    }
                }, // onTick
                null, // onComplete
                true, // start
                // 'Asia/Shanghai' // timeZone
            );
        }
        const backend_upload_cron = eval(
            'process.env.SUB_STORE_BACKEND_UPLOAD_CRON',
        );
        if (backend_upload_cron) {
            $.info(`[UPLOAD CRON] ${backend_upload_cron} enabled`);
            const { CronJob } = eval(`require("cron")`);
            new CronJob(
                backend_upload_cron,
                async function () {
                    try {
                        $.info(`[UPLOAD CRON] ${backend_upload_cron} started`);
                        await gistBackupAction('upload');
                        $.info(`[UPLOAD CRON] ${backend_upload_cron} finished`);
                    } catch (e) {
                        $.error(
                            `[UPLOAD CRON] ${backend_upload_cron} error: ${
                                e.message ?? e
                            }`,
                        );
                    }
                }, // onTick
                null, // onComplete
                true, // start
                // 'Asia/Shanghai' // timeZone
            );
        }
        const mmdb_cron = eval('process.env.SUB_STORE_MMDB_CRON');
        const countryFile = eval('process.env.SUB_STORE_MMDB_COUNTRY_PATH');
        const countryUrl = eval('process.env.SUB_STORE_MMDB_COUNTRY_URL');
        const asnFile = eval('process.env.SUB_STORE_MMDB_ASN_PATH');
        const asnUrl = eval('process.env.SUB_STORE_MMDB_ASN_URL');
        if (mmdb_cron && ((countryFile && countryUrl) || (asnFile && asnUrl))) {
            $.info(`[MMDB CRON] ${mmdb_cron} enabled`);
            const { CronJob } = eval(`require("cron")`);
            new CronJob(
                mmdb_cron,
                async function () {
                    try {
                        $.info(`[MMDB CRON] ${mmdb_cron} started`);
                        if (countryFile && countryUrl) {
                            try {
                                $.info(
                                    `[MMDB CRON] downloading ${countryUrl} to ${countryFile}`,
                                );
                                await downloadFile(countryUrl, countryFile);
                            } catch (e) {
                                $.error(
                                    `[MMDB CRON] ${countryUrl} download failed: ${
                                        e.message ?? e
                                    }`,
                                );
                            }
                        }
                        if (asnFile && asnUrl) {
                            try {
                                $.info(
                                    `[MMDB CRON] downloading ${asnUrl} to ${asnFile}`,
                                );
                                await downloadFile(asnUrl, asnFile);
                            } catch (e) {
                                $.error(
                                    `[MMDB CRON] ${asnUrl} download failed: ${
                                        e.message ?? e
                                    }`,
                                );
                            }
                        }

                        $.info(`[MMDB CRON] ${mmdb_cron} finished`);
                    } catch (e) {
                        $.error(
                            `[MMDB CRON] ${mmdb_cron} error: ${e.message ?? e}`,
                        );
                    }
                }, // onTick
                null, // onComplete
                true, // start
                // 'Asia/Shanghai' // timeZone
            );
        }
        const path = getPath();
        const fs = getFs();
        const data_url = eval('process.env.SUB_STORE_DATA_URL');
        const data_url_post = eval('process.env.SUB_STORE_DATA_URL_POST');
        const fe_be_path = eval('process.env.SUB_STORE_FRONTEND_BACKEND_PATH');
        const fe_port = eval('process.env.SUB_STORE_FRONTEND_PORT') || 3001;
        const fe_host =
            eval('process.env.SUB_STORE_FRONTEND_HOST') || host || '::';
        const fe_path = eval('process.env.SUB_STORE_FRONTEND_PATH');
        const fe_abs_path = path.resolve(
            fe_path || path.join(__dirname, 'frontend'),
        );
        const be_merge = eval('process.env.SUB_STORE_BACKEND_MERGE');
        if (fe_path && !be_merge) {
            try {
                fs.accessSync(path.join(fe_abs_path, 'index.html'));
            } catch (e) {
                $.error(
                    `[FRONTEND] index.html file not found in ${fe_abs_path}`,
                );
            }

            const express_ = eval(`require("express")`);
            const history = eval(`require("connect-history-api-fallback")`);
            const { createProxyMiddleware } = eval(
                `require("http-proxy-middleware")`,
            );

            const app = express_();

            const staticFileMiddleware =
                createFrontendStaticMiddleware(fe_path);

            let be_api = '/api/';
            let be_download = '/download/';
            let be_share = '/share/';
            let be_download_rewrite = '';
            let be_api_rewrite = '';
            let be_share_rewrite = `${be_share}:type/:name`;
            let prefix = eval('process.env.SUB_STORE_BACKEND_PREFIX')
                ? fe_be_path
                : '';
            if (fe_be_path) {
                if (!fe_be_path.startsWith('/')) {
                    throw new Error(
                        'SUB_STORE_FRONTEND_BACKEND_PATH must start with "/"',
                    );
                }
                be_api_rewrite = `${
                    fe_be_path === '/' ? '' : fe_be_path
                }${be_api}`;
                be_download_rewrite = `${
                    fe_be_path === '/' ? '' : fe_be_path
                }${be_download}`;

                app.use(
                    be_share_rewrite,
                    createProxyMiddleware({
                        target: `http://127.0.0.1:${port}${prefix}`,
                        changeOrigin: true,
                        pathRewrite: async (path, req) => {
                            if (req.method.toLowerCase() !== 'get')
                                throw new Error('Method not allowed');
                            const token = consumeShareToken({
                                token: req.query.token,
                                type: req.params.type,
                                name: req.params.name,
                            });
                            if (!token) {
                                const settings = $.read(SETTINGS_KEY) || {};
                                if (
                                    settings?.appearanceSetting
                                        ?.invalidShareFakeNode
                                ) {
                                    return req.originalUrl
                                        .replace(
                                            /\/share\/.*?\//,
                                            '/share/sub/',
                                        )
                                        .replace('?', '?_fakeNode=true&');
                                } else {
                                    return '/404';
                                }
                            }
                            if (token?.[AGE_PUBLIC_KEY]) {
                                req.headers[
                                    'x-sub-store-share-age-public-key'
                                ] = token[AGE_PUBLIC_KEY];
                            }
                            return req.originalUrl;
                        },
                    }),
                );
                app.use(
                    be_api_rewrite,
                    createProxyMiddleware({
                        target: `http://127.0.0.1:${port}${prefix}${be_api}`,
                        pathRewrite: async (path) => {
                            return path.includes('?')
                                ? `${path}&share=true`
                                : `${path}?share=true`;
                        },
                    }),
                );
                app.use(
                    be_download_rewrite,
                    createProxyMiddleware({
                        target: `http://127.0.0.1:${port}${prefix}${be_download}`,
                        changeOrigin: true,
                    }),
                );
            }

            app.use(staticFileMiddleware);
            app.use(
                history({
                    disableDotRule: true,
                    verbose: false,
                }),
            );
            app.use(staticFileMiddleware);

            const listener = app.listen(fe_port, fe_host, () => {
                const { address: fe_address, port: fe_port } =
                    listener.address();
                $.info(`[FRONTEND] ${fe_address}:${fe_port}`);
                if (fe_be_path) {
                    $.info(
                        `[FRONTEND -> BACKEND] ${fe_address}:${fe_port}${be_api_rewrite} -> ${host}:${port}${prefix}${be_api}`,
                    );
                    $.info(
                        `[FRONTEND -> BACKEND] ${fe_address}:${fe_port}${be_download_rewrite} -> ${host}:${port}${prefix}${be_download}`,
                    );
                    $.info(
                        `[SHARE BACKEND] ${fe_address}:${fe_port}${be_share_rewrite}`,
                    );
                }
            });
        }
        if (data_url) {
            $.info(`[BACKEND] downloading data from ${data_url}`);
            download(data_url)
                .then(async (content) => {
                    try {
                        content = JSON.parse(Base64.decode(content));
                        if (!(Object.keys(content.settings).length >= 0)) {
                            throw new Error(
                                '备份文件应该至少包含 settings 字段',
                            );
                        }
                    } catch (err) {
                        try {
                            content = JSON.parse(content);
                            if (!(Object.keys(content.settings).length >= 0)) {
                                throw new Error(
                                    '备份文件应该至少包含 settings 字段',
                                );
                            }
                        } catch (err) {
                            $.error(
                                `Gist 备份文件校验失败, 无法还原\nReason: ${
                                    err.message ?? err
                                }`,
                            );
                            throw new Error('Gist 备份文件校验失败, 无法还原');
                        }
                    }
                    if (data_url_post) {
                        $.info('[BACKEND] executing post-processing script');
                        eval(data_url_post);
                    }

                    $.write(JSON.stringify(content, null, `  `), '#sub-store');

                    $.cache = content;
                    $.persistCache();

                    migrate();
                    $.info(`[BACKEND] restored data from ${data_url}`);
                })
                .catch((e) => {
                    $.error(`[BACKEND] restore data failed`);
                    console.error(e);
                    throw e;
                });
        }
    }
}
