## [1.4.3](https://github.com/mcsdevv/supermarket-unit-value/compare/v1.4.2...v1.4.3) (2026-12-23)


### Bug Fixes

* get value sort working again on Tesco, Sainsbury's and Waitrose ([#46](https://github.com/mcsdevv/supermarket-unit-value/issues/46)) ([edc6602](https://github.com/mcsdevv/supermarket-unit-value/commit/edc66028a0f80fb7838a784f8d98ea0fba33f83e))

## [1.4.2](https://github.com/mcsdevv/supermarket-unit-value/compare/v1.4.1...v1.4.2) (2026-02-14)


### Bug Fixes

* support Tesco value sort option after SPA navigation from homepage ([#45](https://github.com/mcsdevv/supermarket-unit-value/issues/45)) ([bbdbac8](https://github.com/mcsdevv/supermarket-unit-value/commit/bbdbac8673d1f60faa50d46f5944c5e552cd4a15))

## [1.0.2](https://github.com/mcsdevv/supermarket-unit-value/compare/v1.0.1...v1.0.2) (2026-02-14)

### Bug Fixes

- add SearchResults URL pattern to Sainsbury's content script ([#44](https://github.com/mcsdevv/supermarket-unit-value/issues/44)) ([1294153](https://github.com/mcsdevv/supermarket-unit-value/commit/12941533a103b0a672107f18f045da3a05513c7b))

## [1.4.0](https://github.com/mcsdevv/supermarket-unit-value) (2026-02-13)

### Bug Fixes

- resolve 108 oxlint warnings in test files ([#41](https://github.com/mcsdevv/supermarket-unit-value/issues/41)) ([a6b6e6a](https://github.com/mcsdevv/supermarket-unit-value/commit/a6b6e6aac31936f8680e2ec3b30b26c05675d717))
- Eliminate Morrison's memory leak by removing excessive MutationObserver firing ([#21](https://github.com/mcsdevv/supermarket-unit-value/issues/21)) ([6a189cc](https://github.com/mcsdevv/supermarket-unit-value/commit/6a189cc94ca8d32aac992e474f6f3556b5c6f8c5))
- Persist dropdown selection when "Value (Unit Price)" is selected ([#3](https://github.com/mcsdevv/supermarket-unit-value/issues/3)) ([69c73ff](https://github.com/mcsdevv/supermarket-unit-value/commit/69c73ff2b38e93c3dc1639931fab74953b4d99ff))
- Resolve oxlint errors in Morrisons content script ([#11](https://github.com/mcsdevv/supermarket-unit-value/issues/11)) ([5e6762b](https://github.com/mcsdevv/supermarket-unit-value/commit/5e6762b2569b6580812560fb6b341f7a4966c7bf))
- Restrict product card selector to article elements on Waitrose ([#22](https://github.com/mcsdevv/supermarket-unit-value/issues/22)) ([f4a4188](https://github.com/mcsdevv/supermarket-unit-value/commit/f4a418845cc2766d77a79f2b2a9e58262f1c765b))
- Update visible dropdown label when selecting Value sort on Tesco ([#20](https://github.com/mcsdevv/supermarket-unit-value/issues/20)) ([d8d1b75](https://github.com/mcsdevv/supermarket-unit-value/commit/d8d1b751610f0c4d78fcdbf96e4a0f39fa23afcb))
- Fix value sort auto-activation after SPA navigation ([#42](https://github.com/mcsdevv/supermarket-unit-value/issues/42)) ([32f5e42](https://github.com/mcsdevv/supermarket-unit-value/commit/32f5e42))

### Features

- Add Chrome extension for sorting Tesco products by unit price ([#1](https://github.com/mcsdevv/supermarket-unit-value/issues/1)) ([e9ec8f9](https://github.com/mcsdevv/supermarket-unit-value/commit/e9ec8f99b8d43339f53b2eb0a098616af85e1fc6))
- Add Morrisons support for auto-sorting by unit price ([#9](https://github.com/mcsdevv/supermarket-unit-value/issues/9)) ([c6c437e](https://github.com/mcsdevv/supermarket-unit-value/commit/c6c437e047f4f749b47473ad32c5aa7a9f1a341d))
- Add Sainsbury's unit price sorting support ([#8](https://github.com/mcsdevv/supermarket-unit-value/issues/8)) ([1033459](https://github.com/mcsdevv/supermarket-unit-value/commit/103345900aa324eb12e9a79f5b7ee630b8dda52f))
- add semantic-release with commitlint enforcement ([#33](https://github.com/mcsdevv/supermarket-unit-value/issues/33)) ([559b343](https://github.com/mcsdevv/supermarket-unit-value/commit/559b343f72206cba89b75b150a626b5a0bd5ad8f))
- Auto-build extension after git pull ([#17](https://github.com/mcsdevv/supermarket-unit-value/issues/17)) ([7eb60c0](https://github.com/mcsdevv/supermarket-unit-value/commit/7eb60c034cedc71e805c6f88800b73b119386493))
- Auto-select Value (Unit Price) sort on page load ([#4](https://github.com/mcsdevv/supermarket-unit-value/issues/4)) ([9f1144a](https://github.com/mcsdevv/supermarket-unit-value/commit/9f1144a4bf74562dc608571ab697ad2479a3fe77))
- Convert to TypeScript with esbuild for Chrome Web Store ([#6](https://github.com/mcsdevv/supermarket-unit-value/issues/6)) ([f87ae56](https://github.com/mcsdevv/supermarket-unit-value/commit/f87ae56bf441435c59804a512986670398918cce))
- Use Clubcard unit price for Tesco value ranking when lower ([#28](https://github.com/mcsdevv/supermarket-unit-value/issues/28)) ([17f5348](https://github.com/mcsdevv/supermarket-unit-value/commit/17f5348a9439743b00462e6dff2369032e5046ea))
