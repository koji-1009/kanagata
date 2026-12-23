# Changelog

## Unreleased

### Added

- Read the `encoding` of an `in: querystring` parameter (3.2) that is a form, as that of a URL-encoded body: its fields' styles and content types are in the operation's type, and the call names them under `style.querystring` ([#174](https://github.com/koji-1009/kanagata/pull/174))

### Fixed

- YAML: read aliases without searching the document for the node each names, which took 23 s for 10,000 of them ([#166](https://github.com/koji-1009/kanagata/pull/166))
- YAML: report an alias that names no node before it as such, not as one inside the node it names ([#166](https://github.com/koji-1009/kanagata/pull/166))
- YAML: read a flow mapping's key without a value (`{ id, name }`) as `null`, and report a mapping or sequence as a key, instead of crashing ([#166](https://github.com/koji-1009/kanagata/pull/166))
- YAML: read an alias as a key as the text of the node it names, not as `*name` ([#166](https://github.com/koji-1009/kanagata/pull/166))
- YAML: report `200` and `"200"` in one mapping as a repeated key, and read `1` and `1.0` as two keys ([#166](https://github.com/koji-1009/kanagata/pull/166))
- YAML: read a document that declares `%YAML 1.1` as YAML 1.2, as YAML 1.2 says, so `on` and `2020-01-01` are strings there too ([#166](https://github.com/koji-1009/kanagata/pull/166))
- YAML: warn of a tag or directive that is not read (`!include`), and read a value tagged `!!binary`, `!!timestamp` or `!!set` as it is written, not as another value or with a crash ([#166](https://github.com/koji-1009/kanagata/pull/166))
- YAML: read an integer tagged `!!float` (`!!float 5`) as the number, not as a string ([#166](https://github.com/koji-1009/kanagata/pull/166))
- YAML: read a JSON number past the range of a double (`1e400`) as in JSON instead of reporting it ([#166](https://github.com/koji-1009/kanagata/pull/166))
- Find the `$anchor`s and `$id`s in the `default` response, and in any response, parameter, request body, header, callback, path item or media type named as a keyword whose value is data (`default`, `example`, `examples`, `const`, `enum`) ([#167](https://github.com/koji-1009/kanagata/pull/167))
- Write out a schema whose `$dynamicRef` reaches another `$dynamicAnchor` from where it is used also where it is in a property with such a name ([#167](https://github.com/koji-1009/kanagata/pull/167))
- Read a count of `.` or of a negated class in a `pattern` as any text, not as a template for each number of times: `^.{1,2048}$` took seconds, and a few of them all memory ([#168](https://github.com/koji-1009/kanagata/pull/168))
- Go through the type of an array's items once, not for each item up to `maxItems`, which took 5 s for 9999 port numbers ([#168](https://github.com/koji-1009/kanagata/pull/168))
- Take a `Blob` for a file of a form whose schema names it in an `allOf`, `anyOf` or `oneOf` member, a `then`, `else` or dependent schema, or next to a `$ref`, where its encoding's `contentType` had made it a string ([#169](https://github.com/koji-1009/kanagata/pull/169))
- Read the fields of a form in another file in that file, instead of crashing or reading them in the document ([#169](https://github.com/koji-1009/kanagata/pull/169))
- Report a form whose schema, or a field's, refers only to itself, instead of looping ([#169](https://github.com/koji-1009/kanagata/pull/169))
- Name the `contentType` of a form's array field, and of a multipart array's parts, wherever it is not the default of each item or part: with `prefixItems`, an `allOf`, or an array or another value ([#169](https://github.com/koji-1009/kanagata/pull/169))
- CLI: report `-o` without a path before another option (`-o --check`) instead of writing a file named after the option ([#170](https://github.com/koji-1009/kanagata/pull/170))
- Client: send the query of a call whose path has a fragment (`/files/{id}#add_shared_link`), which had taken the query in and is now left out of the URL ([#171](https://github.com/koji-1009/kanagata/pull/171))
- Client: fill in the path parameters in a path's own query (`/export?filename={filename}`), which were sent as written ([#171](https://github.com/koji-1009/kanagata/pull/171))
- Client: throw `PathParameterError` for a missing path parameter named `constructor`, `toString` or another property every object has, instead of sending that property's text ([#171](https://github.com/koji-1009/kanagata/pull/171))
- Client: read a multipart response whose content-type has a space after the boundary (`boundary=abc ; charset=utf-8`), instead of throwing ([#172](https://github.com/koji-1009/kanagata/pull/172))
- Client: throw a TypeError for a line break in the `event`, `id` or `retry` of a server-sent event in a request body, which was sent as another field or event ([#172](https://github.com/koji-1009/kanagata/pull/172))
- Client: throw a TypeError for an `undefined` value in a JSON Lines, NDJSON or JSON text sequence body, which was sent as the line `undefined` ([#172](https://github.com/koji-1009/kanagata/pull/172))
- Client: take a media type that `application/*+json` covers (`application/merge-patch+json`) as the `contentType` of a body declared by that range, and send a `Blob` of such a type with it ([#173](https://github.com/koji-1009/kanagata/pull/173))
- Take any media type that `application/*+json` covers for a form field whose encoding's `contentType` is that range, which was to be named, and sent, as written ([#173](https://github.com/koji-1009/kanagata/pull/173))
- Read `text/json` as JSON, as the WHATWG MIME Sniffing standard does: content of that type is its schema, parsed in a response and sent as JSON text in a request, where it was the text, a `string`; code that parses or writes that text itself passes the value now. The type of `text/…+json` content, which the client parsed already, is its schema too ([#175](https://github.com/koji-1009/kanagata/pull/175))
- Client: read a multipart response's `boundary` as RFC 9110 writes parameters: not inside another, quoted one (`start-info="…; boundary=z"`), and with its `\` escapes ([#176](https://github.com/koji-1009/kanagata/pull/176))
- Client: read a `contentType` with a `*` in its parameters (`application/json; profile="*"`) as the media type it is, not as a range, which left out its content-type or its parameters ([#176](https://github.com/koji-1009/kanagata/pull/176))
- Client: throw a TypeError for a value to send as JSON that has no JSON text (a function, or an object whose `toJSON` gives `undefined`), which was sent as `undefined` or as an empty body ([#176](https://github.com/koji-1009/kanagata/pull/176))
- Client: fill in a path parameter whose name has a `?` (`/files/{id?}`), which was read as the start of the path's query ([#176](https://github.com/koji-1009/kanagata/pull/176))
- Client: take a media type that `*/*+xml` covers (`application/soap+xml`) for a body, and those of a range written in another case (`Application/*+JSON`, `Image/*`) in lower case ([#176](https://github.com/koji-1009/kanagata/pull/176))
- Client: send a string body named `application/*+json` as its JSON text (`"hi"`), as under any JSON type, not as it is (`hi`), which is not JSON; code that passes JSON text already encoded passes the value, or a `Blob` of the text, now ([#176](https://github.com/koji-1009/kanagata/pull/176))
- Take parameters (`application/merge-patch+json; charset=utf-8`) for a form field whose encoding's `contentType` is a range of a suffix ([#176](https://github.com/koji-1009/kanagata/pull/176))
- Find the `$anchor`s and `$id`s in what a `$ref` reaches under a key such as `default` of another file (`responses.yaml#/default`) ([#178](https://github.com/koji-1009/kanagata/pull/178))
- Read a schema once, however many ways references reach it, to tell a form's or a parameter's style and whether it names arrays, which took twice as long for each level of shared `allOf` ancestors, and still does where each way leads `$dynamicRef`s to other schemas ([#179](https://github.com/koji-1009/kanagata/pull/179), [#187](https://github.com/koji-1009/kanagata/pull/187))
- Meet the items of two long arrays once, not for each item, which took a minute for an `allOf` of 1000 and 900 port numbers; where a component refers to itself in such arrays, the items written out by position are narrowed alike now, not only the first ([#179](https://github.com/koji-1009/kanagata/pull/179))
- Count the strings of a `pattern`'s parts together before writing them out, which ran out of memory for `^(a?a?){6}(a?a?){6}$` ([#179](https://github.com/koji-1009/kanagata/pull/179))
- Leave out the `contentType` of a form's field or part also where only an `if`, a `$dynamicRef` or `unevaluatedItems` says it is a file, whose type is a `Blob`: the `Blob`'s own type is sent ([#180](https://github.com/koji-1009/kanagata/pull/180))
- Read a form's fields that are `$dynamicRef`s in their dynamic scope, as their types are, to tell whether they are scalars and what their default content type is ([#180](https://github.com/koji-1009/kanagata/pull/180))
- Type a file whose `type: string` is beside, not in, the schema that says it is one (in an `allOf` or `anyOf` member) as `Blob`, not `string & Blob`, which no value is ([#181](https://github.com/koji-1009/kanagata/pull/181))
- Type a part or body that refers to a schema with a file in its `if`, `then`, `else` or a dependent schema, or in a schema that is both a field of the form and applied to it, or that is in another file and has a name already, as `Blob` there, not as the schema's named type, which has text. A schema in another file that only such parts and bodies refer to has no named type any more, so code that imports it takes the type from the operation ([#182](https://github.com/koji-1009/kanagata/pull/182))
- Name the `contentType` of a form's field, or of a multipart array's part, that may be a file or something else (`anyOf: [{ type: string }, { type: string, contentMediaType: image/png }]`), which was left out, so that its text was sent as `text/plain`. A `Blob` is still sent in its own type, but a call that passes one there names the `contentType` too now, and is a type error until it does ([#183](https://github.com/koji-1009/kanagata/pull/183))
- Name the `contentType` of a file in a URL-encoded body, which is text there, where it is JSON: it was left out, and the text not sent as JSON ([#183](https://github.com/koji-1009/kanagata/pull/183))
- Name the `contentType` of a multipart array's part that may be null (`type: [string, "null"]` under `text/plain`), which is sent as JSON where none is named ([#183](https://github.com/koji-1009/kanagata/pull/183))
- Leave out the `contentType` of a form's field that is only null, and of a position past a multipart array's end, where there is no value to send in it ([#183](https://github.com/koji-1009/kanagata/pull/183))
- Client: take a `null` in an array field whose `contentType` is named, which was a type error; it is left out, as in any array of a form ([#183](https://github.com/koji-1009/kanagata/pull/183))
- Leave out the `contentType` or `style` of a form's field or part also where only its type shows that there is none to name: a file, a scalar, or a value the `contentType` is the default for, in an `allOf` or `oneOf` with a named type, in a form beside a named one, or in an object or array schema without `type` ([#184](https://github.com/koji-1009/kanagata/pull/184))
- Keep the kinds of value that only some members of a `oneOf` or `anyOf` name where object or array keywords are beside them: `{ properties: { a: { type: string } }, anyOf: [{ type: string }, { required: [a] }] }` left the string out, and two such `anyOf` in an `allOf` were `never`; with `--loose-nullable`, `null` is one of them where a member has `nullable: true` ([#185](https://github.com/koji-1009/kanagata/pull/185))
- Read a schema once, however many ways references reach it, to tell the kinds of value that a schema with object or array keywords is of, which took twice as long for each level of shared `allOf` ancestors ([#185](https://github.com/koji-1009/kanagata/pull/185))
- Keep the values of other kinds than objects (`null`, a string) of a `oneOf` or `anyOf` member with `additionalProperties: false`, and of a `oneOf` member that only requires keys, which were left out where another member names a key: `{ type: [object, "null"], oneOf: [{ required: [a] }, { type: object, required: [b] }] }` had no `null` ([#186](https://github.com/koji-1009/kanagata/pull/186))
- Find the `$id` of a schema that a `$ref` leads into through a key such as `default` (`responses.yaml#/default/content/application~1json/schema/properties/lines`): a `$ref` there was read as one to another file, and a schema there without one was written out, not named as others in another file are ([#188](https://github.com/koji-1009/kanagata/pull/188))
- Resolve the `$ref`s where a pointer leads into a schema whose relative `$id` has a directory (`$id: schemas/order`), from inside it (`#/$defs/lines`) or by the `$id` (`schemas/order#/$defs/lines`): the directory was added twice, and another file read (`schemas/schemas/leaf`) ([#189](https://github.com/koji-1009/kanagata/pull/189))
- Read a schema that a file of schemas names as a keyword or field whose own keys are names (`schemas`, `properties`, `webhooks`) as a schema where it has a `type`, or another keyword whose value is a string, a number or a list: an `$anchor` or `$id` under its property `default` was not found, and one in its `example`, which is data, was ([#190](https://github.com/koji-1009/kanagata/pull/190))
- Read once which properties a schema leaves out of a request or a response (`readOnly`, `writeOnly`), not again for each schema that reaches it, which took 36 s for 60 forms whose schemas each have the next one in their `allOf` and properties that refer to others of them ([#191](https://github.com/koji-1009/kanagata/pull/191))
- Leave out the `contentType` or `style` also of a form's field that the form does not name, where what its `patternProperties` or `additionalProperties` say of it has none to name: a file under `additionalProperties: { type: string, contentMediaType: image/png }`, or a field that `additionalProperties: false` leaves out ([#192](https://github.com/koji-1009/kanagata/pull/192))
- Leave out the `style` also of a parameter that only the members of its `allOf` together, or its `then` and `else`, say is a scalar, and the `contentType` of a URL-encoded form's field that they say is a file; name the `style` of a parameter that was read as a scalar but may be anything: one whose `type` JSON Schema does not have (`type: file`), or that has only a `const` in 3.0, which does not define it ([#192](https://github.com/koji-1009/kanagata/pull/192))
- Type a file as a `Blob` in a multipart body also where the `unevaluatedProperties` or `unevaluatedItems` of a schema that a `$ref` names says it: a field of `{ $ref: Photos }`, where `Photos` is `{ type: array, unevaluatedItems: { type: string, contentMediaType: image/png } }`, is `Blob[]`, where it was `Photos`, which is `string[]` ([#192](https://github.com/koji-1009/kanagata/pull/192))

## 1.0.1

### Fixed

- Client: throw a TypeError for a truncated multipart response instead of looping until out of memory ([#161](https://github.com/koji-1009/kanagata/pull/161))
- Client: throw a TypeError for a multipart part without a blank line after its headers instead of returning a wrong value ([#161](https://github.com/koji-1009/kanagata/pull/161))

## 1.0.0

Initial release.
