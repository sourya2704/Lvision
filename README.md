# Live Vision AI

A live "video call" with an AI. Open it on your phone, point the camera at anything
(a homework problem, a label, a device, a room), and talk. The AI sees the camera and answers out loud.

## Two modes

| Mode | How it works | Needs |
|---|---|---|
| **Gemini Live** (best) | Mic audio + 1 camera frame/sec stream continuously to the Gemini Live API. The AI answers in a real voice, and you can interrupt it mid-sentence. | `GEMINI_API_KEY` |
| **Any LLM** | The browser turns your speech into text. When you finish a sentence, the current camera frame + your question go to any OpenAI-compatible vision model. The answer is read aloud. | `LLM_BASE_URL`, `LLM_MODEL`, (`LLM_API_KEY`) |

"Any LLM" works with OpenAI, Gemini, OpenRouter, Groq, local Ollama (`llava`, `qwen2.5vl`...),
or **your own trained model**, if you serve it with an OpenAI-compatible server (vLLM, llama.cpp server, Ollama).

## Run it

```bash
npm install
cp .env.example .env      # then put your key(s) in .env
npm start                 # http://localhost:3000
```

Your keys stay on the server. The browser never sees them.

## Use it on your phone

Phones only allow the camera on **https://** pages. The simplest fix is a free tunnel from your computer:

```bash
npx cloudflared tunnel --url http://localhost:3000
```

Open the `https://....trycloudflare.com` link it prints on your phone. (`ngrok http 3000` works too.)

## Files

- `server.js`: static server, WebSocket proxy to Gemini Live (`/live`), and the any-LLM proxy (`/api/chat`)
- `public/app.js`: camera, mic capture (16 kHz PCM), audio playback (24 kHz), transcripts, both modes
- `public/index.html`, `public/style.css`: full-screen call UI

## Tips

- If Google renames the Live model, change the **Model** field on the start screen (for example `gemini-3.1-flash-live-preview`).
- Use headphones for the smoothest conversation, so the AI doesn't hear itself.
- Voice input in "Any LLM" mode works best in Chrome. You can always type in the text box instead.
