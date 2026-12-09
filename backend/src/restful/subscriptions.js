import { ResourceNotFoundError, RequestInvalidError } from './errors';
import {
    deleteByName,
    findByName,
    insertByPosition,
    updateByName,
} from '@/utils/database';
import { getCreateItemPosition } from '@/utils/create-item-position';
import {
    SUBS_KEY,
    COLLECTIONS_KEY,
    ARTIFACTS_KEY,
    FILES_KEY,
} from '@/constants';
import { fetchFlowInfo } from '@/utils/flow-info';
import { archiveSubscription } from '@/utils/archive';
import { success, failed } from './response';
import $ from '@/core/app';
import { formatDateTime } from '@/utils';
import { normalizeAgePublicKeyConfig } from '@/utils/age';
import { normalizeEditorLanguageConfig } from '@/utils/editor-language';

if (!$.read(SUBS_KEY)) $.write({}, SUBS_KEY);

export default function register($app) {
    $app.get('/api/sub/flow/:name', getFlowInfo);

    $app.route('/api/sub/:name')
        .get(getSubscription)
        .patch(updateSubscription)
        .delete(deleteSubscription);

    $app.route('/api/subs')
        .get(getAllSubscriptions)
        .post(createSubscription)
        .put(replaceSubscriptions);
}

// subscriptions API
async function getFlowInfo(req, res) {
    const { name } = req.params;
    try {
        const data = await fetchFlowInfo(name, {
            url: req.query.url,
            noFlow: req.query.noFlow,
        });
        success(res, data);
    } catch (e) {
        failed(res, e, e?.statusCode);
    }
}

function createSubscription(req, res) {
    try {
        const sub = createSubscriptionItem(req.body);
        success(res, sub, 201);
    } catch (error) {
        failed(res, error);
    }
}

function getSubscription(req, res) {
    let { name } = req.params;
    let { raw } = req.query;
    const allSubs = $.read(SUBS_KEY);
    const sub = findByName(allSubs, name);
    delete sub.subscriptions;
    if (sub) {
        if (raw) {
            res.set('content-type', 'application/json')
                .set('access-control-expose-headers', 'content-disposition')
                .set(
                    'content-disposition',
                    `attachment; filename="${encodeURIComponent(
                        `sub-store_subscription_${name}_${formatDateTime(
                            new Date(),
                        )}.json`,
                    )}"`,
                )
                .send(JSON.stringify(sub));
        } else {
            success(res, sub);
        }
    } else {
        failed(
            res,
            new ResourceNotFoundError(
                `SUBSCRIPTION_NOT_FOUND`,
                `Subscription ${name} does not exist`,
                404,
            ),
        );
    }
}

function updateSubscription(req, res) {
    let { name } = req.params;
    let sub = req.body;
    delete sub.subscriptions;
    const allSubs = $.read(SUBS_KEY);
    const oldSub = findByName(allSubs, name);
    if (oldSub) {
        if (!sub.name) sub.name = oldSub.name;
        const newSub = {
            ...oldSub,
            ...sub,
        };
        normalizeAgePublicKeyConfig(newSub);
        normalizeEditorLanguageConfig(newSub);
        $.info(`正在更新订阅： ${name}`);
        // allow users to update the subscription name
        if (name !== sub.name) {
            // update all collections refer to this name
            const allCols = $.read(COLLECTIONS_KEY) || [];
            for (const collection of allCols) {
                const idx = collection.subscriptions.indexOf(name);
                if (idx !== -1) {
                    collection.subscriptions[idx] = sub.name;
                }
            }

            // update all artifacts referring this subscription
            const allArtifacts = $.read(ARTIFACTS_KEY) || [];
            for (const artifact of allArtifacts) {
                if (
                    artifact.type === 'subscription' &&
                    artifact.source == name
                ) {
                    artifact.source = sub.name;
                }
            }
            // update all files referring this subscription
            const allFiles = $.read(FILES_KEY) || [];
            for (const file of allFiles) {
                if (
                    file.sourceType === 'subscription' &&
                    file.sourceName == name
                ) {
                    file.sourceName = sub.name;
                }
            }

            $.write(allCols, COLLECTIONS_KEY);
            $.write(allArtifacts, ARTIFACTS_KEY);
            $.write(allFiles, FILES_KEY);
        }
        updateByName(allSubs, name, newSub);
        $.write(allSubs, SUBS_KEY);
        success(res, newSub);
    } else {
        failed(
            res,
            new ResourceNotFoundError(
                'RESOURCE_NOT_FOUND',
                `Subscription ${name} does not exist!`,
            ),
            404,
        );
    }
}

function deleteSubscription(req, res) {
    try {
        const { name } = req.params;
        $.info(`删除订阅：${name}...`);
        if (shouldArchiveDeletion(req.query.mode)) {
            archiveSubscription(name);
        }
        deleteSubscriptionItem(name);
        success(res);
    } catch (error) {
        failed(res, error);
    }
}

function getAllSubscriptions(req, res) {
    const allSubs = $.read(SUBS_KEY);
    success(res, allSubs);
}

function replaceSubscriptions(req, res) {
    try {
        const allSubs = req.body;
        allSubs.forEach((sub) => {
            normalizeAgePublicKeyConfig(sub);
            normalizeEditorLanguageConfig(sub);
        });
        $.write(allSubs, SUBS_KEY);
        success(res);
    } catch (error) {
        failed(res, error);
    }
}

function createSubscriptionItem(rawSub) {
    const sub = {
        ...rawSub,
    };
    normalizeAgePublicKeyConfig(sub);
    normalizeEditorLanguageConfig(sub);
    delete sub.subscriptions;
    $.info(`正在创建订阅： ${sub.name}`);
    if (/\//.test(sub.name)) {
        throw new RequestInvalidError(
            'INVALID_NAME',
            `Subscription ${sub.name} is invalid`,
        );
    }
    const allSubs = $.read(SUBS_KEY);
    if (findByName(allSubs, sub.name)) {
        throw new RequestInvalidError(
            'DUPLICATE_KEY',
            `Subscription ${sub.name} already exists.`,
        );
    }
    insertByPosition(allSubs, sub, getCreateItemPosition());
    $.write(allSubs, SUBS_KEY);
    return sub;
}

function deleteSubscriptionItem(name) {
    const allSubs = $.read(SUBS_KEY);
    const sub = findByName(allSubs, name);
    if (!sub) {
        throw new ResourceNotFoundError(
            'RESOURCE_NOT_FOUND',
            `Subscription ${name} does not exist!`,
        );
    }
    deleteByName(allSubs, name);
    $.write(allSubs, SUBS_KEY);

    const allCols = $.read(COLLECTIONS_KEY) || [];
    for (const collection of allCols) {
        collection.subscriptions = collection.subscriptions.filter(
            (subscriptionName) => subscriptionName !== name,
        );
    }
    $.write(allCols, COLLECTIONS_KEY);
    return sub;
}

function shouldArchiveDeletion(mode) {
    if (mode == null || mode === '' || mode === 'permanent') {
        return false;
    }
    if (mode === 'archive') {
        return true;
    }
    throw new RequestInvalidError(
        'INVALID_DELETE_MODE',
        `Unsupported delete mode: ${mode}`,
    );
}

export { createSubscriptionItem, deleteSubscriptionItem };
