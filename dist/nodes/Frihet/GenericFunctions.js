"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.frihetApiRequest = frihetApiRequest;
const node_crypto_1 = require("node:crypto");
const n8n_workflow_1 = require("n8n-workflow");
function asNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}
function extractErrorPayload(candidate) {
    if (typeof candidate === 'string') {
        const trimmed = candidate.trim();
        if (trimmed.startsWith('{')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    return parsed;
                }
            }
            catch {
                return undefined;
            }
        }
        return undefined;
    }
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        return candidate;
    }
    return undefined;
}
function formatErrorPayload(payload) {
    const detail = asNonEmptyString(payload.detail) ??
        (payload.detail && typeof payload.detail === 'object'
            ? JSON.stringify(payload.detail)
            : undefined);
    const topMessage = asNonEmptyString(payload.message);
    const rawError = payload.error;
    if (typeof rawError === 'string') {
        const base = asNonEmptyString(rawError);
        if (base) {
            const extra = detail ?? (topMessage && topMessage !== base ? topMessage : undefined);
            return extra && extra !== base ? `${base}: ${extra}` : base;
        }
    }
    else if (rawError && typeof rawError === 'object' && !Array.isArray(rawError)) {
        const nested = rawError;
        const nestedMsg = asNonEmptyString(nested.message);
        const nestedDetail = asNonEmptyString(nested.detail);
        const nestedCode = asNonEmptyString(nested.code);
        if (nestedMsg) {
            const extra = detail ?? (nestedDetail && nestedDetail !== nestedMsg ? nestedDetail : undefined);
            return extra && extra !== nestedMsg ? `${nestedMsg}: ${extra}` : nestedMsg;
        }
        if (nestedDetail)
            return nestedDetail;
        if (nestedCode)
            return nestedCode;
        return JSON.stringify(rawError);
    }
    if (topMessage && detail && topMessage !== detail) {
        return `${topMessage}: ${detail}`;
    }
    return topMessage ?? detail;
}
/**
 * Make an authenticated request to the Frihet REST API.
 * Automatically prepends /v1, injects Bearer auth header, and adds
 * Idempotency-Key on POST requests when none is supplied.
 */
async function frihetApiRequest(method, endpoint, body, qs, headers) {
    const credentials = await this.getCredentials('frihetApi');
    const baseUrl = (credentials.baseUrl || 'https://api.frihet.io').replace(/\/$/, '');
    const mergedHeaders = {
        'Content-Type': 'application/json',
        ...(headers ?? {}),
    };
    const existingIdempotencyKey = Object.keys(mergedHeaders).find((key) => key.toLowerCase() === 'idempotency-key');
    if (method.toUpperCase() === 'POST') {
        if (!existingIdempotencyKey || mergedHeaders[existingIdempotencyKey].trim().length === 0) {
            if (existingIdempotencyKey) {
                delete mergedHeaders[existingIdempotencyKey];
            }
            mergedHeaders['Idempotency-Key'] = (0, node_crypto_1.randomUUID)();
        }
    }
    const options = {
        method,
        url: `${baseUrl}/v1${endpoint}`,
        headers: mergedHeaders,
        body,
        qs,
        json: true,
    };
    // Remove undefined body for GET/DELETE
    if (!body || Object.keys(body).length === 0) {
        delete options.body;
    }
    try {
        return await this.helpers.httpRequestWithAuthentication.call(this, 'frihetApi', options);
    }
    catch (error) {
        const apiError = error;
        const candidates = [
            apiError?.response?.body,
            apiError?.response?.data,
            apiError?.cause?.response?.body,
            apiError?.cause?.response?.data,
        ];
        let errorMessage;
        for (const candidate of candidates) {
            const payload = extractErrorPayload(candidate);
            if (payload) {
                errorMessage = formatErrorPayload(payload);
                if (errorMessage)
                    break;
            }
            else {
                const rawText = asNonEmptyString(candidate);
                if (rawText) {
                    errorMessage = rawText;
                    break;
                }
            }
        }
        errorMessage = errorMessage ?? asNonEmptyString(apiError?.message) ?? 'Unknown error';
        const statusCode = apiError?.statusCode ??
            apiError?.status ??
            apiError?.response?.statusCode ??
            apiError?.response?.status ??
            apiError?.cause?.statusCode ??
            apiError?.cause?.status ??
            apiError?.cause?.response?.statusCode ??
            apiError?.cause?.response?.status;
        throw new n8n_workflow_1.NodeApiError(this.getNode(), (error instanceof Error ? error : { message: String(error) }), {
            message: `Frihet API error${statusCode ? ` (${statusCode})` : ''}: ${errorMessage}`,
            httpCode: statusCode ? String(statusCode) : undefined,
        });
    }
}
