import { failed, success } from '@/restful/response';
import { InternalServerError, RequestInvalidError } from '@/restful/errors';
import {
    createTag,
    deleteTags,
    getTagsSummary,
    mergeTags,
    renameTag,
    updateTagOrder,
} from '@/utils/tags';

export default function register($app) {
    $app.route('/api/tags').get(handleGetTags).post(handleCreateTag);
    $app.post('/api/tags/preview', handlePreviewTag);
    $app.post('/api/tags/rename', handleRenameTag);
    $app.post('/api/tags/merge', handleMergeTags);
    $app.post('/api/tags/delete', handleDeleteTags);
    $app.post('/api/tags/order', handleUpdateTagOrder);
}

function handleError(res, error, code, message) {
    const mappedError =
        error instanceof RequestInvalidError
            ? error
            : new InternalServerError(
                  code,
                  message,
                  `Reason: ${error.message ?? error}`,
              );
    const statusCode =
        mappedError instanceof RequestInvalidError ? 400 : 500;
    failed(res, mappedError, statusCode);
}

function handleGetTags(_, res) {
    try {
        success(res, getTagsSummary());
    } catch (error) {
        handleError(res, error, 'FAILED_TO_GET_TAGS', 'Failed to get tags');
    }
}

function handleCreateTag(req, res) {
    try {
        const result = createTag(req.body || {});
        success(res, result, 201);
    } catch (error) {
        handleError(res, error, 'FAILED_TO_CREATE_TAG', 'Failed to create tag');
    }
}

function handlePreviewTag(req, res) {
    try {
        const { action } = req.body || {};
        const mutations = {
            rename: renameTag,
            merge: mergeTags,
            delete: deleteTags,
        };
        if (
            typeof action !== 'string' ||
            !Object.prototype.hasOwnProperty.call(mutations, action)
        ) {
            throw new RequestInvalidError(
                'INVALID_TAG_OPERATION',
                '无效的标签操作',
            );
        }
        const { impact } = mutations[action](req.body, true);
        success(res, impact);
    } catch (error) {
        handleError(
            res,
            error,
            'FAILED_TO_PREVIEW_TAGS',
            'Failed to preview tags',
        );
    }
}

function handleRenameTag(req, res) {
    try {
        const result = renameTag(req.body || {});
        success(res, result);
    } catch (error) {
        handleError(
            res,
            error,
            'FAILED_TO_RENAME_TAG',
            'Failed to rename tag',
        );
    }
}

function handleMergeTags(req, res) {
    try {
        const result = mergeTags(req.body || {});
        success(res, result);
    } catch (error) {
        handleError(
            res,
            error,
            'FAILED_TO_MERGE_TAGS',
            'Failed to merge tags',
        );
    }
}

function handleDeleteTags(req, res) {
    try {
        const result = deleteTags(req.body || {});
        success(res, result);
    } catch (error) {
        handleError(
            res,
            error,
            'FAILED_TO_DELETE_TAGS',
            'Failed to delete tags',
        );
    }
}

function handleUpdateTagOrder(req, res) {
    try {
        const body = req.body;
        const rawOrder = Array.isArray(body) ? body : body?.tagOrder;
        const result = updateTagOrder(rawOrder);
        success(res, result);
    } catch (error) {
        handleError(
            res,
            error,
            'FAILED_TO_UPDATE_TAG_ORDER',
            'Failed to update tag order',
        );
    }
}
