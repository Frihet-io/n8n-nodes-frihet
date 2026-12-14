/**
 * Contract tests — drives the actual Frihet node execute() against the
 * canonical ERP publicApi schema. The authority is berthelius/Frihet-ERP
 * origin/main = d5f3f3cdfdead47880f611696d25066dcb2b8051.
 *
 * Each test reproduces a real defect observed in the n8n node vs the live
 * server contract. RED tests pin the contract; fixes turn them GREEN.
 *
 * The harness mocks `this.helpers.httpRequestWithAuthentication` and captures every HTTP call so
 * assertions can pin the wire shape. The transport is real (the same
 * shape n8n emits at runtime); only the network leg is replaced.
 */
import { FrihetApi } from '../../credentials/FrihetApi.credentials';
import { Frihet } from '../../nodes/Frihet/Frihet.node';
import { frihetApiRequest } from '../../nodes/Frihet/GenericFunctions';
import { buildMockContext, lastRequest } from '../_helpers/n8n-mock';

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('Frihet node — contract vs Frihet ERP publicApi d5f3f3cd', () => {
	describe('invoice.markPaid', () => {
		it('POSTs /v1/invoices/:id/paid directly with Idempotency-Key (supports legacy and Payment Authority V1)', async () => {
			// ERP contract (publicApiInvoicePaid.ts): POST /v1/invoices/:id/paid
			// natively settles both legacy and paymentAuthorityVersion=1 invoices
			// when Idempotency-Key is present. No client-side GET pre-fetch needed.
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'markPaid',
					invoiceId: 'inv_v1',
					markPaidAdditional: { paidDate: '2026-08-15' },
				},
				responseFor: (req) => {
					if (req.method === 'POST' && req.uri.endsWith('/v1/invoices/inv_v1/paid')) {
						return {
							success: true,
							status: 'paid',
							paidAt: '2026-08-15',
							paymentReceiptId: 'pay_v1_123',
							accountingStatus: 'posted',
						};
					}
					throw new Error(`Unexpected request: ${req.method} ${req.uri}`);
				},
			});

			const result = await new Frihet().execute.call(ctx);

			expect(captured.length).toBe(1);
			expect(captured[0].method).toBe('POST');
			expect(captured[0].uri).toBe('https://api.frihet.io/v1/invoices/inv_v1/paid');
			expect(captured[0].headers['Idempotency-Key']).toMatch(UUID_V4_RE);
			expect(captured[0].body).toEqual({ paidDate: '2026-08-15' });
			expect(result[0][0].json).toMatchObject({
				success: true,
				status: 'paid',
				paidAt: '2026-08-15',
				paymentReceiptId: 'pay_v1_123',
				accountingStatus: 'posted',
			});
		});

		it('POST /v1/invoices/:id/paid body contains only paidDate (no paymentMethod)', async () => {
			// Even if the user passes a paymentMethod (legacy or template), it
			// must not appear on the wire: the server's strict zod rejects it.
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'markPaid',
					invoiceId: 'inv_pm',
					markPaidAdditional: {
						paidDate: '2026-08-15',
						paymentMethod: 'bank_transfer', // <- phantom field on the legacy endpoint
					},
				},
				responseFor: () => ({ data: { success: true, status: 'paid', paidAt: '2026-08-15' } }),
			});

			await new Frihet().execute.call(ctx);

			expect(captured.length).toBe(1);
			const post = captured[0];
			expect(post.method).toBe('POST');
			expect(post.headers['Idempotency-Key']).toMatch(UUID_V4_RE);
			expect(post.body).toEqual({ paidDate: '2026-08-15' });
		});

		it('POST /v1/invoices/:id/paid omits body when no paidDate given', async () => {
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'markPaid',
					invoiceId: 'inv_no_date',
					markPaidAdditional: {},
				},
				responseFor: () => ({ data: { success: true, status: 'paid', paidAt: '2026-08-20' } }),
			});

			await new Frihet().execute.call(ctx);

			expect(captured.length).toBe(1);
			const post = captured[0];
			expect(post.method).toBe('POST');
			expect(post.headers['Idempotency-Key']).toMatch(UUID_V4_RE);
			expect(post.body).toBeUndefined();
		});
	});

	describe('invoice.send', () => {
		it('POST /v1/invoices/:id/send sends recipientEmail only', async () => {
			// sendSchema (publicApi.ts:5690-5695) is strict zod with
			// recipientEmail REQUIRED. The previous wire field `email` was
			// rejected. The field is now required in the n8n UI.
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'send',
					invoiceId: 'inv_789',
					sendEmail: '[email protected]',
				},
				responseFor: () => ({ data: { success: true, messageId: 'msg_xyz' } }),
			});

			await new Frihet().execute.call(ctx);

			const req = lastRequest(captured);
			expect(req.method).toBe('POST');
			expect(req.uri).toBe('https://api.frihet.io/v1/invoices/inv_789/send');
			expect(req.body).toEqual({ recipientEmail: '[email protected]' });
		});

		it('POST /v1/quotes/:id/send sends recipientEmail only', async () => {
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'quote',
					operation: 'send',
					quoteId: 'q_001',
					sendEmail: '[email protected]',
				},
				responseFor: () => ({ data: { success: true, messageId: 'msg_q' } }),
			});

			await new Frihet().execute.call(ctx);

			const req = lastRequest(captured);
			expect(req.uri).toBe('https://api.frihet.io/v1/quotes/q_001/send');
			expect(req.body).toEqual({ recipientEmail: '[email protected]' });
		});

		it('THROWS a clear error when recipientEmail is empty (no phantom default fallback)', async () => {
			// B3: the previous description lied — "uses client email by default"
			// was a phantom assumption. The server has no default. We surface
			// a clear NodeOperationError instead of letting the wire 400.
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'send',
					invoiceId: 'inv_empty',
					sendEmail: '',
				},
				responseFor: () => ({ data: { success: true, messageId: 'msg_ne' } }),
			});

			await expect(new Frihet().execute.call(ctx)).rejects.toThrow(/recipientEmail is required/);
			// No request hits the wire.
			expect(captured.length).toBe(0);
		});

		it('TRIMS whitespace before sending recipientEmail', async () => {
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'send',
					invoiceId: 'inv_ws',
					sendEmail: '  [email protected]  ',
				},
				responseFor: () => ({ data: { success: true, messageId: 'msg_ws' } }),
			});

			await new Frihet().execute.call(ctx);
			const req = lastRequest(captured);
			expect(req.body).toEqual({ recipientEmail: '[email protected]' });
		});
	});

	describe('invoice.list + pagination', () => {
		it('GET /v1/invoices uses cursor param (not after) and reads nextCursor at root', async () => {
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'list',
					returnAll: false,
					limit: 50,
					after: '',
					filters: { status: 'overdue', q: 'Foo' },
				},
				responseFor: () => ({
					data: [{ id: 'inv_1', documentNumber: 'F2026-0001', total: 100 }],
					total: 1,
					limit: 50,
					offset: 0,
					nextCursor: 'eyJfX2lkIjoiaW52XzEifQ',
				}),
			});

			await new Frihet().execute.call(ctx);

			const req = lastRequest(captured);
			expect(req.method).toBe('GET');
			expect(req.uri).toBe('https://api.frihet.io/v1/invoices');
			expect(req.qs).toMatchObject({
				limit: 50,
				status: 'overdue',
				q: 'Foo',
			});
			expect(req.qs).not.toHaveProperty('after');
		});

		it('FORWARDS a real cursor value as the cursor query param (not after)', async () => {
			// Real mutation proof: the user passes a base64url cursor from a
			// previous response, and the node forwards it as `cursor` (not
			// `after`). This is the canonical cursor walk.
			const realCursor = 'eyJfX2lkIjoiaW52XzEifQ';
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'list',
					returnAll: false,
					limit: 25,
					cursor: realCursor,
					filters: {},
				},
				responseFor: () => ({
					data: [{ id: 'inv_2', documentNumber: 'F2026-0002' }],
					total: 1,
					limit: 25,
					offset: 1,
				}),
			});

			await new Frihet().execute.call(ctx);

			const req = lastRequest(captured);
			expect(req.qs).toMatchObject({
				limit: 25,
				cursor: realCursor,
			});
			// The legacy `after` query param is NOT in the server spec.
			expect(req.qs).not.toHaveProperty('after');
		});

		it('GET /v1/clients paginates with cursor/limit (when returnAll=true)', async () => {
			let page = 0;
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'client',
					operation: 'list',
					returnAll: true,
					limit: 50,
					after: '',
					filters: { stage: 'active' },
				},
				responseFor: () => {
					page += 1;
					if (page === 1) {
						return {
							data: [{ id: 'c_1', name: 'Acme' }],
							total: 2,
							limit: 100,
							offset: 0,
							nextCursor: 'eyJfX2lkIjoiY18xIn0',
						};
					}
					return { data: [], total: 1, limit: 100, offset: 1 };
				},
			});

			await new Frihet().execute.call(ctx);

			expect(captured.length).toBe(2);
			expect(captured[0].qs).toMatchObject({ limit: 100, stage: 'active' });
			expect(captured[0].qs).not.toHaveProperty('cursor');
			expect(captured[1].qs).toMatchObject({
				limit: 100,
				stage: 'active',
				cursor: 'eyJfX2lkIjoiY18xIn0',
			});
		});

		it('SURFACES truncated:true from the q/search path as a synthetic truncated item', async () => {
			// B7: publicApi.ts:7574, :7596 — q/search saturates at 500 docs
			// and returns truncated:true without nextCursor. The previous
			// implementation terminated the loop and silently claimed
			// completeness. The R2 fix appends a `{_truncated:true}` item
			// so the workflow author can detect.
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'client',
					operation: 'list',
					returnAll: true,
					limit: 100,
					after: '',
					filters: { q: 'saturate' },
				},
				responseFor: () => ({
					data: [{ id: 'c_1', name: 'Acme' }],
					total: 500,
					limit: 100,
					offset: 0,
					truncated: true, // server saturated at 500 docs
					// NO nextCursor — server says "more exists but I can't page it"
				}),
			});

			const result = await new Frihet().execute.call(ctx);
			const items = result[0].map((item) => item.json);
			const truncated = items.find((it: any) => it._truncated === true) as any;
			expect(truncated).toBeDefined();
			expect(truncated?.reason).toMatch(/saturated/);
			// Only ONE request issued — the loop terminates on truncated:true.
			expect(captured.length).toBe(1);
		});

		it('surfaces truncated:true on a single-page response with items', async () => {
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'list',
					returnAll: false,
					limit: 50,
					after: '',
					filters: {},
				},
				responseFor: () => ({
					data: [{ id: 'inv_1', documentNumber: 'F2026-0001' }],
					total: 500,
					limit: 50,
					offset: 0,
					truncated: true,
				}),
			});

			const result = await new Frihet().execute.call(ctx);
			const items = result[0].map((item) => item.json);
			const truncated = items.find((it: any) => it._truncated === true);
			expect(truncated).toBeDefined();
		});
	});

	describe('invoice.create — strict schema', () => {
		it('POST /v1/invoices sends only fields from the ERP create schema', async () => {
			// ERP contract (publicApi.ts:737-778): strict zod accepts ONLY
			// the listed fields. `clientEmail` and `currency` are NOT in the
			// schema (clientEmail is server-resolved from the client doc;
			// the server defaults currency to 'EUR').
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'create',
					clientName: 'Acme SA',
					items: { item: [{ description: 'Service', quantity: 1, unitPrice: 100 }] },
					invoiceAdditional: {
						clientId: 'c_1',
						taxRate: 21,
						currency: 'EUR', // <- phantom
						clientEmail: '[email protected]', // <- phantom
						notes: 'Stripe pi_123',
					},
				},
				responseFor: () => ({
					data: { id: 'inv_new', documentNumber: 'F2026-0007', total: 121 },
				}),
			});

			await new Frihet().execute.call(ctx);

			const req = lastRequest(captured);
			expect(req.method).toBe('POST');
			expect(req.uri).toBe('https://api.frihet.io/v1/invoices');
			const allowedKeys = new Set([
				'clientName',
				'clientId',
				'clientAddress',
				'clientTaxId',
				'documentNumber',
				'items',
				'issueDate',
				'dueDate',
				'status',
				'notes',
				'taxRate',
				'irpfRate',
				'equivalenceSurchargeRate',
				'clientLocation',
				'prepayment',
				'seriesId',
				'discountRate',
				'poNumber',
				'operationType',
				'recurring',
			]);
			const sentKeys = Object.keys(req.body ?? {});
			const phantom = sentKeys.filter((k) => !allowedKeys.has(k));
			expect(phantom).toEqual([]);
		});
	});

	describe('request URL & auth header', () => {
		it('uses GET https://api.frihet.io/v1/... and Bearer auth (apiKeyAuth accepts both)', async () => {
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'client',
					operation: 'get',
					clientId: 'c_test',
				},
				responseFor: () => ({ data: { id: 'c_test', name: 'X' } }),
			});

			await new Frihet().execute.call(ctx);

			const req = lastRequest(captured);
			expect(req.uri).toBe('https://api.frihet.io/v1/clients/c_test');
			expect(req.headers.Authorization).toMatch(/^Bearer fri_/);
			expect(req.headers['Content-Type']).toBe('application/json');
		});

		it('honors a custom baseUrl from credentials', async () => {
			const { ctx, captured } = buildMockContext({
				credentials: {
					apiKey: 'fri_test_key_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
					baseUrl: 'https://staging.frihet.io/',
				},
				params: {
					resource: 'client',
					operation: 'get',
					clientId: 'c_test',
				},
				responseFor: () => ({ data: { id: 'c_test' } }),
			});

			await new Frihet().execute.call(ctx);

			const req = lastRequest(captured);
			expect(req.uri).toBe('https://staging.frihet.io/v1/clients/c_test');
		});
	});

	it('credential connection test is read-only and bounded', () => {
		const credential = new FrihetApi();
		expect(credential.test.request).toMatchObject({ method: 'GET', url: '/v1/clients', qs: { limit: 1 } });
		expect(credential.test.request.body).toBeUndefined();
		expect(credential.properties.find((p) => p.name === 'apiKey')?.typeOptions?.password).toBe(true);
	});

	describe('error envelope', () => {
		it('surfaces modern HTTP authentication failures and stops without retrying', async () => {
			const { ctx, captured } = buildMockContext({
				params: { resource: 'client', operation: 'get', clientId: 'c_test' },
				responseFor: () => {
					throw Object.assign(new Error('Request failed'), {
						response: { status: 401, data: { error: 'Invalid API key' } },
					});
				},
			});
			await expect(new Frihet().execute.call(ctx)).rejects.toThrow(/401.*Invalid API key/);
			expect(captured).toHaveLength(1);
		});

		it('preserves the API error envelope format from the server', async () => {
			const { ctx, captured } = buildMockContext({
				credentials: {
					apiKey: 'fri_test_key_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
					baseUrl: 'https://api.frihet.io',
				},
				params: {
					resource: 'client',
					operation: 'get',
					clientId: 'missing',
				},
				responseFor: () => {
					const err: any = new Error('Request failed');
					err.statusCode = 404;
					err.response = { body: { error: 'Client not found', meta: { requestId: 'r-1' } } };
					throw err;
				},
			});

			await expect(new Frihet().execute.call(ctx)).rejects.toThrow(/Client not found/);
			expect(captured.length).toBe(1);
		});

		it('unwraps { error, detail } on POST errors cleanly', async () => {
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'markPaid',
					invoiceId: 'inv_403',
					markPaidAdditional: {},
				},
				responseFor: () => {
					const err: any = new Error('Request failed');
					err.statusCode = 403;
					err.response = {
						statusCode: 403,
						body: {
							error: 'FORBIDDEN',
							detail: 'API key requires invoices:write scope',
							meta: { requestId: 'req_403' },
						},
					};
					throw err;
				},
			});

			await expect(new Frihet().execute.call(ctx)).rejects.toThrow(
				/403.*FORBIDDEN: API key requires invoices:write scope/,
			);
			expect(captured).toHaveLength(1);
			expect(captured[0].headers['Idempotency-Key']).toMatch(UUID_V4_RE);
		});

		it('unwraps { error: string } on POST errors cleanly', async () => {
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'create',
					clientName: 'Acme SA',
					items: { item: [{ description: 'Consulting', quantity: 1, unitPrice: 100 }] },
				},
				responseFor: () => {
					const err: any = new Error('Request failed');
					err.response = {
						status: 400,
						data: { error: 'clientName is required' },
					};
					throw err;
				},
			});

			await expect(new Frihet().execute.call(ctx)).rejects.toThrow(/400.*clientName is required/);
			expect(captured).toHaveLength(1);
			expect(captured[0].headers['Idempotency-Key']).toMatch(UUID_V4_RE);
		});

		it('unwraps { error: { message } } on POST errors without [object Object]', async () => {
			const { ctx, captured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'send',
					invoiceId: 'inv_nested',
					sendEmail: '[email protected]',
				},
				responseFor: () => {
					const err: any = new Error('Request failed');
					err.statusCode = 422;
					err.response = {
						statusCode: 422,
						body: { error: { message: 'Recipient email domain rejected', code: 'INVALID_EMAIL' } },
					};
					throw err;
				},
			});

			const promise = new Frihet().execute.call(ctx);
			await expect(promise).rejects.toThrow(/422.*Recipient email domain rejected/);
			await expect(promise).rejects.not.toThrow(/\[object Object\]/);
			expect(captured).toHaveLength(1);
			expect(captured[0].headers['Idempotency-Key']).toMatch(UUID_V4_RE);
		});
	});

	describe('Idempotency-Key injection', () => {
		it('auto-injects distinct UUID v4 Idempotency-Key headers on POST operations and omits on GET/PATCH/DELETE', async () => {
			const { ctx: createCtx, captured: createCaptured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'create',
					clientName: 'Acme SA',
					items: { item: [{ description: 'Item', quantity: 1, unitPrice: 50 }] },
				},
				responseFor: () => ({ data: { id: 'inv_1' } }),
			});
			await new Frihet().execute.call(createCtx);

			const { ctx: sendCtx, captured: sendCaptured } = buildMockContext({
				params: {
					resource: 'invoice',
					operation: 'send',
					invoiceId: 'inv_1',
					sendEmail: '[email protected]',
				},
				responseFor: () => ({ data: { success: true } }),
			});
			await new Frihet().execute.call(sendCtx);

			const key1 = createCaptured[0].headers['Idempotency-Key'];
			const key2 = sendCaptured[0].headers['Idempotency-Key'];
			expect(key1).toMatch(UUID_V4_RE);
			expect(key2).toMatch(UUID_V4_RE);
			expect(key2).not.toBe(key1);

			for (const [operation, extra] of [
				['get', { invoiceId: 'inv_1' }],
				['update', { invoiceId: 'inv_1', invoiceUpdate: { notes: 'updated' } }],
				['delete', { invoiceId: 'inv_1' }],
			] as const) {
				const { ctx, captured } = buildMockContext({
					params: { resource: 'invoice', operation, ...extra },
					responseFor: () => ({ data: { id: 'inv_1' } }),
				});
				await new Frihet().execute.call(ctx);
				expect(captured[0].headers['Idempotency-Key']).toBeUndefined();
			}
		});

		it('preserves caller-supplied Idempotency-Key headers (case-insensitive) without overwriting', async () => {
			const { ctx: upperCtx, captured: upperCaptured } = buildMockContext({
				params: {},
				responseFor: () => ({ data: { id: 'inv_upper' } }),
			});
			await frihetApiRequest.call(upperCtx, 'POST', '/invoices', { clientName: 'A' }, undefined, {
				'Idempotency-Key': 'caller-key-1',
			});
			expect(upperCaptured[0].headers['Idempotency-Key']).toBe('caller-key-1');

			const { ctx: lowerCtx, captured: lowerCaptured } = buildMockContext({
				params: {},
				responseFor: () => ({ data: { id: 'inv_lower' } }),
			});
			await frihetApiRequest.call(lowerCtx, 'POST', '/invoices', { clientName: 'B' }, undefined, {
				'idempotency-key': 'caller-key-2',
			});
			expect(lowerCaptured[0].headers['idempotency-key']).toBe('caller-key-2');
			expect(lowerCaptured[0].headers['Idempotency-Key']).toBeUndefined();
		});
	});

	describe('description.parameters — UI surface vs server contract', () => {
		// The n8n node surfaces the operations via INodeTypeDescription.properties.
		// Any UI option that maps to a non-existent server field is a
		// "phantom" — the workflow author can configure it but the wire
		// either 400s or silently drops it. The contracts between the
		// node UI and the server strict-zod schemas are pinned here.
		it('lists operations matching the 6-resources/33-ops inventory', () => {
			const node = new Frihet();
			const props = node.description.properties;
			const resourceProp = props.find((p) => p.name === 'resource') as any;
			const resources = resourceProp.options.map((o: any) => o.value);
			expect(resources.sort()).toEqual(['client', 'expense', 'invoice', 'product', 'quote', 'vendor']);
		});

		it('invoice.send parameter is required (recipientEmail is REQUIRED server-side)', () => {
			const node = new Frihet();
			const props = node.description.properties;
			const sendEmail = props.find((p) => p.name === 'sendEmail') as any;
			expect(sendEmail).toBeDefined();
			expect(sendEmail.required).toBe(true);
			// The field is bounded to invoice/quote send operations only.
			const show = sendEmail.displayOptions.show;
			expect(show.resource).toEqual(['invoice', 'quote']);
			expect(show.operation).toEqual(['send']);
		});

		it('markPaidAdditional collection does NOT expose paymentMethod (no backend authority)', () => {
			// The R1 description previously allowed a `paymentMethod` selector
			// with values {bank_transfer, cash, card, stripe, paypal, other}.
			// The server's strict zod rejects any unknown key — there is no
			// payment-method field on /paid. The selector is removed.
			const node = new Frihet();
			const props = node.description.properties;
			const markPaid = props.find((p) => p.name === 'markPaidAdditional') as any;
			expect(markPaid).toBeDefined();
			const optionNames = (markPaid.options as any[]).map((o) => o.name);
			expect(optionNames).not.toContain('Payment Method');
		});
	});
});
