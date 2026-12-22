# Changelog

## Unreleased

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

## 1.0.1

### Fixed

- Client: throw a TypeError for a truncated multipart response instead of looping until out of memory ([#161](https://github.com/koji-1009/kanagata/pull/161))
- Client: throw a TypeError for a multipart part without a blank line after its headers instead of returning a wrong value ([#161](https://github.com/koji-1009/kanagata/pull/161))

## 1.0.0

Initial release.
