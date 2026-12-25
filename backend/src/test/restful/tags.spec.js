import { expect } from 'chai';
import { after, before, beforeEach, describe, it } from 'mocha';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
    ARTIFACTS_KEY,
    COLLECTIONS_KEY,
    FILES_KEY,
    SETTINGS_KEY,
    SUBS_KEY,
    TOKENS_KEY,
} from '@/constants';

let $;
let registerMiscRoutes;
let registerTagRoutes;
let originalCache;
let tempDir;
let previousDataBasePath;

function createRouteApp() {
    const handlers = new Map();
    const methods = ['get', 'post', 'put', 'patch', 'delete', 'all'];

    const app = {
        handlers,
        route(pattern) {
            const chain = {};
            methods
                .filter((method) => method !== 'all')
                .forEach((method) => {
                    chain[method] = (handler) => {
                        handlers.set(
                            `${method.toUpperCase()} ${pattern}`,
                            handler,
                        );
                        return chain;
                    };
                });
            return chain;
        },
    };

    methods.forEach((method) => {
        app[method] = (pattern, handler) => {
            handlers.set(`${method.toUpperCase()} ${pattern}`, handler);
            return app;
        };
    });

    return app;
}

function getHandler(register, method, pattern) {
    const app = createRouteApp();
    register(app);
    return app.handlers.get(`${method} ${pattern}`);
}

function createResponse(routePath) {
    return {
        body: null,
        headers: {},
        req: {
            route: {
                path: routePath,
            },
        },
        sent: null,
        statusCode: 200,
        json(payload) {
            this.body = payload;
            return this;
        },
        send(payload) {
            this.sent = payload;
            return this;
        },
        set(key, value) {
            this.headers[key] = value;
            return this;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
    };
}

describe('tag management routes', function () {
    before(function () {
        previousDataBasePath = process.env.SUB_STORE_DATA_BASE_PATH;
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-store-tags-'));
        process.env.SUB_STORE_DATA_BASE_PATH = tempDir;

        ({ default: $ } = require('@/core/app'));
        ({ default: registerTagRoutes } = require('@/restful/tags'));
        ({ default: registerMiscRoutes } = require('@/restful/miscs'));

        originalCache = $.cache;
    });

    beforeEach(function () {
        $.cache = {
            [SETTINGS_KEY]: {
                tagOrder: ['vip', 'hk', 'jp'],
            },
            [SUBS_KEY]: [
                { name: 'sub-1', tag: ['hk', 'vip'] },
                { name: 'sub-2', tag: ['jp'] },
                { name: 'sub-3', tag: [] },
            ],
            [COLLECTIONS_KEY]: [
                {
                    name: 'col-1',
                    tag: ['hk'],
                    subscriptionTags: ['hk', 'jp'],
                },
            ],
            [TOKENS_KEY]: [
                {
                    token: 'tok-1',
                    type: 'sub',
                    name: 'sub-1',
                    tag: ['hk', 'vip'],
                    createdAt: 1700000000000,
                    mode: 'count',
                    count: 10,
                    usedCount: 3,
                },
                {
                    token: 'tok-2',
                    type: 'sub',
                    name: 'sub-2',
                    tag: 'hk, legacy',
                    createdAt: 1700000001000,
                    exp: 1800000000000,
                },
            ],
            [FILES_KEY]: [{ name: 'file-1', tag: ['hk'] }],
            [ARTIFACTS_KEY]: [{ name: 'art-1', tag: ['jp', 'sync'] }],
        };
    });

    after(function () {
        $.cache = originalCache;
        if (previousDataBasePath === undefined) {
            delete process.env.SUB_STORE_DATA_BASE_PATH;
        } else {
            process.env.SUB_STORE_DATA_BASE_PATH = previousDataBasePath;
        }
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    function post(action, body) {
        const path = `/api/tags/${action}`;
        const res = createResponse(path);
        getHandler(registerTagRoutes, 'POST', path)({ body }, res);
        return res;
    }

    it('leaves disk and memory unchanged if the atomic replacement fails', function () {
        const dataPath = path.join(tempDir, 'sub-store.json');
        const saved = JSON.stringify($.cache);
        fs.writeFileSync(dataPath, saved);
        const originalFs = $.node.fs;
        let attempts = 0;
        $.node.fs = {
            ...fs,
            renameSync() {
                attempts++;
                throw new Error('simulated disk error');
            },
        };
        try {
            const res = post('rename', { from: 'hk', to: 'new' });
            expect(res.statusCode).to.equal(500);
            expect(attempts).to.equal(1);
            expect(JSON.stringify($.cache)).to.equal(saved);
            expect(fs.readFileSync(dataPath, 'utf8')).to.equal(saved);
            expect(fs.readdirSync(tempDir).filter((f) => f.endsWith('.tmp'))).to
                .be.empty;
        } finally {
            $.node.fs = originalFs;
        }

        const res = post('rename', { from: 'hk', to: 'new' });
        expect(res.body.status).to.equal('success');
        expect(JSON.parse(fs.readFileSync(dataPath, 'utf8'))).to.deep.equal(
            $.cache,
        );
    });

    it('preserves data-file symlinks and permissions on replacement', function () {
        if (process.platform === 'win32') this.skip();
        const file = path.join(tempDir, 'sub-store.json');
        const target = path.join(tempDir, 'target.json');
        fs.writeFileSync(target, JSON.stringify($.cache), { mode: 0o600 });
        fs.rmSync(file, { force: true });
        fs.symlinkSync(target, file);
        try {
            const res = post('rename', { from: 'hk', to: 'new' });
            expect(res.body.status).to.equal('success');
            expect(fs.readlinkSync(file)).to.equal(target);
            expect(fs.statSync(target).mode & 0o777).to.equal(0o600);
            expect(JSON.parse(fs.readFileSync(target, 'utf8'))).to.deep.equal(
                $.cache,
            );
        } finally {
            fs.unlinkSync(file);
        }
    });

    it('only positions a scoped merge relative to sources actually changed', function () {
        $.cache[SETTINGS_KEY].tagOrder = ['vip', 'absent', 'hk', 'jp'];
        const res = post('merge', {
            sources: ['hk', 'absent', 'jp'],
            target: 'new',
            scopes: ['artifacts'],
        });
        expect(res.body.data.totalUpdated).to.equal(1);
        expect(res.body.data.tagOrder).to.deep.equal([
            'vip',
            'absent',
            'hk',
            'jp',
            'new',
        ]);
    });

    it('does not change global order on a scoped no-op', function () {
        for (const [action, payload] of [
            ['rename', { from: 'hk', to: 'legacy' }],
            ['merge', { sources: ['hk'], target: 'legacy' }],
            ['delete', { tags: ['hk'] }],
        ]) {
            const before = $.cache;
            const res = post(action, { ...payload, scopes: ['artifacts'] });
            expect(res.body.data.totalUpdated).to.equal(0);
            expect(res.body.data.tagOrder).to.deep.equal(['vip', 'hk', 'jp']);
            expect($.cache).to.equal(before);
        }
    });

    it('previews target-only collection and share changes, then rejects a stale preview', function () {
        $.cache[COLLECTIONS_KEY] = [
            { name: 'target', subscriptionTags: ['jp'] },
            {
                name: 'manual',
                subscriptionTags: ['jp'],
                subscriptions: ['sub-1'],
            },
            { name: 'both', subscriptionTags: ['hk', 'jp'] },
        ];
        $.cache[TOKENS_KEY].push({
            name: 'target',
            type: 'col',
            token: 'private',
        });
        const body = { action: 'merge', sources: ['hk'], target: 'jp' };
        const before = JSON.stringify($.cache);
        const preview = post('preview', body).body.data;
        expect(JSON.stringify($.cache)).to.equal(before);
        expect(preview.collections).to.deep.equal([
            {
                name: 'target',
                added: ['sub-1'],
                removed: [],
                shares: ['target'],
            },
        ]);
        expect(preview.items).to.deep.include({
            scope: 'collections',
            name: 'both',
            subscriptionTags: true,
        });
        expect(JSON.stringify(preview)).not.to.include('private');
        expect(JSON.stringify(preview)).not.to.include('tok-1');

        $.cache[TOKENS_KEY].push({
            name: 'target',
            type: 'col',
            token: 'second',
        });
        const stale = post('merge', { ...body, expectedImpact: preview });
        expect(stale.body.error.code).to.equal('TAG_IMPACT_CHANGED');
        expect($.cache[SUBS_KEY][0].tag).to.deep.equal(['hk', 'vip']);

        const updated = post('preview', body).body.data;
        expect(updated.collections[0].shares).to.have.length(2);
        const result = post('merge', { ...body, expectedImpact: updated });
        expect(result.body.data.totalUpdated).to.equal(updated.items.length);
        expect($.cache[SUBS_KEY][0].tag).to.deep.equal(['jp', 'vip']);
    });

    it('previews legacy strings, removed members and unchanged membership on rename', function () {
        $.cache[SUBS_KEY][2].tag = 'hk, legacy';
        const deletion = post('preview', { action: 'delete', tags: ['hk'] })
            .body.data;
        expect(deletion.items).to.deep.include({
            scope: 'subs',
            name: 'sub-3',
        });
        expect(deletion.collections[0].removed).to.deep.equal(['sub-1']);
        const rename = post('preview', {
            action: 'rename',
            from: 'jp',
            to: 'japan',
        });
        expect(rename.body.data.collections).to.deep.equal([]);
        expect(post('preview', { action: 'unknown' }).statusCode).to.equal(400);
        expect(post('preview', { action: ['rename'] }).statusCode).to.equal(
            400,
        );
    });

    it('exposes env.feature.tags = true', function () {
        const handler = getHandler(registerMiscRoutes, 'GET', '/api/utils/env');
        const res = createResponse('/api/utils/env');

        handler({ query: {} }, res);

        const payload = JSON.parse(res.sent);
        expect(payload.status).to.equal('success');
        expect(payload.data.feature.tags).to.equal(true);
    });

    it('summarizes tags across all modules and respects tagOrder', function () {
        const handler = getHandler(registerTagRoutes, 'GET', '/api/tags');
        const res = createResponse('/api/tags');

        handler({}, res);

        expect(res.statusCode).to.equal(200);
        expect(res.body.status).to.equal('success');
        expect(res.body.data.tagOrder).to.deep.equal(['vip', 'hk', 'jp']);
        expect(res.body.data.tags.map((item) => item.name)).to.deep.equal([
            'vip',
            'hk',
            'jp',
            'legacy',
            'sync',
        ]);

        const hk = res.body.data.tags.find((item) => item.name === 'hk');
        expect(hk).to.deep.equal({
            name: 'hk',
            count: 5,
            modules: {
                subs: 1,
                collections: 1,
                shares: 2,
                files: 1,
                artifacts: 0,
            },
            subscriptionTagRefs: 1,
        });
    });

    it('renames a tag globally across all modules including collection subscriptionTags and share tokens losslessly', function () {
        const handler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/rename',
        );
        const res = createResponse('/api/tags/rename');

        handler({ body: { from: 'hk', to: 'hongkong' } }, res);

        expect(res.statusCode).to.equal(200);
        expect(res.body.status).to.equal('success');
        expect(res.body.data.updatedCounts).to.deep.equal({
            subs: 1,
            collections: 1,
            subscriptionTags: 1,
            shares: 2,
            files: 1,
            artifacts: 0,
        });
        expect(res.body.data.totalUpdated).to.equal(5);
        expect(res.body.data.tagOrder).to.deep.equal(['vip', 'hongkong', 'jp']);

        expect($.cache[SUBS_KEY][0].tag).to.deep.equal(['hongkong', 'vip']);
        expect($.cache[COLLECTIONS_KEY][0].tag).to.deep.equal(['hongkong']);
        expect($.cache[COLLECTIONS_KEY][0].subscriptionTags).to.deep.equal([
            'hongkong',
            'jp',
        ]);
        expect($.cache[TOKENS_KEY][0]).to.deep.equal({
            token: 'tok-1',
            type: 'sub',
            name: 'sub-1',
            tag: ['hongkong', 'vip'],
            createdAt: 1700000000000,
            mode: 'count',
            count: 10,
            usedCount: 3,
        });
        expect($.cache[TOKENS_KEY][1]).to.deep.equal({
            token: 'tok-2',
            type: 'sub',
            name: 'sub-2',
            tag: ['hongkong', 'legacy'],
            createdAt: 1700000001000,
            exp: 1800000000000,
        });
        expect($.cache[FILES_KEY][0].tag).to.deep.equal(['hongkong']);
        expect($.cache[SETTINGS_KEY].tagOrder).to.deep.equal([
            'vip',
            'hongkong',
            'jp',
        ]);
    });

    it('deduplicates tags and collapses tagOrder when renaming into an existing tag', function () {
        const handler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/rename',
        );
        const res = createResponse('/api/tags/rename');

        handler({ body: { from: 'hk', to: 'vip' } }, res);

        expect(res.body.status).to.equal('success');
        expect($.cache[SUBS_KEY][0].tag).to.deep.equal(['vip']);
        expect($.cache[TOKENS_KEY][0].tag).to.deep.equal(['vip']);
        expect($.cache[SETTINGS_KEY].tagOrder).to.deep.equal(['vip', 'jp']);
    });

    it('supports scoped rename without touching other modules and keeps source tag in tagOrder if still used', function () {
        const handler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/rename',
        );
        const res = createResponse('/api/tags/rename');

        handler(
            { body: { from: 'hk', to: 'share-hk', scopes: ['shares'] } },
            res,
        );

        expect(res.body.status).to.equal('success');
        expect(res.body.data.updatedCounts).to.deep.equal({
            subs: 0,
            collections: 0,
            subscriptionTags: 0,
            shares: 2,
            files: 0,
            artifacts: 0,
        });
        expect($.cache[SUBS_KEY][0].tag).to.deep.equal(['hk', 'vip']);
        expect($.cache[COLLECTIONS_KEY][0].tag).to.deep.equal(['hk']);
        expect($.cache[COLLECTIONS_KEY][0].subscriptionTags).to.deep.equal([
            'hk',
            'jp',
        ]);
        expect($.cache[TOKENS_KEY][0].tag).to.deep.equal(['share-hk', 'vip']);
        expect($.cache[SETTINGS_KEY].tagOrder).to.deep.equal([
            'vip',
            'hk',
            'share-hk',
            'jp',
        ]);
    });

    it('syncs collection.subscriptionTags when scopes includes subs only', function () {
        const handler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/rename',
        );
        const res = createResponse('/api/tags/rename');

        handler(
            { body: { from: 'hk', to: 'sub-hk', scopes: ['subs'] } },
            res,
        );

        expect(res.body.status).to.equal('success');
        expect($.cache[SUBS_KEY][0].tag).to.deep.equal(['sub-hk', 'vip']);
        expect($.cache[COLLECTIONS_KEY][0].tag).to.deep.equal(['hk']);
        expect($.cache[COLLECTIONS_KEY][0].subscriptionTags).to.deep.equal([
            'sub-hk',
            'jp',
        ]);
    });

    it('merges multiple tags into a target tag and updates tagOrder cleanly', function () {
        const handler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/merge',
        );
        const res = createResponse('/api/tags/merge');

        handler({ body: { sources: ['hk', 'jp'], target: 'asia' } }, res);

        expect(res.statusCode).to.equal(200);
        expect(res.body.status).to.equal('success');
        expect($.cache[SUBS_KEY][0].tag).to.deep.equal(['asia', 'vip']);
        expect($.cache[SUBS_KEY][1].tag).to.deep.equal(['asia']);
        expect($.cache[COLLECTIONS_KEY][0].tag).to.deep.equal(['asia']);
        expect($.cache[COLLECTIONS_KEY][0].subscriptionTags).to.deep.equal([
            'asia',
        ]);
        expect($.cache[TOKENS_KEY][0].tag).to.deep.equal(['asia', 'vip']);
        expect($.cache[FILES_KEY][0].tag).to.deep.equal(['asia']);
        expect($.cache[ARTIFACTS_KEY][0].tag).to.deep.equal(['asia', 'sync']);
        expect($.cache[SETTINGS_KEY].tagOrder).to.deep.equal(['vip', 'asia']);
    });

    it('deletes tags globally and cleans tagOrder', function () {
        const handler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/delete',
        );
        const res = createResponse('/api/tags/delete');

        handler({ body: { tags: ['hk', 'legacy'] } }, res);

        expect(res.statusCode).to.equal(200);
        expect(res.body.status).to.equal('success');
        expect($.cache[SUBS_KEY][0].tag).to.deep.equal(['vip']);
        expect($.cache[COLLECTIONS_KEY][0].tag).to.deep.equal([]);
        expect($.cache[COLLECTIONS_KEY][0].subscriptionTags).to.deep.equal([
            'jp',
        ]);
        expect($.cache[TOKENS_KEY][0].tag).to.deep.equal(['vip']);
        expect($.cache[TOKENS_KEY][1].tag).to.deep.equal([]);
        expect($.cache[FILES_KEY][0].tag).to.deep.equal([]);
        expect($.cache[SETTINGS_KEY].tagOrder).to.deep.equal(['vip', 'jp']);
    });

    it('keeps a deleted tag in tagOrder when scoped deletion leaves it used elsewhere', function () {
        const handler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/delete',
        );
        const res = createResponse('/api/tags/delete');

        handler({ body: { tag: 'hk', scopes: ['files'] } }, res);

        expect(res.body.status).to.equal('success');
        expect($.cache[FILES_KEY][0].tag).to.deep.equal([]);
        expect($.cache[SUBS_KEY][0].tag).to.deep.equal(['hk', 'vip']);
        expect($.cache[SETTINGS_KEY].tagOrder).to.deep.equal(['vip', 'hk', 'jp']);
    });

    it('updates tagOrder via POST /api/tags/order and normalizes duplicates', function () {
        const handler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/order',
        );
        const res = createResponse('/api/tags/order');

        handler({ body: { tagOrder: [' jp ', 'vip', 'jp', '', 'hk'] } }, res);

        expect(res.statusCode).to.equal(200);
        expect(res.body.status).to.equal('success');
        expect(res.body.data.tagOrder).to.deep.equal(['jp', 'vip', 'hk']);
        expect($.cache[SETTINGS_KEY].tagOrder).to.deep.equal(['jp', 'vip', 'hk']);
    });

    it('rejects invalid requests with 400 status', function () {
        const renameHandler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/rename',
        );
        const mergeHandler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/merge',
        );
        const deleteHandler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/delete',
        );
        const orderHandler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/order',
        );

        const r1 = createResponse('/api/tags/rename');
        renameHandler({ body: { from: 'hk', to: 'a,b' } }, r1);
        expect(r1.statusCode).to.equal(400);
        expect(r1.body.status).to.equal('failed');

        const r2 = createResponse('/api/tags/rename');
        renameHandler({ body: { from: 'hk', to: 'hk' } }, r2);
        expect(r2.statusCode).to.equal(400);

        const r3 = createResponse('/api/tags/merge');
        mergeHandler({ body: { sources: ['hk'], target: 'hk' } }, r3);
        expect(r3.statusCode).to.equal(400);

        const r4 = createResponse('/api/tags/delete');
        deleteHandler({ body: { tags: ['hk'], scopes: ['unknown'] } }, r4);
        expect(r4.statusCode).to.equal(400);

        const r5 = createResponse('/api/tags/order');
        orderHandler({ body: { tagOrder: 'hk,jp' } }, r5);
        expect(r5.statusCode).to.equal(400);
    });

    it('creates standalone custom tags and manages them through rename, merge, and delete', function () {
        const createHandler = getHandler(registerTagRoutes, 'POST', '/api/tags');
        const getHandlerFn = getHandler(registerTagRoutes, 'GET', '/api/tags');
        const renameHandler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/rename',
        );
        const mergeHandler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/merge',
        );
        const deleteHandler = getHandler(
            registerTagRoutes,
            'POST',
            '/api/tags/delete',
        );

        const c1 = createResponse('/api/tags');
        createHandler({ body: { name: ' backup ' } }, c1);
        expect(c1.statusCode).to.equal(201);
        expect(c1.body.status).to.equal('success');
        expect(c1.body.data.tag).to.equal('backup');
        expect(c1.body.data.customTags).to.deep.equal(['backup']);
        expect(c1.body.data.tagOrder).to.deep.equal(['vip', 'hk', 'jp', 'backup']);

        const cDup = createResponse('/api/tags');
        createHandler({ body: { name: 'hk' } }, cDup);
        expect(cDup.statusCode).to.equal(400);
        expect(cDup.body.error.code).to.equal('DUPLICATE_TAG');

        const summary = createResponse('/api/tags');
        getHandlerFn({}, summary);
        const backupEntry = summary.body.data.tags.find(
            (item) => item.name === 'backup',
        );
        expect(backupEntry.count).to.equal(0);

        const r1 = createResponse('/api/tags/rename');
        renameHandler({ body: { from: 'backup', to: 'cold' } }, r1);
        expect(r1.statusCode).to.equal(200);
        expect($.cache[SETTINGS_KEY].customTags).to.deep.equal(['cold']);
        expect($.cache[SETTINGS_KEY].tagOrder).to.deep.equal([
            'vip',
            'hk',
            'jp',
            'cold',
        ]);

        const c2 = createResponse('/api/tags');
        createHandler({ body: { name: 'temp' } }, c2);
        expect(c2.statusCode).to.equal(201);

        const m1 = createResponse('/api/tags/merge');
        mergeHandler({ body: { sources: ['cold', 'temp'], target: 'pool' } }, m1);
        expect(m1.statusCode).to.equal(200);
        expect($.cache[SETTINGS_KEY].customTags).to.deep.equal(['pool']);
        expect($.cache[SETTINGS_KEY].tagOrder).to.deep.equal([
            'vip',
            'hk',
            'jp',
            'pool',
        ]);

        const d1 = createResponse('/api/tags/delete');
        deleteHandler({ body: { tags: ['pool'] } }, d1);
        expect(d1.statusCode).to.equal(200);
        expect($.cache[SETTINGS_KEY].customTags).to.deep.equal([]);
        expect($.cache[SETTINGS_KEY].tagOrder).to.deep.equal(['vip', 'hk', 'jp']);
    });
});
