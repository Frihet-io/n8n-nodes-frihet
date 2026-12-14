import { IDataObject, IExecuteFunctions, IHttpRequestMethods } from 'n8n-workflow';
/**
 * Make an authenticated request to the Frihet REST API.
 * Automatically prepends /v1, injects Bearer auth header, and adds
 * Idempotency-Key on POST requests when none is supplied.
 */
export declare function frihetApiRequest(this: IExecuteFunctions, method: IHttpRequestMethods, endpoint: string, body?: IDataObject, qs?: IDataObject, headers?: Record<string, string>): Promise<IDataObject>;
