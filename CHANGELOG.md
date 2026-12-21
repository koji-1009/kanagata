# Changelog

## Unreleased

### Fixed

- YAML: read aliases without searching the document for the node each names, which took 23 s for 10,000 of them ([#166](https://github.com/koji-1009/kanagata/pull/166))
- YAML: report an alias that names no node before it as such, not as one inside the node it names ([#166](https://github.com/koji-1009/kanagata/pull/166))

## 1.0.1

### Fixed

- Client: throw a TypeError for a truncated multipart response instead of looping until out of memory ([#161](https://github.com/koji-1009/kanagata/pull/161))
- Client: throw a TypeError for a multipart part without a blank line after its headers instead of returning a wrong value ([#161](https://github.com/koji-1009/kanagata/pull/161))

## 1.0.0

Initial release.
