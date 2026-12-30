import refractor from 'refractor/core';
import bash from 'refractor/lang/bash';
import batch from 'refractor/lang/batch';
import c from 'refractor/lang/c';
import clojure from 'refractor/lang/clojure';
import cmake from 'refractor/lang/cmake';
import cpp from 'refractor/lang/cpp';
import csharp from 'refractor/lang/csharp';
import css from 'refractor/lang/css';
import csv from 'refractor/lang/csv';
import dart from 'refractor/lang/dart';
import diff from 'refractor/lang/diff';
import docker from 'refractor/lang/docker';
import elixir from 'refractor/lang/elixir';
import erlang from 'refractor/lang/erlang';
import fsharp from 'refractor/lang/fsharp';
import go from 'refractor/lang/go';
import graphql from 'refractor/lang/graphql';
import groovy from 'refractor/lang/groovy';
import haskell from 'refractor/lang/haskell';
import hcl from 'refractor/lang/hcl';
import http from 'refractor/lang/http';
import ini from 'refractor/lang/ini';
import java from 'refractor/lang/java';
import javascript from 'refractor/lang/javascript';
import json from 'refractor/lang/json';
import json5 from 'refractor/lang/json5';
import jsx from 'refractor/lang/jsx';
import julia from 'refractor/lang/julia';
import kotlin from 'refractor/lang/kotlin';
import latex from 'refractor/lang/latex';
import less from 'refractor/lang/less';
import lua from 'refractor/lang/lua';
import makefile from 'refractor/lang/makefile';
import markdown from 'refractor/lang/markdown';
import markup from 'refractor/lang/markup';
import matlab from 'refractor/lang/matlab';
import mermaid from 'refractor/lang/mermaid';
import nginx from 'refractor/lang/nginx';
import objectivec from 'refractor/lang/objectivec';
import ocaml from 'refractor/lang/ocaml';
import perl from 'refractor/lang/perl';
import php from 'refractor/lang/php';
import powershell from 'refractor/lang/powershell';
import prolog from 'refractor/lang/prolog';
import protobuf from 'refractor/lang/protobuf';
import python from 'refractor/lang/python';
import r from 'refractor/lang/r';
import regex from 'refractor/lang/regex';
import ruby from 'refractor/lang/ruby';
import rust from 'refractor/lang/rust';
import scala from 'refractor/lang/scala';
import scss from 'refractor/lang/scss';
import shellSession from 'refractor/lang/shell-session';
import solidity from 'refractor/lang/solidity';
import sql from 'refractor/lang/sql';
import swift from 'refractor/lang/swift';
import toml from 'refractor/lang/toml';
import tsx from 'refractor/lang/tsx';
import typescript from 'refractor/lang/typescript';
import vim from 'refractor/lang/vim';
import visualBasic from 'refractor/lang/visual-basic';
import wasm from 'refractor/lang/wasm';
import yaml from 'refractor/lang/yaml';
import zig from 'refractor/lang/zig';
import glsl from 'refractor/lang/glsl';
import nasm from 'refractor/lang/nasm';

// Prism's tokens as flat {text, kind} pieces. Heavy, so it loads with the first code
// on the page: use it through useHighlighter or <Highlighted>.

[
  bash, batch, c, clojure, cmake, cpp, csharp, css, csv, dart, diff, docker, elixir, erlang,
  fsharp, go, graphql, groovy, haskell, hcl, http, ini, java, javascript, json, json5, jsx,
  julia, kotlin, latex, less, lua, makefile, markdown, markup, matlab, mermaid, nginx,
  objectivec, ocaml, perl, php, powershell, prolog, protobuf, python, r, regex, ruby, rust,
  scala, scss, shellSession, solidity, sql, swift, toml, tsx, typescript, vim, visualBasic, wasm,
  yaml, zig, glsl, nasm
].forEach((language) => refractor.register(language));

// Names models write that Prism doesn't know.
const ALIASES: Record<string, string> = {
  sh: 'bash', zsh: 'bash', fish: 'bash', env: 'bash', dotenv: 'bash',
  console: 'shell-session', terminal: 'shell-session', 'sh-session': 'shell-session', shellsession: 'shell-session',
  node: 'javascript', nodejs: 'javascript', mjs: 'javascript', cjs: 'javascript', react: 'jsx', ecmascript: 'javascript',
  python3: 'python', py3: 'python', ipython: 'python', pycon: 'python',
  'c++': 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', h: 'c', 'c#': 'csharp', 'f#': 'fsharp', objc: 'objectivec', 'objective-c': 'objectivec',
  golang: 'go', rs: 'rust', rb: 'ruby', kt: 'kotlin', kts: 'kotlin', pl: 'perl', jl: 'julia', ex: 'elixir', exs: 'elixir', hs: 'haskell',
  ps1: 'powershell', pwsh: 'powershell', bat: 'batch', cmd: 'batch', asm: 'nasm', assembly: 'nasm', vb: 'visual-basic',
  jsonc: 'json5', jsonl: 'json', ndjson: 'json', ipynb: 'json', geojson: 'json',
  postgres: 'sql', postgresql: 'sql', mysql: 'sql', sqlite: 'sql', plsql: 'sql', tsql: 'sql', psql: 'sql',
  vue: 'markup', svelte: 'markup', xhtml: 'markup', mdx: 'markdown', gql: 'graphql', proto: 'protobuf',
  terraform: 'hcl', tf: 'hcl', patch: 'diff', conf: 'ini', cfg: 'ini', tex: 'latex', sol: 'solidity', make: 'makefile'
};

/** Prism's name for a language, or null when it has no grammar here. */
export function languageOf(name: string | null | undefined): string | null {
  const key = String(name || '').trim().toLowerCase();
  const id = Object.hasOwn(ALIASES, key) ? ALIASES[key] : key;
  // Prism keeps helpers such as `extend` in the same list as its languages.
  return id && refractor.registered(id) && typeof refractor.languages[id] === 'object' ? id : null;
}

const KINDS = {
  comment: 'comment prolog doctype cdata shebang coord',
  punctuation: 'punctuation operator',
  keyword: 'keyword atrule rule important directive statement module bold',
  string: 'string char attr-value regex template-string url code-snippet inserted inserted-sign triple-quoted-string',
  number: 'number boolean constant symbol null nil unit hexcode color entity attr-name',
  function: 'function function-variable function-name method macro decorator annotation property key',
  type: 'class-name builtin namespace type',
  tag: 'tag selector variable environment deleted deleted-sign title',
  // Code inside a string or a tag starts again from plain text.
  plain: 'interpolation script style plain-text content'
} as const;

export type TokenKind = Exclude<keyof typeof KINDS, 'plain'>;

const KIND = new Map<string, keyof typeof KINDS>(
  Object.entries(KINDS).flatMap(([kind, names]) =>
    names.split(' ').map((name) => [name, kind as keyof typeof KINDS])
  )
);

export interface HighlightToken {
  text: string;
  kind: TokenKind | null;
}

interface RefractorTextNode {
  type: 'text';
  value: string;
}

interface RefractorElementNode {
  type: 'element';
  properties: {
    className?: string[];
  };
  children: RefractorNode[];
}

type RefractorNode = RefractorTextNode | RefractorElementNode;

// Past this, colouring is slow enough to notice while typing or scrolling.
const MAX = 60000;

/** Code as [{text, kind}], in order; joined, the texts are the code unchanged. */
export function highlight(code: string | null | undefined, language?: string | null): HighlightToken[] {
  const text = String(code ?? '');
  const id = text.length > MAX ? null : languageOf(language);
  if (!id) return [{ text, kind: null }];
  const out: HighlightToken[] = [];
  const walk = (nodes: RefractorNode[], kind: TokenKind | null): void => {
    for (const node of nodes) {
      if (node.type === 'text') {
        const last = out.at(-1);
        if (last && last.kind === kind) last.text += node.value;
        else out.push({ text: node.value, kind });
        continue;
      }
      const own = (node.properties.className || []).map((name) => KIND.get(name)).find(Boolean);
      walk(node.children, own === 'plain' ? null : own || kind);
    }
  };
  walk(refractor.highlight(text, id) as RefractorNode[], null);
  return out;
}

/** The same pieces, one list per line. */
export function highlightLines(lines: string[], language?: string | null): HighlightToken[][] {
  const out: HighlightToken[][] = [[]];
  for (const { text, kind } of highlight(lines.join('\n'), language)) {
    text.split('\n').forEach((part, i) => {
      if (i) out.push([]);
      if (part) out.at(-1)!.push({ text: part, kind });
    });
  }
  return out;
}
