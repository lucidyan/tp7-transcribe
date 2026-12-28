# transformers.js and ONNX Runtime Web

`transformers.min.js` is @huggingface/transformers 4.3.2 (Apache-2.0, see `LICENSE-transformers.js`), copied
unchanged from the npm package.

The `ort-wasm-simd-threaded*` files are ONNX Runtime Web 1.31.0-dev.20260914-8d85527a0 (MIT, see
`LICENSE-onnxruntime`), from jsDelivr:

- `.asyncify.mjs` / `.asyncify.wasm`: the WebGPU build the library asks for. Unchanged.
- `.jspi.mjs` / `.jspi.wasm`: the WebGPU build for browsers with JSPI, used on iPhone and iPad. Unchanged.
- `.mjs` / `.wasm`: the processor-only build. Unchanged.
- `.cap1g.mjs`, `.cap2g.mjs`, `.asyncify.cap2g.mjs`, `.jspi.cap2g.mjs`: copies of the loaders above with one
  number changed, the most shared memory the runtime may reserve (65536 pages, 4 GB, down to 16384 or 32768).
  An iPhone refuses the 4 GB reserve.
