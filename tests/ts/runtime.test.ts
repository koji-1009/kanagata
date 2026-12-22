// Runtime tests for client.ts. The fetch is replaced so each test can inspect the
// Request the client built. Type-checked by the root tsconfig.

import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";

import {
	createClient,
	type ParseAs,
	PathParameterError,
	ResponseBodyError,
} from "../../src/client.ts";

// The client exports none of these; they are the shapes createClient takes and gives.
type ClientConfig = Parameters<typeof createClient>[0];
type DataCall = Parameters<NonNullable<ClientConfig["onData"]>>[1];
type ClientMethod = Exclude<keyof ReturnType<typeof createClient>, "request">;

interface Recorder {
	requests: Request[];
	/** The i-th request sent; fails the test if there was none. */
	request(i: number): Request;
	fetch: NonNullable<ClientConfig["fetch"]>;
}

function recorder(
	respond: (req: Request) => Response = () =>
		new Response(null, { status: 204 }),
): Recorder {
	const requests: Request[] = [];
	return {
		requests,
		request: (i) => {
			const req = requests[i];
			assert.ok(req, `request ${i} was not sent`);
			return req;
		},
		fetch: async (req) => {
			requests.push(req);
			return respond(req);
		},
	};
}

// The runtime does not depend on the schema type, so these tests call it through the
// untyped shape it has at runtime: any path, any init. Types are tested in types.test.ts.
interface LooseInit extends Omit<RequestInit, "method" | "body"> {
	arrayFormat?: string;
	objectFormat?: string;
	baseUrl?: string;
	path?: Record<string, unknown>;
	query?: Record<string, unknown>;
	querystring?: unknown;
	header?: Record<string, unknown>;
	cookie?: Record<string, unknown>;
	body?: unknown;
	contentType?: string;
	parseAs?: ParseAs;
	style?: Record<
		string,
		string | Record<string, string | readonly (string | null)[]>
	>;
}
interface LooseResult {
	status: number;
	data: unknown;
	response: Response;
}
type LooseClient = Record<
	ClientMethod,
	(path: string, init?: LooseInit) => Promise<LooseResult>
> & {
	request: (
		method: string,
		path: string,
		init?: LooseInit,
	) => Promise<LooseResult>;
};

function loose(config: ClientConfig): LooseClient {
	return createClient<unknown>(config) as unknown as LooseClient;
}

function client(rec: Recorder, extra: Partial<ClientConfig> = {}): LooseClient {
	return loose({ baseUrl: "https://api.test/v1/", fetch: rec.fetch, ...extra });
}

test("the client has a function per method fetch sends, which leaves out TRACE, and request for the others", async () => {
	const rec = recorder();
	const api = client(rec);
	const fixed = [
		"get",
		"put",
		"post",
		"delete",
		"options",
		"head",
		"patch",
		"query",
	] as const;
	assert.deepEqual(Object.keys(api), [...fixed, "request"]);
	for (const method of fixed) await api[method]("/m");
	assert.deepEqual(
		rec.requests.map((r) => r.method),
		["GET", "PUT", "POST", "DELETE", "OPTIONS", "HEAD", "PATCH", "QUERY"],
	);
	assert.throws(() => new Request("https://api.test", { method: "TRACE" }));
});

test("request sends a method of additionalOperations as written, with its options", async () => {
	const rec = recorder();
	await client(rec).request("COPY", "/files/{name}", {
		path: { name: "a b" },
		header: { destination: "/b" },
		body: "x",
		contentType: "text/plain",
	});
	const req = rec.request(0);
	assert.equal(req.method, "COPY");
	assert.equal(req.url, "https://api.test/v1/files/a%20b");
	assert.equal(req.headers.get("destination"), "/b");
	assert.equal(await req.text(), "x");
	// fetch normalizes only the methods it knows; another is sent in its own case.
	const calls: string[] = [];
	await client(rec, {
		onData: (data, call) => {
			calls.push(call.method);
			return data;
		},
	}).request("Purge", "/m");
	assert.equal(rec.request(1).method, "Purge");
	assert.deepEqual(calls, ["Purge"]);
});

test("a QUERY request has a body", async () => {
	const rec = recorder();
	await client(rec).query("/search", { body: { q: "x" } });
	assert.equal(rec.request(0).method, "QUERY");
	assert.equal(await rec.request(0).text(), '{"q":"x"}');
});

test("querystring is the whole query: an object URL-encoded as a body is, a string percent-encoded as one value", async () => {
	const rec = recorder();
	const api = client(rec);
	// OpenAPI 3.2's examples: a form, JSON text, a JSONPath.
	await api.get("/foo", { querystring: { foo: "a + b", bar: true } });
	await api.get("/foo", {
		querystring: JSON.stringify({ numbers: [1, 2], flag: null }),
	});
	await api.get("/foo", { querystring: "$.a.b[1:1]" });
	await api.get("/foo", {
		querystring: { ids: [1, 2] },
		arrayFormat: "comma",
	});
	await api.get("/foo", { querystring: undefined });
	await api.get("/foo", { querystring: "" });
	assert.deepEqual(
		rec.requests.map((r) => new URL(r.url).search),
		[
			"?foo=a%20%2B%20b&bar=true",
			"?%7B%22numbers%22%3A%5B1%2C2%5D%2C%22flag%22%3Anull%7D",
			"?%24.a.b%5B1%3A1%5D",
			"?ids=1,2",
			"",
			"",
		],
	);
	// After the base URL's own query.
	await loose({
		baseUrl: "https://api.test/v1?key=k",
		fetch: rec.fetch,
	}).get("/foo", { querystring: "s" });
	assert.equal(rec.request(6).url, "https://api.test/v1/foo?key=k&s");
});

test("a querystring's fields are encoded in the styles and content types the call names, as a body's", async () => {
	const rec = recorder();
	const fields = {
		q: "a b",
		filter: { lang: "en", tags: ["x"] },
		ids: [1, 2],
		sort: { by: "name" },
		where: "<a/>",
		next: "/a?b=c",
		none: null,
	};
	const style = {
		filter: "deepObject",
		ids: "form-unexploded",
		where: "application/xml",
		next: "form+reserved",
		none: "deepObject",
	};
	await client(rec).get("/foo", {
		querystring: fields,
		style: { querystring: style },
	});
	await client(rec).post("/foo", {
		body: fields,
		contentType: "application/x-www-form-urlencoded",
		style: { body: style },
	});
	await client(rec).get("/foo", {
		querystring: { a: { b: 1 }, c: "d" },
		style: { querystring: "deepObject" },
		objectFormat: "json",
	});
	// A string is the whole query, which has no fields.
	await client(rec).get("/foo", {
		querystring: "a b",
		style: { querystring: "deepObject" },
	});
	const query =
		"q=a%20b&filter%5Blang%5D=en&filter%5Btags%5D%5B0%5D=x&ids=1,2&sort=%7B%22by%22%3A%22name%22%7D&where=%3Ca%2F%3E&next=/a?b%3Dc";
	assert.deepEqual(
		rec.requests.map((r) => new URL(r.url).search),
		[`?${query}`, "", "?a%5Bb%5D=1&c=d", "?a%20b"],
	);
	assert.equal(await rec.request(1).text(), query);
});

test("path parameters are substituted and encoded", async () => {
	const rec = recorder();
	await client(rec).get("/files/{name}/parts/{n}", {
		path: { name: "a/b c", n: 2 },
	});
	assert.equal(
		rec.request(0).url,
		"https://api.test/v1/files/a%2Fb%20c/parts/2",
	);
	assert.equal(rec.request(0).method, "GET");
});

test("path parameter arrays and objects use the simple style", async () => {
	const rec = recorder();
	await client(rec).get("/a/{ids}/b/{point}", {
		path: { ids: [1, "x y"], point: { x: 1, y: 2 } },
	});
	assert.equal(new URL(rec.request(0).url).pathname, "/v1/a/1,x%20y/b/x,1,y,2");
});

test("a missing path parameter throws PathParameterError, a TypeError", async () => {
	const rec = recorder();
	for (const init of [{ path: {} }, { path: { name: null } }, undefined]) {
		await assert.rejects(client(rec).get("/files/{name}", init), (e) => {
			assert.ok(e instanceof PathParameterError);
			assert.ok(e instanceof TypeError);
			assert.equal(e.name, "PathParameterError");
			assert.equal(e.message, "missing path parameter: name");
			assert.equal(e.parameter, "name");
			assert.equal(e.value, init?.path.name);
			return true;
		});
	}
	assert.equal(rec.requests.length, 0);
});

test("a missing path parameter named as what every object has is missing too", async () => {
	const rec = recorder();
	for (const name of ["constructor", "toString", "valueOf"])
		await assert.rejects(client(rec).get(`/files/{${name}}`, { path: {} }), {
			name: "PathParameterError",
			message: `missing path parameter: ${name}`,
			value: undefined,
		});
	assert.equal(rec.requests.length, 0);
	await client(rec).get("/files/{toString}", { path: { toString: "a" } });
	// A value of another object's class, whose accessors are on its prototype.
	class File {
		get id() {
			return 1;
		}
	}
	await client(rec).get("/files/{id}", {
		path: new File() as unknown as Record<string, unknown>,
	});
	assert.deepEqual(
		rec.requests.map((r) => new URL(r.url).pathname),
		["/v1/files/a", "/v1/files/1"],
	);
});

test("a path parameter that would change the path throws PathParameterError, a TypeError", async () => {
	const rec = recorder();
	// The URL parser resolves `.` and `..` segments (encoded or not), and `""` empties one.
	for (const name of [".", "..", "", [], { x: null }]) {
		await assert.rejects(
			client(rec).get("/files/{name}/meta", { path: { name } }),
			(e) => {
				assert.ok(e instanceof PathParameterError);
				assert.ok(e instanceof TypeError);
				assert.equal(e.name, "PathParameterError");
				assert.equal(
					e.message,
					`path parameter name would change the path: ${JSON.stringify(name)}`,
				);
				assert.equal(e.parameter, "name");
				assert.equal(e.value, name);
				return true;
			},
		);
	}
	assert.equal(rec.requests.length, 0);
	// Dots inside a segment are fine.
	await client(rec).get("/files/{name}/meta", { path: { name: "a..b" } });
	assert.equal(rec.request(0).url, "https://api.test/v1/files/a..b/meta");
});

test("a reserved path parameter's encoded dots are dots: one that would change the path throws", async () => {
	const rec = recorder();
	// +reserved keeps percent-encoded triples, and the URL parser reads %2e as a dot.
	for (const [style, name] of [
		["simple+reserved", "%2e"],
		["simple+reserved", "%2E%2E"],
		["simple+reserved", ".%2e"],
		["label+reserved", "%2e"],
	] as const) {
		await assert.rejects(
			client(rec).get("/files/{name}/meta", {
				path: { name },
				style: { path: { name: style } },
			}),
			{
				name: "PathParameterError",
				message: `path parameter name would change the path: ${JSON.stringify(name)}`,
			},
			`${style} ${name}`,
		);
	}
	assert.equal(rec.requests.length, 0);
	await client(rec).get("/files/{name}/meta", {
		path: { name: "a%2eb" },
		style: { path: { name: "simple+reserved" } },
	});
	assert.equal(rec.request(0).url, "https://api.test/v1/files/a%2eb/meta");
});

test("query skips undefined and null, repeats arrays by default", async () => {
	const rec = recorder();
	await client(rec).get("/q", {
		query: { a: 1, b: undefined, c: null, ids: [1, 2], s: "x y" },
	});
	assert.equal(new URL(rec.request(0).url).search, "?a=1&ids=1&ids=2&s=x%20y");
});

test("a Date is its ISO string in path, header and cookie parameters and multipart fields", async () => {
	const rec = recorder();
	const when = new Date("2026-11-10T00:00:00Z");
	await client(rec).post("/d/{when}", {
		path: { when },
		header: { "x-when": when },
		cookie: { when },
		body: { when },
		contentType: "multipart/form-data",
	});
	const req = rec.request(0);
	assert.equal(new URL(req.url).pathname, "/v1/d/2026-11-10T00%3A00%3A00.000Z");
	assert.equal(req.headers.get("x-when"), "2026-11-10T00:00:00.000Z");
	assert.equal(req.headers.get("cookie"), "when=2026-11-10T00%3A00%3A00.000Z");
	assert.equal((await req.formData()).get("when"), "2026-11-10T00:00:00.000Z");
});

test("query arrays in brackets format", async () => {
	const rec = recorder();
	await client(rec, { arrayFormat: "brackets" }).get("/q", {
		query: { ids: [1, 2] },
	});
	assert.equal(new URL(rec.request(0).url).search, "?ids%5B%5D=1&ids%5B%5D=2");
});

test("a query object is its own properties (form, OpenAPI's default), an object or array in it JSON; dates use ISO strings", async () => {
	const rec = recorder();
	const when = new Date("2026-11-09T00:00:00Z");
	await client(rec).get("/q", {
		query: { filter: { name: "n", tag: ["a", "b"], skip: null }, since: when },
	});
	assert.equal(
		new URL(rec.request(0).url).search,
		"?name=n&tag=%5B%22a%22%2C%22b%22%5D&since=2026-11-09T00%3A00%3A00.000Z",
	);
});

test("objectFormat deepObject names a query object's properties in brackets, percent-encoded", async () => {
	const rec = recorder();
	await client(rec, { objectFormat: "deepObject" }).get("/q", {
		query: { filter: { name: "n", tag: ["a", "b"], skip: null } },
	});
	assert.equal(
		new URL(rec.request(0).url).search,
		// OpenAPI requires [ and ] percent-encoded (3.1.1, Appendix E).
		"?filter%5Bname%5D=n&filter%5Btag%5D=a&filter%5Btag%5D=b",
	);
});

test("query arrays joined by comma, space or pipe; per-call arrayFormat wins", async () => {
	const rec = recorder();
	const query = {
		ids: [1, "a b", null, 3],
		when: [new Date("2026-11-10T00:00:00Z")],
		none: [],
	};
	await client(rec, { arrayFormat: "comma" }).get("/q", { query });
	await client(rec, { arrayFormat: "space" }).get("/q", { query });
	await client(rec, { arrayFormat: "pipe" }).get("/q", { query });
	await client(rec, { arrayFormat: "pipe" }).get("/q", {
		query: { ids: [1, 2] },
		arrayFormat: "repeat",
	});
	const search = rec.requests.map((r) => new URL(r.url).search);
	assert.deepEqual(search, [
		"?ids=1,a%20b,3&when=2026-11-10T00%3A00%3A00.000Z",
		"?ids=1%20a%20b%203&when=2026-11-10T00%3A00%3A00.000Z",
		// | is percent-encoded too, as OpenAPI's pipeDelimited example has it.
		"?ids=1%7Ca%20b%7C3&when=2026-11-10T00%3A00%3A00.000Z",
		"?ids=1&ids=2",
	]);
});

test("no query string when nothing is set", async () => {
	const rec = recorder();
	await client(rec).get("/q", { query: { a: undefined } });
	assert.equal(rec.request(0).url, "https://api.test/v1/q");
});

test("headers layer config, header parameters, then per-call headers", async () => {
	const rec = recorder();
	const api = client(rec, {
		headers: { a: "config", b: "config", c: "config" },
	});
	await api.get("/h", {
		header: { b: "param", c: "param", d: 1, e: undefined },
		headers: { c: "call" },
	});
	const h = rec.request(0).headers;
	assert.equal(h.get("a"), "config");
	assert.equal(h.get("b"), "param");
	assert.equal(h.get("c"), "call");
	assert.equal(h.get("d"), "1");
	assert.equal(h.has("e"), false);
});

test("header parameters use the simple style for arrays and objects", async () => {
	const rec = recorder();
	await client(rec).get("/h", {
		header: { "x-ids": [1, 2], "x-point": { x: 1, y: 2 } },
	});
	assert.equal(rec.request(0).headers.get("x-ids"), "1,2");
	assert.equal(rec.request(0).headers.get("x-point"), "x,1,y,2");
});

test("undefined and null are left out of arrays and objects in the simple style, as in queries", async () => {
	const rec = recorder();
	await client(rec).get("/h/{ids}", {
		path: { ids: [1, null, 2] },
		header: {
			"x-ids": [1, null, undefined, "b"],
			"x-o": { a: 1, b: null },
			"x-empty": [],
		},
	});
	assert.equal(rec.request(0).url, "https://api.test/v1/h/1,2");
	assert.equal(rec.request(0).headers.get("x-ids"), "1,b");
	assert.equal(rec.request(0).headers.get("x-o"), "a,1");
	// An empty array is left out, as in queries.
	assert.equal(rec.request(0).headers.has("x-empty"), false);
});

test("a form body that is not an object throws TypeError", async () => {
	const rec = recorder();
	for (const contentType of [
		"multipart/form-data",
		"multipart/mixed",
		"application/x-www-form-urlencoded",
	])
		for (const body of [null, 42, true]) {
			await assert.rejects(client(rec).post("/f", { body, contentType }), {
				name: "TypeError",
				message: `a ${contentType} body must be an object: ${JSON.stringify(body)}`,
			});
		}
	// An array has no names to give fields.
	for (const contentType of [
		"multipart/form-data",
		"application/x-www-form-urlencoded",
	])
		await assert.rejects(client(rec).post("/f", { body: [1], contentType }), {
			name: "TypeError",
			message: `a ${contentType} body must be an object: [1]`,
		});
	assert.equal(rec.requests.length, 0);
});

test("an array body for another multipart type is its parts in order, unnamed (OpenAPI 3.2)", async () => {
	const rec = recorder();
	const when = new Date("2026-11-10T00:00:00Z");
	await client(rec).post("/f", {
		body: [
			{ a: 1 },
			"two",
			3,
			when,
			null,
			new Blob(["img"], { type: "image/png" }),
			new Blob(["raw"]),
		],
		contentType: "multipart/mixed",
		headers: { "content-type": "multipart/mixed" }, // replaced: the boundary is needed
	});
	const req = rec.request(0);
	const boundary = /^multipart\/mixed; boundary=(.+)$/.exec(
		req.headers.get("content-type") ?? "",
	)?.[1];
	assert.ok(boundary);
	const part = (type: string, content: string) =>
		`--${boundary}\r\nContent-Type: ${type}\r\n\r\n${content}\r\n`;
	assert.equal(
		await req.text(),
		[
			part("application/json", '{"a":1}'),
			part("text/plain", "two"),
			part("text/plain", "3"),
			part("text/plain", "2026-11-10T00:00:00.000Z"),
			part("application/json", "null"),
			part("image/png", "img"),
			part("application/octet-stream", "raw"),
			`--${boundary}--\r\n`,
		].join(""),
	);
	await assert.rejects(
		client(rec).post("/f", {
			body: [undefined],
			contentType: "multipart/mixed",
		}),
		{ name: "TypeError", message: "a multipart part cannot be undefined" },
	);
});

test("objects and arrays inside query arrays are JSON in every arrayFormat", async () => {
	const rec = recorder();
	const query = { f: [{ a: 1 }, [2, 3], 4] };
	await client(rec, { arrayFormat: "comma" }).get("/q", { query });
	await client(rec).get("/q", { query });
	await client(rec, { arrayFormat: "brackets" }).get("/q", { query });
	await client(rec, { arrayFormat: "space" }).get("/q", { query });
	await client(rec, { arrayFormat: "pipe" }).get("/q", { query });
	assert.deepEqual(
		rec.requests.map((r) => new URL(r.url).search),
		[
			"?f=%7B%22a%22%3A1%7D,%5B2%2C3%5D,4",
			"?f=%7B%22a%22%3A1%7D&f=%5B2%2C3%5D&f=4",
			"?f%5B%5D=%7B%22a%22%3A1%7D&f%5B%5D=%5B2%2C3%5D&f%5B%5D=4",
			"?f=%7B%22a%22%3A1%7D%20%5B2%2C3%5D%204",
			"?f=%7B%22a%22%3A1%7D%7C%5B2%2C3%5D%7C4",
		],
	);
	// So in URL-encoded bodies, which are serialized the same way.
	await client(rec).post("/f", {
		body: { items: [{ price: "p1" }, { price: "p2" }] },
		contentType: "application/x-www-form-urlencoded",
	});
	assert.equal(
		await rec.request(5).text(),
		"items=%7B%22price%22%3A%22p1%22%7D&items=%7B%22price%22%3A%22p2%22%7D",
	);
	// A Blob is not text in any array.
	await assert.rejects(
		client(rec, { arrayFormat: "comma" }).get("/q", {
			query: { f: [new Blob(["x"])] },
		}),
		{ name: "TypeError", message: "a Blob cannot be URL-encoded: f" },
	);
	assert.equal(rec.requests.length, 6);
});

test("a baseUrl with a query keeps it, and the path goes before it", async () => {
	const rec = recorder();
	await loose({ baseUrl: "https://api.test/v1/?key=k", fetch: rec.fetch }).get(
		"/x/{id}",
		{
			path: { id: 1 },
			query: { q: 1 },
		},
	);
	assert.equal(rec.request(0).url, "https://api.test/v1/x/1?key=k&q=1");
	await loose({ baseUrl: "https://api.test/?key=k", fetch: rec.fetch }).get(
		"/x",
	);
	assert.equal(rec.request(1).url, "https://api.test/x?key=k");
});

test("a path's own query goes after the baseUrl's and before the call's", async () => {
	const rec = recorder();
	const api = loose({ baseUrl: "https://api.test/v1?key=k", fetch: rec.fetch });
	await api.get("/responses/{id}?beta=true", {
		path: { id: "a?b" },
		query: { stream: true },
		querystring: "s",
	});
	assert.equal(
		rec.request(0).url,
		"https://api.test/v1/responses/a%3Fb?key=k&beta=true&stream=true&s",
	);
	await loose({ baseUrl: "https://api.test", fetch: rec.fetch }).get(
		"/responses?beta=true",
	);
	assert.equal(rec.request(1).url, "https://api.test/responses?beta=true");
});

test("a path parameter in the path's own query is filled in there, empty or a dot too", async () => {
	const rec = recorder();
	const api = client(rec);
	const path = "/{org}/export?filename={filename}&beta=true";
	for (const filename of ["a b&c.csv", "", "..", ["a", "b"]])
		await api.get(path, { path: { org: "o", filename }, query: { q: 1 } });
	// allowReserved (3.2) keeps what is reserved, but not what the query's syntax needs.
	await api.get(path, {
		path: { org: "o", filename: "a/b?c&d=e" },
		style: { path: { filename: "simple+reserved" } },
	});
	assert.deepEqual(
		rec.requests.map((r) => r.url),
		[
			"https://api.test/v1/o/export?filename=a%20b%26c.csv&beta=true&q=1",
			"https://api.test/v1/o/export?filename=&beta=true&q=1",
			"https://api.test/v1/o/export?filename=..&beta=true&q=1",
			"https://api.test/v1/o/export?filename=a,b&beta=true&q=1",
			"https://api.test/v1/o/export?filename=a/b?c%26d%3De&beta=true",
		],
	);
	await assert.rejects(api.get(path, { path: { org: "o" } }), {
		name: "PathParameterError",
		message: "missing path parameter: filename",
	});
	assert.equal(rec.requests.length, 5);
});

test("a path's fragment, which only tells operations on one URL apart, is not in the request", async () => {
	const rec = recorder();
	const called: string[] = [];
	const api = client(rec, {
		onData: (data, call) => {
			called.push(call.path);
			return data;
		},
	});
	// Box names its operations on one URL so.
	await api.put("/files/{id}#add_shared_link", {
		path: { id: 1 },
		query: { fields: "shared_link" },
	});
	await api.get("/files?own=1#list", { query: { call: 2 } });
	// A # in a parameter's name begins none.
	await api.get("/files/{file#}#one", { path: { "file#": 3 } });
	// Nor does a ? in one begin the path's own query.
	await api.get("/files/{f?}?own={o?}#one", { path: { "f?": 4, "o?": 5 } });
	assert.deepEqual(
		rec.requests.map((r) => r.url),
		[
			"https://api.test/v1/files/1?fields=shared_link",
			"https://api.test/v1/files?own=1&call=2",
			"https://api.test/v1/files/3",
			"https://api.test/v1/files/4?own=5",
		],
	);
	assert.deepEqual(called, [
		"/files/{id}#add_shared_link",
		"/files?own=1#list",
		"/files/{file#}#one",
		"/files/{f?}?own={o?}#one",
	]);
});

test("trailing slashes of a baseUrl make no difference", async () => {
	const rec = recorder();
	for (const baseUrl of [
		"https://api.test/v1",
		"https://api.test/v1/",
		"https://api.test/v1//",
	])
		await loose({ baseUrl, fetch: rec.fetch }).get("/r");
	assert.deepEqual(
		rec.requests.map((r) => r.url),
		["https://api.test/v1/r", "https://api.test/v1/r", "https://api.test/v1/r"],
	);
});

test("a call's baseUrl (an operation's own server) replaces the client's", async () => {
	const rec = recorder();
	await client(rec).post("/repos/{id}/assets", {
		baseUrl: "https://uploads.test/?key=k",
		path: { id: 1 },
		query: { name: "a.zip" },
	});
	await client(rec).get("/r");
	assert.equal(
		rec.request(0).url,
		"https://uploads.test/repos/1/assets?key=k&name=a.zip",
	);
	assert.equal(rec.request(1).url, "https://api.test/v1/r");
});

test("a relative baseUrl resolves against the page on every call, as fetch does", async () => {
	const rec = recorder();
	const page = globalThis as { document?: unknown; location?: unknown };
	const api = loose({ baseUrl: "/api/?key=k", fetch: rec.fetch });
	await assert.rejects(api.get("/x"), {
		name: "TypeError",
		message:
			'baseUrl "/api/?key=k" is not a URL (a relative one needs a page to resolve against)',
	});
	// A forgotten scheme parses as the scheme `localhost:`, which has no origin.
	await assert.rejects(
		loose({ baseUrl: "localhost:3000/api", fetch: rec.fetch }).get("/x"),
		{
			name: "TypeError",
			message:
				'baseUrl "localhost:3000/api" has no origin: write its scheme (https://…)',
		},
	);
	// fetch sends no URL with credentials, so neither does the client, rather than drop them.
	for (const baseUrl of [
		"https://u:p@api.test",
		"https://u@api.test",
		"https://:p@api.test",
	])
		await assert.rejects(loose({ baseUrl, fetch: rec.fetch }).get("/x"), {
			name: "TypeError",
			message: `baseUrl ${JSON.stringify(baseUrl)} has credentials, which fetch rejects: send them in a header`,
		});
	try {
		page.location = { href: "https://app.test/a/b" };
		await assert.rejects(
			loose({ baseUrl: "https://[", fetch: rec.fetch }).get("/x"),
			{ name: "TypeError", message: 'baseUrl "https://[" is not a URL' },
		);
		await api.get("/x/{id}", { path: { id: 1 }, query: { q: 1 } });
		assert.equal(rec.request(0).url, "https://app.test/api/x/1?key=k&q=1");
		page.location = { href: "https://other.test/" };
		await loose({ baseUrl: "v2", fetch: rec.fetch }).get("/x");
		assert.equal(rec.request(1).url, "https://other.test/v2/x");
		// The document's base URL (a <base> element) is what fetch resolves against.
		page.document = { baseURI: "https://base.test/app/" };
		await loose({ baseUrl: "v2", fetch: rec.fetch }).get("/x");
		assert.equal(rec.request(2).url, "https://base.test/app/v2/x");
		// "" is the page's origin, as in fetch("" + path); not the page itself.
		page.document = { baseURI: "https://app.test/a/b/page?tab=1" };
		await loose({ baseUrl: "", fetch: rec.fetch }).get("/users");
		assert.equal(rec.request(3).url, "https://app.test/users");
	} finally {
		delete page.location;
		delete page.document;
	}
});

test("config.headers as a function is evaluated on every call", async () => {
	const rec = recorder();
	let n = 0;
	const api = client(rec, { headers: async () => ({ "x-n": String(++n) }) });
	await api.get("/h");
	await api.get("/h");
	assert.deepEqual(
		rec.requests.map((r) => r.headers.get("x-n")),
		["1", "2"],
	);
});

test("JSON bodies get content-type application/json", async () => {
	const rec = recorder();
	await client(rec).post("/b", { body: { a: 1 } });
	const req = rec.request(0);
	assert.equal(req.method, "POST");
	assert.equal(req.headers.get("content-type"), "application/json");
	assert.equal(await req.text(), '{"a":1}');
});

test("a wildcard contentType (*/*, application/*) is not a content-type: the body decides, a value goes as JSON", async () => {
	const rec = recorder();
	await client(rec).post("/a", { body: { a: 1 }, contentType: "*/*" });
	assert.equal(rec.request(0).headers.get("content-type"), "application/json");
	assert.equal(await rec.request(0).text(), '{"a":1}');
	await client(rec).post("/a", {
		body: new Blob(["x"], { type: "application/pdf" }),
		contentType: "application/*",
	});
	assert.equal(rec.request(1).headers.get("content-type"), "application/pdf");
	// A string is sent as it is, as for any media type that is not JSON.
	await client(rec).post("/a", { body: "hello", contentType: "*/*" });
	assert.equal(await rec.request(2).text(), "hello");
	assert.equal(
		rec.request(2).headers.get("content-type"),
		"text/plain;charset=UTF-8",
	);
	// Naming JSON, a string is a JSON value; JSON text already encoded goes as a Blob.
	await client(rec).post("/a", {
		body: '{"a":1}',
		contentType: "application/json",
	});
	assert.equal(await rec.request(3).text(), '"{\\"a\\":1}"');
	await client(rec).post("/a", {
		body: new Blob(['{"a":1}']),
		contentType: "application/json",
	});
	assert.equal(await rec.request(4).text(), '{"a":1}');
	assert.equal(rec.request(4).headers.get("content-type"), "application/json");
});

test("under a range, a body whose content-type the range does not cover is sent without one", async () => {
	const rec = recorder();
	await client(rec).post("/a", { body: "abc", contentType: "application/*" });
	await client(rec).post("/a", {
		body: new Blob(["x"], { type: "image/png" }),
		contentType: "text/*",
	});
	await client(rec).post("/a", {
		body: new URLSearchParams({ a: "1" }),
		contentType: "text/*",
	});
	await client(rec).post("/a", { body: { a: 1 }, contentType: "text/*" });
	await client(rec).post("/a", { body: "abc", contentType: "text/*" });
	await client(rec).post("/a", {
		body: new Uint8Array([1]),
		contentType: "image/*",
	});
	assert.deepEqual(
		rec.requests.map((r) => r.headers.get("content-type")),
		[null, null, null, null, "text/plain;charset=UTF-8", null],
	);
	assert.deepEqual(
		await Promise.all(rec.requests.slice(0, 5).map((r) => r.text())),
		["abc", "x", "a=1", '{"a":1}', "abc"],
	);
	await assert.rejects(
		client(rec).post("/a", {
			body: new FormData(),
			contentType: "application/*",
		}),
		{
			name: "TypeError",
			message:
				"a FormData body is multipart/form-data, which application/* does not cover",
		},
	);
});

test("a range of a suffix (application/*+json) covers the media types that end in it", async () => {
	const rec = recorder();
	const contentType = "application/*+json";
	for (const type of [
		"application/merge-patch+json",
		"application/json",
		"application/soap+xml",
		"image/svg+json",
	])
		await client(rec).post("/a", {
			body: new Blob(["{}"], { type }),
			contentType,
		});
	assert.deepEqual(
		rec.requests.map((r) => r.headers.get("content-type")),
		["application/merge-patch+json", null, null, null],
	);
	const soap = recorder();
	for (const type of ["application/soap+xml", "application/xml"])
		await client(soap).post("/a", {
			body: new Blob(["<a/>"], { type }),
			contentType: "*/*+xml",
		});
	assert.deepEqual(
		soap.requests.map((r) => r.headers.get("content-type")),
		["application/soap+xml", null],
	);
	// A media type it covers is named, and a value is encoded by it.
	await client(rec).post("/a", {
		body: { a: 1 },
		contentType: "application/merge-patch+json",
	});
	const named = rec.request(4);
	assert.equal(
		named.headers.get("content-type"),
		"application/merge-patch+json",
	);
	assert.equal(await named.text(), '{"a":1}');
	// Every media type it covers is JSON, so a string is a JSON value under the range too.
	await client(rec).post("/a", { body: "hi", contentType });
	const ranged = rec.request(5);
	assert.equal(ranged.headers.get("content-type"), null);
	assert.equal(await ranged.text(), '"hi"');
});

test("a * in a media type's parameters makes it no range", async () => {
	const rec = recorder();
	const contentType = 'application/json; profile="*"';
	await client(rec).post("/a", { body: { a: 1 }, contentType });
	assert.equal(rec.request(0).headers.get("content-type"), contentType);
});

test("contentType: an object body is URL-encoded", async () => {
	const rec = recorder();
	const when = new Date("2026-11-10T00:00:00Z");
	await client(rec).post("/f", {
		body: {
			q: "a b",
			n: 1,
			tags: ["x", "y"],
			when,
			meta: { k: 1 },
			skip: undefined,
			none: null,
		},
		contentType: "application/x-www-form-urlencoded",
	});
	const req = rec.request(0);
	assert.equal(
		req.headers.get("content-type"),
		"application/x-www-form-urlencoded",
	);
	assert.equal(
		await req.text(),
		// An object property is JSON, OpenAPI's default.
		"q=a%20b&n=1&tags=x&tags=y&when=2026-11-10T00%3A00%3A00.000Z&meta=%7B%22k%22%3A1%7D",
	);
	await assert.rejects(
		client(rec).post("/f", {
			body: { file: new Blob(["x"]) },
			contentType: "application/x-www-form-urlencoded",
		}),
		{ name: "TypeError", message: "a Blob cannot be URL-encoded: file" },
	);
	assert.equal(rec.requests.length, 1);
});

test("URL-encoded bodies follow arrayFormat and objectFormat, like queries", async () => {
	const rec = recorder();
	const body = {
		address: { city: "Tokyo", lines: ["1", "2"] },
		expand: ["a", "b"],
	};
	const contentType = "application/x-www-form-urlencoded";
	await client(rec).post("/f", { body, contentType });
	await client(rec, { arrayFormat: "brackets" }).post("/f", {
		body,
		contentType,
	});
	await client(rec, { objectFormat: "deepObject" }).post("/f", {
		body,
		contentType,
	});
	await client(rec, { objectFormat: "deepObject" }).post("/f", {
		body,
		contentType,
		objectFormat: "form",
	});
	assert.deepEqual(await Promise.all(rec.requests.map((r) => r.text())), [
		"address=%7B%22city%22%3A%22Tokyo%22%2C%22lines%22%3A%5B%221%22%2C%222%22%5D%7D&expand=a&expand=b",
		"address=%7B%22city%22%3A%22Tokyo%22%2C%22lines%22%3A%5B%221%22%2C%222%22%5D%7D&expand%5B%5D=a&expand%5B%5D=b",
		"address%5Bcity%5D=Tokyo&address%5Blines%5D=1&address%5Blines%5D=2&expand=a&expand=b",
		"city=Tokyo&lines=%5B%221%22%2C%222%22%5D&expand=a&expand=b",
	]);
});

test("objectFormat json sends query objects as JSON too", async () => {
	const rec = recorder();
	await client(rec, { objectFormat: "json" }).get("/q", {
		query: { filter: { q: "x" } },
	});
	assert.equal(
		new URL(rec.request(0).url).search,
		"?filter=%7B%22q%22%3A%22x%22%7D",
	);
});

test("a query parameter's style is the one the call names, as OpenAPI's style table writes it", async () => {
	const rec = recorder();
	await client(rec).get("/q", {
		query: {
			created: { gte: 1, lt: 5, skip: null },
			expand: ["a", null, "b"],
			items: [{ price: "p", qty: 2, at: new Date("2026-11-10T00:00:00Z") }],
			one: "x",
			limit: 3,
			tags: ["x", "y z", null],
			words: ["a", "b"],
			pipes: ["a", "b"],
			point: { R: 100, G: 200, B: null },
			spaced: { R: 1, G: 2 },
			nested: [{ k: 1 }],
			formula: "a/b?c=d&e#f[g]+h%20i%",
			empty: [],
			none: {},
			skip: undefined,
			absent: null,
		},
		style: {
			query: {
				absent: "pipeDelimited",
				created: "deepObject",
				expand: "deepObject",
				items: "deepObject",
				one: "deepObject",
				tags: "form-unexploded",
				words: "spaceDelimited",
				pipes: "pipeDelimited",
				point: "form-unexploded",
				spaced: "spaceDelimited",
				nested: "form-unexploded",
				formula: "form+reserved",
				empty: "deepObject",
				none: "form-unexploded",
				skip: "deepObject",
			},
		},
	});
	assert.equal(
		new URL(rec.request(0).url).search,
		"?" +
			[
				"created%5Bgte%5D=1&created%5Blt%5D=5",
				// Arrays under deepObject are indexed, as Stripe reads them; OpenAPI leaves them undefined.
				"expand%5B0%5D=a&expand%5B2%5D=b",
				"items%5B0%5D%5Bprice%5D=p&items%5B0%5D%5Bqty%5D=2&items%5B0%5D%5Bat%5D=2026-11-10T00%3A00%3A00.000Z",
				"one=x",
				"limit=3",
				"tags=x,y%20z",
				"words=a%20b",
				"pipes=a%7Cb",
				"point=R,100,G,200",
				"spaced=R%201%20G%202",
				"nested=%7B%22k%22%3A1%7D",
				// Reserved expansion keeps reserved characters and percent-encoded triples, but not
				// those the query's own syntax needs: # [ ] & = +.
				"formula=a/b?c%3Dd%26e%23f%5Bg%5D%2Bh%20i%25",
			].join("&"),
	);
});

test("a style for a whole location applies to each of its parameters; the others follow arrayFormat and objectFormat", async () => {
	const rec = recorder();
	await client(rec).get("/q", {
		query: { created: { gte: 1 }, limit: 3, expand: ["a"] },
		style: { query: "deepObject" },
	});
	await client(rec, { objectFormat: "json", arrayFormat: "comma" }).get("/q", {
		query: { a: { x: 1 }, b: { x: 1 }, c: [1, 2], d: [1, 2] },
		style: { query: { a: "deepObject", c: "deepObject" } },
		objectFormat: "json",
	});
	await client(rec).get("/q", {
		query: { constructor: { x: 1 } },
		style: { query: { a: "deepObject" } },
	});
	assert.deepEqual(
		rec.requests.map((r) => new URL(r.url).search),
		[
			"?created%5Bgte%5D=1&limit=3&expand%5B0%5D=a",
			"?a%5Bx%5D=1&b=%7B%22x%22%3A1%7D&c%5B0%5D=1&c%5B1%5D=2&d=1,2",
			// A name is looked up among the call's own: `constructor` has no style.
			"?x=1",
		],
	);
});

test("a style cannot serialize a Blob", async () => {
	const rec = recorder();
	for (const value of [
		new Blob(["x"]),
		[new Blob(["x"])],
		{ f: new Blob(["x"]) },
	])
		await assert.rejects(
			client(rec).get("/q", {
				query: { f: value },
				style: { query: { f: "form-unexploded" } },
			}),
			{
				name: "TypeError",
				message: "a Blob cannot be serialized in a style: f",
			},
		);
	await assert.rejects(
		client(rec).get("/q", {
			query: { f: { g: new Blob(["x"]) } },
			style: { query: "deepObject" },
		}),
		{
			name: "TypeError",
			message: "a Blob cannot be serialized in a style: f[g]",
		},
	);
	assert.equal(rec.requests.length, 0);
});

test("path, header and cookie parameters in the styles the call names", async () => {
	const rec = recorder();
	await client(rec).get(
		"/p/{s}/{l}{le}{la}/{m}{m2}{me}{ma}{mo}{mx}/{se}/{sa}/{r}/{lo}",
		{
			path: {
				s: ["a", "b"],
				l: ["a", "b"],
				le: { x: 1, y: 2 },
				la: ["a", "b"],
				m: "v",
				m2: "",
				me: ["a", "b"],
				mo: { x: 1, y: 2 },
				mx: { x: 1, y: 2 },
				se: { x: 1, y: "a b" },
				r: "a:b@c d",
				lo: { x: 1 },
				ma: ["a", "b"],
				sa: ["a", "b"],
			},
			header: { "x-point": { x: 1, y: 2 }, "x-plain": { x: 1, y: 2 } },
			cookie: {
				s: "a%20b",
				ids: ["1", null, "2"],
				p: { x: 1, y: 2 },
				u: ["1", "2"],
				uo: { x: 1, y: 2 },
				fu: { x: 1, y: "a b" },
				fr: "a/b:c d",
				empty: [],
			},
			style: {
				path: {
					l: "label",
					le: "label-exploded",
					la: "label-exploded",
					m: "matrix",
					m2: "matrix",
					me: "matrix-exploded",
					mo: "matrix",
					mx: "matrix-exploded",
					se: "simple-exploded",
					r: "simple+reserved",
					lo: "label",
					ma: "matrix",
					sa: "simple-exploded",
				},
				header: { "x-point": "simple-exploded" },
				cookie: {
					s: "cookie",
					ids: "cookie",
					p: "cookie",
					u: "cookie-unexploded",
					uo: "cookie-unexploded",
					fu: "form-unexploded",
					fr: "form+reserved",
					empty: "cookie",
				},
			},
		},
	);
	const req = rec.request(0);
	assert.equal(
		new URL(req.url).pathname,
		"/v1/p/a,b/.a,b.x=1.y=2.a.b/;m=v;m2;me=a;me=b;ma=a,b;mo=x,1,y,2;x=1;y=2/x=1,y=a%20b/a,b/a:b@c%20d/.x,1",
	);
	assert.equal(req.headers.get("x-point"), "x=1,y=2");
	assert.equal(req.headers.get("x-plain"), "x,1,y,2");
	assert.equal(
		req.headers.get("cookie"),
		// The cookie style (OpenAPI 3.2) joins pairs with "; " and encodes nothing.
		"s=a%20b; ids=1; ids=2; x=1; y=2; u=1,2; uo=x,1,y,2; fu=x,1,y,a%20b; fr=a/b:c%20d",
	);
	await assert.rejects(
		client(rec).get("/p/{l}", {
			path: { l: [] },
			style: { path: { l: "label" } },
		}),
		{
			name: "PathParameterError",
			message: "path parameter l would change the path: []",
		},
	);
});

test("a URL-encoded body's fields in the styles the call names; the others by their type", async () => {
	const rec = recorder();
	const contentType = "application/x-www-form-urlencoded";
	await client(rec).post("/f", {
		body: {
			amount: 1,
			metadata: { k: "v" },
			expand: ["a", "b"],
			items: [{ price: "p" }],
			note: "a/b c",
			list: ["x", "y"],
			point: { R: 1 },
			other: { a: 1 },
		},
		contentType,
		style: {
			body: {
				metadata: "deepObject",
				expand: "deepObject",
				items: "deepObject",
				note: "form+reserved",
				list: "form",
				point: "form",
			},
		},
	});
	await client(rec).post("/f", {
		body: { amount: 1, metadata: { k: "v" } },
		contentType,
		style: { body: "deepObject" },
	});
	assert.deepEqual(await Promise.all(rec.requests.map((r) => r.text())), [
		"amount=1&metadata%5Bk%5D=v&expand%5B0%5D=a&expand%5B1%5D=b&items%5B0%5D%5Bprice%5D=p&note=a/b%20c&list=x&list=y&R=1&other=%7B%22a%22%3A1%7D",
		"amount=1&metadata%5Bk%5D=v",
	]);
});

test("a multipart/form-data body's fields in the styles the call names: its name-value pairs as fields, not percent-encoded", async () => {
	const rec = recorder();
	await client(rec).post("/f", {
		body: {
			tags: ["a b", "c"],
			meta: { k: 1, j: 2 },
			deep: { k: "v w" },
			pipes: ["a", "b"],
			note: "a/b c",
			file: new Blob(["img"], { type: "image/png" }),
			title: "x",
		},
		contentType: "multipart/form-data",
		style: {
			body: {
				tags: "form-unexploded",
				meta: "form",
				deep: "deepObject",
				pipes: "pipeDelimited",
				note: "form+reserved",
			},
		},
	});
	await client(rec).post("/f", {
		body: { file: new Blob(["img"]), deep: { k: "v" } },
		contentType: "multipart/form-data",
		style: { body: "deepObject" },
	});
	const form = await rec.request(0).formData();
	assert.deepEqual(
		[...form.entries()].map(([k, v]) => [
			k,
			typeof v === "string" ? v : "Blob",
		]),
		[
			["tags", "a b,c"],
			["k", "1"],
			["j", "2"],
			["deep[k]", "v w"],
			["pipes", "a|b"],
			["note", "a/b c"],
			["file", "Blob"],
			["title", "x"],
		],
	);
	const second = await rec.request(1).formData();
	assert.ok(second.get("file") instanceof Blob);
	assert.equal(second.get("deep[k]"), "v");
});

test("contentType: an object body becomes FormData for multipart", async () => {
	const rec = recorder();
	await client(rec).post("/f", {
		body: {
			caption: "hi",
			file: new Blob(["img"], { type: "image/png" }),
			tags: ["a", "b"],
			meta: { k: 1 },
			skip: null,
		},
		contentType: "multipart/form-data",
		headers: { "content-type": "multipart/form-data" }, // dropped too: fetch adds the boundary
	});
	const req = rec.request(0);
	assert.match(
		req.headers.get("content-type") ?? "",
		/^multipart\/form-data; boundary=/,
	);
	const form = await req.formData();
	assert.equal(form.get("caption"), "hi");
	const file = form.get("file");
	assert.ok(file instanceof Blob);
	assert.equal(await file.text(), "img");
	assert.deepEqual(form.getAll("tags"), ["a", "b"]);
	assert.equal(form.get("meta"), '{"k":1}');
	assert.equal(form.has("skip"), false);

	rec.requests.pop();
	await client(rec).post("/f", {
		body: {
			doc: new File(["pdf"], "report 1.pdf", { type: "application/pdf" }),
			blob: new Blob(["img"], { type: "image/png" }),
			files: [
				new File(["a"], "a.txt", { type: "text/plain" }),
				new File(["b"], "b.txt", { type: "text/plain" }),
			],
		},
		contentType: "multipart/form-data",
	});
	await assertFiles(await rec.request(0).formData());

	await client(rec).post("/f", {
		body: { caption: "p" },
		contentType: "Multipart/Form-Data; charset=utf-8",
	});
	assert.equal(
		(await rec.request(1).formData()).get("caption"),
		"p",
		"parameters and case do not matter",
	);
	assert.match(
		rec.request(1).headers.get("content-type") ?? "",
		/^multipart\/form-data; boundary=[^;]+$/,
		"fetch writes the content-type of FormData: its own, with the boundary",
	);
	rec.requests.pop();

	const own = new FormData();
	own.set("caption", "mine");
	await client(rec).post("/f", {
		body: own,
		contentType: "multipart/form-data",
		headers: { "content-type": "multipart/form-data" }, // dropped: fetch adds the boundary
	});
	assert.match(
		rec.request(1).headers.get("content-type") ?? "",
		/^multipart\/form-data; boundary=/,
	);
	assert.equal((await rec.request(1).formData()).get("caption"), "mine");
});

test("a multipart field that is an object is a JSON part with content-type application/json, OpenAPI's default", async () => {
	const rec = recorder();
	await client(rec).post("/f", {
		body: {
			'a"b\r\nc': "x\ny\rz",
			meta: { k: 1 },
			rows: [[1], { k: 2 }, "s", null],
			when: new Date("2026-11-10T00:00:00Z"),
			named: new File(["f"], "a\nb\rc.txt", { type: "text/plain" }),
			unnamed: new File(["e"], ""),
			bytes: new Blob(["b"]),
			tags: "deep",
		},
		contentType: "multipart/form-data",
		style: { body: { tags: "deepObject" } },
	});
	const req = rec.request(0);
	const boundary = /^multipart\/form-data; boundary=(.+)$/.exec(
		req.headers.get("content-type") ?? "",
	)?.[1];
	assert.ok(boundary);
	const part = (headers: string, content: string) =>
		`--${boundary}\r\n${headers}\r\n\r\n${content}\r\n`;
	// FormData cannot give a field a content-type, so this body is written as fetch writes
	// a FormData (the HTML standard's encoding): line breaks of names and values as CRLF,
	// `"`, CR and LF in names and filenames percent-encoded, a file's type or
	// application/octet-stream, no filename for a File without a name.
	assert.equal(
		await req.clone().text(),
		[
			part(
				'Content-Disposition: form-data; name="a%22b%0D%0Ac"',
				"x\r\ny\r\nz",
			),
			part(
				'Content-Disposition: form-data; name="meta"\r\nContent-Type: application/json',
				'{"k":1}',
			),
			part(
				'Content-Disposition: form-data; name="rows"\r\nContent-Type: application/json',
				"[1]",
			),
			part(
				'Content-Disposition: form-data; name="rows"\r\nContent-Type: application/json',
				'{"k":2}',
			),
			part('Content-Disposition: form-data; name="rows"', "s"),
			part(
				'Content-Disposition: form-data; name="when"',
				"2026-11-10T00:00:00.000Z",
			),
			part(
				'Content-Disposition: form-data; name="named"; filename="a%0Ab%0Dc.txt"\r\nContent-Type: text/plain',
				"f",
			),
			part(
				'Content-Disposition: form-data; name="unnamed"\r\nContent-Type: application/octet-stream',
				"e",
			),
			part(
				'Content-Disposition: form-data; name="bytes"; filename="blob"\r\nContent-Type: application/octet-stream',
				"b",
			),
			// A field in a style is its pairs, which are text.
			part('Content-Disposition: form-data; name="tags"', "deep"),
			`--${boundary}--\r\n`,
		].join(""),
	);
	// It parses as the fields it holds.
	const form = await rec.request(0).formData();
	assert.equal(form.get("meta"), '{"k":1}');
	assert.equal(form.get('a"b\r\nc'), "x\r\ny\r\nz");

	// Without such a field, the body is a FormData, as before.
	await client(rec).post("/f", {
		body: { caption: "hi", n: 1 },
		contentType: "multipart/form-data",
	});
	assert.match(
		await rec.request(1).text(),
		/^------formdata-undici-/,
		"fetch's own FormData encoding",
	);
});

test("a form field in the content type the call names: its part says it, a JSON type's value JSON, another's its text", async () => {
	const rec = recorder();
	await client(rec).post("/f", {
		body: {
			sdp: "v=0",
			meta: { k: 1 },
			id: "a",
			rows: ["<r/>", null, "<s/>"],
			skip: null,
			image: new Blob(["i"], { type: "image/png" }),
			plain: "p",
		},
		contentType: "multipart/form-data",
		style: {
			body: {
				sdp: "application/sdp",
				meta: "application/json; charset=utf-8",
				id: "application/json",
				rows: "application/xml",
				skip: "application/xml",
				image: "image/png",
			},
		},
	});
	const req = rec.request(0);
	const boundary = /boundary=(.+)$/.exec(
		req.headers.get("content-type") ?? "",
	)?.[1];
	const part = (name: string, type: string | undefined, content: string) =>
		`--${boundary}\r\nContent-Disposition: form-data; name="${name}"${type === undefined ? "" : `\r\nContent-Type: ${type}`}\r\n\r\n${content}\r\n`;
	assert.equal(
		await req.text(),
		[
			part("sdp", "application/sdp", "v=0"),
			part("meta", "application/json; charset=utf-8", '{"k":1}'),
			// A string is JSON text under a JSON type.
			part("id", "application/json", '"a"'),
			part("rows", "application/xml", "<r/>"),
			part("rows", "application/xml", "<s/>"),
			// A Blob is a file with its own type.
			`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="blob"\r\nContent-Type: image/png\r\n\r\ni\r\n`,
			part("plain", undefined, "p"),
			`--${boundary}--\r\n`,
		].join(""),
	);

	await client(rec).post("/f", {
		body: { id: "a b", n: 1, rows: ["x", "y"], skip: undefined, doc: "<d/>" },
		contentType: "application/x-www-form-urlencoded",
		style: {
			body: {
				id: "application/json",
				n: "application/json",
				rows: "text/csv",
				skip: "application/json",
				doc: "application/xml",
			},
		},
	});
	assert.equal(
		await rec.request(1).text(),
		"id=%22a%20b%22&n=1&rows=x&rows=y&doc=%3Cd%2F%3E",
	);
	// The field repeats whatever arrayFormat says.
	await client(rec, { arrayFormat: "comma" }).post("/f", {
		body: { rows: ["x", "y"] },
		contentType: "application/x-www-form-urlencoded",
		style: { body: { rows: "text/csv" } },
	});
	assert.equal(await rec.request(2).text(), "rows=x&rows=y");
	await assert.rejects(
		client(rec).post("/f", {
			body: { doc: [new Blob(["d"])] },
			contentType: "application/x-www-form-urlencoded",
			style: { body: { doc: "application/xml" } },
		}),
		{ message: "a Blob cannot be URL-encoded: doc" },
	);
});

test("a part of a multipart array body in the content type the call names by position: prefixEncoding, then itemEncoding", async () => {
	const rec = recorder();
	await client(rec).post("/f", {
		body: [
			{ k: 1 },
			"<p/>",
			new Blob(["i"], { type: "image/png" }),
			"a",
			"b",
			2,
		],
		contentType: "multipart/mixed",
		style: {
			body: {
				prefixEncoding: [null, "text/html", "image/png", null],
				itemEncoding: "application/json",
			},
		},
	});
	const req = rec.request(0);
	const boundary = /boundary=(.+)$/.exec(
		req.headers.get("content-type") ?? "",
	)?.[1];
	const part = (type: string, content: string) =>
		`--${boundary}\r\nContent-Type: ${type}\r\n\r\n${content}\r\n`;
	assert.equal(
		await req.text(),
		[
			part("application/json", '{"k":1}'),
			part("text/html", "<p/>"),
			part("image/png", "i"),
			// null names none: OpenAPI's default.
			part("text/plain", "a"),
			// itemEncoding past the prefix: a JSON type's value is JSON text.
			part("application/json", '"b"'),
			part("application/json", "2"),
			`--${boundary}--\r\n`,
		].join(""),
	);
	await client(rec).post("/f", {
		body: ["<a/>"],
		contentType: "multipart/related",
		style: { body: { itemEncoding: "application/xml" } },
	});
	assert.match(
		await rec.request(1).text(),
		/\r\nContent-Type: application\/xml\r\n\r\n<a\/>\r\n/,
	);
});

test("contentType: an object body for another multipart type is sent as its named parts", async () => {
	const rec = recorder();
	await client(rec).post("/f", {
		body: {
			id: "1",
			file: new Blob(["img"], { type: "image/png" }),
			meta: { k: 1 },
		},
		contentType: "multipart/mixed",
		headers: { "content-type": "multipart/mixed" }, // dropped: the boundary is needed
	});
	const req = rec.request(0);
	const type = req.headers.get("content-type") ?? "";
	const boundary = /^multipart\/mixed; boundary=(.+)$/.exec(type)?.[1];
	assert.ok(boundary, type);
	const sent = await req.clone().text();
	assert.ok(
		sent.includes(
			'Content-Disposition: form-data; name="meta"\r\nContent-Type: application/json\r\n\r\n{"k":1}\r\n',
		),
		sent,
	);
	// The parts are those of multipart/form-data: named, by the same field rules.
	const parts = await new Response(await req.blob(), {
		headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
	}).formData();
	assert.equal(parts.get("id"), "1");
	const file = parts.get("file");
	assert.ok(file instanceof Blob);
	assert.equal(await file.text(), "img");
	assert.equal(parts.get("meta"), '{"k":1}');

	await client(rec).post("/f", {
		body: {
			doc: new File(["pdf"], "report 1.pdf", { type: "application/pdf" }),
			blob: new Blob(["img"], { type: "image/png" }),
			files: [
				new File(["a"], "a.txt", { type: "text/plain" }),
				new File(["b"], "b.txt", { type: "text/plain" }),
			],
		},
		// Sent as written, parameters included (multipart/related requires `type`, RFC 2387), with the boundary.
		contentType: 'Multipart/Related; type="application/json"',
	});
	const related = rec.request(1);
	const relatedBoundary =
		/^Multipart\/Related; type="application\/json"; boundary=(.+)$/.exec(
			related.headers.get("content-type") ?? "",
		)?.[1];
	assert.ok(relatedBoundary);
	await assertFiles(
		await new Response(await related.blob(), {
			headers: {
				"content-type": `multipart/form-data; boundary=${relatedBoundary}`,
			},
		}).formData(),
	);
});

/**
 * The parts sent for the files of the multipart tests: a File keeps its name and type,
 * a Blob is a file named "blob" (as FormData names it) with its type, and an array of
 * Files repeats the field, each with its own name.
 */
async function assertFiles(form: FormData): Promise<void> {
	const part = (value: ReturnType<FormData["get"]>) => {
		assert.ok(value instanceof File, String(value));
		return value;
	};
	const doc = part(form.get("doc"));
	assert.equal(doc.name, "report 1.pdf");
	assert.equal(doc.type, "application/pdf");
	assert.equal(await doc.text(), "pdf");
	const blob = part(form.get("blob"));
	assert.equal(blob.name, "blob");
	assert.equal(blob.type, "image/png");
	assert.equal(await blob.text(), "img");
	const files = form.getAll("files").map(part);
	assert.deepEqual(
		files.map((f) => [f.name, f.type]),
		[
			["a.txt", "text/plain"],
			["b.txt", "text/plain"],
		],
	);
	assert.deepEqual(await Promise.all(files.map((f) => f.text())), ["a", "b"]);
}

test("multipart fields: numbers and booleans are their text, undefined and null are left out, in arrays too", async () => {
	const rec = recorder();
	await client(rec).post("/f", {
		body: {
			n: 1.5,
			yes: true,
			no: false,
			zero: 0,
			empty: "",
			skip: undefined,
			none: null,
			items: [1, null, "x", undefined, { k: 1 }, [2, 3], false],
			gone: [null, undefined],
		},
		contentType: "multipart/form-data",
	});
	assert.deepEqual(
		[...(await rec.request(0).formData())],
		[
			["n", "1.5"],
			["yes", "true"],
			["no", "false"],
			["zero", "0"],
			["empty", ""],
			["items", "1"],
			["items", "x"],
			["items", '{"k":1}'],
			["items", "[2,3]"],
			["items", "false"],
		],
	);
});

test("a raw body is sent as it is for form media types too", async () => {
	const rec = recorder();
	const api = client(rec);
	for (const type of ["multipart/form-data", "multipart/related"]) {
		await api.post("/f", {
			body: new Blob(["--b\r\n...--b--"]),
			contentType: type,
			headers: { "content-type": `${type}; boundary=b` },
		});
	}
	await api.post("/f", {
		body: "a=1&b=2",
		contentType: "application/x-www-form-urlencoded",
	});
	await api.post("/f", {
		body: new URLSearchParams({ a: "1" }),
		contentType: "application/x-www-form-urlencoded",
	});
	for (const [i, type] of [
		"multipart/form-data",
		"multipart/related",
	].entries()) {
		assert.equal(await rec.request(i).text(), "--b\r\n...--b--", type);
		assert.equal(
			rec.request(i).headers.get("content-type"),
			`${type}; boundary=b`,
		);
	}
	assert.equal(await rec.request(2).text(), "a=1&b=2");
	assert.equal(
		rec.request(2).headers.get("content-type"),
		"application/x-www-form-urlencoded",
	);
	assert.equal(await rec.request(3).text(), "a=1");
});

test("contentType: JSON media types are stringified, others sent as is", async () => {
	const rec = recorder();
	const api = client(rec);
	await api.post("/b", {
		body: { a: 1 },
		contentType: "application/merge-patch+json",
	});
	await api.post("/b", { body: "hello", contentType: "text/plain" });
	await api.post("/b", {
		body: new Blob(["bin"]),
		contentType: "application/octet-stream",
	});
	await api.post("/b", {
		body: { a: 1 },
		contentType: "application/json",
		headers: { "content-type": "application/json; charset=utf-8" },
	});
	assert.equal(
		rec.request(0).headers.get("content-type"),
		"application/merge-patch+json",
	);
	assert.equal(await rec.request(0).text(), '{"a":1}');
	assert.equal(rec.request(1).headers.get("content-type"), "text/plain");
	assert.equal(await rec.request(1).text(), "hello");
	assert.equal(
		rec.request(2).headers.get("content-type"),
		"application/octet-stream",
	);
	assert.equal(await rec.request(2).text(), "bin");
	assert.equal(
		rec.request(3).headers.get("content-type"),
		"application/json; charset=utf-8",
		"an explicit header is kept",
	);
});

test("contentType is sent as written, its parameters and case kept", async () => {
	const rec = recorder();
	const api = client(rec);
	await api.post("/b", {
		body: { a: 1 },
		contentType: "application/json; charset=utf-8",
	});
	await api.post("/b", { body: { a: 1 }, contentType: "Application/JSON" });
	// Space before the semicolon is allowed (RFC 9110, "Parameters").
	await api.post("/b", {
		body: { a: 1 },
		contentType: "application/json ; charset=utf-8",
	});
	await api.post("/b", {
		body: "hello",
		contentType: "text/plain; charset=utf-8",
	});
	await api.post("/b", {
		body: { q: "a b" },
		contentType: "application/x-www-form-urlencoded; charset=utf-8",
	});
	await api.post("/b", {
		body: new Blob(["bin"]),
		contentType: "application/octet-stream; x=1",
	});
	assert.deepEqual(
		rec.requests.map((r) => r.headers.get("content-type")),
		[
			"application/json; charset=utf-8",
			"Application/JSON",
			"application/json ; charset=utf-8",
			"text/plain; charset=utf-8",
			"application/x-www-form-urlencoded; charset=utf-8",
			"application/octet-stream; x=1",
		],
	);
	// The media type is read without its parameters and case: JSON is stringified, a form URL-encoded.
	assert.deepEqual(await Promise.all(rec.requests.map((r) => r.text())), [
		'{"a":1}',
		'{"a":1}',
		'{"a":1}',
		"hello",
		"q=a%20b",
		"bin",
	]);
});

test("a string body for a JSON media type is JSON, not raw text", async () => {
	const rec = recorder();
	await client(rec).patch("/b", { body: "hello" });
	await client(rec).patch("/b", {
		body: "hi",
		contentType: "application/merge-patch+json",
	});
	await client(rec).patch("/b", { body: "hi", contentType: "text/json" });
	assert.equal(rec.request(0).headers.get("content-type"), "application/json");
	assert.equal(await rec.request(0).text(), '"hello"');
	assert.equal(await rec.request(1).text(), '"hi"');
	assert.equal(rec.request(2).headers.get("content-type"), "text/json");
	assert.equal(await rec.request(2).text(), '"hi"');
});

test("typed arrays are sent as bytes", async () => {
	const rec = recorder();
	await client(rec).post("/b", {
		body: new Uint8Array([104, 105]),
		contentType: "application/octet-stream",
	});
	assert.equal(await rec.request(0).text(), "hi");
});

test("without contentType an object body is JSON, even if a form content-type header is set", async () => {
	const rec = recorder();
	await client(rec).post("/b", {
		body: { a: 1 },
		headers: { "content-type": "application/x-www-form-urlencoded" },
	});
	assert.equal(await rec.request(0).text(), '{"a":1}');
	assert.equal(
		rec.request(0).headers.get("content-type"),
		"application/x-www-form-urlencoded",
		"a per-call header is the caller's choice",
	);
});

test("a call without a body sends no body and no content-type, whatever the method and the client's headers", async () => {
	const rec = recorder();
	const api = client(rec, {
		headers: { "content-type": "application/json", "x-kept": "1" },
	});
	const methods = [
		"get",
		"put",
		"post",
		"delete",
		"options",
		"head",
		"patch",
		"query",
	] as const;
	// No init, an empty init, and a body left undefined (an optional requestBody) are the same call.
	for (const method of methods) {
		await api[method]("/f");
		await api[method]("/f", {});
		await api[method]("/f", { body: undefined });
	}
	await api.request("COPY", "/f");
	await api.request("COPY", "/f", { body: undefined });
	assert.equal(rec.requests.length, methods.length * 3 + 2);
	for (const [i, req] of rec.requests.entries()) {
		const call = `${req.method} #${i}`;
		assert.equal(req.body, null, call);
		assert.equal(req.headers.has("content-type"), false, call);
		assert.equal(req.headers.has("content-length"), false, call);
		assert.equal(req.headers.get("x-kept"), "1", call);
	}
});

test("the body decides content-type over a content-type in the client's headers", async () => {
	const rec = recorder();
	const api = client(rec, { headers: { "content-type": "application/json" } });
	await api.put("/f", { body: new Blob(["png"]), contentType: "image/png" });
	const form = new FormData();
	form.set("a", "1");
	await api.post("/f", { body: form });
	await api.post("/f", { body: new URLSearchParams({ a: "1" }) });
	assert.equal(rec.request(0).headers.get("content-type"), "image/png");
	assert.match(
		rec.request(1).headers.get("content-type") ?? "",
		/^multipart\/form-data; boundary=/,
	);
	assert.equal((await rec.request(1).formData()).get("a"), "1");
	assert.match(
		rec.request(2).headers.get("content-type") ?? "",
		/^application\/x-www-form-urlencoded/,
	);
});

test("strings, Blob, URLSearchParams and ArrayBuffer are sent as is", async () => {
	const rec = recorder();
	const api = client(rec);
	await api.post("/b", { body: "raw", contentType: "text/plain" });
	await api.post("/b", { body: new Blob(["blob"], { type: "text/x-blob" }) });
	await api.post("/b", { body: new URLSearchParams({ a: "1" }) });
	await api.post("/b", { body: new TextEncoder().encode("buf").buffer });
	assert.equal(await rec.request(0).text(), "raw");
	assert.equal(rec.request(1).headers.get("content-type"), "text/x-blob");
	assert.equal(await rec.request(2).text(), "a=1");
	assert.equal(await rec.request(3).text(), "buf");
});

test("ReadableStream bodies are streamed", async () => {
	const rec = recorder();
	const stream = new ReadableStream({
		start(c) {
			c.enqueue(new TextEncoder().encode("streamed"));
			c.close();
		},
	});
	await client(rec).post("/b", { body: stream });
	assert.equal(await rec.request(0).text(), "streamed");
});

test("JSON responses are parsed, including +json and text/json", async () => {
	const json = (type: string) => () =>
		new Response('{"ok":1}', {
			status: 200,
			headers: { "content-type": type },
		});
	for (const type of [
		"application/json",
		"application/json; charset=utf-8",
		"application/json ; charset=utf-8",
		"application/problem+json",
		"Text/JSON; charset=utf-8",
	]) {
		const res = await client(recorder(json(type))).get("/r");
		assert.deepEqual(res.data, { ok: 1 }, type);
		assert.equal(res.status, 200);
		assert.ok(res.response instanceof Response);
		// fetch's ok is on the response, not the result.
		assert.deepEqual(Object.keys(res), ["status", "data", "response"]);
	}
});

test("other responses are text", async () => {
	const rec = recorder(
		() => new Response("hello", { headers: { "content-type": "text/plain" } }),
	);
	assert.equal((await client(rec).get("/r")).data, "hello");
});

test("binary responses are Blobs; XML and other text types are text", async () => {
	const respond =
		(type: string, body = "bytes") =>
		() =>
			new Response(body, { headers: { "content-type": type } });
	for (const type of [
		"application/octet-stream",
		"image/png",
		"Application/PDF; version=1.7",
	]) {
		const data = (await client(recorder(respond(type))).get("/r")).data;
		assert.ok(data instanceof Blob, type);
		assert.equal(await data.text(), "bytes", type);
	}
	for (const type of [
		"application/xml",
		"application/atom+xml",
		"text/csv",
		"*/*",
		"application/*",
	]) {
		assert.equal(
			(await client(recorder(respond(type))).get("/r")).data,
			"bytes",
			type,
		);
	}
	const empty = await client(
		recorder(respond("application/octet-stream", "")),
	).get("/r");
	assert.equal(empty.data, undefined);
	// Parameters without a media type before them name no media type, whatever they end in.
	const unnamed = (
		await client(recorder(respond(";type=application/problem+json"))).get("/r")
	).data;
	assert.ok(unnamed instanceof Blob);
	assert.equal(await unnamed.text(), "bytes");
});

test("a sequential media type is read as the array of its values (OpenAPI 3.2)", async () => {
	const read = async (type: string, body: string) =>
		(
			await client(
				recorder(
					() => new Response(body, { headers: { "content-type": type } }),
				),
			).get("/r")
		).data;
	for (const type of ["application/jsonl", "application/x-ndjson"])
		assert.deepEqual(
			await read(type, '{"a":1}\r\n\n[2]\n"three"\n'),
			[{ a: 1 }, [2], "three"],
			type,
		);
	for (const type of ["application/json-seq", "application/geo+json-seq"])
		assert.deepEqual(
			await read(type, '\x1e{"a":1}\n\x1e2\n'),
			[{ a: 1 }, 2],
			type,
		);
	assert.equal(await read("application/jsonl", ""), undefined);
	await assert.rejects(
		read("application/jsonl", '{"a":1}\n{oops\n'),
		ResponseBodyError,
	);
	// Server-sent events as the HTML standard parses them.
	assert.deepEqual(
		await read(
			"text/event-stream; charset=utf-8",
			[
				"﻿: a comment",
				"event: add",
				"data: one",
				"data:two",
				"id: 7",
				"retry: 3000",
				"unknown: x",
				"",
				"retry: soon",
				"id: a\0b",
				"data",
				"",
				"event: empty",
				"",
				"data: unterminated",
			].join("\r\n"),
		),
		[
			{ event: "add", id: "7", retry: 3000, data: "one\ntwo" },
			// The last event ID holds; an id with NUL is ignored.
			{ id: "7", data: "" },
		],
	);
	assert.deepEqual(await read("text/event-stream", "data: x\n\n"), [
		{ data: "x" },
	]);
	assert.equal(await read("text/event-stream", ""), undefined);
	// Other multipart types: their parts in order, each by its own content-type.
	const parts = (await read(
		"multipart/mixed; boundary=b",
		[
			"preamble",
			"--b",
			"Content-Type: application/json",
			"",
			'{"a":1}',
			"--b",
			"",
			"plain text",
			"--b",
			"content-type: image/png",
			"",
			"bytes",
			"--b",
			'Content-Disposition: attachment; filename="x"',
			"",
			"no type",
			"--b--",
			"epilogue",
		].join("\r\n"),
	)) as unknown[];
	assert.deepEqual(parts.slice(0, 2), [{ a: 1 }, "plain text"]);
	assert.ok(parts[2] instanceof Blob);
	assert.equal(parts[2].type, "image/png");
	assert.equal(await parts[2].text(), "bytes");
	assert.equal(parts[3], "no type");
	assert.equal(parts.length, 4);
	assert.deepEqual(
		await read(
			'multipart/related; boundary="q b"',
			"--q b\r\nContent-Type: text/plain\r\n\r\nx\r\n--q b--\r\n",
		),
		["x"],
	);
	// Another parameter after it, and white space around the semicolons.
	for (const parameters of [
		"boundary=b ; charset=utf-8",
		'boundary="b" ; charset=utf-8',
		"charset=utf-8 ; boundary=b ",
		// A quoted value may hold a semicolon, and a \ before any character.
		'start-info="q; boundary=z"; boundary=b',
		'start-info="\\"; boundary=z"; Boundary="\\b"',
		'x; boundary="b',
	])
		assert.deepEqual(
			await read(`multipart/mixed ; ${parameters}`, "--b\r\n\r\nx\r\n--b--"),
			["x"],
			parameters,
		);
	assert.equal(await read("multipart/mixed; boundary=b", ""), undefined);
	await assert.rejects(read("multipart/mixed", "--b\r\n\r\nx\r\n--b--"), {
		name: "TypeError",
		message: "a multipart/mixed response without a boundary",
	});
	await assert.rejects(read("multipart/mixed; boundary=b", "--b\r\n\r\nx"), {
		name: "TypeError",
		message: "a multipart/mixed response without its closing boundary",
	});
	// A part without headers or body, and one with headers and no body: the blank line ends in
	// the CRLF that begins the next delimiter.
	assert.deepEqual(
		await read("multipart/mixed; boundary=b", "--b\r\n\r\n--b--"),
		[""],
	);
	assert.deepEqual(
		await read(
			"multipart/mixed; boundary=b",
			"--b\r\nContent-Type: text/plain\r\n\r\n--b--",
		),
		[""],
	);
	// A part whose headers do not end in a blank line, before another part's or none.
	for (const body of [
		'--b\r\nContent-Type: application/json\r\n{"a":1}\r\n--b\r\n\r\nx\r\n--b--',
		"--b\r\nContent-Type: text/plain\r\nx\r\n--b--",
	])
		await assert.rejects(read("multipart/mixed; boundary=b", body), {
			name: "TypeError",
			message:
				"a multipart/mixed response with a part without a blank line after its headers",
		});
	// A response cut anywhere before the end of its closing boundary: in the preamble (no
	// delimiter), at a delimiter with no line break after it, or inside a part.
	const whole =
		'preamble\r\n--b\r\nContent-Type: application/json\r\n\r\n{"a":1}\r\n--b\r\n\r\nx\r\n--b--';
	assert.deepEqual(await read("multipart/mixed; boundary=b", whole), [
		{ a: 1 },
		"x",
	]);
	for (let n = 1; n < whole.length; n++)
		await assert.rejects(
			read("multipart/mixed; boundary=b", whole.slice(0, n)),
			{
				name: "TypeError",
				message: "a multipart/mixed response without its closing boundary",
			},
			JSON.stringify(whole.slice(0, n)),
		);
	// multipart/form-data is a form, read as its text.
	assert.equal(await read("multipart/form-data; boundary=b", "--b--"), "--b--");
});

test("an array body for a sequential media type is sent as its values (OpenAPI 3.2)", async () => {
	const rec = recorder();
	const send = (contentType: string, body: unknown) =>
		client(rec).post("/r", { contentType, body });
	await send("application/jsonl", [{ a: 1 }, "two"]);
	await send("application/json-seq", [1, [2]]);
	await send("text/event-stream", [
		{ data: "one\ntwo", retry: 3000, other: 1, id: "7", event: "add" },
		{ data: "x", id: undefined },
		{},
	]);
	await send("application/x-ndjson", '{"raw":true}\n');
	const sent = await Promise.all(
		rec.requests.map(async (r) => [
			r.headers.get("content-type"),
			await r.text(),
		]),
	);
	assert.deepEqual(sent, [
		["application/jsonl", '{"a":1}\n"two"\n'],
		["application/json-seq", "\x1e1\n\x1e[2]\n"],
		[
			"text/event-stream",
			"event: add\nid: 7\nretry: 3000\ndata: one\ndata: two\n\ndata: x\n\ndata: \n\n",
		],
		["application/x-ndjson", '{"raw":true}\n'],
	]);
	await assert.rejects(send("application/jsonl", { a: 1 }), {
		name: "TypeError",
		message: 'a application/jsonl body must be an array: {"a":1}',
	});
	// Only data has lines: in another field, what follows a line break would be a field, or
	// an event, of its own.
	for (const [field, value] of [
		["event", "note\ndata: other"],
		["event", "note\r"],
		["id", "7\n\ndata: other"],
		["retry", "1\nid: 8"],
	] as const)
		await assert.rejects(
			send("text/event-stream", [{ data: "x", [field]: value }]),
			{
				name: "TypeError",
				message: `an event's ${field} cannot have a line break: ${JSON.stringify(value)}`,
			},
		);
	// undefined has no JSON, and is no event; null is a JSON value.
	for (const type of [
		"application/jsonl",
		"application/json-seq",
		"text/event-stream",
	])
		await assert.rejects(send(type, [undefined]), {
			name: "TypeError",
			message: `a value of a ${type} body cannot be undefined`,
		});
	// Nor has a function, or an object whose toJSON gives undefined, wherever JSON is written.
	const none = { toJSON: () => undefined };
	for (const [type, body] of [
		["application/jsonl", [() => 1]],
		["application/json-seq", [none]],
		["multipart/mixed", [none]],
		["multipart/form-data", { a: none }],
		["application/json", none],
	] as const)
		await assert.rejects(send(type, body), {
			name: "TypeError",
			message: /^a value of the request has no JSON text: (function|object)$/,
		});
	assert.equal(rec.requests.length, 4);
	await send("application/jsonl", [null]);
	assert.equal(await rec.request(4).text(), "null\n");
});

test("cookie parameters are sent in the cookie header", async () => {
	const rec = recorder();
	await client(rec).get("/c", {
		cookie: {
			session: "a b;c",
			n: 1,
			ids: [1, null, undefined, "x,y"],
			point: { x: 1, y: "a b", z: null },
			empty: [],
			skip: undefined,
			none: null,
		},
	});
	// The form style, exploded, OpenAPI's default for cookies, each part encoded.
	assert.equal(
		rec.request(0).headers.get("cookie"),
		"session=a%20b%3Bc; n=1; ids=1&ids=x%2Cy; x=1&y=a%20b",
	);
	await client(rec).get("/c", { cookie: { skip: undefined } });
	assert.equal(rec.request(1).headers.has("cookie"), false);
	await client(rec).get("/c", {
		cookie: { a: "1" },
		headers: { cookie: "b=2" },
	});
	assert.equal(
		rec.request(2).headers.get("cookie"),
		"b=2",
		"per-call headers win",
	);
});

test("a response without content-type is text", async () => {
	const rec = recorder(() => new Response(new TextEncoder().encode("bytes")));
	const res = await client(rec).get("/r");
	assert.equal(res.response.headers.get("content-type"), null);
	assert.equal(res.data, "bytes");
});

test("the global fetch is used when config.fetch is not given", async () => {
	const rec = recorder();
	const original = globalThis.fetch;
	onTestFinished(() => {
		globalThis.fetch = original;
	});
	globalThis.fetch = (input, init) => rec.fetch(new Request(input, init));
	await loose({ baseUrl: "https://api.test" }).get("/r");
	assert.equal(rec.request(0).url, "https://api.test/r");
});

test("204, 205, 304, HEAD and empty bodies give undefined", async () => {
	assert.equal((await client(recorder()).get("/r")).data, undefined);
	// fetch gives these statuses a null body; a content-type does not make one.
	for (const status of [205, 304]) {
		const rec = recorder(
			() =>
				new Response(null, {
					status,
					headers: { "content-type": "application/octet-stream" },
				}),
		);
		assert.equal((await client(rec).get("/r")).data, undefined, `${status}`);
	}
	const head = recorder(
		() =>
			new Response(null, {
				status: 200,
				headers: { "content-type": "application/json" },
			}),
	);
	const res = await client(head).head("/r");
	assert.equal(head.request(0).method, "HEAD");
	assert.equal(res.data, undefined);
	const empty = recorder(
		() =>
			new Response("", {
				status: 200,
				headers: { "content-type": "application/json" },
			}),
	);
	assert.equal((await client(empty).get("/r")).data, undefined);
});

test("HTTP errors do not throw", async () => {
	for (const status of [404, 500]) {
		const rec = recorder(
			() =>
				new Response('{"message":"no"}', {
					status,
					headers: { "content-type": "application/json" },
				}),
		);
		const res = await client(rec).get("/r");
		assert.equal(res.status, status);
		assert.deepEqual(res.data, { message: "no" });
	}
});

test("an error from config.headers rejects the call as it is, before fetch", async () => {
	const rec = recorder();
	const failure = new Error("no token");
	const api = client(rec, {
		headers: async () => {
			throw failure;
		},
	});
	await assert.rejects(api.get("/r"), (e) => e === failure);
	assert.equal(rec.requests.length, 0);
});

test("an error from config.fetch (a network failure) or onData rejects the call as it is", async () => {
	const failure = new TypeError("network down");
	const failing = loose({
		baseUrl: "https://api.test",
		fetch: async () => {
			throw failure;
		},
	});
	await assert.rejects(failing.get("/r"), (e) => e === failure);
	const invalid = new Error("does not match the schema");
	const api = client(recorder(), {
		onData: () => {
			throw invalid;
		},
	});
	await assert.rejects(api.get("/r"), (e) => e === invalid);
});

test("parseAs reads the body as asked", async () => {
	const respond = () =>
		new Response('{"a":1}', {
			headers: { "content-type": "application/octet-stream" },
		});
	const api = client(recorder(respond));
	assert.deepEqual((await api.get("/r", { parseAs: "json" })).data, { a: 1 });
	assert.equal((await api.get("/r", { parseAs: "text" })).data, '{"a":1}');
	const blob = (await api.get("/r", { parseAs: "blob" })).data;
	assert.ok(blob instanceof Blob);
	assert.equal(await blob.text(), '{"a":1}');
	const buffer = (await api.get("/r", { parseAs: "arrayBuffer" })).data;
	assert.ok(buffer instanceof ArrayBuffer);
	assert.equal(new TextDecoder().decode(buffer), '{"a":1}');
	const stream = (await api.get("/r", { parseAs: "stream" })).data;
	assert.ok(stream instanceof ReadableStream);
	assert.equal(await new Response(stream).text(), '{"a":1}');
});

test("parseAs json and stream on an empty body", async () => {
	const api = client(recorder());
	assert.equal((await api.get("/r", { parseAs: "json" })).data, undefined);
	assert.equal((await api.get("/r", { parseAs: "stream" })).data, null);
});

test("a fetch that wraps another sees the built request, and its response is read (the README's example)", async () => {
	const rec = recorder(
		() =>
			new Response('"ok"', { headers: { "content-type": "application/json" } }),
	);
	const token = "t";
	const api = client(rec, {
		fetch: (request) => {
			request.headers.set("authorization", `Bearer ${token}`); // keeps the other headers
			return rec.fetch(request);
		},
	});
	const res = await api.post("/b", {
		body: { a: 1 },
		header: { "x-trace": "1" },
	});
	assert.equal(res.data, "ok");
	const sent = rec.request(0);
	assert.equal(sent.headers.get("authorization"), "Bearer t");
	assert.equal(sent.headers.get("content-type"), "application/json");
	assert.equal(sent.headers.get("x-trace"), "1");
	assert.equal(await sent.text(), '{"a":1}');
});

test("a body that does not parse as its content-type says throws with the response", async () => {
	const api = client(
		recorder(
			() =>
				new Response("<html>bad gateway</html>", {
					status: 502,
					headers: { "content-type": "application/json" },
				}),
		),
	);
	await assert.rejects(api.get("/r"), (e: unknown) => {
		assert.ok(e instanceof ResponseBodyError);
		assert.equal(e.name, "ResponseBodyError");
		assert.equal(e.message, "response body is not valid JSON (status 502)");
		assert.ok(e.cause instanceof SyntaxError, "JSON.parse's error");
		assert.equal(e.response.status, 502);
		assert.equal(e.text, "<html>bad gateway</html>");
		return true;
	});
	const parseAs = client(recorder(() => new Response("nope", { status: 200 })));
	await assert.rejects(parseAs.get("/r", { parseAs: "json" }), (e: unknown) => {
		assert.ok(e instanceof ResponseBodyError);
		assert.equal(e.message, "response body is not valid JSON (status 200)");
		assert.ok(e.cause instanceof SyntaxError);
		assert.equal(e.response.status, 200);
		assert.equal(e.text, "nope");
		return true;
	});
});

test("onData runs for bodies that are empty too", async () => {
	const seen: unknown[] = [];
	const api = client(recorder(), {
		onData: (data: unknown, call: DataCall) => {
			seen.push([call.status, data]);
			return data;
		},
	});
	await api.delete("/r");
	assert.deepEqual(seen, [[204, undefined]]);
});

test("cookie parameters replace a cookie header from the config", async () => {
	const rec = recorder();
	await client(rec, { headers: { cookie: "from=config" } }).get("/c", {
		cookie: { a: "1" },
	});
	assert.equal(rec.request(0).headers.get("cookie"), "a=1");
});

test("onData sees every parsed body with its call and can replace or reject it", async () => {
	const rec = recorder(
		() =>
			new Response('{"id":"7"}', {
				status: 200,
				headers: { "content-type": "application/json" },
			}),
	);
	const seen: unknown[] = [];
	const api = client(rec, {
		onData: async (data: unknown, call: DataCall) => {
			seen.push({
				...call,
				response: call.response instanceof Response,
				request: call.request instanceof Request,
			});
			if (call.path === "/bad/{id}")
				throw new TypeError("does not match the schema");
			return { id: Number((data as { id: string }).id) };
		},
	});
	const res = await api.get("/users/{id}", {
		path: { id: 7 },
		parseAs: "json",
	});
	assert.deepEqual(res.data, { id: 7 });
	assert.deepEqual(seen, [
		{
			method: "get",
			path: "/users/{id}",
			status: 200,
			parseAs: "json",
			response: true,
			request: true,
		},
	]);
	await assert.rejects(
		api.get("/bad/{id}", { path: { id: 1 } }),
		/does not match the schema/,
	);
	assert.equal((seen[1] as { parseAs?: string }).parseAs, undefined);
});

test("the signal is passed to fetch", async () => {
	const rec = recorder();
	const controller = new AbortController();
	await client(rec).get("/r", { signal: controller.signal });
	controller.abort();
	assert.equal(rec.request(0).signal.aborted, true);
});

test("fetch's own options pass through, per client and per call; the call's win", async () => {
	const rec = recorder();
	const api = client(rec, {
		credentials: "include",
		cache: "no-store",
		redirect: "manual",
	});
	await api.get("/r", { cache: "reload", keepalive: true });
	const sent = rec.request(0);
	assert.equal(sent.credentials, "include");
	assert.equal(sent.cache, "reload");
	assert.equal(sent.redirect, "manual");
	assert.equal(sent.keepalive, true);
});

test("an option left undefined for a call keeps the client's", async () => {
	const rec = recorder();
	// JavaScript callers can pass undefined, which exactOptionalPropertyTypes rejects.
	const init: Record<string, unknown> = { credentials: undefined };
	await client(rec, { credentials: "include" }).get("/r", init as LooseInit);
	assert.equal(rec.request(0).credentials, "include");
});

test("the client's signal aborts its calls", async () => {
	const rec = recorder();
	const controller = new AbortController();
	await client(rec, { signal: controller.signal }).get("/r");
	controller.abort();
	assert.equal(rec.request(0).signal.aborted, true);
});

test("method, headers and body come from the call, not from fetch options", async () => {
	const rec = recorder();
	const api = client(rec, {
		body: "x",
		method: "PUT",
	} as Partial<ClientConfig>);
	await api.get("/r", { method: "DELETE", body: undefined } as LooseInit);
	const sent = rec.request(0);
	assert.equal(sent.method, "GET");
	assert.equal(sent.body, null);
});
