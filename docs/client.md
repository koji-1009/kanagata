# Client

```ts
const api = createClient<paths>({
	baseUrl: "https://api.example.com",
	fetch: (request) => {
		request.headers.set("authorization", `Bearer ${token}`); // keeps the other headers
		return fetch(request);
	},
});

await api.put("/files/{name}", {
	path: { name: "a.png" },
	body: file,
	contentType: "image/png",
});

const events = await api.get("/events", { parseAs: "stream" }); // events.data: ReadableStream | null
```

`api.get`, `api.post`, … (one per HTTP method of the Path Item, `query` included, but `trace`, which fetch rejects; the declarations still type trace operations) take the path template and an object of options, which is optional when nothing in it is required. A required body cannot be `undefined`, even when its schema admits any value. A union of path templates takes options that hold what every one of them needs; operations that declare different styles cannot share a call (see [Styles](#styles)).

A method of `additionalOperations` (3.2) is called through `api.request`, named as the document writes it, which is how it is sent: `api.request("COPY", "/files/{name}", { path: { name: "a.png" } })`. fetch rejects CONNECT, TRACE and TRACK, and sends DELETE, GET, HEAD, OPTIONS, POST and PUT in upper case whatever their case (`Post` as POST), so `request` does not take them.

## Config (`createClient`)

| Key            | Meaning                                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseUrl`      | absolute (`https://api.example.com/v1`) or relative (`/api`, `""`); see [Details](#details)                                                                                     |
| `fetch`        | `(request) => Promise<Response>` in place of the global `fetch`; wrap it for auth, retries, logging, tests                                                                      |
| `headers`      | an object, or a function (sync or async) called on every request                                                                                                                |
| `arrayFormat`  | arrays in queries and URL-encoded bodies without a [style](#styles): `repeat` (default), `brackets`, `comma`, `space`, `pipe`                                                   |
| `objectFormat` | objects in queries and URL-encoded bodies without a [style](#styles): `form`, `deepObject`, `json`; left out, `form` in a query and `json` in a body, as OpenAPI's defaults say |
| `onData`       | `(data, call) => value` (sync or async): receives every parsed body; return the value to use, or throw                                                                          |
| fetch options  | `credentials`, `cache`, `mode`, `redirect`, `keepalive`, `signal`, …                                                                                                            |

## Call options

| Key                                 | Meaning                                                                                                                     |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `baseUrl`                           | required for an operation that declares `servers`: where it is served, in place of the config's                             |
| `path`, `query`, `header`, `cookie` | the parameters the operation declares                                                                                       |
| `querystring`                       | the operation's `in: querystring` parameter (3.2), the whole query; see [Details](#details)                                 |
| `body`, `contentType`               | the request body and which of the operation's media types it is                                                             |
| `style`                             | the styles the operation declares, as its type says; required for each location given that declares any ([Styles](#styles)) |
| `parseAs`                           | `json`, `text`, `blob`, `arrayBuffer` or `stream`: read the response this way                                               |
| `headers`                           | headers for this call                                                                                                       |
| `arrayFormat`, `objectFormat`       | override the client's, for parameters and fields without a style                                                            |
| fetch options                       | as in the config; a call's win. The client sets `method`, `headers` and `body` itself                                       |

## Result

`{ status, data, response }`, a union over the statuses fetch returns (0, and 200 to 999: the Fetch Standard's, but 1xx, which fetch does not return): each status the operation documents, the statuses of each range (`4XX`) it does not document on their own, and `default`'s, the statuses nothing else covers. Without `default`, the statuses the operation does not document are a result too, with `data: unknown`. `ResultOf<paths, "get", "/users/{id}">` is its type for `api.get("/users/{id}", …)`, `ResultOf<paths, "COPY", "/files/{name}">` for `api.request("COPY", "/files/{name}", …)`, and `ResultOf<paths, "get", "/users/{id}", "text">` with `parseAs: "text"`. `Result<Operation, ParseAs, Method>` is the same by operation; without the method, a HEAD result keeps the declared body.

- **`data`** is parsed by the response's content-type: JSON (`application/json`, `text/json`, `+json`), text, `Blob` for binary types, or the array of the values of a sequential media type (see [Bodies](#bodies)). An empty body gives `undefined`. fetch gives HEAD responses, 204, 205 and 304, and an opaque response (status 0: `mode: "no-cors"`, or a redirect with `redirect: "manual"` in a browser) no body, so their `data` is typed `undefined` whatever the document declares, within a range or `default` too. A status that declares `content` but sends none also gives `undefined`; check for it in `onData`.
  - The content-type the server sends decides, not the document: content typed by a wildcard (`*/*`) is typed by its schema but read as whatever arrives, and a response without a content-type is text (`parseAs: "blob"` keeps its bytes).
  - `data` is read once the whole body has arrived, the values of a sequential media type too; for a stream that stays open (`text/event-stream`), use `parseAs: "stream"`.
- **`parseAs`** reads the body its way for one call and types `data` to match: `text` a string, `blob` a `Blob`, `arrayBuffer` an `ArrayBuffer`, `stream` the body (`null` when there is none), `json` the parsed JSON (`undefined` when empty), typed by the schemas of JSON and wildcard media types and `unknown` for the others, and for a wildcard's bytes (typed `Blob`; see [Bytes](types.md#bytes)), which JSON is not.
- **Narrowing:** compare `status` with `===` or `!==` (or `switch` on it); each leaves the statuses that can match. With 200 and `default` documented, `data` is `{ id }` after `res.status === 200` and `default`'s body after `res.status === 201`.
- **Success:** the result has no `ok`. fetch's `res.response.ok` is `true` for any 2xx, which is not what the document calls a success: a 2xx it does not list is undocumented or `default`'s (often an error body), so comparing `status` is what narrows `data`.
- **Undocumented statuses:** a document need not list every status a server answers with. Without `default`, the others are typed `data: unknown`: with 200 and 404 documented, a gateway's 502 is in the `else` of `if (res.status === 404)`, and so is an undocumented 201. Compare `status` to read a documented body; `default` or `2XX` in the document types the others. An operation that documents no responses has only these.
- **Redirects:** fetch follows a redirect (301, 302, 303, 307, 308) unless `redirect` says otherwise, so what arrives is the target's response, which the operation does not document unless it lists that status: an operation that documents only 302 gives `data: unknown` for the 200 that arrives.
- **Response headers** are typed in the declarations (`responses[200].headers`); read them from `res.response.headers`.

## Wrapping a call

`PathsOf<paths, "get">` (the path templates with that method), `ArgsOf<paths, "get", Path, ParseAs>` (the arguments after the path) and `ResultOf` type a function that wraps a call, with no assertion. TypeScript cannot infer `parseAs` through the spread, so the call names its type arguments:

```ts
import type { ArgsOf, ParseAs, PathsOf, ResultOf } from "kanagata/client";

async function get<
	Path extends PathsOf<paths, "get">,
	A extends ParseAs | undefined = undefined,
>(
	path: Path,
	...args: ArgsOf<paths, "get", Path, A>
): Promise<ResultOf<paths, "get", Path, A>> {
	const res = await api.get<Path, A>(path, ...args);
	log(path, res.status);
	return res;
}
```

For `api.request`, the method takes the place of `"get"`: `ArgsOf<paths, "COPY", Path>`.

`StatusResult<R, S>` and `NotStatusResult<R, S>` are the results `if (res.status === S)` and `if (res.status !== S)` leave, for `S` a status or a union of them (`200` when left out). A range's, `default`'s or the undocumented statuses' result is one member for all its statuses, so `Extract<R, { status: 201 }>` misses it; these keep it, with only the statuses on their side: `StatusResult<R, 201>` is `default`'s body where `default` covers 201. A wrapper that throws the others returns its `data`:

```ts
import type { ArgsOf, PathsOf, ResultOf, StatusResult } from "kanagata/client";

async function get200<Path extends PathsOf<paths, "get">>(
	path: Path,
	...args: ArgsOf<paths, "get", Path>
): Promise<StatusResult<ResultOf<paths, "get", Path>>["data"]> {
	const res = await api.get(path, ...args);
	if (res.status !== 200) throw res; // NotStatusResult<ResultOf<paths, "get", Path>>
	return res.data;
}
```

## Styles

The client serializes a parameter or form field by OpenAPI's defaults (see [Details](#details)). It has no document at run time, so where an operation declares another `style`, `explode` or `allowReserved`, or a form field another content type, its type says which (see [Generated types](types.md#styles)), and the call names it under `style`, which is then required where the call passes those parameters or that body:

```ts
await stripe.get("/v1/customers", {
	query: { created: { gte: 1700000000 }, expand: ["data.default_source"] },
	style: { query: "deepObject" },
});
await openai.get("/vaults", {
	// status, an array without a declared style, is sent as OpenAPI's default: status=a&status=b
	query: { metadata: { team: "a" }, status: ["active", "archived"] },
	style: { query: { metadata: "deepObject" } },
});
await stripe.post("/v1/customers", {
	contentType: "application/x-www-form-urlencoded",
	body: { metadata: { team: "a" } },
	style: { body: "deepObject" },
});
```

- `style` has a key for each location that declares one (`path`, `query`, `querystring`, `header`, `cookie`), and `body` for a form body's fields. A location's value is one style for every parameter in it, or the styles by name; the editor offers what the type requires. A call names a location's styles when it passes that location (path parameters are always passed), all of them, whichever of its parameters it passes; a location it leaves out sends nothing, so its styles may be left out too: `await stripe.get("/v1/customers")` takes no `style`.
- A style is named as the type writes it: the style, `-exploded` or `-unexploded` where `explode` is not its default (true for `form` and `cookie`, false for the others), and `+reserved` for `allowReserved`: `deepObject`, `form-unexploded`, `spaceDelimited`, `label-exploded`, `form+reserved`.
- A named style is written as OpenAPI's style table writes it, each part percent-encoded:
  - `form`: exploded, `ids=a&ids=b` and `R=100&G=200`; otherwise `ids=a,b` and `color=R,100,G,200`. `spaceDelimited` and `pipeDelimited` join so with `%20` and `%7C`.
  - `deepObject`: `color%5BR%5D=100&color%5BG%5D=200`. OpenAPI defines it for an object of scalars only; kanagata writes a nested object `a%5Bb%5D%5Bc%5D=1` and an array by index, `expand%5B0%5D=a&expand%5B1%5D=b` and `items%5B0%5D%5Bprice%5D=p`, as Stripe reads them. A scalar is `name=value`.
  - `simple` (path, header): `a,b`, `R,100,G,200`, exploded `R=100,G=200`. `label`: `.a,b`, `.R,100,G,200`, exploded `.a.b`, `.R=100.G=200`. `matrix`: `;color=a,b`, `;color=R,100,G,200`, exploded `;color=a;color=b`, `;R=100;G=200`, and `;color` for an empty string. Header values are not percent-encoded.
  - `cookie` (3.2): `color=a,b`, exploded `color=a; color=b` and `R=100; G=200`, with nothing percent-encoded, as OpenAPI 3.2 says. A cookie in the `form` style is written as in a query, its pairs joined with `&`.
  - `+reserved` (`allowReserved`) keeps reserved characters and percent-encoded triples as they are, and still encodes the ones the syntax around them needs: in a query (a path's own too) or form `#`, `[`, `]`, `&`, `=` and `+`; in a path `/`, `?`, `#`, `[` and `]`.
  - A value in an array or object is text: a `Date` its ISO string, an object or array JSON. Undefined and null are left out, and so is an empty array or object. A `Blob` is a TypeError.
- In a `multipart/form-data` body (3.1, 3.2), a field's style makes its pairs, each a field, not percent-encoded: `{ tags: "form-unexploded" }` sends `tags` as `a,b`, and `deepObject` sends `meta[k]`. A `Blob` is a file whatever the style.
- A form field's content type (any multipart type, and URL-encoded) is named as its type writes it, one of those its Encoding Object declares: `{ body: { sdp: "application/sdp" } }`. Under a JSON type (`application/json`, `text/json`, `+json`, with parameters or not) the value is sent as its JSON text, a string too (`"a"`); under any other, the value the call passes, the text of that type (`"<a/>"` for `application/xml`; a `Date` its ISO string, a number or boolean its text, an object or array JSON). An array is each item so, the field repeated, whatever `arrayFormat` says. In multipart each such part carries that `Content-Type`, so the body is written by the client as above; a `Blob` is a file with its own type, also in a field that may be text or a file, where the type named is the text's. Undefined and null are left out.
- A `querystring` that is a form (3.2) names its fields' styles and content types under `querystring`, as a URL-encoded body does under `body`, and its fields are written the same: `{ querystring: { filter: "deepObject", where: "application/xml" } }`.
- A multipart body that is an array (3.2) names its parts' content types by position, as its type writes them: `{ body: { prefixEncoding: [null, "text/html"], itemEncoding: "text/css" } }`. A part at a position of `prefixEncoding` is sent in that entry's type, `null` naming none (OpenAPI's default, as below), and a part past them in `itemEncoding`'s: under a JSON type its JSON text, a string too; under any other, the value the call passes, its text (a number or boolean its text, a `Date` its ISO string). A part is one value: an array is one part, its JSON text, and `null` the text `null`; a `Blob` keeps its own type, and an `undefined` part is a TypeError.
- A named style wins over `arrayFormat` and `objectFormat`, which apply to the parameters and fields without one. The type requires the style the document declares, so a server that reads a parameter otherwise than its document says cannot be reached by naming another.
- A union of path templates takes one `style`, sent whichever path is called, so the operations in it must declare the same styles; otherwise no call types (`never`), and each path is called on its own.

## Details

- **baseUrl:** a relative one resolves on every call as fetch resolves it: against the page's base URL, or the worker's location. Where there is neither (Node), it throws a TypeError. So does a URL without an origin, such as `localhost:3000/api` (a URL of the scheme `localhost:`) or a `file:` URL: write its scheme (`http://localhost:3000/api`). So does one with credentials (`https://user:pass@api.example.com`), which fetch rejects: send them in a header. `""` is the origin of the page's base URL. Its own query is kept, before the call's. A path's own query (OpenAI's `/responses?beta=true`) goes after the base's and before the call's `query` and `querystring`, the path parameters in it (`/export?filename={filename}`) filled in. A path's fragment (Box's `/files/{file_id}#add_shared_link`), which tells operations on one URL apart, is not sent. An operation that declares `servers` (or whose path item does) is not served by the document's servers, so its call names where it is as `baseUrl`: one of its servers, which the editor offers, or any other URL that serves it in this deployment (GitHub Enterprise Server, a proxy, a mock, or the origin of an `upload_url` read at run time). Its servers are where the document says it is served, not the only URLs that serve it, so the type takes any string. The path is appended to the base's path, not resolved against it, as OpenAPI builds the URL (`https://api.example.com/v1` and `/users` are `https://api.example.com/v1/users`); two conventions OpenAPI does not state keep that URL well formed: a trailing slash of the base is dropped first (`/v1/` is `/v1`, not `/v1//users`), and the path goes before the base's query. Other operations take the config's and cannot be given one. The document's own `servers` are not read: `baseUrl` names where this client sends, which they do not limit.
- **Headers:** the config's `headers`, then the call's header parameters, then its cookie parameters, then its `headers`; a later one replaces an earlier one of the same name. Cookie parameters go in the `cookie` header, which browsers do not let fetch set. A `Date` is sent as its ISO string.
- **content-type** comes from the body, never from the config's `headers` (with or without a body); one in the call's `headers` replaces it, except for a multipart body made from an object or a `FormData`, which needs its boundary.
- <a id="bodies"></a>**Request bodies:** a value is sent as JSON (strings included), URL-encoded, as `FormData`, or as the values of a sequential media type, by its media type; text and binary bodies as they are. A call whose `body` is left out or `undefined` (an optional `requestBody`) sends no body and no content-type, whatever the method.
  - An array body may be readonly (`as const`): the client only reads it.
  - A value to send as JSON that has no JSON text (a function, or an object whose `toJSON` gives `undefined`) is a TypeError, in a body, a part or a parameter.
  - `contentType` may be left out for `application/json` (which is then sent) and for a `FormData` or `URLSearchParams`, with or without media type parameters. Other JSON types (`text/json`, `application/merge-patch+json`) must be named. A named `contentType` is sent as written, parameters included (`text/plain; charset=utf-8`); the media type is read without them and in any case.
  - A binary body is a `Blob`, `ArrayBuffer`, typed array or `ReadableStream`.
  - A range (`*/*`, `application/*`, `text/*`) names no media type, so it sends none of its own: a string, `Blob` or other raw body is sent with its own content-type, and any other value as JSON with `application/json`, each where the range covers that type. Where it does not (`text/*` for a value, `application/*` for an `image/png` Blob), the body is sent without a content-type, since one the range does not cover would name a representation the operation does not take; a `FormData`, whose content-type carries its boundary, throws a TypeError there instead. Every type `application/*+json` covers is JSON, so a string is sent as its JSON text under it too.
  - `contentType` may name a media type a range covers, which is then sent: `image/png` for `image/*`, `text/csv` for `text/*`, `application/merge-patch+json` for `application/*+json`. Under `*/*`, `application/*` and `text/*` it takes a raw body (string, `Blob`, …), since a value is encoded by the media type named (JSON, a form). A string is still a JSON value where the type named is JSON, sent as its JSON text (above): JSON text already encoded goes as a `Blob` (`new Blob([text])`). The types take any string as such a `contentType`, also one the operation names as a media type of its own with another schema (`application/json` beside `application/*`): TypeScript has no type for a string but some, so the body is then checked against the range's schema, not that media type's.
  - A URL-encoded or `multipart/form-data` value that is not a raw body must be an object; otherwise a TypeError. A `Blob` cannot be URL-encoded, in a body or a query; that is a TypeError too.
  - Multipart fields without a [style](#styles): an array repeats the field, a `Blob` is a file (a `File` keeps its name, another `Blob` is named `blob`, as `FormData` names it; both keep their type), a `Date` its ISO string, a number or boolean its text (a part without a content-type, which is `text/plain`), another object, or an array in an array, JSON with `Content-Type: application/json`, OpenAPI's default for an object; undefined and null are left out, in an array too. A default its value does not show is not followed: a field without `type` (3.1, 3.2) or a string with `contentEncoding` (3.0: `format: byte`) is `application/octet-stream` by default, with `Content-Transfer-Encoding` for the encoding, and is sent by its value as here; pass a `Blob` for bytes. A `FormData` cannot give a field a content-type, so a body with such a part is written by the client as fetch writes a `FormData` (the HTML standard's multipart/form-data encoding: names and text values with CRLF line breaks, `"`, CR and LF in names and filenames percent-encoded, a `File` without a name sent without a filename, a file without a type as `application/octet-stream`), with its own boundary; this departs from the HTML standard's rule for browsers, which give a field no content-type, as RFC 7578 permits. A body without one is a `FormData`, which fetch writes. Another multipart type (`multipart/mixed`, `multipart/related`) gets the same named parts from an object, under its `contentType` as written, parameters included (`multipart/related; type="application/json"`), with the boundary added; from an array, its items are the parts in order, unnamed, as OpenAPI 3.2 maps them: a `Blob` with its type (`application/octet-stream` without one), a string, number, boolean or `Date` as `text/plain`, anything else as JSON (`application/json`), as OpenAPI's defaults say. An `undefined` item is a TypeError.
  - A sequential media type (JSON Lines, NDJSON, JSON text sequences, `text/event-stream`; see [Generated types](types.md#content-by-media-type)) takes an array of its values, sent in order: a JSON line each (`application/jsonl`, `application/x-ndjson`), a record separator and JSON text each (`+json-seq`), or an event each from its fields (`event`, `id`, `retry`, then `data`, a `data:` line for each of its lines; a line break in another field, which would begin a field or event of its own, is a TypeError). An `undefined` value in the array is a TypeError, and so is any body but an array; a raw body is sent as it is. A response of one is read so: its values in order, JSON parsed, server-sent events as the HTML standard parses them (`{ data, event?, id?, retry? }`, comments and other fields ignored, the last `id` holding for the events after it), and a multipart response's parts by position, each by its content-type (JSON parsed, text a string, anything else a `Blob`; `text/plain` without one). A multipart response without a boundary, that ends before its closing one, or with a part without a blank line after its headers (a part without a body still has one), is a TypeError.
  - A raw body (string, `Blob`, `URLSearchParams`, …) is sent as it is for form media types too.
- **Parameters:** without a [style](#styles), as follows. The delimiters `[`, `]` and `|` are percent-encoded, as OpenAPI 3.1 and 3.2 require and as RFC 3986, which does not allow them in a query, asks of 3.0 (`filter%5Bname%5D=n`, `ids=1%7C2`). An object or array inside an array is JSON, in every `arrayFormat`. A query object is its own properties by default (`style: form`, `explode: true`, OpenAPI's default for a query): `{ R: 100, G: 200 }` is `R=100&G=200`, an object or array in it JSON; `objectFormat: "deepObject"` names them in brackets (`color%5BR%5D=100`), and `json` sends the object as JSON. In a URL-encoded body, which OpenAPI encodes by each property's content type, an object property is JSON (`application/json`) by default; `form` and `deepObject` name its properties as in a query. Path and header parameters take the same values: arrays `1,2`, objects `x,1,y,2` (`style: simple`). A cookie parameter is `style: form` with `explode: true`, OpenAPI's default for a cookie: an array repeats the name (`ids=1&ids=2`) and an object is its properties (`x=1&y=2`), each value percent-encoded; parameters are joined with `; `. Undefined and null are left out, and so is an empty array. A parameter defined by `content` with a media type other than `application/x-www-form-urlencoded` is typed `string`, the text its media type serializes to, which is sent as any string is: as it is in a header, percent-encoded in the URL and in a cookie ([Generated types](types.md)). A missing path parameter, or one of `""`, `.` or `..` (the URL would reach another endpoint; with `+reserved`, `%2e` is a dot too), throws `PathParameterError` before anything is sent; see Errors. In a path's own query, where they change nothing, `""`, `.` and `..` are values like any other.
- **`querystring`** is the whole query, after any other: for `application/x-www-form-urlencoded` an object, encoded as a URL-encoded body is (`foo=a%20%2B%20b&bar=true`), so an object property is JSON by default, not its own properties as in `query`, and a field whose Encoding Object declares a style or content type is sent in the one the call names ([Styles](#styles)); for any other media type the text that media type serializes to (`JSON.stringify(value)` for JSON), percent-encoded as one value (`%7B%22n%22%3A1%7D`), as OpenAPI 3.2's examples show.
- **Errors:** HTTP error statuses never throw; network failures are fetch's own errors. A path parameter the URL cannot carry throws `PathParameterError`, a `TypeError` with `parameter` (its name) and `value`, before `config.fetch` is called; a server passing on a client's value can answer 404 for it (`e instanceof PathParameterError`), apart from fetch's network errors, which are `TypeError`s too. A body that is not valid JSON where its content-type or `parseAs: "json"` says JSON (HTML sent as JSON) throws `ResponseBodyError`, which carries the response and the text. An error thrown by `config.headers`, `config.fetch` or `onData` rejects the call as it is. The client's own errors are named as their classes (`e.name` is `"PathParameterError"`, `"ResponseBodyError"`), so logs tell them apart.
- **`config.fetch`** receives the built `Request`; what it returns is read. A request body can be sent once, so a retrying wrapper sends a `request.clone()` taken before the first attempt.
- **`onData`'s `call`** has `method` (the function's name, `get`, or the method given to `request`, `COPY`), `path` (the template, `/users/{id}`), `status`, `parseAs`, `request` and `response`. Plug a zod or valibot schema in here; `data` stays typed by the OpenAPI schema.

## Owning the client

`kanagata init -o src/api/client.ts` copies the client's source (one TypeScript file, no imports, stamped with the kanagata version) into your project; import it from there instead of `kanagata/client` and edit it as you like. After upgrading kanagata, refresh it with `kanagata init -o src/api/client.ts --force` and reapply your edits: the generated types follow the media type rules of the client of the same version.
