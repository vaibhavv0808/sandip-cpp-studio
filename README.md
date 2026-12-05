# Sandip CPP Studio

A modern, Tokyo Night Bento-styled online C and C++ IDE with a **real-time interactive terminal**, **CodeMirror 6** editor, **AI Lab Co-Pilot**, and a cross-platform + cloud-fallback compiler engine configured for Docker deployment on Render.

> Inspired by **Sandeep Sir's** initiative ([`Sandip-Ai-01/my-c-compliler`](https://github.com/Sandip-Ai-01/my-c-compliler)) to help students practice C and C++ easily from any device without local compiler setup hurdles.

## Features

- **True Real-Time Interactive Terminal (`POST /api/terminal/start`, `/input`, `/kill`)**
  - Streams live `stdout` and `stderr` over NDJSON wrapped with `stdbuf -o0 -e0` on Linux/Docker so prompts like `printf("Enter an integer: ");` flush immediately before `scanf` / `cin` blocks.
  - Inline terminal typing with a blinking cursor, multi-input support, and a **Stop** button (30s safety timeout).
  - Seamless Wandbox cloud fallback (`https://wandbox.org/api/compile.json`) with inline prompt extraction when running on machines without local `gcc`/`g++`.
- **Universal Old + Modern C & C++ Support**
  - Compatibility headers (`conio.h`, `dos.h`, `iostream.h`, `iomanip.h`, `fstream.h`), line-preserving `void main(` -> `int main(` normalization in C++, `-std=gnu17 ... -lm` for C, and `-std=gnu++20 -fpermissive` for C++.
- **Gen-Z Bento / Tokyo Night Workspace (`CodeEditor.tsx`)**
  - Tokyo Night Dark Mode & Studio Light Mode with VS Code Dark+ / Light+ syntax highlighting, auto-closing brackets/quotes/`<>`, code folding, C/C++ autocomplete, **Zen Mode**, **1-Click Snippet Pills** (`printf`, `scanf`, `for`, `array`, `vector`, `cout/cin`), and a **Live XP & Streak** badge.
- **AI Lab Co-Pilot (`POST /api/ai-assist`)**
  - **Desi** (Romanized Hindi coding-bhaiya) & **Pro** tones with **Error Doctor**, **X-Ray Trace**, **Old ↔ Modern**, and **Boss Challenge**.

## Local Development

```bash
npm install
npm run build
npm start
```

Open `http://localhost:5000`.

### Environment Variables
- `PORT` — Server port (defaults to `5000`).
- `GEMINI_API_KEY` — *(Optional)* Enables AI Lab Co-Pilot endpoints (`/api/ai-assist`, `/api/explain`).

## Docker & Render Deployment

```bash
docker build -t sandip-cpp-studio .
docker run -p 5000:5000 -e GEMINI_API_KEY=your_key_here sandip-cpp-studio
```

Deploy on **Render** using the root `Dockerfile` (`coreutils` / `stdbuf`, `gcc`, and `g++` pre-installed) or `render.yaml`.
