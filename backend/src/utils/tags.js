import {
    ARTIFACTS_KEY,
    COLLECTIONS_KEY,
    FILES_KEY,
    SETTINGS_KEY,
    SUBS_KEY,
    TOKENS_KEY,
} from '@/constants';
import $ from '@/core/app';
import { resolveCollectionSubscriptions } from '@/utils/collection-subscriptions';
import isEqual from 'lodash/isEqual';
import { RequestInvalidError } from '@/restful/errors';

export const TAG_SCOPES = ['subs', 'collections', 'shares', 'files', 'artifacts'];

const SCOPE_KEY_MAP = {
    subs: SUBS_KEY,
    collections: COLLECTIONS_KEY,
    shares: TOKENS_KEY,
    files: FILES_KEY,
    artifacts: ARTIFACTS_KEY,
};

export function normalizeTagName(value) {
    return typeof value === 'string' ? value.trim() : '';
}

export function normalizeTagList(value) {
    if (Array.isArray(value)) {
        return [
            ...new Set(
                value
                    .map((item) => normalizeTagName(item))
                    .filter(Boolean),
            ),
        ];
    }

    if (typeof value === 'string') {
        return [
            ...new Set(
                value
                    .split(',')
                    .map((item) => item.trim())
                    .filter(Boolean),
            ),
        ];
    }

    return [];
}

export function normalizeTagOrder(value, { strict = false } = {}) {
    return normalizeStringTagArray(value, {
        strict,
        fieldName: 'tagOrder',
        errorCode: 'INVALID_TAG_ORDER',
    });
}

export function normalizeCustomTags(value, { strict = false } = {}) {
    return normalizeStringTagArray(value, {
        strict,
        fieldName: 'customTags',
        errorCode: 'INVALID_CUSTOM_TAGS',
    });
}

function normalizeStringTagArray(
    value,
    { strict = false, fieldName = 'tagOrder', errorCode = 'INVALID_TAG_ORDER' } = {},
) {
    if (value === undefined || value === null) {
        return [];
    }

    if (!Array.isArray(value)) {
        if (strict) {
            throw new RequestInvalidError(
                errorCode,
                `${fieldName} 必须为字符串数组`,
            );
        }
        return [];
    }

    const result = [];
    const seen = new Set();

    for (const item of value) {
        if (typeof item !== 'string') {
            if (strict) {
                throw new RequestInvalidError(
                    errorCode,
                    `${fieldName} 中的每一项都必须为字符串`,
                );
            }
            continue;
        }

        const normalized = item.trim();
        if (!normalized) continue;
        if (strict && normalized.includes(',')) {
            throw new RequestInvalidError(
                'INVALID_TAG_NAME',
                `标签名称不能包含英文逗号: ${normalized}`,
            );
        }
        if (!seen.has(normalized)) {
            seen.add(normalized);
            result.push(normalized);
        }
    }

    return result;
}

export function validateTargetTagName(rawValue, fieldName = 'tag') {
    const normalized = normalizeTagName(rawValue);
    if (!normalized) {
        throw new RequestInvalidError(
            'INVALID_TAG_NAME',
            `${fieldName} 不能为空`,
        );
    }
    if (normalized.includes(',')) {
        throw new RequestInvalidError(
            'INVALID_TAG_NAME',
            `${fieldName} 不能包含英文逗号`,
        );
    }
    return normalized;
}

export function normalizeTagScopes(scopes) {
    if (scopes === undefined || scopes === null) {
        return [...TAG_SCOPES];
    }

    if (!Array.isArray(scopes) || scopes.length === 0) {
        throw new RequestInvalidError(
            'INVALID_TAG_SCOPES',
            'scopes 必须为非空数组',
        );
    }

    const normalized = [];
    const seen = new Set();
    for (const scope of scopes) {
        if (typeof scope !== 'string' || !TAG_SCOPES.includes(scope)) {
            throw new RequestInvalidError(
                'INVALID_TAG_SCOPES',
                `不支持的标签作用域: ${scope}`,
            );
        }
        if (!seen.has(scope)) {
            seen.add(scope);
            normalized.push(scope);
        }
    }

    return normalized;
}

function readScopeList(scope) {
    const raw = $.read(SCOPE_KEY_MAP[scope]);
    return Array.isArray(raw) ? raw : [];
}

function arraysEqual(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
        return false;
    }
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

function transformTagList(rawTag, transformFn, changedTags) {
    const currentTags = normalizeTagList(rawTag);
    if (currentTags.length === 0) {
        return { changed: false, nextTags: currentTags };
    }

    const nextTags = [];
    const seen = new Set();
    for (const tag of currentTags) {
        const mapped = transformFn(tag);
        if (mapped !== tag) changedTags.add(tag);
        if (mapped && !seen.has(mapped)) {
            seen.add(mapped);
            nextTags.push(mapped);
        }
    }

    const changed = !arraysEqual(currentTags, nextTags);
    return { changed, nextTags };
}

function visitTags(stores, visit) {
    for (const scope of TAG_SCOPES) {
        for (const item of stores[scope]) {
            for (const tag of normalizeTagList(item?.tag)) visit(tag, scope);
            if (scope === 'collections') {
                for (const tag of normalizeTagList(item?.subscriptionTags)) {
                    visit(tag, 'subscriptionTags');
                }
            }
        }
    }
}

function collectUsedTagSet(stores) {
    const used = new Set();
    visitTags(stores, (tag) => used.add(tag));
    return used;
}

function loadAllStores() {
    return {
        subs: readScopeList('subs'),
        collections: readScopeList('collections'),
        shares: readScopeList('shares'),
        files: readScopeList('files'),
        artifacts: readScopeList('artifacts'),
    };
}

function sortTagsByOrder(tagNames, tagOrder) {
    const orderIndex = new Map();
    tagOrder.forEach((tag, index) => {
        orderIndex.set(tag, index);
    });

    return [...tagNames].sort((a, b) => {
        const indexA = orderIndex.has(a) ? orderIndex.get(a) : Infinity;
        const indexB = orderIndex.has(b) ? orderIndex.get(b) : Infinity;
        if (indexA !== indexB) {
            return indexA - indexB;
        }
        return 0;
    });
}

export function getTagsSummary() {
    const stores = loadAllStores();
    const settings = $.read(SETTINGS_KEY) || {};
    const tagOrder = normalizeTagOrder(settings.tagOrder);
    const customTags = normalizeCustomTags(settings.customTags);

    const summaryMap = new Map();
    const ensureEntry = (tag) => {
        if (!summaryMap.has(tag)) {
            summaryMap.set(tag, {
                name: tag,
                count: 0,
                modules: {
                    subs: 0,
                    collections: 0,
                    shares: 0,
                    files: 0,
                    artifacts: 0,
                },
                subscriptionTagRefs: 0,
            });
        }
        return summaryMap.get(tag);
    };

    visitTags(stores, (tag, scope) => {
        const entry = ensureEntry(tag);
        if (scope === 'subscriptionTags') {
            entry.subscriptionTagRefs++;
        } else {
            entry.count++;
            entry.modules[scope]++;
        }
    });

    for (const tag of customTags) {
        ensureEntry(tag);
    }

    const sortedNames = sortTagsByOrder(Array.from(summaryMap.keys()), tagOrder);
    return {
        tags: sortedNames.map((name) => summaryMap.get(name)),
        tagOrder,
        customTags,
    };
}

export function createTag({ name, tag } = {}) {
    const normalized = validateTargetTagName(
        name !== undefined ? name : tag,
        '标签名称',
    );
    const stores = loadAllStores();
    const settings = $.read(SETTINGS_KEY) || {};
    const currentCustomTags = normalizeCustomTags(settings.customTags);
    const usedInStores = collectUsedTagSet(stores);

    if (usedInStores.has(normalized) || currentCustomTags.includes(normalized)) {
        throw new RequestInvalidError(
            'DUPLICATE_TAG',
            `标签 "${normalized}" 已存在`,
        );
    }

    const nextCustomTags = [...currentCustomTags, normalized];
    const currentTagOrder = normalizeTagOrder(settings.tagOrder);
    const nextTagOrder =
        currentTagOrder.length > 0 && !currentTagOrder.includes(normalized)
            ? [...currentTagOrder, normalized]
            : currentTagOrder;

    const nextSettings = {
        ...settings,
        customTags: nextCustomTags,
    };
    if (
        Array.isArray(settings.tagOrder) &&
        !arraysEqual(currentTagOrder, nextTagOrder)
    ) {
        nextSettings.tagOrder = nextTagOrder;
    }

    $.writeCacheBatch({ [SETTINGS_KEY]: nextSettings });

    return {
        tag: normalized,
        customTags: nextCustomTags,
        tagOrder: nextTagOrder,
    };
}

// Only expose labels. A preview must never include tokens, URLs or content.
function itemLabel(item) {
    const displayName = item.displayName || item['display-name'];
    return displayName && displayName !== item.name
        ? `${displayName} (${item.name})`
        : item.name || '';
}

function getTagImpact(before, after) {
    const items = [];
    for (const scope of TAG_SCOPES) {
        if (before[scope] === after[scope]) continue;
        after[scope].forEach((item, index) => {
            const original = before[scope][index];
            if (original === item) return;
            const detail = { scope, name: itemLabel(item) };
            if (
                scope === 'collections' &&
                original.subscriptionTags !== item.subscriptionTags
            ) {
                detail.subscriptionTags = true;
            }
            items.push(detail);
        });
    }

    // A collection that only watches the *target* can gain members too.
    const collections = [];
    const labels = new Map(
        after.subs.filter(Boolean).map((sub) => [sub.name, itemLabel(sub)]),
    );
    const label = (name) => labels.get(name) || name;
    after.collections.forEach((collection, index) => {
        if (!collection) return;
        const old = before.collections[index];
        if (
            before.subs === after.subs &&
            old.subscriptionTags === collection.subscriptionTags
        )
            return;
        if (
            !old.subscriptionTags?.length &&
            !collection.subscriptionTags?.length
        )
            return;

        const previous = new Set(
            resolveCollectionSubscriptions(old, before.subs),
        );
        const current = new Set(
            resolveCollectionSubscriptions(collection, after.subs),
        );
        const added = [...current].filter((name) => !previous.has(name));
        const removed = [...previous].filter((name) => !current.has(name));
        if (!added.length && !removed.length) return;

        const shares = after.shares
            .filter(
                (share) =>
                    share?.type === 'col' && share.name === collection.name,
            )
            .map(itemLabel);
        collections.push({
            name: itemLabel(collection),
            added: added.map(label),
            removed: removed.map(label),
            shares,
        });
    });
    return { items, collections };
}

function applyTagMutation({
    scopes,
    transformFn,
    updateCustomTagsFn,
    updateTagOrderFn,
    preview,
    expectedImpact,
}) {
    const before = loadAllStores();
    const stores = { ...before };
    const scopeSet = new Set(scopes);
    const shouldSyncSubscriptionTags = scopeSet.has('subs');
    const changes = {};
    const changedTags = new Set();

    const updatedCounts = {
        subs: 0,
        collections: 0,
        subscriptionTags: 0,
        shares: 0,
        files: 0,
        artifacts: 0,
    };
    let totalUpdated = 0;

    for (const scope of TAG_SCOPES) {
        const updateItemTag = scopeSet.has(scope);
        const updateColSubTags =
            scope === 'collections' && shouldSyncSubscriptionTags;
        if (!updateItemTag && !updateColSubTags) {
            continue;
        }

        const list = stores[scope];
        if (list.length === 0) {
            continue;
        }

        let scopeChanged = false;
        const nextList = list.map((item) => {
            if (!item || typeof item !== 'object') {
                return item;
            }

            let itemChanged = false;
            let nextItem = item;

            if (updateItemTag) {
                const { changed, nextTags } = transformTagList(
                    item.tag,
                    transformFn,
                    changedTags,
                );
                if (changed) {
                    nextItem = {
                        ...nextItem,
                        tag: nextTags,
                    };
                    updatedCounts[scope] += 1;
                    itemChanged = true;
                }
            }

            if (updateColSubTags) {
                const { changed, nextTags } = transformTagList(
                    item.subscriptionTags,
                    transformFn,
                    changedTags,
                );
                if (changed) {
                    nextItem = {
                        ...nextItem,
                        subscriptionTags: nextTags,
                    };
                    updatedCounts.subscriptionTags += 1;
                    itemChanged = true;
                }
            }

            if (itemChanged) {
                scopeChanged = true;
                totalUpdated += 1;
            }

            return nextItem;
        });

        if (scopeChanged) {
            stores[scope] = nextList;
            changes[SCOPE_KEY_MAP[scope]] = nextList;
        }
    }

    const usedInStores = collectUsedTagSet(stores);
    const settings = $.read(SETTINGS_KEY) || {};
    const isGlobalScope = scopes.length === TAG_SCOPES.length;
    const currentCustomTags = normalizeCustomTags(settings.customTags);
    const nextCustomTags =
        isGlobalScope && typeof updateCustomTagsFn === 'function'
            ? normalizeCustomTags(
                  updateCustomTagsFn(currentCustomTags, usedInStores),
              )
            : currentCustomTags;
    const customTagsChanged = !arraysEqual(currentCustomTags, nextCustomTags);

    if (customTagsChanged) {
        const retained = new Set(nextCustomTags);
        for (const tag of currentCustomTags) {
            if (!retained.has(tag)) changedTags.add(tag);
        }
    }
    const remainingTags = new Set([...usedInStores, ...nextCustomTags]);
    const currentTagOrder = normalizeTagOrder(settings.tagOrder);
    const nextTagOrder = changedTags.size
        ? updateTagOrderFn(currentTagOrder, remainingTags, changedTags)
        : currentTagOrder;
    const tagOrderChanged = !arraysEqual(currentTagOrder, nextTagOrder);

    if (customTagsChanged || tagOrderChanged) {
        const nextSettings = { ...settings };
        if (customTagsChanged) nextSettings.customTags = nextCustomTags;
        if (tagOrderChanged) nextSettings.tagOrder = nextTagOrder;
        changes[SETTINGS_KEY] = nextSettings;
    }

    if (preview || expectedImpact !== undefined) {
        const impact = getTagImpact(before, stores);
        if (preview) return { impact };
        if (!isEqual(impact, expectedImpact)) {
            throw new RequestInvalidError(
                'TAG_IMPACT_CHANGED',
                '受影响的条目已变化，请重新查看后再提交',
            );
        }
    }
    if (Object.keys(changes).length) $.writeCacheBatch(changes);

    return {
        scopes,
        updatedCounts,
        totalUpdated,
        tagOrder: nextTagOrder,
        customTags: nextCustomTags,
    };
}

export function renameTag(
    { from, to, scopes, expectedImpact },
    preview = false,
) {
    const normalizedFrom = normalizeTagName(from);
    if (!normalizedFrom) {
        throw new RequestInvalidError('INVALID_TAG_NAME', '原标签名称不能为空');
    }
    const normalizedTo = validateTargetTagName(to, '新标签名称');
    if (normalizedFrom === normalizedTo) {
        throw new RequestInvalidError(
            'INVALID_TAG_OPERATION',
            '新标签名称不能与原标签名称相同',
        );
    }
    const normalizedScopes = normalizeTagScopes(scopes);

    const result = applyTagMutation({
        scopes: normalizedScopes,
        preview,
        expectedImpact,
        transformFn: (tag) => (tag === normalizedFrom ? normalizedTo : tag),
        updateCustomTagsFn: (currentCustomTags) => {
            if (!currentCustomTags.includes(normalizedFrom)) {
                return currentCustomTags;
            }
            return currentCustomTags.map((tag) =>
                tag === normalizedFrom ? normalizedTo : tag,
            );
        },
        updateTagOrderFn: (currentOrder, remainingTags) => {
            if (currentOrder.length === 0) {
                return currentOrder;
            }

            const nextOrder = [...currentOrder];
            const fromIndex = nextOrder.indexOf(normalizedFrom);
            const hasTo = nextOrder.includes(normalizedTo);

            if (!remainingTags.has(normalizedFrom)) {
                if (fromIndex !== -1) {
                    if (hasTo) {
                        nextOrder.splice(fromIndex, 1);
                    } else {
                        nextOrder[fromIndex] = normalizedTo;
                    }
                }
            } else if (
                fromIndex !== -1 &&
                !hasTo &&
                remainingTags.has(normalizedTo)
            ) {
                nextOrder.splice(fromIndex + 1, 0, normalizedTo);
            }

            return nextOrder;
        },
    });

    return {
        action: 'rename',
        from: normalizedFrom,
        to: normalizedTo,
        ...result,
    };
}

export function mergeTags(
    { sources, target, scopes, expectedImpact },
    preview = false,
) {
    const normalizedTarget = validateTargetTagName(target, '目标标签名称');
    if (!Array.isArray(sources)) {
        throw new RequestInvalidError(
            'INVALID_TAG_OPERATION',
            'sources 必须为标签数组',
        );
    }
    const normalizedSources = normalizeTagList(sources).filter(
        (tag) => tag !== normalizedTarget,
    );
    if (normalizedSources.length === 0) {
        throw new RequestInvalidError(
            'INVALID_TAG_OPERATION',
            '请至少选择一个与目标标签不同的待合并标签',
        );
    }
    const normalizedScopes = normalizeTagScopes(scopes);
    const sourceSet = new Set(normalizedSources);

    const result = applyTagMutation({
        scopes: normalizedScopes,
        preview,
        expectedImpact,
        transformFn: (tag) => (sourceSet.has(tag) ? normalizedTarget : tag),
        updateCustomTagsFn: (currentCustomTags, usedInStores) => {
            const hadSourceInCustom = currentCustomTags.some((tag) =>
                sourceSet.has(tag),
            );
            const filtered = currentCustomTags.filter(
                (tag) => !sourceSet.has(tag),
            );
            if (
                hadSourceInCustom &&
                !usedInStores.has(normalizedTarget) &&
                !filtered.includes(normalizedTarget)
            ) {
                filtered.push(normalizedTarget);
            }
            return filtered;
        },
        updateTagOrderFn: (currentOrder, remainingTags, changedTags) => {
            if (currentOrder.length === 0) {
                return currentOrder;
            }

            const removedSourceSet = new Set(
                [...changedTags].filter((tag) => !remainingTags.has(tag)),
            );
            let firstRemovedIndex = -1;
            const nextOrder = [];

            currentOrder.forEach((tag, index) => {
                if (removedSourceSet.has(tag)) {
                    if (firstRemovedIndex === -1) {
                        firstRemovedIndex = index;
                    }
                    return;
                }
                nextOrder.push(tag);
            });

            if (
                !nextOrder.includes(normalizedTarget) &&
                remainingTags.has(normalizedTarget)
            ) {
                if (firstRemovedIndex !== -1) {
                    const insertIndex = Math.min(
                        firstRemovedIndex,
                        nextOrder.length,
                    );
                    nextOrder.splice(insertIndex, 0, normalizedTarget);
                } else {
                    const firstSourceIndex = currentOrder.findIndex((tag) =>
                        changedTags.has(tag),
                    );
                    if (firstSourceIndex !== -1) {
                        const insertIndex = Math.min(
                            firstSourceIndex + 1,
                            nextOrder.length,
                        );
                        nextOrder.splice(insertIndex, 0, normalizedTarget);
                    }
                }
            }

            return nextOrder;
        },
    });

    return {
        action: 'merge',
        sources: normalizedSources,
        target: normalizedTarget,
        ...result,
    };
}

export function deleteTags(
    { tags, tag, scopes, expectedImpact },
    preview = false,
) {
    const rawTags = tags !== undefined ? tags : tag !== undefined ? [tag] : [];
    const normalizedTags = normalizeTagList(rawTags);
    if (normalizedTags.length === 0) {
        throw new RequestInvalidError(
            'INVALID_TAG_NAME',
            '请至少指定一个要删除的标签',
        );
    }
    const normalizedScopes = normalizeTagScopes(scopes);
    const deleteSet = new Set(normalizedTags);

    const result = applyTagMutation({
        scopes: normalizedScopes,
        preview,
        expectedImpact,
        transformFn: (itemTag) => (deleteSet.has(itemTag) ? null : itemTag),
        updateCustomTagsFn: (currentCustomTags) => {
            return currentCustomTags.filter(
                (itemTag) => !deleteSet.has(itemTag),
            );
        },
        updateTagOrderFn: (currentOrder, remainingTags, changedTags) => {
            if (currentOrder.length === 0) {
                return currentOrder;
            }
            return currentOrder.filter(
                (itemTag) =>
                    !changedTags.has(itemTag) || remainingTags.has(itemTag),
            );
        },
    });

    return {
        action: 'delete',
        tags: normalizedTags,
        ...result,
    };
}

export function updateTagOrder(tagOrder) {
    if (!Array.isArray(tagOrder)) {
        throw new RequestInvalidError(
            'INVALID_TAG_ORDER',
            'tagOrder 必须为字符串数组',
        );
    }
    const normalizedOrder = normalizeTagOrder(tagOrder, { strict: true });
    const settings = $.read(SETTINGS_KEY) || {};
    $.writeCacheBatch({
        [SETTINGS_KEY]: { ...settings, tagOrder: normalizedOrder },
    });

    return {
        tagOrder: normalizedOrder,
    };
}
