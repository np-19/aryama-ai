import type { RawToolInput } from '../../../lib/inspector';

// Tool events recorded from a real turn (2026-11-29, search_web x2 + fetch_web_page x3),
// as stored in the model message's `metadata.tools`. Trimmed: fewer search results,
// page content cut to 400 chars. Public web pages only; nothing private.
export const REAL_WEB_RUN: RawToolInput[] = [
  {
    name: 'search_web',
    tool: 'search_web',
    engine: 'serper/google',
    args: {
      query: 'Antigravity SDK Carbon Hydrogen model assignment explicit wiring Python',
      num_results: 10
    },
    result: [
      {
        url: 'https://antigravity.google/blog/gemini-4-hydrogen-in-google-antigravity/',
        title: 'Gemini 4 Hydrogen and Orchestrator | Google Antigravity Blog',
        engine: 'serper/google',
        snippet:
          'When you want programmatic control over which model handles each role, you can wire Hydrogen and Carbon together directly with the Antigravity ...'
      },
      {
        url: 'https://github.com/google-antigravity/antigravity-sdk-python/tree/main/examples/getting_started',
        title: 'getting_started',
        engine: 'serper/google',
        snippet: 'No information is available for this page.'
      },
      {
        url: 'https://www.datacamp.com/tutorial/gemini-4-hydrogen-tutorial',
        title: 'Gemini 4 Hydrogen Tutorial: Build a Full-Stack App Using Gemini 4 Hydrogen and Antigravity CLI',
        engine: 'serper/google',
        snippet:
          "In this article, I'll show how to build and deploy an app with Gemini 4 Hydrogen and Antigravity CLI, Hydrogen is Google's fast, cost-efficient ..."
      },
      {
        url: 'https://codelabs.developers.google.com/harness-engineering-antigravity',
        title: 'Practical Harness Engineering with Google Antigravity - Codelabs',
        engine: 'serper/google',
        snippet:
          'In this codelab, you will learn practical harness engineering techniques for Google Antigravity. How a model and deterministic harness combine ...'
      },
      {
        url: 'https://cloud.google.com/blog/topics/developers-practitioners/how-to-build-durable-agentic-systems-with-google-antigravity-from-instructions-to-loops',
        title: 'How to Build Durable Agentic Systems with Google Antigravity: From Instructions to Loops',
        engine: 'serper/google',
        snippet:
          'If you want to write a custom loop from scratch, here is a practical Python implementation using the Google Antigravity SDK. Specifically ...'
      }
    ],
    duration_ms: 7161.5,
    status: 'success'
  },
  {
    name: 'search_web',
    tool: 'search_web',
    engine: 'serper/google',
    args: {
      query: 'site:antigravity.google docs SDK model roles Carbon Hydrogen',
      num_results: 10
    },
    result: [
      {
        url: 'https://antigravity.google/blog/gemini-4-hydrogen-in-google-antigravity/',
        title: 'Gemini 4 Hydrogen and Orchestrator | Google Antigravity Blog',
        engine: 'serper/google',
        snippet:
          'When you want programmatic control over which model handles each role, you can wire Hydrogen and Carbon together directly with the Antigravity ...'
      },
      {
        url: 'https://antigravity.google/docs/models/',
        title: 'Choose a model | Google Antigravity Docs',
        engine: 'serper/google',
        snippet:
          'In Gemini Enterprise, Orchestrator only runs Gemini 4 Carbon (High) as the planner paired with Gemini 4 Hydrogen (High) as the executor; custom planner and ...'
      },
      {
        url: 'https://antigravity.google/docs/overview/',
        title: 'Choose your Antigravity | Google Antigravity Docs',
        engine: 'serper/google',
        snippet:
          'Interactive model and thinking level selector · Gemini 4 Neon · Gemini 4 Carbon · Gemini 4 Argon · Gemini 4 Hydrogen · Gemini 3.8 Flash · Gemini 3.7 Flash · Gemini 3.6 ...'
      },
      {
        url: 'https://antigravity.google/docs/enterprise/',
        title: 'Enterprise | Google Antigravity Docs',
        engine: 'serper/google',
        snippet:
          'In Gemini Enterprise, Orchestrator only runs Gemini 4 Carbon (High) as the planner paired with Gemini 4 Hydrogen (High) as the executor (requires both models to ...'
      }
    ],
    duration_ms: 7165.1,
    status: 'success'
  },
  {
    name: 'fetch_web_page',
    tool: 'fetch_web_page',
    engine: 'jina-reader',
    args: {
      url: 'https://antigravity.google/blog/gemini-4-hydrogen-in-google-antigravity/'
    },
    result: {
      url: 'https://antigravity.google/blog/gemini-4-hydrogen-in-google-antigravity/',
      title: 'Gemini 4 Hydrogen and Orchestrator',
      engine: 'jina-reader',
      content:
        'Gemini 4 Hydrogen and Orchestrator - Blog blog Blog Blog Gemini 4 Hydrogen and Orchestrator - Blog\n\nToday, we’re rolling out [Gemini 4 Hydrogen](https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-hydrogen/) inside Google Antigravity alongside a new model dropdown option called Orchestrator, which pairs Hydrogen with our strongest models for long-horizon ta'
    },
    duration_ms: 3148.2,
    status: 'success'
  },
  {
    name: 'fetch_web_page',
    tool: 'fetch_web_page',
    engine: 'jina-reader',
    args: {
      url: 'https://antigravity.google/docs/models/'
    },
    result: {
      url: 'https://antigravity.google/docs/models/',
      title: 'Choose a model',
      engine: 'jina-reader',
      content:
        'Choose a model 2-0 Antigravity App Get Started Choose a model Antigravity App Get Started Antigravity App Antigravity CLI IDE Extensions Antigravity IDE\n\nAvailable on:\n\nAntigravity App Antigravity CLI IDE extensions Antigravity IDE\n\nAntigravity gives you access to leading frontier reasoning models from Google DeepMind and partner providers. You can switch models at any time and choose a thinking l'
    },
    duration_ms: 3858.6,
    status: 'success'
  },
  {
    name: 'fetch_web_page',
    tool: 'fetch_web_page',
    engine: 'jina-reader',
    args: {
      url: 'https://github.com/google-antigravity/antigravity-sdk-python/tree/main/examples/getting_started'
    },
    result: {
      url: 'https://github.com/google-antigravity/antigravity-sdk-python/tree/main/examples/getting_started',
      title: 'antigravity-sdk-python/examples/getting_started at main · google-antigravity/antigravity-sdk-python',
      engine: 'jina-reader',
      content:
        '## Getting Started with Google Antigravity SDK\n\n[](https://github.com/google-antigravity/antigravity-sdk-python/tree/main/examples/getting_started#getting-started-with-google-antigravity-sdk)\nThis directory contains minimal, single-file examples demonstrating the core features of the Google Antigravity SDK.\n\n## 🚀 Quickstart\n\n[](https://github.com/google-antigravity/antigravity-sdk-python/tree/main'
    },
    duration_ms: 4271.5,
    status: 'success'
  }
];
