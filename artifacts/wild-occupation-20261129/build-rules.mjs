// Equivalent to cmd/build-rules/main.go; this Windows environment has no Go binary.
import { build } from 'esbuild';
await build({entryPoints:['internal/multiplayer/rules.ts'],bundle:true,write:true,
  outfile:'internal/multiplayer/rules.js',format:'iife',globalName:'Rules',target:'es2017',logLevel:'warning'});
