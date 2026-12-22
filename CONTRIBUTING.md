# Contributing

The most useful thing you can send is **a PDF where the selection goes wrong**, with a note on where you dragged and what you expected. If you can't share the file, one page of it or a screenshot helps too.

## Working on the code

```bash
npm install
npx playwright install chromium webkit
npm run dev
```

- `packages/core/src` is the library. It has no dependencies and should stay that way.
- `demo` is the site. It uses the library's source directly, so changes show up at once.
- `tests/*.test.ts` run in Node on page layouts. `tests/e2e` drags with a real mouse in Chromium and WebKit.

Before a pull request:

```bash
npm run typecheck
npm test
npm run test:e2e
```

For a bug, please add a test that fails without your fix. For anything larger, open an issue first so we can agree on the approach.

## Sample PDFs

Everything in `demo/public/samples` was written for this project. Please don't add papers or books you don't own the rights to.

- `npm run generate:samples` rebuilds the four that are saved from a web page. It needs Chrome on macOS.
- The other three come from `scripts/samples/*.tex`: `pdflatex -output-directory demo/public/samples scripts/samples/equation.tex`.
